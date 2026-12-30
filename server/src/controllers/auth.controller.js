/**
 * Authentication controller:
 * - Email + Password Signup & Login (persisted in MongoDB with bcrypt)
 * - Phone + OTP Login (preserved for SMS workflows)
 * - Session tracking via JWT httpOnly cookie & Bearer token
 */
const { User } = require('../models');
const { isDbConnected, findUserByEmail, findUserByPhone, findUserByEmailOrPhone, createUser } = require('../models/memStore');
const AppError = require('../utils/AppError');
const env = require('../config/env');
const sms = require('../services/sms');
const { setAuthCookie, clearAuthCookie, signToken } = require('../middleware/auth');
const audit = require('../services/audit.service');
const realtime = require('../services/realtime');

async function touchLoginStats(user) {
  if (!user) return;
  try {
    user.lastLoginAt = new Date();
    user.lastSeenAt = new Date();
    user.loginCount = (Number(user.loginCount) || 0) + 1;
    if (typeof user.save === 'function') await user.save();
  } catch (e) {
    // ignore in mocked unit tests
  }
}

const RESEND_AFTER_MS = 60 * 1000;
const DEFAULT_NAME = 'HoldMate customer';
const DEMO_STAFF_BY_PHONE = {
  '9000000001': { role: 'admin', name: 'HoldMate Admin' },
  '9000000002': { role: 'captain', name: 'Captain R. Kumar' },
  '9000000003': { role: 'captain', name: 'Captain S. Priya' }
};

// POST /api/auth/signup { name, email, password, phone?, gender? }
exports.signup = async (req, res) => {
  const { name, email, password, phone, gender } = req.body;

  if (!email || !email.includes('@')) {
    throw new AppError(400, 'Please provide a valid email address.', 'INVALID_EMAIL');
  }
  if (!password || password.length < 6) {
    throw new AppError(400, 'Password must be at least 6 characters long.', 'WEAK_PASSWORD');
  }

  const normalizedEmail = email.toLowerCase().trim();
  const existing = await findUserByEmail(normalizedEmail, User);
  if (existing) {
    audit.recordFromReq(req, {
      category: 'auth',
      action: 'auth.signup_duplicate',
      severity: 'warn',
      message: `Signup blocked: email ${normalizedEmail} already registered`,
      metadata: { email: normalizedEmail }
    });
    throw new AppError(409, 'An account with this email already exists. Please log in.', 'EMAIL_EXISTS');
  }

  // A mobile number belongs to one account. Admin/captain numbers (created with make-admin or by the
  // admin team) must not get a second "customer" account here; they sign in with mobile OTP instead.
  if (phone && (await findUserByPhone(phone, User))) {
    throw new AppError(409, 'This mobile number is already registered. Use "Sign in with mobile OTP" instead.', 'PHONE_EXISTS');
  }

  // Create new user (MongoDB if connected, otherwise in-memory fallback)
  const user = await createUser({
    name: name ? name.trim() : DEFAULT_NAME,
    email: normalizedEmail,
    password,
    phone: phone ? phone.trim() : undefined,
    gender: gender ? gender.trim() : undefined,
    role: 'customer',
    lastLoginAt: new Date(),
    lastSeenAt: new Date(),
    loginCount: 1
  }, User);

  const token = signToken(user);
  setAuthCookie(res, user);

  audit.recordFromReq(req, {
    category: 'auth',
    action: 'auth.signup',
    message: `New user registered: ${user.name} (${user.email})`,
    actor: audit.actorFromUser(user),
    target: { type: 'user', id: String(user._id), label: user.email || user.name },
    metadata: { name: user.name, email: user.email, phone: user.phone, gender: user.gender || '' }
  });
  realtime.emitSync({
    event: 'sync:user_registered',
    customerId: String(user._id),
    payload: { user: user.toPublic() },
    adminAlert: { category: 'auth', title: 'New User Registered', message: `${user.name} (${user.email}) signed up.` }
  });

  res.status(201).json({
    ok: true,
    message: 'Account created successfully.',
    user: user.toPublic(),
    token
  });
};

