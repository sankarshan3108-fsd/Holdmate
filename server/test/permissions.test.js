/**
 * Server-side permissions, tested over real HTTP against a running server:
 * customers only touch their own bookings, captains only their own vehicle's
 * jobs, and only admins reach admin APIs. Hidden buttons are not enough;
 * these checks are what actually protects the data.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, bookingBody, TINY_JPEG } = require('./helpers/server');

let s;
let customer;
let otherCustomer;
let kumar; // captain of HM-01 and HM-T1
let priya; // captain of HM-B4 and HM-A2
let admin;
let bookingId;

before(async () => {
  s = await startServer();
  customer = await s.login('9811100001', 'Asha Customer');
  otherCustomer = await s.login('9811100002', 'Ravi Customer');
  kumar = await s.login('9000000002');
  priya = await s.login('9000000003');
  admin = await s.login('9000000001');
  const b = await s.api('POST', '/bookings', { token: customer.token, body: bookingBody({ range: 'van' }) });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  bookingId = b.body.booking.bookingId;
  // Put it on Kumar's van
  const a = await s.api('PATCH', `/admin/bookings/${bookingId}/assign`, { token: admin.token, body: { vehicleId: 'HM-T1' } });
  assert.equal(a.status, 200, JSON.stringify(a.body));
});

after(async () => { if (s) await s.stop(); });

const ADMIN_CALLS = () => [
  ['GET', '/admin/bookings'],
  ['GET', '/admin/stats'],
  ['GET', `/admin/bookings/${bookingId}/full`],
  ['PATCH', `/admin/bookings/${bookingId}/assign`, { vehicleId: 'HM-01' }],
  ['PATCH', `/admin/bookings/${bookingId}/status`, { status: 'cancelled' }],
  ['PATCH', `/admin/bookings/${bookingId}/schedule`, { note: 'x', dropTime: new Date(Date.now() + 10 * 3600e3).toISOString() }],
  ['GET', '/admin/vehicles'],
  ['POST', '/admin/vehicles', { code: 'HM-Z9', type: 'bike' }],
  ['GET', '/admin/captains'],
  ['POST', '/admin/staff', { name: 'Sneaky', phone: '9811100009', role: 'admin' }],
  ['GET', '/admin/customers'],
  ['GET', '/admin/settings'],
  ['PUT', '/admin/settings', { serviceRadiusKm: 99 }],
  ['POST', '/admin/settings/reset', {}],
  ['GET', '/admin/logs'],
  ['GET', '/admin/coupons'],
  ['POST', '/admin/broadcast', { target: 'all', title: 'Hi', message: 'Hello' }]
];

test('signed-out visitors get 401 on account, captain and admin APIs', async () => {
  for (const [m, p] of [['GET', '/bookings'], ['GET', '/captain/jobs'], ['GET', '/admin/bookings'], ['PUT', '/admin/settings']]) {
    const r = await s.api(m, p, { body: m === 'PUT' ? { serviceRadiusKm: 20 } : undefined });
    assert.equal(r.status, 401, `${m} ${p} should need sign-in`);
  }
});

test('customers get 403 on every admin API and on captain APIs', async () => {
  for (const [m, p, body] of [...ADMIN_CALLS(), ['GET', '/captain/jobs'], ['PATCH', `/captain/bookings/${bookingId}/status`, { status: 'picked_up' }], ['POST', '/vehicles/HM-01/location', { lat: 11, lng: 77 }]]) {
    const r = await s.api(m, p, { token: customer.token, body });
    assert.equal(r.status, 403, `customer ${m} ${p} returned ${r.status}`);
  }
});

test('captains get 403 on every admin API', async () => {
  for (const [m, p, body] of ADMIN_CALLS()) {
    const r = await s.api(m, p, { token: kumar.token, body });
    assert.equal(r.status, 403, `captain ${m} ${p} returned ${r.status}`);
  }
});

test("customers get 403 on other people's bookings", async () => {
  const calls = [
    ['GET', `/bookings/${bookingId}`],
    ['PATCH', `/bookings/${bookingId}/cancel`, {}],
    ['PATCH', `/bookings/${bookingId}`, { notes: 'not mine' }],
    ['GET', `/bookings/${bookingId}/receipt`],
    ['GET', `/bookings/${bookingId}/whatsapp`],
    ['POST', '/payments/create-order', { bookingId }],
    ['POST', '/payments/verify', { bookingId }]
  ];
  for (const [m, p, body] of calls) {
    const r = await s.api(m, p, { token: otherCustomer.token, body });
    assert.equal(r.status, 403, `other customer ${m} ${p} returned ${r.status}`);
  }
  const list = await s.api('GET', '/bookings', { token: otherCustomer.token });
  assert.equal(list.status, 200);
  assert.ok(!list.body.bookings.some((b) => b.bookingId === bookingId), "someone else's booking must not be listed");
  // The owner still has full access
  const mine = await s.api('GET', `/bookings/${bookingId}`, { token: customer.token });
  assert.equal(mine.status, 200);
});

test("captains only see and act on their own vehicle's jobs", async () => {
  const kJobs = await s.api('GET', '/captain/jobs', { token: kumar.token });
  assert.ok(kJobs.body.jobs.some((j) => j.bookingId === bookingId), 'the assigned captain sees the job');
  assert.equal(kJobs.body.jobs[0].price, undefined, 'captains never see prices');

  const pJobs = await s.api('GET', '/captain/jobs', { token: priya.token });
  assert.equal(pJobs.status, 200);
  assert.ok(!pJobs.body.jobs.some((j) => j.bookingId === bookingId), "another captain's job is not listed");
  assert.ok(pJobs.body.vehicles.every((v) => ['HM-B4', 'HM-A2'].includes(v.code)));

  const forbidden = [
    ['PATCH', `/captain/bookings/${bookingId}/status`, { status: 'picked_up' }],
    ['POST', `/captain/bookings/${bookingId}/handover`, { otp: '1234' }],
    ['POST', '/vehicles/HM-T1/location', { lat: 11.0, lng: 76.96 }],
    ['GET', `/bookings/${bookingId}`],
    ['GET', `/bookings/${bookingId}/whatsapp`],
    ['GET', `/bookings/${bookingId}/receipt`]
  ];
  for (const [m, p, body] of forbidden) {
    const r = await s.api(m, p, { token: priya.token, body });
    assert.equal(r.status, 403, `other captain ${m} ${p} returned ${r.status}`);
  }
  const photo = await s.api('POST', `/captain/bookings/${bookingId}/photos`, { token: priya.token, raw: TINY_JPEG, headers: { 'Content-Type': 'image/jpeg' } });
  assert.equal(photo.status, 403);
});

test('fleet data is staff-only and the demo role switch is off', async () => {
  assert.equal((await s.api('GET', '/vehicles', { token: customer.token })).status, 403);
  assert.equal((await s.api('GET', '/vehicles/HM-01/lockers', { token: customer.token })).status, 403);
  assert.equal((await s.api('POST', '/upload', { token: customer.token, body: { image: TINY_JPEG.toString('base64') } })).status, 403);
  assert.equal((await s.api('POST', '/auth/quick-role', { body: { role: 'admin' } })).status, 403);
  assert.equal((await s.api('GET', '/vehicles', { token: kumar.token })).status, 200);
});

test('admins can reach everything, but cannot change their own role', async () => {
  for (const [m, p] of [['GET', '/admin/bookings'], ['GET', '/admin/settings'], ['GET', '/admin/vehicles'], ['GET', '/admin/logs'], ['GET', `/admin/bookings/${bookingId}/full`]]) {
    const r = await s.api(m, p, { token: admin.token });
    assert.equal(r.status, 200, `admin ${m} ${p} returned ${r.status}`);
  }
  const own = await s.api('PATCH', `/admin/users/${admin.user.id}/role`, { token: admin.token, body: { role: 'customer' } });
  assert.equal(own.status, 400);
  assert.equal(own.body.error.code, 'OWN_ROLE');
});
