const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';

const { Vehicle, Locker, Booking, LocationPing } = require('../src/models');
const adminCtrl = require('../src/controllers/admin.controller');
const captainCtrl = require('../src/controllers/captain.controller');
const vehiclesCtrl = require('../src/controllers/vehicles.controller');
const realtime = require('../src/services/realtime');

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

test('admin.updateVehicle returns locker stats after update', async (t) => {
  const veh = {
    _id: '507f1f77bcf86cd799439011',
    code: 'HM-01',
    type: 'van',
    lockerCount: 20,
    status: 'idle',
    captain: { _id: '507f1f77bcf86cd799439012', name: 'Captain R. Kumar', phone: '9000000002' },
    lastSeenAt: null,
    async save() { return this; },
    async populate() { return this; }
  };
  t.mock.method(Vehicle, 'findOne', () => makeQuery(veh));
  t.mock.method(Locker, 'aggregate', async () => [{ _id: 'free', n: 18 }, { _id: 'holding', n: 2 }]);

  const res = mockRes();
  await adminCtrl.updateVehicle({ params: { id: 'HM-01' }, body: { status: 'active' } }, res);
  assert.equal(res.body.vehicle.status, 'active');
  assert.deepEqual(res.body.vehicle.lockers, { free: 18, holding: 2 });
});

test('captain.updateStatus enforces transition order and captain.handover verifies OTP', async (t) => {
  const otpHash = await bcrypt.hash('4821', 10);
  const booking = {
    bookingId: 'HM-4821',
    user: { _id: 'u1', name: 'Demo Customer', phone: '9000000009' },
    serviceType: 'standard',
    pickup: { name: 'Junction', lat: 10.9965, lng: 76.9667 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    pickupTime: new Date(),
    holdHours: 4,
    bags: 2,
    weightKg: 15,
    distanceKm: 3.1,
    price: { total: 150 },
    vehicle: { _id: 'v1', code: 'HM-01', type: 'van', captain: 'cap1' },
    locker: { _id: 'l1', label: 'B3' },
    sealNumber: 'HM-99999',
    photos: [],
    otpHash,
    handoverAttempts: 0,
    status: 'on_the_way',
    statusHistory: [{ status: 'on_the_way', at: new Date() }],
    payment: { status: 'paid', method: 'upi' },
    createdAt: new Date(),
    async save() { return this; }
  };

  t.mock.method(Booking, 'findOne', () => makeQuery(booking));
  t.mock.method(Locker, 'updateOne', async () => ({ acknowledged: true }));
  t.mock.method(Locker, 'findOneAndUpdate', async () => booking.locker);
  t.mock.method(realtime, 'emitToBooking', () => {});

  // Wrong next status rejected
  await assert.rejects(
    () => captainCtrl.updateStatus({ params: { id: 'HM-4821' }, body: { status: 'picked_up' }, user: { _id: 'cap1', role: 'captain' } }, mockRes()),
    { code: 'BAD_TRANSITION' }
  );

  // Move on_the_way -> arrived
  const statusRes = mockRes();
  await captainCtrl.updateStatus({ params: { id: 'HM-4821' }, body: { status: 'arrived' }, user: { _id: 'cap1', role: 'captain' } }, statusRes);
  assert.equal(booking.status, 'arrived');
  assert.equal(statusRes.body.booking.nextStatus, null);

  // Wrong OTP increments attempts
  await assert.rejects(
    () => captainCtrl.handover({ params: { id: 'HM-4821' }, body: { otp: '1111' }, user: { _id: 'cap1', role: 'captain' } }, mockRes()),
    { code: 'OTP_INVALID' }
  );
  assert.equal(booking.handoverAttempts, 1);

  // Valid OTP delivers booking
  const handoverRes = mockRes();
  await captainCtrl.handover({ params: { id: 'HM-4821' }, body: { otp: '4821' }, user: { _id: 'cap1', role: 'captain' } }, handoverRes);
  assert.equal(handoverRes.body.ok, true);
  assert.equal(booking.status, 'delivered');
});

test('vehicles.updateLocation broadcasts live coordinates to active bookings', async (t) => {
  const veh = {
    _id: 'v1',
    code: 'HM-01',
    captain: 'cap1',
    status: 'idle',
    currentLocation: null,
    speed: 0,
    heading: 0,
    lastSeenAt: null,
    async save() { return this; }
  };
  const emitted = [];
  t.mock.method(Vehicle, 'findOne', () => makeQuery(veh));
  t.mock.method(LocationPing, 'create', async () => ({}));
  t.mock.method(Booking, 'find', () => makeQuery([
    {
      bookingId: 'HM-4821',
      status: 'on_the_way',
      pickup: { lat: 10.9965, lng: 76.9667 },
      drop: { lat: 11.0089, lng: 76.95 }
    }
  ]));
  t.mock.method(realtime, 'emitToBooking', (id, evt, payload) => emitted.push({ id, evt, payload }));

  const res = mockRes();
  await vehiclesCtrl.updateLocation(
    { params: { id: 'HM-01' }, body: { lat: 11.001, lng: 76.96, speed: 25, heading: 180 }, user: { _id: 'cap1', role: 'captain' } },
    res
  );
  assert.equal(res.body.ok, true);
  assert.equal(res.body.notifiedBookings, 1);
  assert.equal(veh.status, 'active');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].evt, 'vehicle:location');
  assert.equal(emitted[0].payload.lat, 11.001);
});

