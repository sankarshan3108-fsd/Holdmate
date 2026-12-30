/**
 * Non-destructive bootstrap: when connected to an empty database (0 users and 0 vehicles),
 * seeds the default operations accounts and fleet vehicles + lockers so portals and booking
 * work on first launch without requiring a separate manual `npm run seed`.
 */
const { User, Vehicle, Locker } = require('../models');
const { isDbConnected } = require('../models/memStore');
const { lockerLabels } = require('../utils/ids');
const growth = require('../services/growth.service');

async function ensureDemoBootstrap() {
  if (!isDbConnected()) return false;
  await growth.ensureEcosystemSeeded();
  // Never create the demo accounts (9000000001...) or demo vehicles in production
  if (require('../config/env').isProd) return false;
  const [userCount, vehicleCount] = await Promise.all([User.countDocuments(), Vehicle.countDocuments()]);
  if (userCount > 0 || vehicleCount > 0) return false;

  const [admin, captainVan, captainSmall] = await Promise.all([
    User.create({ name: 'HoldMate Admin', phone: '9000000001', role: 'admin' }),
    User.create({ name: 'Captain R. Kumar', phone: '9000000002', role: 'captain' }),
    User.create({ name: 'Captain S. Priya', phone: '9000000003', role: 'captain' }),
    User.create({ name: 'Demo Customer', phone: '9000000009', role: 'customer' })
  ]);

  const fleet = [
    { code: 'HM-B4', type: 'bike', lockerCount: 2, captain: captainSmall._id, status: 'idle' },
    { code: 'HM-A2', type: 'auto', lockerCount: 8, captain: captainSmall._id, status: 'idle' },
    { code: 'HM-01', type: 'van', lockerCount: 20, captain: captainVan._id, status: 'active' },
    { code: 'HM-T1', type: 'truck', lockerCount: 48, captain: captainVan._id, status: 'idle' }
  ];

  for (const v of fleet) {
    const vehicle = await Vehicle.create(v);
    await Locker.insertMany(lockerLabels(v.lockerCount).map((label) => ({ vehicle: vehicle._id, label })));
  }

  console.log(`[seed] empty database initialized with 4 default accounts (${admin.phone}, ${captainVan.phone}, ${captainSmall.phone}, 9000000009) and 4 fleet vehicles.`);
  return true;
}

module.exports = { ensureDemoBootstrap };
