/**
 * Optional Redis integration for horizontal scaling (rate-limit-redis + @socket.io/redis-adapter).
 * When REDIS_URL is unset, the server runs in single-instance in-memory mode.
 */
const env = require('../config/env');

let client = null;
let pubClient = null;
let subClient = null;
let connected = false;

function optionalRequire(name) {
  try {
    return require(name);
  } catch (err) {
    if (err.code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
}

async function initRedis() {
  if (!env.REDIS_URL) return { enabled: false };
  const redisPkg = optionalRequire('redis');
  if (!redisPkg) {
    console.warn('[redis] REDIS_URL is set, but npm package "redis" is not installed. Falling back to in-memory stores.');
    return { enabled: false };
  }

  client = redisPkg.createClient({ url: env.REDIS_URL });
  client.on('error', (err) => console.error('[redis] client error:', err.message));
  await client.connect();

  pubClient = client.duplicate();
  subClient = client.duplicate();
  pubClient.on('error', (err) => console.error('[redis] pub error:', err.message));
  subClient.on('error', (err) => console.error('[redis] sub error:', err.message));
  await Promise.all([pubClient.connect(), subClient.connect()]);

  connected = true;
  console.log('[redis] connected for distributed rate limits & Socket.IO');
  return { enabled: true };
}

function createRateLimitStore(prefix = 'hm:rl:') {
  if (!env.REDIS_URL || !client) return undefined;
  const mod = optionalRequire('rate-limit-redis');
  if (!mod || !mod.RedisStore) {
    console.warn('[redis] Install "rate-limit-redis" to share rate limits across instances.');
    return undefined;
  }
  const { RedisStore } = mod;
  return new RedisStore({
    prefix,
    sendCommand: (...args) => client.sendCommand(args)
  });
}

function attachSocketAdapter(io) {
  if (!env.REDIS_URL || !pubClient || !subClient) return false;
  const mod = optionalRequire('@socket.io/redis-adapter');
  if (!mod || !mod.createAdapter) {
    console.warn('[redis] Install "@socket.io/redis-adapter" to share Socket.IO rooms across instances.');
    return false;
  }
  io.adapter(mod.createAdapter(pubClient, subClient));
  return true;
}

async function closeRedis() {
  connected = false;
  await Promise.all([
    client && client.isOpen ? client.quit().catch(() => {}) : null,
    pubClient && pubClient.isOpen ? pubClient.quit().catch(() => {}) : null,
    subClient && subClient.isOpen ? subClient.quit().catch(() => {}) : null
  ]);
}

function status() {
  if (!env.REDIS_URL) return 'disabled';
  return connected ? 'up' : 'down';
}

module.exports = { initRedis, createRateLimitStore, attachSocketAdapter, closeRedis, status };
