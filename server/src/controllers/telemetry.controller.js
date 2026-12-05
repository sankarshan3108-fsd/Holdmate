/**
 * Client & user webpage telemetry ingestion controller.
 * Receives batched UI interactions, page views, route checks, quotes, and JS errors.
 */
const audit = require('../services/audit.service');

exports.ingestBatch = async (req, res) => {
  let payload = req.body;
  // Support navigator.sendBeacon (which may arrive as text/plain JSON string)
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch (e) {
      return res.status(400).json({ error: { message: 'Invalid telemetry JSON payload.', code: 'BAD_JSON' } });
    }
  }

  const events = Array.isArray(payload && payload.events)
    ? payload.events
    : Array.isArray(payload)
      ? payload
      : payload && payload.action
        ? [payload]
        : [];

  if (!events.length) {
    return res.json({ ok: true, accepted: 0 });
  }

  const result = await audit.recordBatch(events, req);
  res.status(202).json({ ok: true, ...result });
};
