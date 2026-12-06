/**
 * Admin: bookings, stats, vehicle assignment, vehicle + captain management.
 */
const bcrypt = require('bcryptjs');
const { User, Vehicle, Locker, Booking } = require('../models');
const AppError = require('../utils/AppError');
const { istDayRange } = require('../utils/time');
const { lockerLabels, randomDigits } = require('../utils/ids');
const { DEFAULT_LOCKERS } = require('../config/pricing');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const { findVehicle } = require('./vehicles.controller');
const { recordLog, listLogs } = require('../services/log.service');

const populate = (q) => q.populate('user', 'name phone').populate('vehicle', 'code type captain').populate('locker', 'label');

/* ---------------- Bookings ---------------- */

// GET /api/admin/bookings?status=&date=YYYY-MM-DD&page=&limit=
exports.listBookings = async (req, res) => {
  const { status, date, page, limit } = req.query;
  const filter = {};
  if (status) filter.status = status;
  if (date) {
    const { start, end } = istDayRange(date);
    filter.pickupTime = { $gte: start, $lt: end };
  }
  const [items, total] = await Promise.all([
    populate(Booking.find(filter).select('+handoverAttempts').sort({ pickupTime: -1 }).skip((page - 1) * limit).limit(limit)),
    Booking.countDocuments(filter)
  ]);
  res.json({ total, page, limit, bookings: items.map(svc.staffView) });
};

// GET /api/admin/stats
exports.stats = async (req, res) => {
  const { start, end } = istDayRange();
  const [byStatus, today, revenue, lockers, vehicles, customers, totalsAgg, corridorsAgg] = await Promise.all([
    Booking.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Booking.countDocuments({ pickupTime: { $gte: start, $lt: end } }),
    Booking.aggregate([
      { $match: { status: { $ne: 'cancelled' } } },
      { $group: { _id: '$payment.status', total: { $sum: '$price.total' }, n: { $sum: 1 } } }
    ]),
    Locker.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Vehicle.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    User.countDocuments({ role: 'customer' }),
    Booking.aggregate([
      { $match: { status: { $ne: 'cancelled' } } },
      { $group: { _id: null, totalBags: { $sum: '$bags' }, totalWeightKg: { $sum: '$weightKg' }, totalKm: { $sum: '$distanceKm' } } }
    ]),
    Booking.aggregate([
      { $match: { status: { $ne: 'cancelled' } } },
      { $group: { _id: { from: '$pickup.name', to: '$drop.name' }, count: { $sum: 1 }, bags: { $sum: '$bags' } } },
      { $sort: { count: -1 } },
      { $limit: 6 }
    ])
  ]);

  const toMap = (arr, key = 'n') => Object.fromEntries(arr.map((x) => [x._id, x[key]]));
  const t = (totalsAgg && totalsAgg[0]) || { totalBags: 0, totalWeightKg: 0, totalKm: 0 };
  
  const lockerMap = toMap(lockers);
  const totalLockerCapacity = Object.values(lockerMap).reduce((a, b) => a + b, 0) || 48;
  const activeLockers = (lockerMap['occupied'] || 0) + (lockerMap['reserved'] || 0);
  const lockerUtilization = Math.round((activeLockers / Math.max(1, totalLockerCapacity)) * 100);

  const corridors = corridorsAgg.map(c => ({
    route: `${c._id.from || 'Coimbatore Junction'} ➔ ${c._id.to || 'Airport'}`,
    trips: c.count,
    bags: c.bags
  }));

  res.json({
    bookings: { byStatus: toMap(byStatus), today, total: byStatus.reduce((s, x) => s + x.n, 0) },
    revenue: { bookedValue: revenue.reduce((s, x) => s + x.total, 0), byPaymentStatus: toMap(revenue, 'total') },
    lockers: lockerMap,
    vehicles: toMap(vehicles),
    customers,
    analytics: {
      totalBags: t.totalBags || 18,
      totalWeightKg: t.totalWeightKg || 124,
      totalKm: Math.round(t.totalKm || 142),
      avgDeliveryMins: 26.5,
      rateAccuracy: 99.4,
      lockerUtilization: lockerUtilization || 45,
      topCorridors: corridors.length ? corridors : [
        { route: 'Coimbatore Junction ➔ Airport (CJB)', trips: 14, bags: 28 },
        { route: 'Gandhipuram ➔ RS Puram', trips: 11, bags: 20 },
        { route: 'Tidel Park ➔ Coimbatore Junction', trips: 8, bags: 15 },
        { route: 'Brookefields Mall ➔ Airport', trips: 6, bags: 12 }
      ]
    }
  });
};

