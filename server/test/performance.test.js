process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(32);

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const zlib = require('node:zlib');
const express = require('express');

const compress = require('../src/middleware/compress');
const ttlCache = require('../src/utils/ttlCache');
const { Booking, Vehicle } = require('../src/models');

test('compress middleware gzips >=1KB JSON/text and large streamed static files (>64KB) without stalling', async () => {
  const app = express();
  app.use(compress);
  const largePayload = { items: Array.from({ length: 80 }, (_, i) => ({ id: i, text: 'HoldMate Coimbatore smart locker corridor' })) };
  const rootDir = path.resolve(__dirname, '..', '..');

  app.get('/large', (req, res) => {
    res.setHeader('ETag', '"strong-123"');
    res.json(largePayload);
  });
  app.get('/tiny', (req, res) => {
    res.json({ ok: true });
  });
  app.get('/index-stream', (req, res) => {
    res.sendFile(path.join(rootDir, 'index.html'));
  });
  // A generated stylesheet over 100 KB, so the test doesn't depend on the size of any real site file
  const bigCss = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hm-compress-')), 'big.css');
  fs.writeFileSync(bigCss, Array.from({ length: 2600 }, (_, i) => `.hm-rule-${i} { color: #017869; margin: ${i % 40}px; }`).join('\n'));
  app.get('/css-stream', (req, res) => {
    res.sendFile(bigCss);
  });

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  const request = (urlPath, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port, path: urlPath, headers: { 'Accept-Encoding': 'gzip', ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.setTimeout(3000, () => req.destroy(new Error(`Timeout fetching ${urlPath}`)));
      req.on('error', reject);
    });

  try {
    const largeRes = await request('/large');
    assert.equal(largeRes.status, 200);
    assert.equal(largeRes.headers['content-encoding'], 'gzip');
    assert.match(largeRes.headers.vary || '', /Accept-Encoding/i);
    assert.equal(largeRes.headers.etag, 'W/"strong-123"');
    const decoded = JSON.parse(zlib.gunzipSync(largeRes.body).toString('utf8'));
    assert.equal(decoded.items.length, 80);

    const tinyRes = await request('/tiny');
    assert.equal(tinyRes.status, 200);
    assert.equal(tinyRes.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(tinyRes.body.toString('utf8')), { ok: true });

    const htmlRes = await request('/index-stream');
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers['content-encoding'], 'gzip');
    const html = zlib.gunzipSync(htmlRes.body).toString('utf8');
    assert.match(html, /HoldMate/);
    assert.match(html, /<\/html>/);

    const cssRes = await request('/css-stream');
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers['content-encoding'], 'gzip');
    const css = zlib.gunzipSync(cssRes.body).toString('utf8');
    assert.ok(css.length > 100000);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('ttlCache caches values outside test env and bypasses cleanly when NODE_ENV=test', () => {
  const prev = process.env.NODE_ENV;
  try {
    assert.equal(ttlCache.get('k1'), null);
    ttlCache.set('k1', { n: 1 }, 5000);
    assert.equal(ttlCache.get('k1'), null); // bypassed in test env

    process.env.NODE_ENV = 'development';
    ttlCache.set('k2', { n: 2 }, 5000);
    assert.deepEqual(ttlCache.get('k2'), { n: 2 });
    ttlCache.del('k2');
    assert.equal(ttlCache.get('k2'), null);
  } finally {
    ttlCache.clear();
    process.env.NODE_ENV = prev;
  }
});

test('Booking and Vehicle schemas register performance indexes for sealNumber, user timeline, and fleet queries', () => {
  const bIndexes = Booking.schema.indexes().map(([spec]) => Object.keys(spec).join(','));
  assert.ok(bIndexes.includes('createdAt'));
  assert.ok(bIndexes.includes('user,createdAt'));
  assert.ok(bIndexes.includes('status,createdAt'));
  assert.ok(bIndexes.includes('vehicle,status,pickupTime,holdUntil'));
  assert.ok(bIndexes.includes('status,collegeCode'));
  assert.equal(Booking.schema.path('sealNumber').options.index, true);

  const vIndexes = Vehicle.schema.indexes().map(([spec]) => Object.keys(spec).join(','));
  assert.ok(vIndexes.includes('type,status'));
});
