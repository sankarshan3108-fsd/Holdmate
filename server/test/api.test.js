const test = require('node:test');
const assert = require('node:assert/strict');
const { simulateDb } = require('./helpers/db');
const bcrypt = require('bcryptjs');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';

const mongoose = require('mongoose');
const { calculateQuote, suggestVehicle } = require('../src/services/pricing.service');
const smsSvc = require('../src/services/sms');
const authCtrl = require('../src/controllers/auth.controller');
const bookingsCtrl = require('../src/controllers/bookings.controller');
const adminCtrl = require('../src/controllers/admin.controller');
const { requireAuth, requireRole, signToken } = require('../src/middleware/auth');
const svc = require('../src/services/booking.service');
const { User, Otp, Booking, Vehicle } = require('../src/models');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    cookies: {},
    cleared: [],
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
    cookie(name, val, opts) { this.cookies[name] = { val, opts }; return this; },
    clearCookie(name) { this.cleared.push(name); return this; }
  };
}

function makeQuery(doc) {
  return {
    select() { return this; },
    populate() { return this; },
    sort() { return this; },
    lean() { return Promise.resolve(doc); },
    then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); }
  };
}

test('pricing.service calculates rates across all 5 service types and selects vehicles accurately', () => {
  assert.equal(suggestVehicle({ serviceType: 'standard', bags: 2, weightKg: 15 }), 'bike');
  assert.equal(suggestVehicle({ serviceType: 'standard', bags: 6, weightKg: 60 }), 'auto');
  assert.equal(suggestVehicle({ serviceType: 'standard', bags: 12, weightKg: 180 }), 'van');
  assert.equal(suggestVehicle({ serviceType: 'events', bags: 5, weightKg: 40 }), 'truck');

  const std = calculateQuote({ serviceType: 'standard', distanceKm: 10, hours: 4, bags: 2, weightKg: 10 });
  // base 49 + 10*9=90 + 4*6=24 + (10-5)*3=15 = 178
  assert.equal(std.price.total, 178);

  const sched = calculateQuote({ serviceType: 'scheduled', distanceKm: 10, hours: 4, bags: 2, weightKg: 10 });
  assert.equal(sched.price.total, Math.round(178 * 0.85));

  const exp = calculateQuote({ serviceType: 'express', distanceKm: 10, hours: 4, bags: 2, weightKg: 10 });
  assert.equal(exp.price.total, Math.round(178 * 1.5));

  const store = calculateQuote({ serviceType: 'store', distanceKm: 10, hours: 26, bags: 1, weightKg: 5 });
  // base 49 + 0 distance + (24*6 + 2*3)=150 + 0 weight = 199
  assert.equal(store.price.distance, 0);
  assert.equal(store.price.total, 199);

  const events = calculateQuote({ serviceType: 'events', hours: 6, bags: 40, weightKg: 300 });
  assert.equal(events.price.total, 1499 + 40 * 20);
  assert.equal(events.vehicle.type, 'truck');
});

test('auth.requestOtp enforces 60s cooldown and auth.verifyOtp issues JWT cookie', async (t) => {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });
  t.mock.method(smsSvc, 'lastSentAt', async () => new Date());
  await assert.rejects(
    () => authCtrl.requestOtp({ body: { phone: '9876543210' } }, mockRes()),
    { code: 'OTP_TOO_SOON' }
  );

  t.mock.method(smsSvc, 'verifyOtp', async () => true);
  t.mock.method(User, 'findOne', async () => null);
  t.mock.method(User, 'create', async (data) => ({
    _id: '507f1f77bcf86cd799439031',
    ...data,
    toPublic() { return { id: this._id, name: this.name, phone: this.phone, role: this.role }; }
  }));

  const res = mockRes();
  await authCtrl.verifyOtp({ body: { phone: '9876543210', otp: '123456', name: 'Asha' } }, res);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.isNew, true);
  assert.equal(res.body.user.role, 'customer');
  assert.ok(res.cookies.hm_token && res.cookies.hm_token.val);
});

test('sms.verifyOtp enforces expiry and 5-attempt lockout', async (t) => {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });
  t.mock.method(Otp, 'findOne', () => makeQuery({
    _id: 'otp1',
    phone: '9876543210',
    expiresAt: new Date(Date.now() - 1000),
    attempts: 0
  }));
  t.mock.method(Otp, 'deleteMany', async () => ({ deletedCount: 1 }));
  await assert.rejects(() => smsSvc.verifyOtp('9876543210', '123456'), { code: 'OTP_EXPIRED' });

  const hash = await bcrypt.hash('654321', 10);
  let deleted = false;
  t.mock.method(Otp, 'findOne', () => makeQuery({
    _id: 'otp2',
    phone: '9876543210',
    codeHash: hash,
    expiresAt: new Date(Date.now() + 60000),
    attempts: 4
  }));
  t.mock.method(Otp, 'findByIdAndUpdate', async () => ({ attempts: 5 }));
  t.mock.method(Otp, 'deleteMany', async () => { deleted = true; return { deletedCount: 1 }; });

  await assert.rejects(() => smsSvc.verifyOtp('9876543210', '000000'), { code: 'OTP_LOCKED' });
  assert.equal(deleted, true);
});

