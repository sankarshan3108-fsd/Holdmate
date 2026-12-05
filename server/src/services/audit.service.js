/**
 * Industry-standard immutable Audit & Telemetry service.
 * - Sanitizes secrets (passwords, OTPs, tokens, signatures) before persistence.
 * - Persists permanently to MongoDB AuditLog (zero TTL, append-only).
 * - Buffers & writes NDJSON fallback if MongoDB is temporarily offline, then flushes on reconnect.
 * - Broadcasts live events to authenticated Admin Socket.IO rooms.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { AuditLog } = require('../models');
const { isDbConnected, memAuditLogs } = require('../models/memStore');

const { SOURCES, CATEGORIES, SEVERITIES } = AuditLog;
const SECRET_KEY_RE = /^(password|pass|passwd|otp|otphash|codehash|token|secret|authorization|cookie|set-cookie|razorpay_signature|pin|cvv|mc_key|mc_auth_token|jwt_secret)$/i;
const LOG_DIR = path.resolve(__dirname, '..', '..', 'logs');
const NDJSON_FILE = path.join(LOG_DIR, 'audit-events.ndjson');

const pendingFlush = [];
let logDirReady = false;

function newEventId() {
  return `EVT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function sanitize(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[Truncated]';
  if (value instanceof Date) return value;
  if (typeof value === 'string') return value.length > 4000 ? value.slice(0, 4000) + '…' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = v ? '[REDACTED]' : null;
      } else {
        out[k] = sanitize(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function normalizeCategory(cat) {
  return CATEGORIES.includes(cat) ? cat : 'system';
}

function normalizeSource(src) {
  return SOURCES.includes(src) ? src : 'server';
}

function normalizeSeverity(sev) {
  return SEVERITIES.includes(sev) ? sev : 'info';
}

function actorFromUser(user, fallback = {}) {
  if (!user) {
    return {
      userId: fallback.userId ? String(fallback.userId) : null,
      name: fallback.name || null,
      email: fallback.email || null,
      phone: fallback.phone || null,
      role: fallback.role || 'anonymous'
    };
  }
  return {
    userId: user._id || user.id ? String(user._id || user.id) : null,
    name: user.name || fallback.name || null,
    email: user.email || fallback.email || null,
    phone: user.phone || fallback.phone || null,
    role: user.role || fallback.role || 'customer'
  };
}

function requestMeta(req, extra = {}) {
  if (!req) return undefined;
  const xff = req.headers && req.headers['x-forwarded-for'];
  const ip = (typeof xff === 'string' && xff.split(',')[0].trim()) || req.ip || (req.socket && req.socket.remoteAddress) || null;
  return {
    requestId: req.requestId || extra.requestId || null,
    method: req.method || null,
    path: req.originalUrl || req.path || null,
    statusCode: extra.statusCode !== undefined ? extra.statusCode : null,
    durationMs: extra.durationMs !== undefined ? extra.durationMs : null,
    ip,
    userAgent: (req.headers && req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 300) : null),
    origin: (req.headers && req.headers.origin ? String(req.headers.origin).slice(0, 200) : null)
  };
}

function writeNdjson(doc) {
  if (process.env.NODE_ENV === 'test' || process.env.HOLDMATE_DISABLE_DISK_AUDIT === '1') return;
  try {
    if (!logDirReady) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      logDirReady = true;
    }
    fs.promises.appendFile(NDJSON_FILE, JSON.stringify(doc) + '\n', 'utf8').catch(() => {});
  } catch (e) {
    // non-fatal disk backup error
  }
}

function emitLive(doc) {
  try {
    const realtime = require('./realtime');
    if (realtime && typeof realtime.emitToAdmin === 'function') {
      realtime.emitToAdmin('audit:event', doc);
    }
  } catch (e) {
    // ignore circular/uninitialized realtime
  }
}

function buildEntry(input = {}) {
  const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
  const safeOccurredAt = Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt;

  const target = input.target
    ? {
        type: input.target.type ? String(input.target.type).slice(0, 60) : null,
        id: input.target.id ? String(input.target.id).slice(0, 120) : null,
        label: input.target.label ? String(input.target.label).slice(0, 200) : null
      }
    : undefined;

  const bookingId =
    input.bookingId ||
    (target && target.type === 'booking' ? target.id : null) ||
    null;

  return {
    eventId: input.eventId || newEventId(),
    occurredAt: safeOccurredAt,
    source: normalizeSource(input.source),
    category: normalizeCategory(input.category),
    action: String(input.action || 'system.event').slice(0, 120),
    severity: normalizeSeverity(input.severity),
    message: input.message ? String(input.message).slice(0, 500) : '',
    actor: actorFromUser(null, input.actor || {}),
    ...(target ? { target } : {}),
    bookingId: bookingId ? String(bookingId).toUpperCase().slice(0, 40) : null,
    vehicleCode: input.vehicleCode ? String(input.vehicleCode).toUpperCase().slice(0, 40) : null,
    sessionId: input.sessionId ? String(input.sessionId).slice(0, 120) : null,
    ...(input.request ? { request: sanitize(input.request) } : {}),
    ...(input.page ? { page: sanitize(input.page) } : {}),
    ...(input.changes ? { changes: sanitize(input.changes) } : {}),
    ...(input.metadata !== undefined ? { metadata: sanitize(input.metadata) } : {}),
    immutable: true
  };
}

async function persistEntry(entry) {
  writeNdjson(entry);

  if (isDbConnected()) {
    try {
      const created = await AuditLog.create(entry);
      const plain = created && typeof created.toObject === 'function' ? created.toObject() : entry;
      emitLive(plain);
      return plain;
    } catch (err) {
      // Buffer to memory & retry on next flush so nothing is ever lost
      pendingFlush.push(entry);
    }
  } else {
    pendingFlush.push(entry);
  }

  memAuditLogs.unshift(entry);
  if (memAuditLogs.length > 5000) memAuditLogs.length = 5000;
  emitLive(entry);
  return entry;
}

/** Record an immutable audit/telemetry event. Never throws into caller flows. */
async function record(input) {
  try {
    const entry = buildEntry(input);
    return await persistEntry(entry);
  } catch (err) {
    console.warn('[audit] failed to record event:', err.message);
    return null;
  }
}

