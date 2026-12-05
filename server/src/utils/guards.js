/** Safety checks for destructive scripts. */

/** `npm run seed` wipes data, so in production it needs an explicit --force. */
function seedBlockedReason(nodeEnv, argv) {
  if (nodeEnv === 'production' && !argv.includes('--force')) {
    return 'Refusing to run: NODE_ENV=production and seed WIPES the users, vehicles, lockers and bookings collections. ' +
      'If you really mean it, run: npm run seed -- --force';
  }
  return null;
}

module.exports = { seedBlockedReason };
