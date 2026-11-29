const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';
process.env.RAZORPAY_KEY_ID = 'rzp_test_1234567890';
process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_abcdef123456';
process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp_wh_secret_xyz789';

const mongoose = require('mongoose');
const env = require('../src/config/env');
const razorpay = require('../src/services/razorpay.service');
const { Booking } = require('../src/models');
const paymentsCtrl = require('../src/controllers/payment.controller');
const bookingsCtrl = require('../src/controllers/bookings.controller');
const realtime = require('../src/services/realtime');

function withDbReady(t) {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; }
  };
}

function makeQuery(doc) {
  return {
    populate() { return this; },
    then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); }
  };
}

test('verifyCheckoutSignature validates HMAC-SHA256(orderId|paymentId) safely', () => {
  const orderId = 'order_Test123';
  const paymentId = 'pay_Test456';
  const validSig = crypto
    .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  assert.equal(razorpay.verifyCheckoutSignature({ orderId, paymentId, signature: validSig }), true);
  assert.equal(razorpay.verifyCheckoutSignature({ orderId, paymentId, signature: validSig.replace(/^./, validSig[0] === 'a' ? 'b' : 'a') }), false);
  assert.equal(razorpay.verifyCheckoutSignature({ orderId, paymentId, signature: 'short' }), false);
  assert.equal(razorpay.verifyCheckoutSignature({ orderId, paymentId, signature: 'not-hex-zzzz' }), false);
});

test('verifyWebhookSignature validates raw body HMAC-SHA256', () => {
  const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: {} }));
  const sig = crypto.createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');

  assert.equal(razorpay.verifyWebhookSignature(raw, sig), true);
  assert.equal(razorpay.verifyWebhookSignature(Buffer.from('{"tampered":true}'), sig), false);
  assert.equal(razorpay.verifyWebhookSignature(raw, 'bad'), false);
});

test('payments.config exposes keyId when configured and never exposes secrets', () => {
  const res = mockRes();
  paymentsCtrl.config({}, res);
  assert.equal(res.body.enabled, true);
  assert.equal(res.body.keyId, env.RAZORPAY_KEY_ID);
  assert.equal(res.body.currency, 'INR');
  assert.equal('keySecret' in res.body, false);
});

test('payments.createOrder and payments.verifyPayment end-to-end flow (mocked gateway & DB)', async (t) => {
  withDbReady(t);
  const saved = [];
  const emitted = [];
  t.mock.method(realtime, 'emitToBooking', (id, evt, payload) => emitted.push({ id, evt, payload }));

  const booking = {
    bookingId: 'HM-5100',
    user: 'user1',
    serviceType: 'standard',
    pickup: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    pickupTime: new Date(Date.now() + 4 * 3600 * 1000),
    holdHours: 4,
    bags: 2,
    weightKg: 12,
    distanceKm: 3.1,
    price: { total: 199 },
    vehicle: { _id: 'v1', code: 'HM-01', type: 'van' },
    locker: { _id: 'l1', label: 'A1' },
    sealNumber: 'HM-12345',
    status: 'booked',
    statusHistory: [{ status: 'booked', at: new Date() }],
    payment: { status: 'pending', provider: null, method: null, ref: null, orderId: null },
    createdAt: new Date(),
    async save() { saved.push(JSON.parse(JSON.stringify(this.payment))); return this; }
  };

  t.mock.method(Booking, 'findOne', () => makeQuery(booking));

  const fetchMock = t.mock.method(global, 'fetch', async (url) => {
    if (url.endsWith('/orders')) {
      return {
        ok: true,
        status: 200,
        async json() { return { id: 'order_RzpOrder1', amount: 19900, currency: 'INR', status: 'created' }; }
      };
    }
    if (url.includes('/payments/pay_RzpPay1')) {
      return {
        ok: true,
        status: 200,
        async json() { return { id: 'pay_RzpPay1', order_id: 'order_RzpOrder1', amount: 19900, currency: 'INR', status: 'captured', method: 'upi' }; }
      };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });

  // 1. Create order
  const orderRes = mockRes();
  await paymentsCtrl.createOrder({ body: { bookingId: 'HM-5100' }, user: { _id: 'user1', name: 'Asha', phone: '9876543210' } }, orderRes);
  assert.equal(orderRes.body.order.id, 'order_RzpOrder1');
  assert.equal(orderRes.body.order.amount, 19900);
  assert.equal(booking.payment.orderId, 'order_RzpOrder1');

  // 2. Reject tampered signature
  const badSig = '0'.repeat(64);
  await assert.rejects(
    () => paymentsCtrl.verifyPayment({
      body: {
        bookingId: 'HM-5100',
        razorpay_order_id: 'order_RzpOrder1',
        razorpay_payment_id: 'pay_RzpPay1',
        razorpay_signature: badSig
      },
      user: { _id: 'user1' }
    }, mockRes()),
    { code: 'INVALID_SIGNATURE' }
  );

  // 3. Verify valid signature
  const goodSig = crypto
    .createHmac('sha256', env.RAZORPAY_KEY_SECRET)
    .update('order_RzpOrder1|pay_RzpPay1')
    .digest('hex');
  const verifyRes = mockRes();
  await paymentsCtrl.verifyPayment({
    body: {
      bookingId: 'HM-5100',
      razorpay_order_id: 'order_RzpOrder1',
      razorpay_payment_id: 'pay_RzpPay1',
      razorpay_signature: goodSig
    },
    user: { _id: 'user1' }
  }, verifyRes);

  assert.equal(verifyRes.body.ok, true);
  assert.equal(booking.payment.status, 'paid');
  assert.equal(booking.payment.method, 'upi');
  assert.equal(booking.payment.ref, 'pay_RzpPay1');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].evt, 'booking:payment');
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(saved.length, 2);
});

test('bookings.cancelMine triggers Razorpay refund for paid Razorpay bookings', async (t) => {
  const booking = {
    bookingId: 'HM-5101',
    user: 'user1',
    serviceType: 'standard',
    pickup: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    pickupTime: new Date(Date.now() + 4 * 3600 * 1000),
    holdHours: 4,
    bags: 1,
    weightKg: 5,
    distanceKm: 3.1,
    price: { total: 101 },
    vehicle: { _id: 'v1', code: 'HM-01', type: 'van' },
    locker: { _id: 'l1', label: 'A1' },
    sealNumber: 'HM-54321',
    status: 'booked',
    statusHistory: [{ status: 'booked', at: new Date() }],
    payment: { status: 'paid', provider: 'razorpay', method: 'upi', ref: 'pay_Paid1', orderId: 'order_Paid1', amountPaise: 10100 },
    createdAt: new Date(),
    async save() { return this; }
  };

  t.mock.method(Booking, 'findOne', () => makeQuery(booking));
  const { Locker } = require('../src/models');
  t.mock.method(Locker, 'updateOne', async () => ({ acknowledged: true }));
  t.mock.method(realtime, 'emitToBooking', () => {});
  t.mock.method(global, 'fetch', async (url) => {
    assert.match(url, /\/payments\/pay_Paid1\/refund$/);
    return { ok: true, status: 200, async json() { return { id: 'rfnd_Test1', status: 'processed' }; } };
  });

  const res = mockRes();
  await bookingsCtrl.cancelMine({ params: { id: 'HM-5101' }, user: { _id: 'user1' } }, res);
  assert.equal(booking.status, 'cancelled');
  assert.equal(booking.payment.status, 'refunded');
  assert.equal(booking.payment.refundId, 'rfnd_Test1');
  assert.match(res.body.message, /Razorpay/);
});
