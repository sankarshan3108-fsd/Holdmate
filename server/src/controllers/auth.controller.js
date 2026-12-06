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
const { recordLog } = require('../services/log.service');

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
    throw new AppError(409, 'An account with this email already exists. Please log in.', 'EMAIL_EXISTS');
  }

  // Create new user (MongoDB if connected, otherwise in-memory fallback)
  const user = await createUser({
    name: name ? name.trim() : DEFAULT_NAME,
    email: normalizedEmail,
    password,
    phone: phone ? phone.trim() : undefined,
    gender: gender ? gender.trim() : undefined,
    role: 'customer'
  }, User);

  const token = signToken(user);
  setAuthCookie(res, user);
  await recordLog({
    category: 'auth',
    action: 'user_signup',
    phone: user.phone,
    actor: user,
    summary: `New account signed up: ${user.name} (${user.email || user.phone})`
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
    throw new AppError(401, 'No account found with this email or phone. Please sign up first.', 'INVALID_CREDENTIALS');
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw new AppError(401, 'Invalid password. Please try again.', 'INVALID_CREDENTIALS');
  }

  const token = signToken(user);
  setAuthCookie(res, user);
  await recordLog({
    category: 'auth',
    action: 'user_login',
    phone: user.phone,
    actor: user,
    summary: `User logged in: ${user.name} (${user.role})`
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
  const token = signToken(user);
  setAuthCookie(res, user);
  await recordLog({
    category: 'auth',
    action: 'otp_login',
    phone: user.phone,
    actor: user,
    summary: `OTP verified for +91 ${phone} (${user.role})`
  });
  res.json({ ok: true, isNew, user: user.toPublic(), token });
};

// GET /api/auth/me  → { user } or { user: null } when logged out
exports.me = async (req, res) => {
  res.json({ user: req.user ? req.user.toPublic() : null });
};

// POST /api/auth/quick-role { role: 'admin' | 'captain', phone? }  (development only)
exports.quickRole = async (req, res) => {
  if (env.isProd) {
    throw new AppError(403, 'Quick role switching is disabled in production.', 'FORBIDDEN');
  }
  const { role, phone } = req.body;
  const targetRole = ['admin', 'captain', 'customer'].includes(role) ? role : 'admin';
  let targetPhone = phone;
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

  const token = signToken(user);
  setAuthCookie(res, user);
  await recordLog({
    category: 'auth',
    action: 'quick_role',
    phone: user.phone,
    actor: user,
    summary: `Demo quick-role sign-in: ${user.name} (${user.role})`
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
  clearAuthCookie(res);
  res.json({ ok: true });
};
