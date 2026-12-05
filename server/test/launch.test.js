const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';
process.env.RESEND_API_KEY = 're_test_key';
process.env.EMAIL_FROM = 'HoldMate <bookings@example.com>';
process.env.ADMIN_ALERT_EMAIL = ' a@example.com, b@example.com ,';
process.env.PUBLIC_BASE_URL = 'https://www.example.com/';

const env = require('../src/config/env');
const email = require('../src/services/email.service');
const notify = require('../src/services/notify.service');
const { startupWarnings } = require('../src/config/warnings');
const { seedBlockedReason } = require('../src/utils/guards');
const { parseArgs, makeAdmin } = require('../scripts/make-admin');
const { createSiteRouter, robotsTxt, sitemapXml } = require('../src/routes/site');
const partnersCtrl = require('../src/controllers/partners.controller');
const { PartnerEnquiry } = require('../src/models');

const okFetch = () => async () => ({ ok: true, status: 200, async json() { return { id: 'em_1' }; } });

test('env parses several admin alert emails and strips the trailing slash of PUBLIC_BASE_URL', () => {
  assert.deepEqual(env.ADMIN_ALERT_EMAILS, ['a@example.com', 'b@example.com']);
  assert.equal(env.PUBLIC_BASE_URL, 'https://www.example.com');
});

test('sendEmail posts to Resend with auth, from and recipients', async (t) => {
  const fetchMock = t.mock.method(global, 'fetch', okFetch());
  const r = await email.sendEmail({ to: ['a@example.com', 'b@example.com'], subject: 'Hi', html: '<p>x</p>', text: 'x' });
  assert.equal(r.sent, true);
  const [url, opts] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(opts.headers.Authorization, 'Bearer re_test_key');
  const body = JSON.parse(opts.body);
  assert.deepEqual(body.to, ['a@example.com', 'b@example.com']);
  assert.equal(body.from, 'HoldMate <bookings@example.com>');
});

test('sendEmail skips (log only) when RESEND_API_KEY is empty', async (t) => {
  const fetchMock = t.mock.method(global, 'fetch', okFetch());
  env.RESEND_API_KEY = '';
  t.after(() => { env.RESEND_API_KEY = 're_test_key'; });
  const r = await email.sendEmail({ to: 'a@example.com', subject: 'Hi', html: 'x', text: 'x' });
  assert.deepEqual(r, { sent: false, skipped: true });
  assert.equal(fetchMock.mock.calls.length, 0);
});

test('sendEmail never throws: network error and HTTP error both resolve', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fetchMock = t.mock.method(global, 'fetch', async () => { throw new Error('network down'); });
  assert.equal((await email.sendEmail({ to: 'a@example.com', subject: 'S', html: 'x' })).sent, false);
  fetchMock.mock.mockImplementation(async () => ({ ok: false, status: 422, async json() { return { message: 'bad domain' }; } }));
  const r = await email.sendEmail({ to: 'a@example.com', subject: 'S', html: 'x' });
  assert.equal(r.sent, false);
  assert.match(r.error, /422/);
});

const booking = {
  bookingId: 'HM-ABC123',
  serviceType: 'standard',
  contactEmail: 'cust@example.com',
  pickup: { name: 'RS Puram' },
  drop: { name: 'Airport <script>' },
  pickupTime: new Date(Date.now() + 3600000),
  bags: 2, weightKg: 10, holdHours: 4, sealNumber: 'HM-1',
  price: { total: 199 },
  payment: { status: 'refunded' }
};

test('customer emails exist for every required event and escape HTML', async (t) => {
  const fetchMock = t.mock.method(global, 'fetch', okFetch());
  for (const ev of ['confirmed', 'paid', 'picked_up', 'on_the_way', 'arrived', 'delivered', 'cancelled', 'refunded']) {
    assert.equal((await notify.customer(booking, ev)).sent, true, ev);
  }
  assert.equal(fetchMock.mock.calls.length, 8);
  const last = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
  assert.deepEqual(last.to, ['cust@example.com']);
  assert.ok(!last.html.includes('<script>'));
  assert.match(last.html, /&lt;script&gt;/);
});

test('customer email is skipped without an address and never throws on bad data', async (t) => {
  const fetchMock = t.mock.method(global, 'fetch', okFetch());
  t.mock.method(console, 'error', () => {});
  assert.equal((await notify.customer({ ...booking, contactEmail: null }, 'paid')).skipped, true);
  assert.equal((await notify.customer({ contactEmail: 'x@example.com' }, 'confirmed')).sent, false); // missing pickup etc.
  assert.equal((await notify.customer(booking, 'nope')).sent, false);
  assert.equal(fetchMock.mock.calls.length, 0);
});

test('admin alerts go to all ADMIN_ALERT_EMAIL addresses', async (t) => {
  const fetchMock = t.mock.method(global, 'fetch', okFetch());
  await notify.adminNewBooking(booking, { name: 'Asha', phone: '9876543210' });
  await notify.adminPartnerEnquiry({ name: 'N', organisation: 'Hotel X', email: 'h@x.com' });
  const tos = fetchMock.mock.calls.map((c) => JSON.parse(c.arguments[1].body).to);
  assert.deepEqual(tos, [['a@example.com', 'b@example.com'], ['a@example.com', 'b@example.com']]);
});

