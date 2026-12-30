const test = require('node:test');
const assert = require('node:assert/strict');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';

const pubCtrl = require('../src/controllers/public.controller');
const vehiclesCtrl = require('../src/controllers/vehicles.controller');
const svc = require('../src/services/booking.service');
const { memBookings } = require('../src/models/memStore');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; }
  };
}

test('booking.service customerView exposes vehicle.captain while publicView redacts PII', () => {
  const sample = {
    _id: 'bkg_1',
    bookingId: 'HM-9921',
    serviceType: 'standard',
    status: 'in_locker',
    statusHistory: [{ status: 'booked', at: new Date() }],
    pickup: { name: 'Coimbatore Junction', lat: 10.9994, lng: 76.9661 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.9500 },
    pickupTime: new Date(Date.now() + 3600000),
    holdHours: 4,
    bags: 2,
    weightKg: 12,
    distanceKm: 3.5,
    price: { total: 180 },
    vehicle: {
      _id: 'veh_01',
      code: 'HM-01',
      type: 'van',
      captain: { _id: 'cap1', name: 'Capt. R. Kumar', phone: '9000000002' },
      currentLocation: { coordinates: [76.96, 11.0] }
    },
    locker: { label: 'B3' },
    user: { _id: 'u1', name: 'Traveler', phone: '9000000009' },
    payment: { status: 'pending' },
    createdAt: new Date()
  };

  const cust = svc.customerView(sample);
  assert.equal(cust.vehicle.code, 'HM-01');
  assert.deepEqual(cust.vehicle.captain, { name: 'Capt. R. Kumar', phone: '9000000002' });

  const pub = svc.publicView(sample);
  assert.equal(pub.vehicle.code, 'HM-01');
  assert.equal(pub.vehicle.captain, undefined);
});

test('public.track offline fallback serves HM-4821 and memBookings entries cleanly', async () => {
  const res1 = mockRes();
  await pubCtrl.track({ params: { bookingId: 'HM-4821' } }, res1);
  assert.equal(res1.statusCode, 200);
  assert.equal(res1.body.tracking.bookingId, 'HM-4821');
  assert.equal(res1.body.tracking.vehicle.code, 'HM-01');

  memBookings.set('HM-MEM1', {
    bookingId: 'HM-MEM1',
    status: 'booked',
    serviceType: 'standard',
    pickup: { name: 'Gandhipuram', lat: 11.0168, lng: 76.9674 },
    drop: { name: 'Coimbatore Airport', lat: 11.03, lng: 77.0434 },
    pickupTime: new Date(),
    statusHistory: [{ status: 'booked', at: new Date() }],
    vehicle: { _id: 'veh_01', code: 'HM-01', type: 'van' },
    locker: { label: 'A1' }
  });
  try {
    const res2 = mockRes();
    await pubCtrl.track({ params: { bookingId: 'HM-MEM1' } }, res2);
    assert.equal(res2.body.tracking.locker, 'A1');
  } finally {
    memBookings.delete('HM-MEM1');
  }

  await assert.rejects(
    () => pubCtrl.track({ params: { bookingId: 'HM-NOPE' } }, mockRes()),
    (err) => err && err.status === 404 && err.code === 'BOOKING_NOT_FOUND'
  );
});

test('vehicles.list and vehicles.lockers offline fallback serve fleet lockers and 404 unknown codes', async () => {
  const listRes = mockRes();
  await vehiclesCtrl.list({}, listRes);
  assert.equal(listRes.statusCode, 200);
  assert.ok(listRes.body.vehicles.some((v) => v.code === 'HM-01'));

  const lockersRes = mockRes();
  await vehiclesCtrl.lockers({ params: { id: 'HM-01' } }, lockersRes);
  assert.equal(lockersRes.statusCode, 200);
  assert.equal(lockersRes.body.vehicle.code, 'HM-01');
  // The in-memory fleet gives a van the default 20 lockers (config/pricing DEFAULT_LOCKERS)
  assert.equal(lockersRes.body.lockers.length, 20);

  await assert.rejects(
    () => vehiclesCtrl.lockers({ params: { id: 'HM-999' } }, mockRes()),
    (err) => err && err.status === 404 && err.code === 'VEHICLE_NOT_FOUND'
  );
});
