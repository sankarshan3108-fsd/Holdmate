/**
 * Production must never show demo data: no demo users (9000000001...),
 * no demo accounts or vehicles created at start-up, and no in-memory
 * fallback when the database is down.
 */
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_that_is_over_32_characters_long';

const test = require('node:test');
const assert = require('node:assert/strict');
const env = require('../src/config/env');
const memStore = require('../src/models/memStore');
const requireDb = require('../src/middleware/requireDb');
const { ensureDemoBootstrap } = require('../src/seed/ensureDemo');
const { User, Vehicle } = require('../src/models');
const growth = require('../src/services/growth.service');
const settings = require('../src/services/settings.service');
const { RATES, LIMITS } = require('../src/config/pricing');
const { simulateDb } = require('./helpers/db');

function asProduction(t) {
  const prev = env.isProd;
  env.isProd = true;
  t.after(() => { env.isProd = prev; });
}

test('in production the demo users are never found, even with the database down', async (t) => {
  asProduction(t);
  assert.equal(await memStore.findUserByPhone('9000000001', User), null);
  assert.equal(await memStore.findUserByEmail('ops@holdmate.in', User), null);
  assert.equal(await memStore.findUserById('usr_admin_demo', User), null);
  await assert.rejects(() => memStore.createUser({ phone: '9811100099', role: 'customer' }, User), { code: 'DB_UNAVAILABLE' });
});

test('outside production the memory fallback still works for local development', async () => {
  const u = await memStore.findUserByPhone('9000000001', User);
  assert.equal(u && u.role, 'admin');
});

test('production API answers 503 while the database is down (health check excepted)', (t) => {
  asProduction(t);
  const out = { headers: {} };
  const res = { set(k, v) { out.headers[k] = v; }, status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } };
  let passed = false;
  requireDb({ path: '/bookings' }, res, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(out.status, 503);
  assert.equal(out.body.error.code, 'DB_UNAVAILABLE');

  let health = false;
  requireDb({ path: '/health' }, res, () => { health = true; });
  assert.equal(health, true);
});

test('start-up never creates demo accounts or vehicles in production, even on an empty database', async (t) => {
  asProduction(t);
  simulateDb(t);
  t.mock.method(growth, 'ensureEcosystemSeeded', async () => {});
  t.mock.method(User, 'countDocuments', async () => 0);
  t.mock.method(Vehicle, 'countDocuments', async () => 0);
  let created = 0;
  t.mock.method(User, 'create', async () => { created += 1; return { _id: 'x' }; });
  t.mock.method(Vehicle, 'create', async () => { created += 1; return { _id: 'v' }; });
  assert.equal(await ensureDemoBootstrap(), false);
  assert.equal(created, 0);
});

test('an empty settings collection means today\'s prices and limits', () => {
  const d = settings.defaults();
  assert.deepEqual(d.rates, RATES);
  assert.equal(d.limits.cancelBeforeMinutes, LIMITS.cancelBeforeMinutes);
  assert.equal(d.limits.maxHours, LIMITS.maxHours);
  assert.equal(settings.vehicleFor({ serviceType: 'standard', bags: 2, weightKg: 15 }), 'bike');
  assert.equal(settings.vehicleFor({ serviceType: 'standard', bags: 3, weightKg: 16 }), 'auto');
});
