/** Safety checks for destructive maintenance scripts. */

/** `npm run seed` wipes collections, so in production it requires `--force`. */
function seedBlockedReason(nodeEnv, argv) {
  if (nodeEnv === 'production' && !argv.includes('--force')) {
    return (
      'Refusing to run: NODE_ENV=production and seed WIPES users, vehicles, lockers, and bookings. ' +
      'Pass --force if you genuinely intend to wipe production data.'
    );
  }
  return null;
}

module.exports = { seedBlockedReason };
