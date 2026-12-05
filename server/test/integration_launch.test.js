const test = require('node:test');
const assert = require('node:assert/strict');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';
process.env.ADMIN_ALERT_EMAIL = ' ops1@holdmate.in, ops2@holdmate.in , ';
process.env.PUBLIC_BASE_URL = 'https://holdmate.example.com/';

const env = require('../src/config/env');
const email = require('../src/services/email.service');
const { startupWarnings } = require('../src/config/warnings');
const { parseArgs, makeAdmin } = require('../scripts/make-admin');

test('env parses ADMIN_ALERT_EMAIL list and trims PUBLIC_BASE_URL', () => {
  assert.deepEqual(env.ADMIN_ALERT_EMAILS, ['ops1@holdmate.in', 'ops2@holdmate.in']);
  assert.equal(env.PUBLIC_BASE_URL, 'https://holdmate.example.com');
  assert.equal(env.PUBLIC_BASE_URL_SET, true);
});

test('startupWarnings only triggers in production for missing external services', () => {
  assert.deepEqual(startupWarnings({ isProd: false }, { cloudinaryConfigured: false }), []);
  const warns = startupWarnings(
    { isProd: true, RESEND_API_KEY: '', ADMIN_ALERT_EMAILS: [], PUBLIC_BASE_URL_SET: false, PUBLIC_BASE_URL: 'https://holdmate.in' },
    { cloudinaryConfigured: false }
  );
  assert.equal(warns.length, 3);
  assert.match(warns[0], /CLOUDINARY/);
});

test('sendEmail sends via Resend when configured and safely skips/catches failures', async (t) => {
  const prevKey = env.RESEND_API_KEY;
  t.after(() => { env.RESEND_API_KEY = prevKey; });

  env.RESEND_API_KEY = '';
  const skipRes = await email.sendEmail({ to: 'a@example.com', subject: 'Test', html: '<p>Hi</p>' });
  assert.deepEqual(skipRes, { sent: false, skipped: true });

  env.RESEND_API_KEY = 're_test_key';
  const fetchMock = t.mock.method(global, 'fetch', async () => ({
    ok: true,
    status: 200,
    async json() { return { id: 'em_123' }; }
  }));
  const okRes = await email.sendEmail({ to: 'a@example.com', subject: 'Confirm', html: '<p>Done</p>' });
  assert.equal(okRes.sent, true);
  assert.equal(okRes.id, 'em_123');
  assert.equal(fetchMock.mock.calls.length, 1);

  t.mock.method(console, 'error', () => {});
  fetchMock.mock.mockImplementation(async () => { throw new Error('network error'); });
  const errRes = await email.sendEmail({ to: 'a@example.com', subject: 'Confirm', html: '<p>Done</p>' });
  assert.equal(errRes.sent, false);
  assert.match(errRes.error, /network error/);
});

test('make-admin CLI helper validates Indian phones and promotes or creates admins', async () => {
  assert.deepEqual(parseArgs(['9876543210', 'Ops', 'Lead']), { phone: '9876543210', name: 'Ops Lead' });
  assert.throws(() => parseArgs(['12345']), /Usage:/);

  let saved = false;
  const FakeUser = {
    async findOne({ phone }) {
      if (phone === '9876543210') {
        return {
          phone, name: 'Old', role: 'customer',
          async save() { saved = true; }
        };
      }
      return null;
    },
    async create(doc) { return doc; }
  };

  const promoted = await makeAdmin(FakeUser, { phone: '9876543210', name: 'Ops Lead' });
  assert.equal(promoted.created, false);
  assert.equal(promoted.changed, true);
  assert.equal(promoted.user.role, 'admin');
  assert.equal(saved, true);

  const created = await makeAdmin(FakeUser, { phone: '9123456789', name: null });
  assert.equal(created.created, true);
  assert.equal(created.user.role, 'admin');
});
