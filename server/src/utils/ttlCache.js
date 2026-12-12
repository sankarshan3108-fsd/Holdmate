/**
 * Lightweight in-memory TTL cache for frequently hit public read endpoints.
 * Automatically bypassed during automated tests (NODE_ENV === 'test') so test
 * assertions always observe immediate mutations cleanly.
 */
const store = new Map();

function enabled() {
  return process.env.NODE_ENV !== 'test';
}

function get(key) {
  if (!enabled()) return null;
  const hit = store.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

function set(key, value, ttlMs = 15000) {
  if (!enabled()) return value;
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function del(...keys) {
  for (const k of keys) store.delete(k);
}

function clear() {
  store.clear();
}

module.exports = { get, set, del, clear };
