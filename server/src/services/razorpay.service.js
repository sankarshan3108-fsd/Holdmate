/**
 * Razorpay REST API v1 client + HMAC signature verification.
 * Uses Node 18+ built-in fetch and crypto (no external SDK required).
 */
const crypto = require('crypto');
const env = require('../config/env');
const AppError = require('../utils/AppError');

const BASE_URL = 'https://api.razorpay.com/v1';

function isConfigured() {
  return !!(
    env.RAZORPAY_KEY_ID &&
    env.RAZORPAY_KEY_SECRET &&
    env.RAZORPAY_KEY_ID !== 'rzp_test_holdmate' &&
    env.RAZORPAY_KEY_SECRET !== 'holdmate_test_secret'
  );
}

function assertConfigured() {
  if (!isConfigured()) {
    throw new AppError(503, 'Online payments are not configured yet. You can pay at pickup.', 'PAYMENTS_NOT_CONFIGURED');
  }
}

function authHeader() {
  return 'Basic ' + Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
}

async function apiRequest(path, { method = 'GET', body, timeoutMs = 10000 } = {}) {
  assertConfigured();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: authHeader(),
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
  } catch (err) {
    const msg = err.name === 'AbortError' ? 'Payment gateway timed out. Please try again.' : 'Could not reach Razorpay. Please try again.';
    throw new AppError(502, msg, 'PAYMENT_GATEWAY_UNREACHABLE');
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try { data = await res.json(); } catch (e) { /* non-JSON body */ }
  if (!res.ok) {
    const desc = data && data.error && (data.error.description || data.error.reason);
    console.error(`[razorpay] ${method} ${path} failed: http=${res.status}${desc ? ` message="${String(desc).slice(0, 200)}"` : ''}`);
    throw new AppError(502, 'Payment gateway error. Please try again.', 'PAYMENT_GATEWAY_ERROR');
  }
  return data;
}

/** Create a Razorpay order (amount in paise, e.g. ₹199 = 19900). */
function createOrder({ amountPaise, receipt, notes = {} }) {
  return apiRequest('/orders', {
    method: 'POST',
    body: {
      amount: Math.round(amountPaise),
      currency: 'INR',
      receipt: String(receipt).slice(0, 40),
      notes
    }
  });
}

/** Fetch a payment from Razorpay to verify status, amount, order_id and method. */
function fetchPayment(paymentId) {
  return apiRequest(`/payments/${encodeURIComponent(paymentId)}`);
}

/** Capture an authorized payment if auto-capture did not run. */
function capturePayment(paymentId, amountPaise) {
  return apiRequest(`/payments/${encodeURIComponent(paymentId)}/capture`, {
    method: 'POST',
    body: { amount: Math.round(amountPaise), currency: 'INR' }
  });
}

/** Initiate a full or partial refund for a captured payment. */
function refundPayment(paymentId, { amountPaise, notes = {} } = {}) {
  const body = { speed: 'normal', notes };
  if (amountPaise) body.amount = Math.round(amountPaise);
  return apiRequest(`/payments/${encodeURIComponent(paymentId)}/refund`, {
    method: 'POST',
    body
  });
}

function timingSafeHexEqual(expectedHex, providedHex) {
  if (typeof expectedHex !== 'string' || typeof providedHex !== 'string') return false;
  if (!/^[a-f\d]+$/i.test(providedHex) || expectedHex.length !== providedHex.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(providedHex, 'hex'));
}

/** Verify Razorpay Checkout signature: HMAC-SHA256(order_id|payment_id, key_secret). */
function verifyCheckoutSignature({ orderId, paymentId, signature }) {
  if (!env.RAZORPAY_KEY_SECRET || !orderId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  return timingSafeHexEqual(expected, String(signature).trim());
}

/** Verify Razorpay Webhook X-Razorpay-Signature against the raw request body. */
function verifyWebhookSignature(rawBody, signature) {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !rawBody || !signature) return false;
  const expected = crypto
    .createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');
  return timingSafeHexEqual(expected, String(signature).trim());
}

module.exports = {
  isConfigured,
  assertConfigured,
  createOrder,
  fetchPayment,
  capturePayment,
  refundPayment,
  verifyCheckoutSignature,
  verifyWebhookSignature
};
