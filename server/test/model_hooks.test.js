/**
 * Mongoose middleware must work with the installed Mongoose version
 * (Mongoose 9 hooks no longer receive a next() callback). These run the
 * hooks without a database, so memory-mode tests cannot hide a break.
 */
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_that_is_over_32_characters_long';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { Booking, AuditLog, User } = require('../src/models');

test('Booking validation fills holdUntil and holdHours from the pickup and drop-off times', async () => {
  const pickupTime = new Date(Date.now() + 3600e3);
  const dropTime = new Date(pickupTime.getTime() + 5 * 3600e3);
  const b = new Booking({ bookingId: 'HM-HOOK1', user: new mongoose.Types.ObjectId(), serviceType: 'standard', pickup: { name: 'A', lat: 11, lng: 76.96 }, pickupTime, dropTime });
  await b.validate().catch((err) => { if (/next is not a function/.test(err.message)) throw err; });
  assert.equal(+b.holdUntil, +dropTime);
  assert.equal(b.holdHours, 5);
});

test('AuditLog stays append-only', async () => {
  await assert.rejects(() => AuditLog.updateMany({}, { $set: { message: 'x' } }), { message: /append-only/i });
  await assert.rejects(() => AuditLog.findOneAndDelete({}), { message: /append-only/i });
});

test('User password hashing hook runs on save', async () => {
  const hook = User.schema.s.hooks._pres.get('save') || [];
  assert.ok(hook.length > 0, 'User has a pre-save hook');
  hook.forEach((h) => assert.ok(h.fn.length === 0, 'pre-save hook takes no next() argument'));
});