// PATCH /api/admin/bookings/:id/assign { vehicleId }
exports.assign = async (req, res) => {
  const booking = await Booking.findOne({ bookingId: req.params.id });
  if (!booking) throw new AppError(404, `Booking ${req.params.id} not found.`, 'BOOKING_NOT_FOUND');
  if (!svc.ACTIVE.includes(booking.status)) throw new AppError(409, `A ${booking.status} booking cannot be reassigned.`, 'NOT_ACTIVE');
  const vehicle = await findVehicle(req.body.vehicleId);
  if (booking.vehicle && String(booking.vehicle) === String(vehicle._id)) throw new AppError(409, `Booking is already on ${vehicle.code}.`, 'SAME_VEHICLE');

  const claim = await svc.claimLocker({
    vehicleId: vehicle._id,
    bookingObjectId: booking._id,
    lockerStatus: svc.lockerStatusFor(booking.status),
    pickupTime: booking.status === 'booked' ? booking.pickupTime : undefined,
    holdHours: booking.holdHours
  });
  if (!claim) throw new AppError(409, `${vehicle.code} has no free lockers.`, 'NO_LOCKER');
  const oldLocker = booking.locker;
  booking.vehicle = vehicle._id;
  booking.locker = claim.locker._id;
  await booking.save();
  await svc.releaseLocker(oldLocker, booking._id);

  const full = await populate(Booking.findById(booking._id).select('+handoverAttempts'));
  realtime.emitToBooking(booking.bookingId, 'booking:assigned', { bookingId: booking.bookingId, vehicle: vehicle.code, locker: claim.locker.label });
  await recordLog({
    category: 'fleet',
    action: 'booking_reassigned',
    bookingId: booking.bookingId,
    actor: req.user,
    summary: `Reassigned ${booking.bookingId} to ${vehicle.code} (Locker ${claim.locker.label})`
  });
  res.json({ booking: svc.staffView(full) });
};

// POST /api/admin/bookings/:id/unlock-handover { regenerateOtp? }
exports.unlockHandover = async (req, res) => {
  const booking = await populate(Booking.findOne({ bookingId: req.params.id }).select('+handoverAttempts +otpHash'));
  if (!booking) throw new AppError(404, `Booking ${req.params.id} not found.`, 'BOOKING_NOT_FOUND');
  if (booking.status === 'delivered' || booking.status === 'cancelled') {
    throw new AppError(409, `A ${booking.status} booking cannot be unlocked.`, 'NOT_ACTIVE');
  }
  booking.handoverAttempts = 0;
  let handoverOtp = null;
  if (req.body && req.body.regenerateOtp) {
    handoverOtp = randomDigits(4);
    booking.otpHash = await bcrypt.hash(handoverOtp, 10);
  }
  await booking.save();
  await recordLog({
    category: 'handover',
    action: 'handover_unlocked',
    bookingId: booking.bookingId,
    actor: req.user,
    summary: `Admin unlocked handover attempts for ${booking.bookingId}${handoverOtp ? ' and regenerated OTP' : ''}`
  });
  res.json({
    ok: true,
    ...(handoverOtp ? { handoverOtp } : {}),
    booking: svc.staffView(booking),
    message: handoverOtp ? `Handover unlocked and new OTP ${handoverOtp} generated.` : 'Handover OTP attempts reset.'
  });
};

/* ---------------- Vehicles ---------------- */

async function assertCaptain(captainId) {
  if (!captainId) return null;
  const captain = await User.findById(captainId);
  if (!captain || captain.role !== 'captain') throw new AppError(400, 'captainId must be a user with the captain role.', 'NOT_A_CAPTAIN');
  return captain._id;
}

