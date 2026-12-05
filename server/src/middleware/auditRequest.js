/**
 * Express middleware that assigns a unique request ID, captures client session ID,
 * and records an immutable HTTP audit log entry for API requests (mutations, auth, errors, tracking).
 */
const crypto = require('crypto');
const audit = require('../services/audit.service');
const { BOOKING_ID_RE } = require('../utils/ids');

const SKIP_GET_PREFIXES = ['/api/health', '/api/admin/logs', '/api/places'];

function extractBookingId(req) {
  const candidates = [
    req.params && (req.params.bookingId || req.params.id),
    req.body && req.body.bookingId,
    req.query && req.query.bookingId
  ];
  for (const c of candidates) {
    if (typeof c === 'string') {
      const up = c.trim().toUpperCase();
      if (BOOKING_ID_RE.test(up)) return up;
    }
  }
  const match = (req.originalUrl || '').match(/HM-[A-Z0-9]{4,8}/i);
  return match ? match[0].toUpperCase() : null;
}

function inferCategory(path) {
  if (path.startsWith('/api/auth')) return 'auth';
  if (path.startsWith('/api/bookings')) return 'booking';
  if (path.startsWith('/api/payments')) return 'payment';
  if (path.startsWith('/api/captain')) return 'captain';
  if (path.startsWith('/api/vehicles')) return 'fleet';
  if (path.startsWith('/api/admin')) return 'admin';
  if (path.startsWith('/api/upload')) return 'upload';
  if (path.startsWith('/api/partners')) return 'partner';
  if (path.startsWith('/api/quote')) return 'quote';
  if (path.startsWith('/api/track')) return 'gps';
  if (path.startsWith('/api/telemetry')) return 'client_ui';
  return 'system';
}

function auditRequest(req, res, next) {
  const start = Date.now();
  req.requestId = 'req_' + crypto.randomBytes(5).toString('hex');
  const sessionHeader = req.headers && req.headers['x-hm-session'];
  req.clientSessionId = typeof sessionHeader === 'string' && sessionHeader.trim() ? sessionHeader.trim().slice(0, 120) : null;
  res.setHeader('X-Request-Id', req.requestId);

  res.on('finish', () => {
    const url = req.originalUrl || req.url || '';
    if (!url.startsWith('/api')) return;

    // Telemetry batches record their own client events; only log failed telemetry calls
    if (url.startsWith('/api/telemetry') && res.statusCode < 400) return;

    // Skip noisy read-only health/places/log-viewer polls unless they errored
    if (req.method === 'GET' && res.statusCode < 400 && SKIP_GET_PREFIXES.some((p) => url.startsWith(p))) {
      return;
    }

    const durationMs = Date.now() - start;
    const statusCode = res.statusCode;
    const errInfo = res.locals && res.locals.errorInfo;
    const severity = statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info';
    const category = errInfo && statusCode >= 500 ? 'error' : inferCategory(url.split('?')[0]);
    const bookingId = extractBookingId(req);

    audit.recordFromReq(req, {
      source: url.startsWith('/api/payments/razorpay/webhook') ? 'webhook' : 'server',
      category,
      action: `http.${req.method.toLowerCase()}`,
      severity,
      message: errInfo
        ? `${req.method} ${url.split('?')[0]} -> ${statusCode} (${errInfo.code || 'ERROR'}: ${errInfo.message})`
        : `${req.method} ${url.split('?')[0]} -> ${statusCode} (${durationMs}ms)`,
      bookingId,
      request: audit.requestMeta(req, { statusCode, durationMs }),
      metadata: errInfo ? { error: errInfo } : undefined
    });
  });

  next();
}

module.exports = auditRequest;
