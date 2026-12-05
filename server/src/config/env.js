/**
 * Environment loading. All secrets come from server/.env (never committed).
 */
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const num = (v, fallback) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

const env = {
  PORT: parseInt(process.env.PORT || '5000', 10),
  NODE_ENV: process.env.NODE_ENV || 'development',
  MONGODB_URI: (process.env.MONGODB_URI || '').trim(),
  JWT_SECRET: process.env.JWT_SECRET || '',
  JWT_EXPIRES_IN: '7d',
  COOKIE_NAME: 'hm_token',
  HUB: {
    name: 'Coimbatore Junction',
    lat: num(process.env.HUB_LAT, 10.9965),
    lng: num(process.env.HUB_LNG, 76.9667)
  },
  SERVICE_RADIUS_KM: num(process.env.SERVICE_RADIUS_KM, 15),
  // SMS / OTP provider: console | messagecentral | msg91 | fast2sms (empty = console)
  SMS_PROVIDER: (process.env.SMS_PROVIDER || 'console').trim().toLowerCase(),
  MC_AUTH_TOKEN: (process.env.MC_AUTH_TOKEN || '').trim(), // preferred: ready token from the dashboard
  MC_CUSTOMER_ID: (process.env.MC_CUSTOMER_ID || '').trim(),
  MC_KEY: (process.env.MC_KEY || '').trim(),
  MSG91_AUTH_KEY: (process.env.MSG91_AUTH_KEY || '').trim(),
  MSG91_TEMPLATE_ID: (process.env.MSG91_TEMPLATE_ID || '').trim(),
  FAST2SMS_API_KEY: (process.env.FAST2SMS_API_KEY || '').trim(),
  RAZORPAY_KEY_ID: (process.env.RAZORPAY_KEY_ID || '').trim(),
  RAZORPAY_KEY_SECRET: (process.env.RAZORPAY_KEY_SECRET || '').trim(),
  RAZORPAY_WEBHOOK_SECRET: (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
  CLOUDINARY_CLOUD_NAME: (process.env.CLOUDINARY_CLOUD_NAME || '').trim(),
  CLOUDINARY_API_KEY: (process.env.CLOUDINARY_API_KEY || '').trim(),
  CLOUDINARY_API_SECRET: (process.env.CLOUDINARY_API_SECRET || '').trim(),
  RESEND_API_KEY: (process.env.RESEND_API_KEY || '').trim(),
  EMAIL_FROM: (process.env.EMAIL_FROM || 'HoldMate <bookings@holdmate.in>').trim(),
  ADMIN_ALERT_EMAILS: (process.env.ADMIN_ALERT_EMAIL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  PUBLIC_BASE_URL_SET: Boolean((process.env.PUBLIC_BASE_URL || '').trim()),
  PUBLIC_BASE_URL: ((process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '')) || 'https://holdmate.in',
  REDIS_URL: (process.env.REDIS_URL || '').trim(),
  CORS_ORIGINS: (process.env.CORS_ORIGINS || 'http://localhost:5500,http://127.0.0.1:5500')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
};
env.isProd = env.NODE_ENV === 'production';
env.isDev = !env.isProd;
env.razorpayEnabled = !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_KEY_ID !== 'rzp_test_holdmate' && env.RAZORPAY_KEY_SECRET !== 'holdmate_test_secret');

/** Stop early with a clear message if required settings are missing. */
env.assertRequired = function assertRequired() {
  const problems = [];
  if (!env.MONGODB_URI) problems.push('MONGODB_URI is empty — paste your MongoDB Atlas connection string.');
  else if (!/^mongodb(\+srv)?:\/\//.test(env.MONGODB_URI)) problems.push('MONGODB_URI must start with mongodb:// or mongodb+srv://');
  if (!env.JWT_SECRET) problems.push('JWT_SECRET is empty.');
  else if (env.JWT_SECRET.length < 32) problems.push('JWT_SECRET must be at least 32 characters long.');
  const smsKeys = {
    console: [],
    messagecentral: ['MC_CUSTOMER_ID', 'MC_KEY'],
    msg91: ['MSG91_AUTH_KEY', 'MSG91_TEMPLATE_ID'],
    fast2sms: ['FAST2SMS_API_KEY']
  };
  if (!smsKeys[env.SMS_PROVIDER]) {
    problems.push(`SMS_PROVIDER "${env.SMS_PROVIDER}" is not supported. Use console, messagecentral, msg91 or fast2sms.`);
  } else {
    const usesStaticMcToken = env.SMS_PROVIDER === 'messagecentral' && env.MC_AUTH_TOKEN;
    if (!usesStaticMcToken) {
      const missing = smsKeys[env.SMS_PROVIDER].filter((k) => !env[k]);
      if (missing.length && env.SMS_PROVIDER === 'messagecentral') problems.push('Set MC_AUTH_TOKEN (or both MC_CUSTOMER_ID and MC_KEY) when SMS_PROVIDER=messagecentral.');
      else missing.forEach((k) => problems.push(`${k} is required when SMS_PROVIDER=${env.SMS_PROVIDER}.`));
    }
  }
  if (env.isProd && env.SMS_PROVIDER === 'console') problems.push('SMS_PROVIDER=console is for development only. Set a real SMS provider in production.');
  if (Boolean(env.RAZORPAY_KEY_ID) !== Boolean(env.RAZORPAY_KEY_SECRET)) {
    problems.push('Set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET together (or leave both empty).');
  }
  if (problems.length) {
    console.error('\n[config] server/.env is missing or incomplete:');
    problems.forEach((p) => console.error('  - ' + p));
    console.error('\nCopy server/.env.example to server/.env and fill it in. See server/README.md.\n');
    process.exit(1);
  }
};

module.exports = env;