/** Record an event enriched with Express request context (actor, IP, UA, requestId, sessionId). */
async function recordFromReq(req, input = {}) {
  const actor = input.actor || actorFromUser(req && req.user, input.actorFallback || {});
  const sessionId = input.sessionId || (req && (req.clientSessionId || (req.headers && req.headers['x-hm-session']))) || null;
  const request = input.request || requestMeta(req, input.requestExtra || {});
  return record({
    ...input,
    actor,
    sessionId,
    request
  });
}

/** Record a batch of client webpage telemetry events efficiently. */
async function recordBatch(events = [], req) {
  if (!Array.isArray(events) || events.length === 0) return { accepted: 0 };
  const baseActor = actorFromUser(req && req.user);
  const baseReq = requestMeta(req);
  const headerSession = req && (req.clientSessionId || (req.headers && req.headers['x-hm-session']));

  const docs = events.slice(0, 50).map((ev) =>
    buildEntry({
      source: 'client',
      category: ev.category || 'client_ui',
      action: ev.action || 'client.event',
      severity: ev.severity || 'info',
      message: ev.message || ev.action || 'Client interaction',
      occurredAt: ev.occurredAt,
      actor: baseActor,
      target: ev.target,
      bookingId: ev.bookingId,
      vehicleCode: ev.vehicleCode,
      sessionId: ev.sessionId || headerSession || null,
      page: ev.page,
      request: {
        ...baseReq,
        path: (ev.page && ev.page.path) || (baseReq && baseReq.path) || null
      },
      metadata: ev.metadata
    })
  );

  docs.forEach((d) => writeNdjson(d));

  if (isDbConnected()) {
    try {
      await AuditLog.insertMany(docs, { ordered: false });
      docs.forEach((d) => emitLive(d));
      return { accepted: docs.length, storage: 'mongodb' };
    } catch (err) {
      // fall through to buffer
    }
  }

  for (const d of docs) {
    pendingFlush.push(d);
    memAuditLogs.unshift(d);
  }
  if (memAuditLogs.length > 5000) memAuditLogs.length = 5000;
  docs.forEach((d) => emitLive(d));
  return { accepted: docs.length, storage: 'buffer' };
}