// POST /api/auth/login { email, phone, identifier, password }
exports.login = async (req, res) => {
  const identifier = (req.body.identifier || req.body.email || req.body.phone || '').trim();
  const password = req.body.password;

  if (!identifier || !password) {
    throw new AppError(400, 'Please provide your email/phone and password.', 'MISSING_CREDENTIALS');
  }

  const user = await findUserByEmailOrPhone(identifier, User);
  if (!user) {
    audit.recordFromReq(req, {
      category: 'auth',
      action: 'auth.login_failed',
      severity: 'warn',
      message: `Failed login attempt: account not found (${identifier})`,
      metadata: { identifier, reason: 'NOT_FOUND' }
    });
    throw new AppError(401, 'No account found with this email or phone. Please sign up first.', 'INVALID_CREDENTIALS');
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    audit.recordFromReq(req, {
      category: 'auth',
      action: 'auth.login_failed',
      severity: 'warn',
      message: `Failed login attempt: invalid password for ${user.email || user.phone}`,
      actor: audit.actorFromUser(user),
      target: { type: 'user', id: String(user._id), label: user.email || user.phone },
      metadata: { identifier, reason: 'BAD_PASSWORD' }
    });
    throw new AppError(401, 'Invalid password. Please try again.', 'INVALID_CREDENTIALS');
  }

  await touchLoginStats(user);
  const token = signToken(user);
  setAuthCookie(res, user);

  audit.recordFromReq(req, {
    category: 'auth',
    action: 'auth.login_success',
    message: `${user.name} (${user.role}) logged in via password`,
    actor: audit.actorFromUser(user),
    target: { type: 'user', id: String(user._id), label: user.email || user.phone }
  });

  res.json({
    ok: true,
    message: 'Logged in successfully.',
    user: user.toPublic(),
    token
  });
};

// POST /api/auth/request-otp { phone }
exports.requestOtp = async (req, res) => {
  const { phone } = req.body;
  const last = await sms.lastSentAt(phone);
  if (last && Date.now() - new Date(last).getTime() < RESEND_AFTER_MS) {
    const wait = Math.ceil((RESEND_AFTER_MS - (Date.now() - new Date(last).getTime())) / 1000);
    throw new AppError(429, `Please wait ${wait} seconds before requesting another code.`, 'OTP_TOO_SOON', [
      { field: 'phone', message: 'Resend cooldown', retryAfterSeconds: wait }
    ]);
  }
  const sent = await sms.sendOtp(phone);
  audit.recordFromReq(req, {
    category: 'auth',
    action: 'auth.otp_requested',
    message: `OTP requested for ${phone} via ${sent.channel}`,
    actorFallback: { phone, role: 'anonymous' },
    metadata: { phone, channel: sent.channel }
  });
  res.json({
    ok: true,
    message: 'Code sent.',
    channel: sent.channel,
    expiresInSeconds: sent.expiresInSeconds,
    resendAfterSeconds: RESEND_AFTER_MS / 1000
  });
};

