const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';
process.env.HOLDMATE_DISABLE_DISK_AUDIT = '1';

const { AuditLog, LocationPing } = require('../src/models');
const { memAuditLogs, memUsers, memBookings } = require('../src/models/memStore');
const audit = require('../src/services/audit.service');
const realtime = require('../src/services/realtime');
const telemetryCtrl = require('../src/controllers/telemetry.controller');
const adminCtrl = require('../src/controllers/admin.controller');
const auditRequest = require('../src/middleware/auditRequest');

function mockRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.body = null;
  res.headers = {};
  res.locals = {};
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (data) => { res.body = data; return res; };
  res.send = (data) => { res.body = data; return res; };
  return res;
}

test('AuditLog schema blocks updates/deletes and LocationPing has no TTL expiry', async () => {
  await assert.rejects(
    () => AuditLog.deleteMany({}),
    { message: /append-only/i }
  );
  await assert.rejects(
    () => AuditLog.updateOne({}, { $set: { message: 'tampered' } }),
    { message: /append-only/i }
  );

  const pingIndexes = LocationPing.schema.indexes();
  for (const [, opts] of pingIndexes) {
    assert.equal(opts.expireAfterSeconds, undefined, 'LocationPing must not auto-expire');
  }
});

test('audit.service sanitizes secrets, persists events, queries with filters, and exports CSV/JSON', async () => {
  memAuditLogs.length = 0;

  const saved = await audit.record({
    source: 'server',
    category: 'booking',
    action: 'booking.created',
    bookingId: 'HM-TEST01',
    sessionId: 'sess_abc123',
    actor: { userId: 'u_test_1', name: 'Asha', phone: '9876543210', role: 'customer' },
    message: 'Booking HM-TEST01 created',
    metadata: {
      amountPaise: 18000,
      password: 'plain-password',
      otp: '123456',
      razorpay_signature: 'sig_secret'
    }
  });

  assert.ok(saved.eventId.startsWith('EVT-'));
  assert.equal(saved.metadata.amountPaise, 18000);
  assert.equal(saved.metadata.password, '[REDACTED]');
  assert.equal(saved.metadata.otp, '[REDACTED]');
  assert.equal(saved.metadata.razorpay_signature, '[REDACTED]');

  const queried = await audit.queryLogs({ bookingId: 'HM-TEST01', category: 'booking' });
  assert.equal(queried.total, 1);
  assert.equal(queried.logs[0].bookingId, 'HM-TEST01');

  const csv = await audit.exportLogs({ bookingId: 'HM-TEST01' }, 'csv');
  assert.match(csv.contentType, /text\/csv/);
  assert.match(csv.body, /HM-TEST01/);
  assert.doesNotMatch(csv.body, /plain-password/);

  const json = await audit.exportLogs({ bookingId: 'HM-TEST01' }, 'json');
  const parsed = JSON.parse(json.body);
  assert.equal(parsed.count, 1);
  assert.equal(parsed.logs[0].action, 'booking.created');
});

test('telemetry.ingestBatch ingests JSON and text/plain sendBeacon client webpage batches', async () => {
  memAuditLogs.length = 0;

  const req = {
    user: { _id: 'u_web_1', name: 'Web User', email: 'web@holdmate.in', phone: '9888877777', role: 'customer' },
    headers: { 'x-hm-session': 'sess_web_99', 'user-agent': 'TestBrowser/1.0' },
    ip: '127.0.0.1',
    method: 'POST',
    originalUrl: '/api/telemetry/batch',
    body: JSON.stringify({
      events: [
        {
          action: 'client.page_view',
          category: 'navigation',
          message: 'Viewed /dashboard.html',
          page: { url: 'http://localhost:5000/dashboard.html', path: '/dashboard.html', title: 'Member Portal' }
        },
        {
          action: 'client.click',
          category: 'client_ui',
          bookingId: 'HM-4821',
          message: 'Clicked Live GPS Radar'
        }
      ]
    })
  };

  const res = mockRes();
  await telemetryCtrl.ingestBatch(req, res);
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.accepted, 2);

  const clientLogs = await audit.queryLogs({ source: 'client', userId: 'u_web_1' });
  assert.equal(clientLogs.total, 2);
  assert.equal(clientLogs.logs[0].actor.name, 'Web User');
  assert.equal(clientLogs.logs[0].sessionId, 'sess_web_99');
});

