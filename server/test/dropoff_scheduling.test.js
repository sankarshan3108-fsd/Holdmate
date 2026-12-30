const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';

const { memUsers, memBookings, memAuditLogs } = require('../src/models/memStore');
const svc = require('../src/services/booking.service');
const growthSvc = require('../src/services/growth.service');
const bookingsCtrl = require('../src/controllers/bookings.controller');
const captainCtrl = require('../src/controllers/captain.controller');
const adminCtrl = require('../src/controllers/admin.controller');
const pubCtrl = require('../src/controllers/public.controller');

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    set() { return this; },
    setHeader(k, v) { this.headers[k] = v; },
    json(data) { this.body = data; return this; },
    send(data) { this.body = data; return this; }
  };
}

function makeUser(overrides = {}) {
  const _id = overrides._id || new mongoose.Types.ObjectId();
  return {
    _id,
    id: String(_id),
    name: 'Karthik Rajan',
    phone: '9876501234',
    email: 'karthik@holdmate.in',
    role: 'customer',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    communitySlugs: [],
    savedLocations: [],
    ...overrides
  };
}

const PICKUP_HUB = { name: 'Coimbatore Junction', lat: 10.9994, lng: 76.9661 };
const DROP_AIRPORT = { name: 'Coimbatore Airport', lat: 11.0298, lng: 77.0434 };
const DROP_RS = { name: 'RS Puram', lat: 11.0089, lng: 76.9500 };

test('1. Booking with explicit pickupTime + dropTime auto-computes holdHours, holdUntil, pricing and rejects invalid dropTime', async () => {
  await growthSvc.ensureEcosystemSeeded();
  const user = makeUser();
  memUsers.push(user);

  const pickupTime = new Date(Date.now() + 2 * 3600000);
  const dropTime = new Date(pickupTime.getTime() + 6 * 3600000);

  // Explicit dropTime (6h gap) must override client-supplied holdHours (1h) on server
  const res = mockRes();
  await bookingsCtrl.create({
    user,
    body: {
      serviceType: 'standard',
      pickup: PICKUP_HUB,
      drop: DROP_AIRPORT,
      pickupTime,
      dropTime,
      dropWindow: 'exact',
      dropInstructions: 'Call near Terminal Gate 2',
      dropContact: { name: 'Ananya S', phone: '9876509988' },
      holdHours: 1,
      bags: 2,
      weightKg: 12
    }
  }, res);

  assert.equal(res.statusCode, 201);
  const bk = res.body.booking;
  assert.equal(bk.holdHours, 6);
  assert.equal(new Date(bk.holdUntil).getTime(), dropTime.getTime());
  assert.equal(new Date(bk.dropTime).getTime(), dropTime.getTime());
  assert.equal(bk.dropWindow, 'exact');
  assert.equal(bk.dropInstructions, 'Call near Terminal Gate 2');
  assert.deepEqual(bk.dropContact, { name: 'Ananya S', phone: '9876509988' });
  assert.ok(bk.price.time > 0);

  // Reject dropTime <= pickupTime
  const badRes = mockRes();
  await assert.rejects(
    () => bookingsCtrl.create({
      user,
      body: {
        serviceType: 'standard',
        pickup: PICKUP_HUB,
        drop: DROP_AIRPORT,
        pickupTime,
        dropTime: new Date(pickupTime.getTime() - 1800000),
        bags: 1,
        weightKg: 8
      }
    }, badRes),
    (err) => err.status === 422 && err.code === 'BAD_TIME'
  );
});

