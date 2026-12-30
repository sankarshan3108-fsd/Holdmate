const test = require('node:test');
const assert = require('node:assert/strict');
const { simulateDb } = require('./helpers/db');
const bcrypt = require('bcryptjs');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';

const mongoose = require('mongoose');
const { BOOKING_ID_RE, newBookingId } = require('../src/utils/ids');
const { Vehicle, Locker, Booking } = require('../src/models');
const svc = require('../src/services/booking.service');
const adminCtrl = require('../src/controllers/admin.controller');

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
    select() { return this; },
    populate() { return this; },
    sort() { return this; },
    lean() { return Promise.resolve(doc); },
    then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); }
  };
}

test('newBookingId generates widened 6-char alphanumeric IDs and accepts legacy 4-digit IDs', () => {
  const seen = new Set();
  for (let i = 0; i < 50; i++) {
    const id = newBookingId();
    assert.match(id, /^HM-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
    assert.match(id, BOOKING_ID_RE);
    seen.add(id);
  }
  assert.equal(seen.size, 50);
  assert.match('HM-4821', BOOKING_ID_RE);
  assert.doesNotMatch('HM-12', BOOKING_ID_RE);
});

test('claimLocker uses time-window overlap so future bookings do not block physical lockers today', async (t) => {
  withDbReady(t);
  const veh = { _id: 'v1', code: 'HM-B4', type: 'bike', captain: 'cap1', status: 'idle' };
  const l1 = { _id: 'l1', label: 'A1', status: 'holding' }; // physically holding a booking right now
  const l2 = { _id: 'l2', label: 'A2', status: 'free' };

  t.mock.method(Vehicle, 'find', async () => [veh]);
  t.mock.method(Locker, 'find', () => makeQuery([l1, l2]));

  // Scenario 1: Future booking in 5 days when A1 has an overlapping future booking, A2 is free
  let findBookingsCall = 0;
  t.mock.method(Booking, 'find', () => {
    findBookingsCall++;
    // First call: A1 is already reserved in that future window -> picks A2
    // Second call: both A1 and A2 are reserved in that future window -> returns null
    const list = findBookingsCall === 1 ? [{ locker: 'l1' }] : [{ locker: 'l1' }, { locker: 'l2' }];
    return makeQuery(list);
  });

  let atomicLockUpdates = 0;
  t.mock.method(Locker, 'findOneAndUpdate', async () => {
    atomicLockUpdates++;
    return l2;
  });

  const fiveDaysLater = new Date(Date.now() + 5 * 24 * 3600 * 1000);
  const futureClaim = await svc.claimLocker({
    minType: 'bike',
    bookingObjectId: 'b_future_1',
    pickupTime: fiveDaysLater,
    holdHours: 4
  });
  assert.equal(futureClaim.deferred, true);
  assert.equal(futureClaim.locker.label, 'A2');
  assert.equal(atomicLockUpdates, 0); // physical locker was NOT locked today!

  const fullFutureClaim = await svc.claimLocker({
    minType: 'bike',
    bookingObjectId: 'b_future_2',
    pickupTime: fiveDaysLater,
    holdHours: 4
  });
  assert.equal(fullFutureClaim, null);

  // Scenario 2: Immediate pickup (30 min from now) claims physical locker atomically
  t.mock.method(Locker, 'find', () => makeQuery([l2]));
  t.mock.method(Booking, 'find', () => makeQuery([]));
  const immClaim = await svc.claimLocker({
    minType: 'bike',
    bookingObjectId: 'b_now',
    pickupTime: new Date(Date.now() + 30 * 60 * 1000),
    holdHours: 4
  });
  assert.equal(immClaim.deferred, false);
  assert.equal(atomicLockUpdates, 1);
});

test('releaseLocker scopes clearing to the owning bookingId when provided', async (t) => {
  simulateDb(t);
  const updates = [];
  t.mock.method(Locker, 'updateOne', async (filter, update) => {
    updates.push({ filter, update });
    return { acknowledged: true };
  });

  await svc.releaseLocker('l1', 'booking_123');
  assert.equal(updates.length, 1);
  // Disabled lockers stay disabled; only the owning booking (or an unowned locker) is cleared
  assert.deepEqual(updates[0].filter, { _id: 'l1', status: { $ne: 'disabled' }, $or: [{ booking: 'booking_123' }, { booking: null }] });
});

test('admin.unlockHandover resets attempts and optionally regenerates handover OTP', async (t) => {
  simulateDb(t);
  const oldHash = await bcrypt.hash('1111', 10);
  const booking = {
    bookingId: 'HM-9K4P2X',
    serviceType: 'standard',
    pickup: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    pickupTime: new Date(),
    holdHours: 4,
    bags: 2,
    weightKg: 15,
    distanceKm: 3.1,
    price: { total: 150 },
    vehicle: { _id: 'v1', code: 'HM-01', type: 'van' },
    locker: { _id: 'l1', label: 'A1' },
    sealNumber: '#HM-12345',
    status: 'arrived',
    statusHistory: [{ status: 'arrived', at: new Date() }],
    payment: { status: 'paid' },
    user: { _id: 'u1', name: 'Demo', phone: '9000000009' },
    handoverAttempts: 5,
    otpHash: oldHash,
    createdAt: new Date(),
    async save() { return this; }
  };

  t.mock.method(Booking, 'findOne', () => makeQuery(booking));

  const res = mockRes();
  await adminCtrl.unlockHandover({ params: { id: 'HM-9K4P2X' }, body: { regenerateOtp: true } }, res);
  assert.equal(res.body.ok, true);
  assert.match(res.body.handoverOtp, /^\d{4}$/);
  assert.equal(booking.handoverAttempts, 0);
  assert.equal(res.body.booking.handoverLocked, false);
  assert.equal(await bcrypt.compare(res.body.handoverOtp, booking.otpHash), true);
});
