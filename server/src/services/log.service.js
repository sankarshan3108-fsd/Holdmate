/**
 * Audit & WhatsApp notification logging service.
 * Persists logs to MongoDB (ActivityLog) when connected and maintains a bounded
 * in-memory ring buffer fallback so Admin Logs still work when DB is offline.
 */
const mongoose = require('mongoose');
const { ActivityLog } = require('../models');

const MAX_MEM_LOGS = 200;
const memLogs = [];

const CATEGORIES = ['whatsapp', 'booking', 'payment', 'handover', 'fleet', 'auth', 'system'];
const LEVELS = ['info', 'warn', 'error'];

function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

function normalizeEntry(entry = {}) {
  const category = CATEGORIES.includes(entry.category) ? entry.category : 'system';
  const level = LEVELS.includes(entry.level) ? entry.level : 'info';
  const actor = entry.actor
    ? {
        id: entry.actor._id ? String(entry.actor._id) : entry.actor.id ? String(entry.actor.id) : undefined,
        name: entry.actor.name ? String(entry.actor.name).slice(0, 80) : undefined,
        role: entry.actor.role ? String(entry.actor.role).slice(0, 30) : undefined
      }
    : undefined;

  return {
    category,
    level,
    action: String(entry.action || 'event').slice(0, 80),
    bookingId: entry.bookingId ? String(entry.bookingId).trim().toUpperCase().slice(0, 24) : undefined,
    phone: entry.phone ? String(entry.phone).trim().slice(0, 20) : undefined,
    actor,
    summary: String(entry.summary || entry.action || 'Event recorded').slice(0, 300),
    message: entry.message ? String(entry.message).slice(0, 4000) : undefined,
    meta: entry.meta || undefined
  };
}

function logView(doc) {
  return {
    id: String(doc._id || doc.id || ''),
    category: doc.category || 'system',
    level: doc.level || 'info',
    action: doc.action,
    bookingId: doc.bookingId || null,
    phone: doc.phone || null,
    actor: doc.actor && (doc.actor.name || doc.actor.role) ? doc.actor : null,
    summary: doc.summary,
    message: doc.message || '',
    meta: doc.meta || null,
    createdAt: doc.createdAt || new Date()
  };
}

async function recordLog(entry) {
  const payload = normalizeEntry(entry);
  const memItem = {
    _id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ...payload,
    createdAt: new Date()
  };
  memLogs.unshift(memItem);
  if (memLogs.length > MAX_MEM_LOGS) memLogs.length = MAX_MEM_LOGS;

  if (isDbConnected()) {
    try {
      const saved = await ActivityLog.create(payload);
      return logView(saved);
    } catch (err) {
      console.warn('[log] DB write skipped:', err.message);
    }
  }
  return logView(memItem);
}

function matchesSearch(doc, q) {
  if (!q) return true;
  const s = q.toLowerCase();
  return [
    doc.summary,
    doc.action,
    doc.bookingId,
    doc.phone,
    doc.message,
    doc.actor && doc.actor.name,
    doc.actor && doc.actor.role
  ].some((val) => val && String(val).toLowerCase().includes(s));
}

async function listLogs({ category, level, bookingId, q, page = 1, limit = 50 } = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));

  if (isDbConnected()) {
    try {
      const filter = {};
      if (category && CATEGORIES.includes(category)) filter.category = category;
      if (level && LEVELS.includes(level)) filter.level = level;
      if (bookingId) filter.bookingId = String(bookingId).trim().toUpperCase();
      if (q && q.trim()) {
        const rx = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        filter.$or = [
          { summary: rx },
          { action: rx },
          { bookingId: rx },
          { phone: rx },
          { message: rx },
          { 'actor.name': rx }
        ];
      }

      const [items, total, countsAgg] = await Promise.all([
        ActivityLog.find(filter)
          .sort({ createdAt: -1 })
          .skip((safePage - 1) * safeLimit)
          .limit(safeLimit)
          .lean(),
        ActivityLog.countDocuments(filter),
        ActivityLog.aggregate([{ $group: { _id: '$category', n: { $sum: 1 } } }])
      ]);

      const counts = { all: 0 };
      CATEGORIES.forEach((c) => { counts[c] = 0; });
      (countsAgg || []).forEach((c) => {
        if (c && c._id) {
          counts[c._id] = c.n;
          counts.all += c.n;
        }
      });

      return { total, page: safePage, limit: safeLimit, counts, source: 'mongodb', logs: items.map(logView) };
    } catch (err) {
      console.warn('[log] DB read fallback to memory:', err.message);
    }
  }

  const filtered = memLogs.filter((item) => {
    if (category && item.category !== category) return false;
    if (level && item.level !== level) return false;
    if (bookingId && item.bookingId !== String(bookingId).trim().toUpperCase()) return false;
    return matchesSearch(item, q && q.trim());
  });

  const counts = { all: memLogs.length };
  CATEGORIES.forEach((c) => { counts[c] = 0; });
  memLogs.forEach((m) => { counts[m.category] = (counts[m.category] || 0) + 1; });

  const slice = filtered.slice((safePage - 1) * safeLimit, safePage * safeLimit);
  return { total: filtered.length, page: safePage, limit: safeLimit, counts, source: 'memory', logs: slice.map(logView) };
}

module.exports = { recordLog, listLogs, CATEGORIES, LEVELS, memLogs };