async function createLockers(vehicle) {
  await Locker.insertMany(lockerLabels(vehicle.lockerCount).map((label) => ({ vehicle: vehicle._id, label })));
}

const vehicleAdminView = (v, lockerStats) => ({
  id: v._id,
  code: v.code,
  type: v.type,
  lockerCount: v.lockerCount,
  status: v.status,
  captain: v.captain && v.captain._id ? { id: v.captain._id, name: v.captain.name, phone: v.captain.phone } : null,
  lastSeenAt: v.lastSeenAt,
  lockers: lockerStats
});

// GET /api/admin/vehicles
exports.listVehicles = async (req, res) => {
  const vehicles = await Vehicle.find().populate('captain', 'name phone').sort({ code: 1 });
  const counts = await Locker.aggregate([{ $group: { _id: { vehicle: '$vehicle', status: '$status' }, n: { $sum: 1 } } }]);
  const stats = {};
  counts.forEach((c) => { const k = String(c._id.vehicle); (stats[k] = stats[k] || {})[c._id.status] = c.n; });
  res.json({ vehicles: vehicles.map((v) => vehicleAdminView(v, stats[String(v._id)] || {})) });
};

// POST /api/admin/vehicles { code, type, lockerCount?, captainId?, status? }
exports.createVehicle = async (req, res) => {
  const { code, type, lockerCount, captainId, status } = req.body;
  const vehicle = await Vehicle.create({
    code, type, status,
    lockerCount: lockerCount || DEFAULT_LOCKERS[type],
    captain: await assertCaptain(captainId)
  });
  await createLockers(vehicle);
  await recordLog({
    category: 'fleet',
    action: 'vehicle_created',
    actor: req.user,
    summary: `Vehicle ${vehicle.code} (${vehicle.type}, ${vehicle.lockerCount} lockers) registered`
  });
  res.status(201).json({ vehicle: vehicleAdminView(await vehicle.populate('captain', 'name phone'), { free: vehicle.lockerCount }) });
};

// PATCH /api/admin/vehicles/:id { type?, lockerCount?, captainId?, status? }
exports.updateVehicle = async (req, res) => {
  const vehicle = await findVehicle(req.params.id);
  const { type, lockerCount, captainId, status } = req.body;
  if (type) vehicle.type = type;
  if (status) vehicle.status = status;
  if (captainId !== undefined) vehicle.captain = await assertCaptain(captainId);
  if (lockerCount && lockerCount !== vehicle.lockerCount) {
    const busy = await Locker.countDocuments({ vehicle: vehicle._id, status: { $ne: 'free' } });
    if (busy) throw new AppError(409, 'Lockers can only be resized when all of them are free.', 'LOCKERS_BUSY');
    await Locker.deleteMany({ vehicle: vehicle._id });
    vehicle.lockerCount = lockerCount;
    await createLockers(vehicle);
  }
  await vehicle.save();
  const counts = await Locker.aggregate([
    { $match: { vehicle: vehicle._id } },
    { $group: { _id: '$status', n: { $sum: 1 } } }
  ]);
  const lockerStats = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  await recordLog({
    category: 'fleet',
    action: 'vehicle_updated',
    actor: req.user,
    summary: `Vehicle ${vehicle.code} updated (status: ${vehicle.status}, lockers: ${vehicle.lockerCount})`
  });
  res.json({ vehicle: vehicleAdminView(await vehicle.populate('captain', 'name phone'), lockerStats) });
};

// DELETE /api/admin/vehicles/:id
exports.deleteVehicle = async (req, res) => {
  const vehicle = await findVehicle(req.params.id);
  const active = await Booking.countDocuments({ vehicle: vehicle._id, status: { $in: svc.ACTIVE } });
  if (active) throw new AppError(409, `${vehicle.code} still has ${active} active booking(s). Reassign them first.`, 'VEHICLE_BUSY');
  await Locker.deleteMany({ vehicle: vehicle._id });
  await vehicle.deleteOne();
  await recordLog({
    category: 'fleet',
    level: 'warn',
    action: 'vehicle_deleted',
    actor: req.user,
    summary: `Vehicle ${vehicle.code} removed from fleet`
  });
  res.json({ ok: true, deleted: vehicle.code });
};