test('2. Slot availability & [pickupTime, dropTime] overlap detection separate overlapping vs non-overlapping windows', async () => {
  const dayBase = Date.now() + 24 * 3600000;
  const p1 = new Date(dayBase);
  const d1 = new Date(dayBase + 5 * 3600000);

  const availBefore = await svc.getSlotAvailability({
    pickupTime: new Date(dayBase + 1 * 3600000),
    dropTime: new Date(dayBase + 4 * 3600000),
    serviceType: 'standard',
    bags: 2,
    weightKg: 10
  });

  const user = makeUser({ phone: '9876502233' });
  const rCreate = mockRes();
  await bookingsCtrl.create({
    user,
    body: {
      serviceType: 'standard',
      pickup: PICKUP_HUB,
      drop: DROP_RS,
      pickupTime: p1,
      dropTime: d1,
      bags: 2,
      weightKg: 10
    }
  }, rCreate);
  assert.equal(rCreate.statusCode, 201);

  const availOverlap = await svc.getSlotAvailability({
    pickupTime: new Date(dayBase + 2 * 3600000),
    dropTime: new Date(dayBase + 4 * 3600000),
    serviceType: 'standard',
    bags: 2,
    weightKg: 10
  });
  assert.equal(availOverlap.overlappingBookings, availBefore.overlappingBookings + 1);

  const availDisjoint = await svc.getSlotAvailability({
    pickupTime: new Date(dayBase + 6 * 3600000),
    dropTime: new Date(dayBase + 9 * 3600000),
    serviceType: 'standard',
    bags: 2,
    weightKg: 10
  });
  assert.equal(availDisjoint.overlappingBookings, 0);
});

test('3. Customer modifyMine updates dropTime, drop location, dropInstructions, recalculates fare, and tracks paid adjustment', async () => {
  const user = makeUser({ phone: '9876503344' });
  const pickupTime = new Date(Date.now() + 5 * 3600000);
  const dropTime = new Date(pickupTime.getTime() + 2 * 3600000);

  const rCreate = mockRes();
  await bookingsCtrl.create({
    user,
    body: {
      serviceType: 'standard',
      pickup: PICKUP_HUB,
      drop: DROP_RS,
      pickupTime,
      dropTime,
      bags: 2,
      weightKg: 12
    }
  }, rCreate);
  const id = rCreate.body.booking.bookingId;
  const memDoc = memBookings.get(id);
  memDoc.payment.status = 'paid';
  const prevTotal = memDoc.price.total;

  const newDropTime = new Date(pickupTime.getTime() + 10 * 3600000);
  const modRes = mockRes();
  await bookingsCtrl.modifyMine({
    user,
    params: { id },
    body: {
      dropTime: newDropTime,
      drop: DROP_AIRPORT,
      dropWindow: '1hr',
      dropInstructions: 'Deliver to Airport Taxi Stand'
    }
  }, modRes);

  assert.equal(modRes.statusCode, 200);
  assert.equal(modRes.body.booking.holdHours, 10);
  assert.equal(modRes.body.booking.drop.name, DROP_AIRPORT.name);
  assert.equal(modRes.body.booking.dropWindow, '1hr');
  assert.equal(modRes.body.booking.dropInstructions, 'Deliver to Airport Taxi Stand');
  assert.ok(modRes.body.booking.price.total > prevTotal);
  assert.equal(modRes.body.priceDelta, modRes.body.booking.price.total - prevTotal);
  assert.equal(modRes.body.booking.payment.adjustment.type, 'upgrade_balance_due');
});