test('auth middleware authenticates valid Bearer tokens and enforces roles', async (t) => {
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });
  const userDoc = { _id: '507f1f77bcf86cd799439032', role: 'captain', name: 'Cap', phone: '9000000002' };
  const token = signToken(userDoc);
  t.mock.method(User, 'findById', async () => userDoc);

  const req = { headers: { authorization: `Bearer ${token}` } };
  let err = null;
  await requireAuth(req, mockRes(), (e) => { err = e; });
  assert.equal(err, undefined);
  assert.equal(req.user.role, 'captain');

  let roleErr = null;
  requireRole('admin')(req, mockRes(), (e) => { roleErr = e; });
  assert.equal(roleErr.code, 'FORBIDDEN');
});

test('bookings.create rejects outside-zone, same-place, and full-fleet requests; cancelMine enforces window', async (t) => {
  const future = new Date(Date.now() + 3 * 3600 * 1000);
  // Outside 15 km zone (e.g. Chennai)
  await assert.rejects(
    () => bookingsCtrl.create({
      user: { _id: 'u1' },
      body: {
        serviceType: 'standard',
        pickup: { name: 'Far Away', lat: 13.0827, lng: 80.2707 },
        drop: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
        pickupTime: future,
        holdHours: 4,
        bags: 1,
        weightKg: 5
      }
    }, mockRes()),
    { code: 'OUTSIDE_ZONE' }
  );

  // Same place for standard delivery
  await assert.rejects(
    () => bookingsCtrl.create({
      user: { _id: 'u1' },
      body: {
        serviceType: 'standard',
        pickup: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
        drop: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
        pickupTime: future,
        holdHours: 4,
        bags: 1,
        weightKg: 5
      }
    }, mockRes()),
    { code: 'SAME_PLACE' }
  );

  // Full fleet (NO_LOCKER)
  t.mock.method(svc, 'claimLocker', async () => null);
  await assert.rejects(
    () => bookingsCtrl.create({
      user: { _id: 'u1' },
      body: {
        serviceType: 'standard',
        pickup: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
        drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
        pickupTime: future,
        holdHours: 4,
        bags: 2,
        weightKg: 10
      }
    }, mockRes()),
    { code: 'NO_LOCKER' }
  );

  // Cancellation inside 60 min window
  t.mock.method(Booking, 'findOne', () => makeQuery({
    bookingId: 'HM-123456',
    user: 'u1', // the customer's own booking
    status: 'booked',
    pickupTime: new Date(Date.now() + 20 * 60 * 1000)
  }));
  await assert.rejects(
    () => bookingsCtrl.cancelMine({ params: { id: 'HM-123456' }, user: { _id: 'u1' } }, mockRes()),
    { code: 'CANCEL_WINDOW_CLOSED' }
  );
});

test('admin.deleteVehicle blocks when active bookings exist and admin.deleteCaptain unassigns vehicles', async (t) => {
  simulateDb(t);
  t.mock.method(Vehicle, 'findOne', async () => ({ _id: 'v1', code: 'HM-01' }));
  t.mock.method(Booking, 'countDocuments', async () => 2);
  await assert.rejects(
    () => adminCtrl.deleteVehicle({ params: { id: 'HM-01' } }, mockRes()),
    { code: 'VEHICLE_BUSY' }
  );

  let unassigned = false;
  let deleted = false;
  t.mock.method(User, 'findOne', async () => ({
    _id: 'cap1',
    name: 'Cap',
    phone: '9000000002',
    role: 'captain',
    async deleteOne() { deleted = true; }
  }));
  t.mock.method(Vehicle, 'updateMany', async () => { unassigned = true; return { modifiedCount: 1 }; });

  const res = mockRes();
  await adminCtrl.deleteCaptain({ params: { id: '507f1f77bcf86cd799439032' } }, res);
  assert.equal(res.body.ok, true);
  assert.equal(unassigned, true);
  assert.equal(deleted, true);
});

test('auth.quickRole recovers demo role in dev and is blocked in production', async (t) => {
  const env = require('../src/config/env');
  const prevProd = env.isProd;
  const prevFlag = process.env.ENABLE_QUICK_ROLE;
  t.after(() => { env.isProd = prevProd; if (prevFlag === undefined) delete process.env.ENABLE_QUICK_ROLE; else process.env.ENABLE_QUICK_ROLE = prevFlag; });

  // Off by default, even in development
  env.isProd = false;
  delete process.env.ENABLE_QUICK_ROLE;
  await assert.rejects(() => authCtrl.quickRole({ body: { role: 'admin', phone: '9000000001' } }, mockRes()), { code: 'FORBIDDEN' });
  process.env.ENABLE_QUICK_ROLE = 'true';
  // Never for numbers outside the demo staff list
  await assert.rejects(() => authCtrl.quickRole({ body: { role: 'admin', phone: '9876543299' } }, mockRes()), { code: 'FORBIDDEN' });

  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });

  let saved = false;
  const stuckUser = {
    _id: '507f1f77bcf86cd799439091',
    phone: '9000000001',
    name: 'HoldMate customer',
    role: 'customer',
    async save() { saved = true; },
    toPublic() { return { id: this._id, name: this.name, phone: this.phone, role: this.role }; }
  };
  t.mock.method(User, 'findOne', async () => stuckUser);

  env.isProd = false;
  const res = mockRes();
  await authCtrl.quickRole({ body: { role: 'admin', phone: '9000000001' } }, res);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.user.role, 'admin');
  assert.equal(saved, true);
  assert.ok(res.body.token);

  env.isProd = true;
  await assert.rejects(
    () => authCtrl.quickRole({ body: { role: 'admin', phone: '9000000001' } }, mockRes()),
    { code: 'FORBIDDEN' }
  );
});