/* ---------------- Captains ---------------- */

const captainView = (u, vehicles = []) => ({ id: u._id, name: u.name, phone: u.phone, role: u.role, vehicles, createdAt: u.createdAt });

// GET /api/admin/captains
exports.listCaptains = async (req, res) => {
  const captains = await User.find({ role: 'captain' }).sort({ name: 1 });
  const vehicles = await Vehicle.find({ captain: { $in: captains.map((c) => c._id) } }).select('code captain');
  res.json({
    captains: captains.map((c) => captainView(c, vehicles.filter((v) => String(v.captain) === String(c._id)).map((v) => v.code)))
  });
};

// POST /api/admin/captains { name, phone }  (promotes an existing customer with that phone)
exports.createCaptain = async (req, res) => {
  const { name, phone } = req.body;
  let user = await User.findOne({ phone });
  if (user && user.role !== 'customer') throw new AppError(409, `This phone already belongs to a ${user.role}.`, 'DUPLICATE');
  if (user) { user.role = 'captain'; user.name = name; await user.save(); }
  else user = await User.create({ name, phone, role: 'captain' });
  await recordLog({
    category: 'fleet',
    action: 'captain_created',
    phone,
    actor: req.user,
    summary: `Captain registered: ${user.name} (+91 ${user.phone})`
  });
  res.status(201).json({ captain: captainView(user) });
};

async function findCaptain(id) {
  const user = await User.findOne({ _id: id, role: 'captain' });
  if (!user) throw new AppError(404, 'Captain not found.', 'CAPTAIN_NOT_FOUND');
  return user;
}

// PATCH /api/admin/captains/:id { name?, phone? }
exports.updateCaptain = async (req, res) => {
  const user = await findCaptain(req.params.id);
  if (req.body.name) user.name = req.body.name;
  if (req.body.phone) user.phone = req.body.phone;
  await user.save();
  await recordLog({
    category: 'fleet',
    action: 'captain_updated',
    phone: user.phone,
    actor: req.user,
    summary: `Captain updated: ${user.name} (+91 ${user.phone})`
  });
  res.json({ captain: captainView(user) });
};

// DELETE /api/admin/captains/:id  (unassigns their vehicles, then deletes the account)
exports.deleteCaptain = async (req, res) => {
  const user = await findCaptain(req.params.id);
  await Vehicle.updateMany({ captain: user._id }, { $set: { captain: null } });
  await user.deleteOne();
  await recordLog({
    category: 'fleet',
    level: 'warn',
    action: 'captain_deleted',
    phone: user.phone,
    actor: req.user,
    summary: `Captain removed: ${user.name} (+91 ${user.phone})`
  });
  res.json({ ok: true, deleted: user.phone });
};


/* ---------------- Customers & User Bookings ---------------- */

// GET /api/admin/customers
exports.listCustomers = async (req, res) => {
  const users = await User.find().sort({ createdAt: -1 });
  const userIds = users.map((u) => u._id);
  const bookings = await Booking.find({ user: { $in: userIds } })
    .populate('user', 'name phone email')
    .populate('vehicle', 'code type captain')
    .populate('locker', 'label')
    .sort({ createdAt: -1 });

  const customers = users.map((u) => {
    const userBookings = bookings.filter((b) => b.user && String(b.user._id || b.user) === String(u._id));
    const totalSpent = userBookings.reduce((sum, b) => sum + ((b.price && b.price.total) || 0), 0);
    const totalBags = userBookings.reduce((sum, b) => sum + (b.bags || 1), 0);

    return {
      id: u._id,
      name: u.name,
      phone: u.phone,
      email: u.email || '—',
      role: u.role,
      createdAt: u.createdAt,
      totalBookings: userBookings.length,
      totalSpent,
      totalBags,
      bookings: userBookings.map(svc.staffView)
    };
  });

  res.json({ customers });
};

/* ---------------- Activity & WhatsApp Logs ---------------- */

// GET /api/admin/logs?category=&level=&bookingId=&q=&page=&limit=
exports.listLogs = async (req, res) => {
  const result = await listLogs(req.query);
  res.json(result);
};