test('admin.getBookingFull and admin.getCustomerLogs return full booking & user activity trails', async () => {
  memAuditLogs.length = 0;
  memBookings.set('HM-AUDIT9', {
    _id: 'bk_audit_9',
    bookingId: 'HM-AUDIT9',
    user: { _id: 'usr_demo_4821', name: 'Demo Traveler', phone: '9000000009' },
    serviceType: 'standard',
    pickup: { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    pickupTime: new Date(),
    holdHours: 4,
    bags: 2,
    weightKg: 14,
    distanceKm: 3.1,
    price: { total: 165 },
    vehicle: { _id: 'v1', code: 'HM-01', type: 'van' },
    locker: { _id: 'l1', label: 'B3' },
    status: 'booked',
    statusHistory: [{ status: 'booked', at: new Date() }],
    payment: { status: 'paid', method: 'upi', ref: 'pay_test_9' },
    createdAt: new Date()
  });

  await audit.record({
    source: 'client',
    category: 'booking',
    action: 'client.reservation_modal_opened',
    bookingId: 'HM-AUDIT9',
    actor: { userId: 'usr_demo_4821', name: 'Demo Traveler', role: 'customer' },
    message: 'Opened reservation modal'
  });

  const fullRes = mockRes();
  await adminCtrl.getBookingFull({ params: { id: 'HM-AUDIT9' } }, fullRes);
  assert.equal(fullRes.body.booking.bookingId, 'HM-AUDIT9');
  assert.equal(fullRes.body.auditLogs.length, 1);

  const custRes = mockRes();
  await adminCtrl.getCustomerLogs({ params: { id: 'usr_demo_4821' }, query: {} }, custRes);
  assert.equal(custRes.body.customer.id, memUsers[0]._id);
  assert.ok(custRes.body.bookings.some((b) => b.bookingId === 'HM-AUDIT9'));
  assert.equal(custRes.body.totalLogs, 1);

  memBookings.delete('HM-AUDIT9');
});

test('auditRequest middleware records API responses including errors and booking IDs', async () => {
  memAuditLogs.length = 0;

  const req = {
    method: 'POST',
    originalUrl: '/api/bookings/HM-4821/cancel',
    headers: { 'x-hm-session': 'sess_mw_1', 'user-agent': 'TestUA' },
    ip: '127.0.0.1',
    params: { id: 'HM-4821' },
    user: { _id: 'u_mw', name: 'Tester', role: 'customer' }
  };
  const res = mockRes();
  let nextCalled = false;
  auditRequest(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.ok(res.headers['X-Request-Id'].startsWith('req_'));

  res.statusCode = 409;
  res.locals.errorInfo = { status: 409, code: 'CANCEL_WINDOW_CLOSED', message: 'Window closed' };
  res.emit('finish');

  // allow async record promise microtask to complete
  await new Promise((r) => setTimeout(r, 20));
  const logs = await audit.queryLogs({ bookingId: 'HM-4821', severity: 'warn' });
  assert.equal(logs.total, 1);
  assert.equal(logs.logs[0].request.statusCode, 409);
  assert.equal(logs.logs[0].metadata.error.code, 'CANCEL_WINDOW_CLOSED');
});

test('admin.updateBookingStatus & admin.sendBroadcast sync across all 3 portals and record audit logs', async (t) => {
  memAuditLogs.length = 0;
  memBookings.set('HM-SYNC1', {
    _id: 'bk_sync_1',
    bookingId: 'HM-SYNC1',
    user: { _id: 'usr_demo_4821', name: 'Demo Traveler', phone: '9000000009' },
    serviceType: 'standard',
    pickup: { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    pickupTime: new Date(),
    holdHours: 4,
    bags: 1,
    weightKg: 8,
    distanceKm: 3.1,
    price: { total: 140 },
    vehicle: { _id: 'v1', code: 'HM-01', type: 'van', captain: 'usr_cap_kumar' },
    locker: { _id: 'l1', label: 'B3' },
    status: 'booked',
    statusHistory: [{ status: 'booked', at: new Date() }],
    payment: { status: 'paid', method: 'upi', ref: 'pay_sync_1' },
    createdAt: new Date()
  });

  const syncCalls = [];
  const bookingEmits = [];
  const roleEmits = [];
  t.mock.method(realtime, 'emitSync', (arg) => syncCalls.push(arg));
  t.mock.method(realtime, 'emitToBooking', (id, evt, p) => bookingEmits.push({ id, evt, p }));
  t.mock.method(realtime, 'emitToRole', (role, evt, p) => roleEmits.push({ role, evt, p }));

  const stRes = mockRes();
  await adminCtrl.updateBookingStatus(
    {
      params: { id: 'HM-SYNC1' },
      body: { status: 'cancelled', note: 'Admin test override', refund: true },
      user: { _id: 'usr_admin', name: 'HoldMate Admin', role: 'admin' }
    },
    stRes
  );
  assert.equal(stRes.body.booking.status, 'cancelled');
  assert.equal(stRes.body.booking.payment.status, 'refunded');
  assert.equal(bookingEmits.length, 1);
  assert.equal(syncCalls.length, 1);
  assert.equal(syncCalls[0].event, 'sync:booking_status');
  assert.equal(syncCalls[0].customerId, 'usr_demo_4821');
  assert.equal(syncCalls[0].captainId, 'usr_cap_kumar');

  const bcRes = mockRes();
  await adminCtrl.sendBroadcast(
    {
      body: { target: 'captains', title: 'Reroute', message: 'Use Gate 2', severity: 'warn' },
      user: { _id: 'usr_admin', name: 'HoldMate Admin', role: 'admin' }
    },
    bcRes
  );
  assert.equal(bcRes.body.ok, true);
  assert.equal(roleEmits.length, 1);
  assert.equal(roleEmits[0].role, 'captain');
  assert.equal(roleEmits[0].evt, 'admin:notice');

  const logs = await audit.queryLogs({ category: 'admin' });
  assert.ok(logs.logs.some((l) => l.action === 'admin.booking_status_override'));
  assert.ok(logs.logs.some((l) => l.action === 'admin.broadcast_sent'));

  memBookings.delete('HM-SYNC1');
});