test('notification.service records WhatsApp logs and admin.listLogs returns filtered results', async (t) => {
  const mongoose = require('mongoose');
  const { ActivityLog } = require('../src/models');
  const notif = require('../src/services/notification.service');

  // 1. Memory fallback when DB is disconnected
  const waRes = await notif.notifyBookingConfirmed({
    bookingId: 'HM-TEST99',
    sealNumber: '#HM-88888',
    status: 'booked',
    user: { phone: '9000000009' },
    pickup: { name: 'Coimbatore Junction' },
    drop: { name: 'RS Puram' },
    vehicle: { code: 'HM-01' },
    locker: { label: 'A2' },
    price: { total: 165 }
  }, '1234');
  assert.ok(waRes.whatsappUrl.includes('wa.me/919000000009'));

  const memRes = mockRes();
  await adminCtrl.listLogs({ query: { category: 'whatsapp', bookingId: 'HM-TEST99' } }, memRes);
  assert.equal(memRes.body.source, 'memory');
  assert.ok(memRes.body.logs.some((l) => l.bookingId === 'HM-TEST99' && l.category === 'whatsapp' && l.message.includes('1234')));

  // 2. MongoDB-backed admin.listLogs query
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
  t.after(() => { delete mongoose.connection.readyState; });

  const dbDocs = [
    {
      _id: '507f1f77bcf86cd799439055',
      category: 'whatsapp',
      level: 'info',
      action: 'whatsapp_status_alert',
      bookingId: 'HM-4821',
      phone: '9000000009',
      summary: 'WhatsApp status alert "arrived" logged for HM-4821',
      message: 'Captain arrived',
      createdAt: new Date()
    }
  ];
  t.mock.method(ActivityLog, 'find', () => ({
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    lean() { return Promise.resolve(dbDocs); }
  }));
  t.mock.method(ActivityLog, 'countDocuments', async () => 1);
  t.mock.method(ActivityLog, 'aggregate', async () => [
    { _id: 'whatsapp', n: 4 },
    { _id: 'payment', n: 2 }
  ]);

  const dbRes = mockRes();
  await adminCtrl.listLogs({ query: { category: 'whatsapp', q: 'HM-4821', page: 1, limit: 20 } }, dbRes);
  assert.equal(dbRes.body.source, 'mongodb');
  assert.equal(dbRes.body.total, 1);
  assert.equal(dbRes.body.counts.whatsapp, 4);
  assert.equal(dbRes.body.counts.all, 6);
  assert.equal(dbRes.body.logs[0].bookingId, 'HM-4821');
});
