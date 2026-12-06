/**
 * Admin access by mobile number (same behaviour as the main branch):
 * staff numbers sign in with OTP and keep their role; signup cannot create a duplicate account for them.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-admin-otp-login';
const { User } = require('../src/models');
const smsSvc = require('../src/services/sms');
const authCtrl = require('../src/controllers/auth.controller');

function mockRes() {
  return {
    statusCode: 200, body: null, cookies: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    cookie(n, v, o) { this.cookies[n] = { val: v, opts: o }; return this; },
    clearCookie() { return this; }
  };
}
const doc = (data) => ({ ...data, toPublic() { return { id: this._id, name: this.name, phone: this.phone, role: this.role }; } });

test('verifyOtp with an admin number signs in as admin', async (t) => {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });
  t.mock.method(smsSvc, 'verifyOtp', async () => true);
  t.mock.method(User, 'findOne', async () => doc({ _id: '507f1f77bcf86cd799439051', name: 'Sankar S', phone: '9123571850', role: 'admin' }));
  const res = mockRes();
  await authCtrl.verifyOtp({ body: { phone: '9123571850', otp: '123456' } }, res);
  assert.equal(res.body.user.role, 'admin');
  assert.equal(res.body.isNew, false);
  assert.ok(res.cookies.hm_token && res.cookies.hm_token.val);
});

test('verifyOtp prefers the staff account when an old duplicate customer account exists', async (t) => {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });
  t.mock.method(smsSvc, 'verifyOtp', async () => true);
  t.mock.method(User, 'findOne', async (q) => (q && q.role
    ? doc({ _id: '507f1f77bcf86cd799439052', name: 'Sankar S', phone: '9123571850', role: 'admin' })
    : doc({ _id: '507f1f77bcf86cd799439053', name: 'Duplicate', phone: '9123571850', role: 'customer' })));
  const res = mockRes();
  await authCtrl.verifyOtp({ body: { phone: '9123571850', otp: '123456' } }, res);
  assert.equal(res.body.user.role, 'admin');
});

test('signup refuses a mobile number that already has an account', async (t) => {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });
  t.mock.method(User, 'findOne', async (q) => (q && q.phone
    ? doc({ _id: '507f1f77bcf86cd799439054', phone: '9123571850', role: 'admin' })
    : null));
  let created = false;
  t.mock.method(User, 'create', async () => { created = true; return null; });
  await assert.rejects(
    () => authCtrl.signup({ body: { name: 'Someone', email: 'x@example.com', password: 'secret123', phone: '9123571850' }, headers: {} }, mockRes()),
    { code: 'PHONE_EXISTS' }
  );
  assert.equal(created, false);
});
