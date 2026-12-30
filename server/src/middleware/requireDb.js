/**
 * In production the API never falls back to the in-memory demo store. If
 * MongoDB is not connected, every API call except /api/health gets a 503
 * until it reconnects. Development and tests keep the memory fallback.
 */
const mongoose = require('mongoose');
const env = require('../config/env');

module.exports = function requireDb(req, res, next) {
  if (!env.isProd || mongoose.connection.readyState === 1 || req.path === '/health') return next();
  res.set('Retry-After', '30');
  return res.status(503).json({ error: { message: 'HoldMate is reconnecting to its database. Please try again in a minute.', code: 'DB_UNAVAILABLE' } });
};