test('partners.submit still succeeds when the alert email fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  t.mock.method(global, 'fetch', async () => { throw new Error('boom'); });
  t.mock.method(PartnerEnquiry, 'create', async (p) => ({ _id: 'e1', ...p, status: 'new' }));
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { this.body = d; return this; } };
  await partnersCtrl.submit({ body: { name: 'Asha K', organisation: 'Hotel X', email: 'h@x.com' } }, res);
  assert.equal(res.statusCode, 201);
});

test('production warns loudly when Cloudinary is missing, and only in production', () => {
  const prod = { isProd: true, RESEND_API_KEY: 'k', ADMIN_ALERT_EMAILS: ['a@x.com'], PUBLIC_BASE_URL_SET: true };
  const w = startupWarnings(prod, { cloudinaryConfigured: false });
  assert.equal(w.length, 1);
  assert.match(w[0], /CLOUDINARY IS NOT CONFIGURED/);
  assert.match(w[0], /LOST/);
  assert.deepEqual(startupWarnings(prod, { cloudinaryConfigured: true }), []);
  assert.deepEqual(startupWarnings({ ...prod, isProd: false }, { cloudinaryConfigured: false }), []);
});

test('seed refuses to run in production unless --force', () => {
  assert.match(seedBlockedReason('production', []), /Refusing/);
  assert.equal(seedBlockedReason('production', ['--force']), null);
  assert.equal(seedBlockedReason('development', []), null);
  assert.equal(seedBlockedReason(undefined, []), null);
});

test('make-admin parses args and creates or promotes users', async () => {
  assert.deepEqual(parseArgs(['9876543210', 'Asha', 'K']), { phone: '9876543210', name: 'Asha K' });
  assert.deepEqual(parseArgs(['9876543210']), { phone: '9876543210', name: null });
  assert.throws(() => parseArgs([]), /Usage/);
  assert.throws(() => parseArgs(['12345']), /Usage/);
  assert.throws(() => parseArgs(['1234567890']), /Usage/); // must start 6-9

  const created = [];
  const NewUsers = { findOne: async () => null, create: async (d) => { created.push(d); return d; } };
  const r1 = await makeAdmin(NewUsers, { phone: '9876543210', name: null });
  assert.equal(r1.created, true);
  assert.equal(created[0].role, 'admin');

  let saved = 0;
  const existing = { phone: '9876543210', name: 'Old', role: 'customer', async save() { saved++; } };
  const r2 = await makeAdmin({ findOne: async () => existing }, { phone: '9876543210', name: 'New' });
  assert.equal(r2.created, false);
  assert.equal(existing.role, 'admin');
  assert.equal(existing.name, 'New');
  assert.equal(saved, 1);
  const r3 = await makeAdmin({ findOne: async () => existing }, { phone: '9876543210', name: null });
  assert.equal(r3.changed, false);
  assert.equal(saved, 1);
});

test('site router serves robots.txt, sitemap.xml, contact page, canonical URL and a friendly 404', async (t) => {
  assert.match(robotsTxt('https://x.com'), /Sitemap: https:\/\/x\.com\/sitemap\.xml/);
  assert.match(sitemapXml('https://x.com'), /<loc>https:\/\/x\.com\/contact<\/loc>/);

  const app = express();
  const site = createSiteRouter({ root: path.resolve(__dirname, '..', '..'), baseUrl: 'https://www.example.com' });
  app.use(site.router);
  app.use(site.notFoundPage);
  const server = http.createServer(app).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, accept = 'text/html') => fetch(base + p, { headers: { Accept: accept } });

  const robots = await (await get('/robots.txt')).text();
  assert.match(robots, /Disallow: \/admin/);
  assert.match(robots, /Sitemap: https:\/\/www\.example\.com\/sitemap\.xml/);
  const map = await (await get('/sitemap.xml')).text();
  assert.match(map, /<loc>https:\/\/www\.example\.com\/legal<\/loc>/);

  const home = await get('/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /og:title/);
  assert.match(html, /rel="canonical" href="https:\/\/www\.example\.com\/"/);
  assert.ok(!html.includes('%%PUBLIC_BASE_URL%%'));
  assert.ok(!/Karthik S\./.test(html), 'invented testimonials must be gone');

  assert.equal((await get('/contact')).status, 200);
  const legal = await (await get('/legal')).text();
  assert.match(legal, /id="service-delivery"/);
  assert.match(legal, /id="grievance"/);

  const missing = await get('/no-such-page');
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /find that page/);
  const json = await get('/no-such-page', 'application/json');
  assert.equal(json.status, 404);
  assert.equal((await json.json()).error.code, 'NOT_FOUND');
});

test('every page links Contact, Terms, Privacy, Refund and Service & Delivery in its footer', () => {
  const fs = require('node:fs');
  const root = path.resolve(__dirname, '..', '..');
  for (const page of ['index.html', 'legal.html', 'contact.html', '404.html', 'admin.html', 'captain.html']) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    for (const href of ['/contact"', '/legal#terms"', '/legal#privacy"', '/legal#cancellation"', '/legal#service-delivery"']) {
      assert.ok(html.includes(`href="${href}`), `${page} is missing footer link ${href}`);
    }
  }
});
