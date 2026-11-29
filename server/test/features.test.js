const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';

const qr = require('../../js/qr');
const uploadSvc = require('../src/services/upload.service');
const captainCtrl = require('../src/controllers/captain.controller');
const partnersCtrl = require('../src/controllers/partners.controller');
const { Booking, PartnerEnquiry } = require('../src/models');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; }
  };
}

function makeQuery(doc) {
  return {
    select() { return this; },
    populate() { return this; },
    sort() { return this; },
    limit() { return this; },
    then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); }
  };
}

test('QR encoder generates ISO/IEC 18004 compliant matrices, valid RS ECC, and SVG output', () => {
  const short = qr.encodeQr('HM-4821:4821');
  assert.equal(short.version, 1);
  assert.equal(short.size, 21);
  assert.equal(short.codewords.length, 26); // V1-M: 16 data + 10 EC

  // Verify Reed-Solomon EC codewords match rsRemainder of data slice
  const dataPart = short.codewords.subarray(0, 16);
  const ecPart = short.codewords.subarray(16);
  assert.deepEqual(ecPart, qr.rsRemainder(dataPart, 10));

  // Verify finder pattern corners and dark module at (4*V + 9, 8)
  assert.equal(short.grid[0][0], 1);
  assert.equal(short.grid[3][3], 1);
  assert.equal(short.grid[1][1], 0);
  assert.equal(short.grid[0][20], 1);
  assert.equal(short.grid[20][0], 1);
  assert.equal(short.grid[4 * short.version + 9][8], 1);

  // Verify Byte mode header (0100) + length (12) in first 12 bits of data codewords
  const mode = (short.codewords[0] >>> 4) & 0xf;
  const len = ((short.codewords[0] & 0xf) << 4) | ((short.codewords[1] >>> 4) & 0xf);
  assert.equal(mode, 0b0100);
  assert.equal(len, 12);

  // Multi-version scaling (V3 & V4 multi-block)
  const med = qr.encodeQr('https://holdmate.in/track/HM-4821');
  assert.equal(med.version, 3);
  assert.equal(med.size, 29);

  const svg = qr.qrSvg('HM-4821:4821', 2);
  assert.match(svg, /^<svg viewBox="0 0 25 25"/);
  assert.match(svg, /<path d="M/);
});

test('upload.service detects JPEG/PNG/WebP magic bytes and rejects invalid or oversized buffers', async () => {
  const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const fakeWebp = Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'ascii');

  assert.deepEqual(uploadSvc.detectImageType(fakeJpg), { ext: 'jpg', mime: 'image/jpeg' });
  assert.deepEqual(uploadSvc.detectImageType(fakePng), { ext: 'png', mime: 'image/png' });
  assert.deepEqual(uploadSvc.detectImageType(fakeWebp), { ext: 'webp', mime: 'image/webp' });
  assert.equal(uploadSvc.detectImageType(Buffer.from('<html>not an image</html>')), null);

  await assert.rejects(() => uploadSvc.saveSealPhoto(Buffer.from('not-an-image-at-all'), 'HM-4821'), { code: 'BAD_IMAGE' });
  await assert.rejects(() => uploadSvc.saveSealPhoto(Buffer.alloc(uploadSvc.MAX_BYTES + 1), 'HM-4821'), { code: 'FILE_TOO_LARGE' });

  const saved = await uploadSvc.saveSealPhoto(fakePng, 'HM-9999');
  assert.equal(saved.storage, 'local');
  assert.match(saved.url, /^\/uploads\/seals\/HM-9999-.*\.png$/);

  const diskPath = path.join(uploadSvc.LOCAL_DIR, path.basename(saved.url));
  const diskData = await fs.readFile(diskPath);
  assert.deepEqual(diskData, fakePng);
  await fs.unlink(diskPath);
});

test('captain.uploadPhoto attaches uploaded photo URL to own booking and enforces limit', async (t) => {
  const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
  const booking = {
    bookingId: 'HM-4821',
    status: 'booked',
    vehicle: { _id: 'v1', code: 'HM-01', captain: 'cap1' },
    photos: [],
    async save() { return this; }
  };
  t.mock.method(Booking, 'findOne', () => makeQuery(booking));

  const res = mockRes();
  await captainCtrl.uploadPhoto({ params: { id: 'HM-4821' }, body: fakeJpg, user: { _id: 'cap1', role: 'captain' } }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.ok, true);
  assert.equal(booking.photos.length, 1);

  // Clean up test upload file
  await fs.unlink(path.join(uploadSvc.LOCAL_DIR, path.basename(res.body.url)));

  // Reject when 10 photos already attached
  booking.photos = new Array(10).fill('/uploads/seals/existing.jpg');
  await assert.rejects(
    () => captainCtrl.uploadPhoto({ params: { id: 'HM-4821' }, body: fakeJpg, user: { _id: 'cap1', role: 'captain' } }, mockRes()),
    { code: 'TOO_MANY_PHOTOS' }
  );
});

test('partners controller saves enquiries and allows admin status updates', async (t) => {
  const createdDoc = {
    _id: '507f1f77bcf86cd799439022',
    name: 'Priya Nair',
    organisation: 'Residency Towers',
    email: 'priya@example.com',
    status: 'new',
    notes: '',
    createdAt: new Date(),
    async save() { return this; }
  };

  t.mock.method(PartnerEnquiry, 'create', async (payload) => ({ ...createdDoc, ...payload }));
  t.mock.method(PartnerEnquiry, 'find', () => makeQuery([createdDoc]));
  t.mock.method(PartnerEnquiry, 'findById', async () => createdDoc);

  const subRes = mockRes();
  await partnersCtrl.submit({ body: { name: 'Priya Nair', organisation: 'Residency Towers', email: 'priya@example.com' } }, subRes);
  assert.equal(subRes.statusCode, 201);
  assert.equal(subRes.body.ok, true);
  assert.equal(subRes.body.enquiry.organisation, 'Residency Towers');

  const listRes = mockRes();
  await partnersCtrl.listAdmin({ query: {} }, listRes);
  assert.equal(listRes.body.enquiries.length, 1);

  const updRes = mockRes();
  await partnersCtrl.updateAdmin({ params: { id: createdDoc._id }, body: { status: 'contacted', notes: 'Called hotel desk' } }, updRes);
  assert.equal(updRes.body.enquiry.status, 'contacted');
  assert.equal(updRes.body.enquiry.notes, 'Called hotel desk');
});
