/**
 * Login OTP service — one interface for every SMS provider:
 *   sendOtp(phone)        → sends a 6-digit code (valid 5 minutes)
 *   verifyOtp(phone, code) → true, or throws an AppError with a clear message
 *
 * The provider is chosen with SMS_PROVIDER in server/.env:
 *   console (default) | messagecentral | msg91 | fast2sms
 * To add a provider: create providers/<name>.js with send(phone) and (if it checks codes itself) verify(),
 * register it below and add its keys to config/env.js + .env.example.
 *
 * Providers either
 *   - return { code } from send()  → we store a bcrypt hash and check locally (console, fast2sms), or
 *   - return { ref } from send()   → the provider checks the code via verify(phone, code, ref) (messagecentral, msg91).
 */
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const { Otp } = require('../../models');

const isDbConnected = () => mongoose.connection.readyState === 1;
const memOtps = new Map();

const providers = {
  console: require('./providers/console'),
  messagecentral: require('./providers/messagecentral'),
  msg91: require('./providers/msg91'),
  fast2sms: require('./providers/fast2sms')
};

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const SEND_FAILED = "We couldn't send the code. Please try again in a minute.";
const VERIFY_FAILED = "We couldn't check the code right now. Please try again in a minute.";

const current = () => providers[env.SMS_PROVIDER] || providers.console;

/** Log provider problems without secrets (no URLs, tokens, keys or codes). */
function logProviderError(provider, op, err) {
  const parts = [`[sms] ${provider} ${op} failed: ${err.message}`];
  if (err.status) parts.push(`http=${err.status}`);
  if (err.providerCode !== undefined && err.providerCode !== null) parts.push(`code=${err.providerCode}`);
  if (err.providerMessage) parts.push(`message="${String(err.providerMessage).slice(0, 200)}"`);
  console.error(parts.join(' '));
}

async function sendOtp(phone) {
  const provider = current();
  let result;
  let activeProviderName = provider.name;
  try {
    result = await provider.send(phone);
  } catch (err) {
    logProviderError(provider.name, 'send', err);
    if (env.isDev && provider.name !== 'console') {
      console.warn(`[sms] ${provider.name} failed (${err.message}). Falling back to console OTP provider for development.`);
      activeProviderName = 'console';
      result = await providers.console.send(phone);
    } else {
      if (err.userStatus) throw new AppError(err.userStatus, err.userMessage, err.userCode);
      throw new AppError(502, SEND_FAILED, 'SMS_SEND_FAILED');
    }
  }

  const recordData = {
    phone,
    provider: activeProviderName,
    codeHash: result.code ? await bcrypt.hash(result.code, 10) : undefined,
    providerRef: result.ref,
    expiresAt: new Date(Date.now() + OTP_TTL_MS),
    attempts: 0,
    createdAt: new Date()
  };

  if (isDbConnected()) {
    try {
      await Otp.deleteMany({ phone });
      await Otp.create(recordData);
    } catch (e) {
      console.warn('[sms] DB offline, using memory OTP store:', e.message);
      memOtps.set(phone, recordData);
    }
  } else {
    memOtps.set(phone, recordData);
  }

  return { channel: provider.channel, expiresInSeconds: OTP_TTL_MS / 1000 };
}

async function verifyOtp(phone, code) {
  let record = null;
  let isMem = false;

  if (isDbConnected()) {
    try {
      record = await Otp.findOne({ phone }).sort({ createdAt: -1 });
    } catch (e) {
      record = memOtps.get(phone);
      isMem = true;
    }
  } else {
    record = memOtps.get(phone);
    isMem = true;
  }

  const deleteRecord = async () => {
    memOtps.delete(phone);
    if (!isMem && isDbConnected()) {
      try { await Otp.deleteMany({ phone }); } catch (e) {}
    }
  };

  if (!record || new Date(record.expiresAt).getTime() < Date.now()) {
    if (record) await deleteRecord();
    throw new AppError(400, 'This code has expired or was not requested. Please request a new one.', 'OTP_EXPIRED');
  }
  if (record.attempts >= MAX_ATTEMPTS) {
    await deleteRecord();
    throw new AppError(429, 'Too many wrong attempts. Please request a new code.', 'OTP_LOCKED');
  }

  let outcome;
  if (record.codeHash) {
    outcome = (await bcrypt.compare(code, record.codeHash)) ? { ok: true } : { ok: false, reason: 'invalid' };
  } else {
    const provider = providers[record.provider];
    if (!provider || !provider.verify) throw new AppError(500, VERIFY_FAILED, 'SMS_VERIFY_FAILED');
    try {
      outcome = await provider.verify(phone, code, record.providerRef);
    } catch (err) {
      logProviderError(provider.name, 'verify', err);
      throw new AppError(502, VERIFY_FAILED, 'SMS_VERIFY_FAILED');
    }
  }

  if (outcome.ok) {
    await deleteRecord();
    return true;
  }

  switch (outcome.reason) {
    case 'invalid': {
      record.attempts = (record.attempts || 0) + 1;
      if (!isMem && isDbConnected()) {
        try { await Otp.findByIdAndUpdate(record._id, { $inc: { attempts: 1 } }); } catch (e) {}
      }
      const left = MAX_ATTEMPTS - record.attempts;
      if (left <= 0) {
        await deleteRecord();
        throw new AppError(429, 'Too many wrong attempts. Please request a new code.', 'OTP_LOCKED');
      }
      throw new AppError(400, `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.`, 'OTP_INVALID');
    }
    case 'expired':
      await deleteRecord();
      throw new AppError(400, 'This code has expired. Please request a new one.', 'OTP_EXPIRED');
    case 'used':
      await deleteRecord();
      throw new AppError(400, 'This code has already been used. Please request a new one.', 'OTP_USED');
    case 'invalid_id':
      await deleteRecord();
      throw new AppError(400, 'This code is no longer valid. Please request a new one.', 'OTP_EXPIRED');
    case 'limit':
      await deleteRecord();
      throw new AppError(429, 'Maximum attempts reached for this code. Please request a new one later.', 'OTP_LOCKED');
    default:
      throw new AppError(502, VERIFY_FAILED, 'SMS_VERIFY_FAILED');
  }
}

/** When the last code was sent to this phone (for the 60-second resend cooldown). */
async function lastSentAt(phone) {
  if (isDbConnected()) {
    try {
      const r = await Otp.findOne({ phone }).sort({ createdAt: -1 }).select('createdAt').lean();
      if (r) return r.createdAt;
    } catch (e) {}
  }
  const mem = memOtps.get(phone);
  return mem ? mem.createdAt : null;
}

module.exports = { sendOtp, verifyOtp, lastSentAt, providers, current, OTP_TTL_MS, MAX_ATTEMPTS };