// POST /api/auth/verify-otp { phone, otp, name? }
exports.verifyOtp = async (req, res) => {
  const { phone, otp, name } = req.body;
  await sms.verifyOtp(phone, otp);

  const demoStaff = !env.isProd ? DEMO_STAFF_BY_PHONE[phone] : null;
  let user = await findUserByPhone(phone, User);
  // If an older signup left a duplicate customer account on an admin/captain number, use the staff account
  if (user && user.role === 'customer' && isDbConnected()) {
    try {
      const staff = await User.findOne({ phone, role: { $in: ['admin', 'captain'] } });
      if (staff) user = staff;
    } catch (e) { /* keep the account already found */ }
  }
  let isNew = false;
  if (!user) {
    user = await createUser({
      phone,
      name: name || (demoStaff ? demoStaff.name : DEFAULT_NAME),
      role: demoStaff ? demoStaff.role : 'customer'
    }, User);
    isNew = true;
  } else {
    let changed = false;
    if (demoStaff && user.role === 'customer') {
      user.role = demoStaff.role;
      if (!user.name || user.name === DEFAULT_NAME) user.name = demoStaff.name;
      changed = true;
    }
    if (name && user.name === DEFAULT_NAME) {
      user.name = name;
      changed = true;
    }
    if (changed && typeof user.save === 'function') await user.save();
  }
  await touchLoginStats(user);
  const token = signToken(user);
  setAuthCookie(res, user);
  audit.recordFromReq(req, {
    category: 'auth',
    action: 'auth.otp_verified',
    message: `${user.name} (${user.role}) verified OTP login${isNew ? ' [new user]' : ''}`,
    actor: audit.actorFromUser(user),
    target: { type: 'user', id: String(user._id), label: phone },
    metadata: { isNew, phone }
  });
  res.json({ ok: true, isNew, user: user.toPublic(), token });
};

// GET /api/auth/me  → { user } or { user: null } when logged out
exports.me = async (req, res) => {
  res.json({ user: req.user ? req.user.toPublic() : null });
};

// POST /api/auth/quick-role { role: 'admin' | 'captain', phone? }  (development only)
exports.quickRole = async (req, res) => {
  // Demo shortcut for local development only: off unless ENABLE_QUICK_ROLE=true, never in production,
  // and only for the built-in demo staff numbers (it can never promote a real account)
  if (env.isProd || process.env.ENABLE_QUICK_ROLE !== 'true') {
    throw new AppError(403, 'Quick role switching is turned off.', 'FORBIDDEN');
  }
  const { role, phone } = req.body;
  const targetRole = ['admin', 'captain', 'customer'].includes(role) ? role : 'admin';
  let targetPhone = phone ? String(phone).replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '') : '';
  if (targetPhone && !DEMO_STAFF_BY_PHONE[targetPhone]) {
    throw new AppError(403, 'Quick role switching only works for the demo staff numbers.', 'FORBIDDEN');
  }
  if (!targetPhone) {
    if (targetRole === 'admin') targetPhone = '9000000001';
    else if (targetRole === 'captain') targetPhone = '9000000002';
    else targetPhone = '9000000009';
  }

  let user = await findUserByPhone(targetPhone, User);
  if (!user && isDbConnected()) {
    user = await User.findOne({ role: targetRole });
  }
  if (!user) {
    const demo = DEMO_STAFF_BY_PHONE[targetPhone];
    user = await createUser({
      name: (demo && demo.name) || (targetRole === 'admin' ? 'HoldMate Admin' : 'Captain R. Kumar'),
      phone: targetPhone,
      role: targetRole
    }, User);
  } else if (user.role !== targetRole) {
    user.role = targetRole;
    if (DEMO_STAFF_BY_PHONE[targetPhone] && (!user.name || user.name === DEFAULT_NAME)) {
      user.name = DEMO_STAFF_BY_PHONE[targetPhone].name;
    }
    if (typeof user.save === 'function') await user.save();
  }

  await touchLoginStats(user);
  const token = signToken(user);
  setAuthCookie(res, user);
  audit.recordFromReq(req, {
    category: 'auth',
    action: 'auth.quick_role',
    message: `Demo quick-role login as ${user.name} (${user.role})`,
    actor: audit.actorFromUser(user),
    target: { type: 'user', id: String(user._id), label: user.phone || user.name }
  });
  res.json({
    ok: true,
    message: `Logged in as ${user.name} (${user.role})`,
    user: user.toPublic(),
    token
  });
};

// POST /api/auth/logout
exports.logout = async (req, res) => {
  audit.recordFromReq(req, {
    category: 'auth',
    action: 'auth.logout',
    message: 'User logged out'
  });
  clearAuthCookie(res);
  res.json({ ok: true });
};
