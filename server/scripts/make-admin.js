/**
 * Create a user as admin, or promote an existing user to admin.
 * Usage:  npm run make-admin -- 9876543210 "Your Name"
 */
const PHONE_RE = /^[6-9]\d{9}$/;

function parseArgs(argv) {
  const [phone, ...rest] = argv.filter((a) => !a.startsWith('--'));
  if (!phone || !PHONE_RE.test(phone)) {
    throw new Error('Usage: npm run make-admin -- <10-digit phone> [name]   (phone must be a 10-digit Indian mobile, e.g. 9876543210)');
  }
  const name = rest.join(' ').trim();
  if (name && (name.length < 2 || name.length > 80)) throw new Error('Name must be 2-80 characters.');
  return { phone, name: name || null };
}

/** @returns {Promise<{user:object, created:boolean, changed:boolean}>} */
async function makeAdmin(User, { phone, name }) {
  let user = await User.findOne({ phone });
  if (!user) {
    user = await User.create({ phone, name: name || 'HoldMate Admin', role: 'admin' });
    return { user, created: true, changed: true };
  }
  let changed = false;
  if (user.role !== 'admin') { user.role = 'admin'; changed = true; }
  if (name && user.name !== name) { user.name = name; changed = true; }
  if (changed) await user.save();
  return { user, created: false, changed };
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exit(1); }
  const env = require('../src/config/env');
  env.assertRequired();
  const { connectDB, disconnectDB } = require('../src/config/db');
  const { User } = require('../src/models');
  await connectDB();
  try {
    const { user, created, changed } = await makeAdmin(User, args);
    console.log(created ? `[make-admin] created admin ${user.name} (${user.phone}).`
      : changed ? `[make-admin] promoted ${user.name} (${user.phone}) to admin.`
        : `[make-admin] ${user.name} (${user.phone}) is already an admin. Nothing changed.`);
    console.log('[make-admin] Log in at /admin with this phone number and the SMS code.');
  } finally {
    await disconnectDB().catch(() => {});
  }
}

if (require.main === module) {
  main().catch((err) => { console.error('[make-admin] failed:', err.message); process.exit(1); });
}

module.exports = { parseArgs, makeAdmin };
