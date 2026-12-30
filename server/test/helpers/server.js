/**
 * Test helper: starts the real HoldMate server in a child process on a free
 * port, in memory mode (no MongoDB, Redis or external services), and gives
 * tests HTTP, login and Socket.IO helpers. Login codes come from the console
 * SMS provider's output, exactly as a developer reads them locally.
 */
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** opts.env overrides the defaults below (e.g. a real MONGODB_URI); opts.headers go on every request. */
async function startServer(opts = {}) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'test',
    // An address nothing listens on, so the server stays in memory mode
    MONGODB_URI: 'mongodb://127.0.0.1:9/holdmate_e2e',
    JWT_SECRET: 'e2e_test_secret_that_is_definitely_longer_than_32_chars',
    SMS_PROVIDER: 'console',
    REDIS_URL: '',
    CLOUDINARY_CLOUD_NAME: '', CLOUDINARY_API_KEY: '', CLOUDINARY_API_SECRET: '',
    RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: '',
    RESEND_API_KEY: '', ENABLE_QUICK_ROLE: '',
    ...(opts.env || {})
  };
  const child = spawn(process.execPath, ['src/index.js'], { cwd: path.resolve(__dirname, '..', '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const base = `http://127.0.0.1:${port}`;

  // Memory mode waits ~5 s for the unreachable database first, and parallel test files slow start-up further
  for (let i = 0; i < (opts.startupMs || 45000) / 100; i++) {
    if (/HoldMate running at/.test(out)) break;
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${out}`);
    await sleep(100);
  }
  if (!/HoldMate running at/.test(out)) {
    child.kill(); // never leave a half-started server keeping the test run alive
    throw new Error(`Server did not start:\n${out}`);
  }

  async function api(method, urlPath, { token, body, headers = {}, raw } = {}) {
    const res = await fetch(base + '/api' + urlPath, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}), ...headers },
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty body */ }
    return { status: res.status, body: data };
  }

  /** Sign in with mobile OTP, reading the code from the server output. Returns { token, user }. */
  async function login(phone, name) {
    const before = out.length;
    const r = await api('POST', '/auth/request-otp', { body: { phone } });
    if (r.status !== 200) throw new Error(`request-otp ${phone}: ${r.status} ${JSON.stringify(r.body)}`);
    let code = null;
    for (let i = 0; i < 50 && !code; i++) {
      const m = out.slice(before).match(new RegExp(`OTP for ${phone}[^\\n]*\\n[^\\d]*(\\d{6})`));
      if (m) code = m[1];
      else await sleep(50);
    }
    if (!code) throw new Error(`No OTP printed for ${phone}`);
    const v = await api('POST', '/auth/verify-otp', { body: { phone, otp: code, ...(name ? { name } : {}) } });
    if (v.status !== 200) throw new Error(`verify-otp ${phone}: ${v.status} ${JSON.stringify(v.body)}`);
    return { token: v.body.token, user: v.body.user };
  }

  /** A Socket.IO client signed in as a user (joined to their portal rooms). */
  async function socketFor(token) {
    const { io } = require('socket.io-client');
    const socket = io(base, { transports: ['websocket'], auth: { token }, reconnection: false, forceNew: true });
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    const joined = await socket.timeout(3000).emitWithAck('portal:join', token);
    if (!joined || !joined.ok) throw new Error('portal:join failed');
    return socket;
  }

  /** Resolve with the first payload of `event` that matches, or reject after a timeout. */
  function waitFor(socket, event, match = () => true, ms = 4000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { socket.off(event, on); reject(new Error(`Timed out waiting for ${event}`)); }, ms);
      function on(p) { if (match(p)) { clearTimeout(t); socket.off(event, on); resolve(p); } }
      socket.on(event, on);
    });
  }

  async function stop() {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((r) => { child.once('exit', r); setTimeout(r, 3000); });
    }
  }

  return { base, api, login, socketFor, waitFor, stop, output: () => out };
}

/** A booking body for one of the four weight ranges, picked up in `inHours`. */
function bookingBody({ range = 'auto', inHours = 3, holdHours = 4 } = {}) {
  const reps = { bike: [1, 5], auto: [3, 16], van: [9, 81], truck: [21, 251] };
  const p = new Date(Date.now() + inHours * 3600e3);
  const d = new Date(p.getTime() + holdHours * 3600e3);
  return {
    serviceType: 'standard',
    pickup: { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 },
    drop: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    pickupTime: p.toISOString(),
    dropTime: d.toISOString(),
    bags: reps[range][0],
    weightKg: reps[range][1]
  };
}

/** The smallest valid JPEG (1x1 pixel), enough for the photo upload checks. */
const TINY_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

module.exports = { startServer, bookingBody, TINY_JPEG };