test('4. Captain jobs include drop schedule with masked phone, and status/handover sets actualPickedUpAt & actualDeliveredAt', async () => {
  const user = makeUser({ phone: '9876504455' });
  const captain = { _id: 'usr_cap_kumar', id: 'usr_cap_kumar', name: 'Captain R. Kumar', phone: '9000000002', role: 'captain' };
  const pickupTime = new Date(Date.now() + 2 * 3600000);
  const dropTime = new Date(pickupTime.getTime() + 4 * 3600000);

  const rCreate = mockRes();
  await bookingsCtrl.create({
    user,
    body: {
      serviceType: 'standard',
      pickup: PICKUP_HUB,
      drop: DROP_AIRPORT,
      pickupTime,
      dropTime,
      dropWindow: '30min',
      dropInstructions: 'Meet near Arrivals pillar 4',
      dropContact: { name: 'Riya M', phone: '9888877766' },
      bags: 4,
      weightKg: 100
    }
  }, rCreate);
  const id = rCreate.body.booking.bookingId;
  const otp = rCreate.body.handoverOtp;

  const jobsRes = mockRes();
  await captainCtrl.jobs({ user: captain }, jobsRes);
  const capJob = jobsRes.body.jobs.find((j) => j.bookingId === id);
  assert.ok(capJob);
  assert.equal(capJob.dropInstructions, 'Meet near Arrivals pillar 4');
  assert.equal(capJob.dropContact.name, 'Riya M');
  assert.equal(capJob.dropContact.phone, '******7766');
  assert.equal(capJob.price, undefined);

  for (const st of ['picked_up', 'in_locker', 'on_the_way', 'arrived']) {
    const sRes = mockRes();
    await captainCtrl.updateStatus({ user: captain, params: { id }, body: { status: st } }, sRes);
    assert.equal(sRes.body.booking.status, st);
  }
  assert.ok(memBookings.get(id).actualPickedUpAt);

  const hoRes = mockRes();
  await captainCtrl.handover({ user: captain, params: { id }, body: { otp } }, hoRes);
  assert.equal(hoRes.body.booking.status, 'delivered');
  assert.ok(hoRes.body.booking.actualDeliveredAt);
  assert.ok(hoRes.body.booking.dropSla);
});

test('5. Admin filters by dropDate, reschedules with audit log, tracks BI SLA, and public track redacts dropContact', async () => {
  const user = makeUser({ phone: '9876505566' });
  const admin = { _id: 'usr_admin_demo', id: 'usr_admin_demo', name: 'HoldMate Admin', role: 'admin' };
  const pickupTime = new Date(Date.now() + 8 * 3600000);
  const dropTime = new Date(pickupTime.getTime() + 3 * 3600000);

  const rCreate = mockRes();
  await bookingsCtrl.create({
    user,
    body: {
      serviceType: 'standard',
      pickup: PICKUP_HUB,
      drop: DROP_AIRPORT,
      pickupTime,
      dropTime,
      dropInstructions: 'VIP Gate B',
      dropContact: { name: 'Private Receiver', phone: '9999988888' },
      bags: 1,
      weightKg: 8
    }
  }, rCreate);
  const id = rCreate.body.booking.bookingId;

  // Public tracking MUST NOT leak private dropContact or dropInstructions
  const trackRes = mockRes();
  await pubCtrl.track({ params: { bookingId: id }, ip: '127.0.0.1', headers: {} }, trackRes);
  assert.equal(trackRes.body.tracking.bookingId, id);
  assert.ok(trackRes.body.tracking.dropTime);
  assert.equal(trackRes.body.tracking.dropContact, undefined);
  assert.equal(trackRes.body.tracking.dropInstructions, undefined);

  // Admin filter by dropDate (IST YYYY-MM-DD)
  const istDropDate = new Date(dropTime.getTime() + 330 * 60000).toISOString().slice(0, 10);
  const listRes = mockRes();
  await adminCtrl.listBookings({ user: admin, query: { dropDate: istDropDate, sortBy: 'dropTime' } }, listRes);
  assert.ok(listRes.body.bookings.some((b) => b.bookingId === id));

  // Admin reschedule pickup + dropTime
  const newDrop = new Date(pickupTime.getTime() + 7 * 3600000);
  const reschedRes = mockRes();
  await adminCtrl.rescheduleBooking({
    user: admin,
    params: { id },
    body: { dropTime: newDrop, dropWindow: 'exact', dropInstructions: 'Updated Gate C', note: 'Flight delayed' }
  }, reschedRes);
  assert.equal(reschedRes.statusCode, 200);
  assert.equal(reschedRes.body.booking.holdHours, 7);
  assert.equal(reschedRes.body.booking.dropWindow, 'exact');
  assert.equal(reschedRes.body.booking.dropInstructions, 'Updated Gate C');
  assert.ok(memAuditLogs.some((l) => l.action === 'admin.booking_rescheduled' && l.bookingId === id));

  const bi = await growthSvc.buildAdminBIAnalytics();
  assert.ok(bi.sla);
  assert.equal(typeof bi.sla.onTimePct, 'number');
});
