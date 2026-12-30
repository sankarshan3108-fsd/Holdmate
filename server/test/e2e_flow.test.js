/**
 * End to end, over real HTTP and Socket.IO against a running server:
 * a customer books, the admin assigns a vehicle, the captain picks up,
 * seals and delivers with the OTP, and the customer and admin see each step
 * live. Also: admin reschedule and cancel reach the captain and customer,
 * and an admin settings change re-prices the quote everywhere.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer, bookingBody, TINY_JPEG } = require('./helpers/server');

let s;
let customer;
let kumar; // captain of HM-01 (van) and HM-T1 (truck)
let priya; // captain of HM-B4 (bike) and HM-A2 (auto)
let admin;
const sockets = [];

before(async () => {
  s = await startServer();
  customer = await s.login('9811100021', 'Meera Customer');
  kumar = await s.login('9000000002');
  priya = await s.login('9000000003');
  admin = await s.login('9000000001');
});

after(async () => {
  sockets.forEach((x) => x.close());
  if (s) await s.stop();
});

async function socket(token) {
  const so = await s.socketFor(token);
  sockets.push(so);
  return so;
}

test('customer books, admin assigns, captain seals and delivers with the OTP, everyone sees it live', async () => {
  // 1. The customer gets a price and books an auto-sized load
  const q = await s.api('POST', '/quote', { body: { serviceType: 'standard', hours: 4, bags: 3, weightKg: 16, distanceKm: 5 } });
  assert.equal(q.status, 200);
  assert.equal(q.body.quote.vehicle.type, 'auto');
  const created = await s.api('POST', '/bookings', { token: customer.token, body: bookingBody({ range: 'auto' }) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.booking.bookingId;
  const otp = created.body.handoverOtp;
  assert.match(otp, /^\d{4}$/);
  assert.equal(created.body.booking.vehicle.code, 'HM-A2', 'auto loads start on the smallest suitable vehicle');

  const custSock = await socket(customer.token);
  const capSock = await socket(kumar.token);
  const adminSock = await socket(admin.token);
  const tracked = await custSock.timeout(3000).emitWithAck('track:join', id);
  assert.equal(tracked.ok, true);

  // 2. The admin moves it to Kumar's van; Kumar and the customer hear about it straight away
  const assignedToCaptain = s.waitFor(capSock, 'sync:booking_assigned', (p) => p.bookingId === id);
  const customerSeesAssign = s.waitFor(custSock, 'sync:update', (p) => p.bookingId === id && p.event === 'sync:booking_assigned');
  const assign = await s.api('PATCH', `/admin/bookings/${id}/assign`, { token: admin.token, body: { vehicleId: 'HM-01' } });
  assert.equal(assign.status, 200, JSON.stringify(assign.body));
  await assignedToCaptain;
  await customerSeesAssign;

  const jobs = await s.api('GET', '/captain/jobs', { token: kumar.token });
  assert.ok(jobs.body.jobs.some((j) => j.bookingId === id), 'the job is on the captain console');
  const priyaJobs = await s.api('GET', '/captain/jobs', { token: priya.token });
  assert.ok(!priyaJobs.body.jobs.some((j) => j.bookingId === id), 'and no longer on the previous captain console');

  // 3. Seal photo, then each status step; the customer and admin get every step live
  const photo = await s.api('POST', `/captain/bookings/${id}/photos`, { token: kumar.token, raw: TINY_JPEG, headers: { 'Content-Type': 'image/jpeg' } });
  assert.equal(photo.status, 201, JSON.stringify(photo.body));
  // Stored on local disk in memory mode; remove it once the test is done
  if (photo.body.storage === 'local') after(() => fs.rmSync(path.join(__dirname, '..', photo.body.url.replace(/^\//, '')), { force: true }));
  for (const status of ['picked_up', 'in_locker', 'on_the_way', 'arrived']) {
    const custHears = s.waitFor(custSock, 'booking:status', (p) => p.bookingId === id && p.status === status);
    const adminHears = s.waitFor(adminSock, 'sync:update', (p) => p.bookingId === id && p.status === status);
    const r = await s.api('PATCH', `/captain/bookings/${id}/status`, { token: kumar.token, body: { status } });
    assert.equal(r.status, 200, `${status}: ${JSON.stringify(r.body)}`);
    await custHears;
    await adminHears;
  }
  const skip = await s.api('PATCH', `/captain/bookings/${id}/status`, { token: kumar.token, body: { status: 'picked_up' } });
  assert.equal(skip.status, 409, 'steps cannot go backwards');

  // 4. Live location reaches the customer following the booking
  const moved = s.waitFor(custSock, 'vehicle:location', (p) => p.bookingId === id);
  const loc = await s.api('POST', '/vehicles/HM-01/location', { token: kumar.token, body: { lat: 11.0, lng: 76.955, speed: 18 } });
  assert.equal(loc.status, 200);
  const ping = await moved;
  assert.equal(ping.vehicle, 'HM-01');

  // 5. Handover: a wrong OTP is refused, the right one delivers
  const wrong = await s.api('POST', `/captain/bookings/${id}/handover`, { token: kumar.token, body: { otp: otp === '0000' ? '1111' : '0000' } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error.code, 'OTP_INVALID');
  const delivered = s.waitFor(custSock, 'booking:status', (p) => p.bookingId === id && p.status === 'delivered');
  const ok = await s.api('POST', `/captain/bookings/${id}/handover`, { token: kumar.token, body: { otp } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  await delivered;

  // 6. The customer's dashboard and public tracking both say delivered, with the seal photo
  const mine = await s.api('GET', `/bookings/${id}`, { token: customer.token });
  assert.equal(mine.body.booking.status, 'delivered');
  assert.equal(mine.body.booking.photos.length, 1);
  const pub = await s.api('GET', `/track/${id}`);
  assert.equal(pub.body.tracking.status, 'delivered');
  const lockers = await s.api('GET', '/vehicles/HM-01/lockers', { token: admin.token });
  assert.ok(lockers.body.lockers.every((l) => l.status !== 'holding' && l.status !== 'out_for_delivery'), 'the locker is free again');
});

test('admin reschedule and cancel reach the captain and the customer live', async () => {
  const created = await s.api('POST', '/bookings', { token: customer.token, body: bookingBody({ range: 'bike', inHours: 5 }) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.booking.bookingId;
  assert.equal(created.body.booking.vehicle.code, 'HM-B4');

  const capSock = await socket(priya.token);
  const custSock = await socket(customer.token);

  const newDrop = new Date(Date.now() + 11 * 3600e3).toISOString();
  const capHearsReschedule = s.waitFor(capSock, 'sync:update', (p) => p.bookingId === id);
  const custHearsReschedule = s.waitFor(custSock, 'sync:update', (p) => p.bookingId === id);
  const r = await s.api('PATCH', `/admin/bookings/${id}/schedule`, { token: admin.token, body: { dropTime: newDrop, note: 'Customer asked for later' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await capHearsReschedule;
  await custHearsReschedule;
  const after1 = await s.api('GET', `/bookings/${id}`, { token: customer.token });
  assert.equal(new Date(after1.body.booking.dropTime).toISOString(), newDrop);

  const capHearsCancel = s.waitFor(capSock, 'sync:update', (p) => p.bookingId === id && p.status === 'cancelled');
  // The dashboard listens on the customer's own channel (sync:update), so it hears this even without opening tracking
  const custHearsCancel = s.waitFor(custSock, 'sync:update', (p) => p.bookingId === id && p.status === 'cancelled');
  const c = await s.api('PATCH', `/admin/bookings/${id}/status`, { token: admin.token, body: { status: 'cancelled', note: 'Test cancel' } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  await capHearsCancel;
  await custHearsCancel;
  const jobs = await s.api('GET', '/captain/jobs', { token: priya.token });
  assert.ok(!jobs.body.jobs.some((j) => j.bookingId === id), 'a cancelled job leaves the captain console');
});

test('an admin settings change re-prices the quote and is broadcast to open pages', async () => {
  const body = { serviceType: 'standard', hours: 4, bags: 1, weightKg: 5, distanceKm: 5 };
  const before1 = await s.api('POST', '/quote', { body });
  const custSock = await socket(customer.token);
  const heard = s.waitFor(custSock, 'settings:updated', (p) => p && p.rates && p.rates.base === before1.body.quote.price.base + 30);

  const put = await s.api('PUT', '/admin/settings', {
    token: admin.token,
    body: {
      rates: { base: before1.body.quote.price.base + 30 },
      weightRanges: [
        { vehicle: 'bike', maxKg: 10, maxBags: 2 },
        { vehicle: 'auto', maxKg: 80, maxBags: 8 },
        { vehicle: 'van', maxKg: 250, maxBags: 20 },
        { vehicle: 'truck', maxKg: null, maxBags: null }
      ]
    }
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const broadcast = await heard;
  assert.equal(broadcast.weightRanges[0].label, 'Up to 10 kg');

  const after1 = await s.api('POST', '/quote', { body });
  assert.equal(after1.body.quote.price.total, before1.body.quote.price.total + 30, 'the new base fare applies at once');
  const heavier = await s.api('POST', '/quote', { body: { ...body, weightKg: 12 } });
  assert.equal(heavier.body.quote.vehicle.type, 'auto', '12 kg now needs an auto');
  const pub = await s.api('GET', '/settings');
  assert.equal(pub.body.weightRanges[1].label, '10 to 80 kg');

  const bad = await s.api('PUT', '/admin/settings', { token: admin.token, body: { limits: { minHours: 6, maxHours: 2 } } });
  assert.equal(bad.status, 422, 'impossible settings are refused');

  const reset = await s.api('POST', '/admin/settings/reset', { token: admin.token, body: {} });
  assert.equal(reset.status, 200);
  const back = await s.api('POST', '/quote', { body });
  assert.equal(back.body.quote.price.total, before1.body.quote.price.total);
});