/** Flush buffered offline events once MongoDB reconnects. */
async function flushPending() {
  if (!isDbConnected() || pendingFlush.length === 0) return 0;
  const batch = pendingFlush.splice(0, pendingFlush.length);
  try {
    await AuditLog.insertMany(batch, { ordered: false });
    return batch.length;
  } catch (err) {
    // Keep non-duplicate failures if DB dropped mid-flush
    if (err && err.code !== 11000) {
      pendingFlush.unshift(...batch);
    }
    return 0;
  }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildMongoFilter(f = {}) {
  const q = {};
  if (f.category) q.category = f.category;
  if (f.source) q.source = f.source;
  if (f.severity) q.severity = f.severity;
  if (f.action) q.action = new RegExp(escapeRegExp(f.action), 'i');
  if (f.bookingId) q.bookingId = String(f.bookingId).trim().toUpperCase();
  if (f.sessionId) q.sessionId = String(f.sessionId).trim();
  if (f.userId) {
    q.$or = [{ 'actor.userId': String(f.userId) }, { 'target.id': String(f.userId) }];
  }
  if (f.from || f.to) {
    q.occurredAt = {};
    if (f.from) {
      const d = new Date(f.from);
      if (!Number.isNaN(d.getTime())) q.occurredAt.$gte = d;
    }
    if (f.to) {
      const d = new Date(f.to);
      if (!Number.isNaN(d.getTime())) q.occurredAt.$lte = d;
    }
    if (Object.keys(q.occurredAt).length === 0) delete q.occurredAt;
  }
  if (f.search) {
    const rx = new RegExp(escapeRegExp(f.search.trim()), 'i');
    const searchOr = [
      { eventId: rx },
      { action: rx },
      { message: rx },
      { bookingId: rx },
      { vehicleCode: rx },
      { sessionId: rx },
      { 'actor.name': rx },
      { 'actor.email': rx },
      { 'actor.phone': rx },
      { 'actor.userId': rx },
      { 'target.id': rx },
      { 'target.label': rx },
      { 'request.path': rx },
      { 'page.path': rx }
    ];
    if (q.$or) {
      q.$and = [{ $or: q.$or }, { $or: searchOr }];
      delete q.$or;
    } else {
      q.$or = searchOr;
    }
  }
  return q;
}

function filterMemLogs(f = {}) {
  const fromMs = f.from ? new Date(f.from).getTime() : null;
  const toMs = f.to ? new Date(f.to).getTime() : null;
  const search = f.search ? f.search.trim().toLowerCase() : '';
  const action = f.action ? f.action.trim().toLowerCase() : '';
  const bookingId = f.bookingId ? f.bookingId.trim().toUpperCase() : '';

  return memAuditLogs.filter((l) => {
    if (f.category && l.category !== f.category) return false;
    if (f.source && l.source !== f.source) return false;
    if (f.severity && l.severity !== f.severity) return false;
    if (action && !(l.action || '').toLowerCase().includes(action)) return false;
    if (bookingId && l.bookingId !== bookingId) return false;
    if (f.sessionId && l.sessionId !== f.sessionId) return false;
    if (f.userId && String(l.actor?.userId) !== String(f.userId) && String(l.target?.id) !== String(f.userId)) return false;
    const t = new Date(l.occurredAt).getTime();
    if (fromMs && !Number.isNaN(fromMs) && t < fromMs) return false;
    if (toMs && !Number.isNaN(toMs) && t > toMs) return false;
    if (search) {
      const hay = [
        l.eventId, l.action, l.message, l.bookingId, l.vehicleCode, l.sessionId,
        l.actor?.name, l.actor?.email, l.actor?.phone, l.actor?.userId,
        l.target?.id, l.target?.label, l.request?.path, l.page?.path
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

async function queryLogs(filters = {}) {
  const page = Math.max(1, parseInt(filters.page || '1', 10));
  const limit = Math.min(500, Math.max(1, parseInt(filters.limit || '50', 10)));

  if (!isDbConnected()) {
    const matched = filterMemLogs(filters).sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt));
    const total = matched.length;
    const logs = matched.slice((page - 1) * limit, page * limit);
    const byCategory = {};
    const bySource = {};
    const bySeverity = {};
    for (const l of matched) {
      byCategory[l.category] = (byCategory[l.category] || 0) + 1;
      bySource[l.source] = (bySource[l.source] || 0) + 1;
      bySeverity[l.severity] = (bySeverity[l.severity] || 0) + 1;
    }
    return {
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
      logs,
      facets: { byCategory, bySource, bySeverity }
    };
  }

  const q = buildMongoFilter(filters);
  const [logs, total, catAgg, srcAgg, sevAgg] = await Promise.all([
    AuditLog.find(q).sort({ occurredAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    AuditLog.countDocuments(q),
    AuditLog.aggregate([{ $match: q }, { $group: { _id: '$category', n: { $sum: 1 } } }]),
    AuditLog.aggregate([{ $match: q }, { $group: { _id: '$source', n: { $sum: 1 } } }]),
    AuditLog.aggregate([{ $match: q }, { $group: { _id: '$severity', n: { $sum: 1 } } }])
  ]);

  const toMap = (arr) => Object.fromEntries((arr || []).map((x) => [x._id || 'unknown', x.n]));
  return {
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
    logs,
    facets: {
      byCategory: toMap(catAgg),
      bySource: toMap(srcAgg),
      bySeverity: toMap(sevAgg)
    }
  };
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

async function exportLogs(filters = {}, format = 'json') {
  const maxRows = Math.min(10000, Math.max(1, parseInt(filters.limit || '5000', 10)));
  let logs;
  if (!isDbConnected()) {
    logs = filterMemLogs(filters)
      .sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt))
      .slice(0, maxRows);
  } else {
    logs = await AuditLog.find(buildMongoFilter(filters))
      .sort({ occurredAt: -1 })
      .limit(maxRows)
      .lean();
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  if (format === 'csv') {
    const header = [
      'eventId', 'occurredAt', 'source', 'category', 'severity', 'action', 'message',
      'actorUserId', 'actorName', 'actorPhone', 'actorEmail', 'actorRole',
      'bookingId', 'vehicleCode', 'sessionId', 'method', 'path', 'statusCode', 'durationMs', 'ip', 'pagePath', 'metadataJson'
    ].join(',');
    const rows = logs.map((l) => [
      l.eventId,
      l.occurredAt ? new Date(l.occurredAt).toISOString() : '',
      l.source,
      l.category,
      l.severity,
      l.action,
      l.message,
      l.actor?.userId,
      l.actor?.name,
      l.actor?.phone,
      l.actor?.email,
      l.actor?.role,
      l.bookingId,
      l.vehicleCode,
      l.sessionId,
      l.request?.method,
      l.request?.path,
      l.request?.statusCode,
      l.request?.durationMs,
      l.request?.ip,
      l.page?.path,
      l.metadata ? JSON.stringify(l.metadata) : ''
    ].map(csvCell).join(','));
    return {
      count: logs.length,
      contentType: 'text/csv; charset=utf-8',
      filename: `holdmate-audit-logs-${stamp}.csv`,
      body: [header, ...rows].join('\n')
    };
  }

  return {
    count: logs.length,
    contentType: 'application/json; charset=utf-8',
    filename: `holdmate-audit-logs-${stamp}.json`,
    body: JSON.stringify({ exportedAt: new Date().toISOString(), count: logs.length, logs }, null, 2)
  };
}

async function getBookingAudit(bookingId, limit = 250) {
  const id = String(bookingId || '').trim().toUpperCase();
  if (!id) return [];
  if (!isDbConnected()) {
    return memAuditLogs
      .filter((l) => l.bookingId === id || (l.target && l.target.id === id))
      .sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt))
      .slice(0, limit);
  }
  return AuditLog.find({ $or: [{ bookingId: id }, { 'target.id': id }] })
    .sort({ occurredAt: -1 })
    .limit(limit)
    .lean();
}

async function getUserAudit(userId, { page = 1, limit = 100 } = {}) {
  const uid = String(userId || '').trim();
  if (!uid) return { total: 0, logs: [] };
  if (!isDbConnected()) {
    const matched = memAuditLogs
      .filter((l) => String(l.actor?.userId) === uid || String(l.target?.id) === uid)
      .sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt));
    return { total: matched.length, logs: matched.slice((page - 1) * limit, page * limit) };
  }
  const q = { $or: [{ 'actor.userId': uid }, { 'target.id': uid }] };
  const [logs, total] = await Promise.all([
    AuditLog.find(q).sort({ occurredAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    AuditLog.countDocuments(q)
  ]);
  return { total, logs };
}

async function getSummary() {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  if (!isDbConnected()) {
    const totalEvents = memAuditLogs.length;
    const last24h = memAuditLogs.filter((l) => new Date(l.occurredAt) >= since24h).length;
    const clientEvents = memAuditLogs.filter((l) => l.source === 'client').length;
    const errors24h = memAuditLogs.filter((l) => new Date(l.occurredAt) >= since24h && (l.severity === 'error' || l.severity === 'critical')).length;
    return { totalEvents, last24h, clientEvents, errors24h, storage: 'memory' };
  }
  const [totalEvents, last24h, clientEvents, errors24h] = await Promise.all([
    AuditLog.countDocuments({}),
    AuditLog.countDocuments({ occurredAt: { $gte: since24h } }),
    AuditLog.countDocuments({ source: 'client' }),
    AuditLog.countDocuments({ occurredAt: { $gte: since24h }, severity: { $in: ['error', 'critical'] } })
  ]);
  return { totalEvents, last24h, clientEvents, errors24h, storage: 'mongodb' };
}

module.exports = {
  record,
  recordFromReq,
  recordBatch,
  flushPending,
  queryLogs,
  exportLogs,
  getBookingAudit,
  getUserAudit,
  getSummary,
  sanitize,
  actorFromUser,
  requestMeta,
  newEventId
};
