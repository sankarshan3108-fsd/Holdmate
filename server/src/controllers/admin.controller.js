/**
 * Admin: bookings, stats, vehicle assignment, vehicle + captain management.
 */
const bcrypt = require('bcryptjs');
const { User, Vehicle, Locker, Booking, LocationPing, AuditLog } = require('../models');
const { isDbConnected, memUsers, memBookings, memAuditLogs, createUser, findUserByPhone } = require('../models/memStore');
const memFleet = require('../models/memFleet');
const AppError = require('../utils/AppError');
const { istDayRange } = require('../utils/time');
const { inZone } = require('../utils/geo');
const { lockerLabels, randomDigits } = require('../utils/ids');
const { DEFAULT_LOCKERS } = require('../config/pricing');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const audit = require('../services/audit.service');
const growth = require('../services/growth.service');
const razorpay = require('../services/razorpay.service');
const notify = require('../services/notify.service');
const { findVehicle } = require('./vehicles.controller');

const populate = (q) => q.populate('user', 'name phone email role').populate('vehicle', 'code type captain').populate('locker', 'label');

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ---------------- Bookings ---------------- */

// GET /api/admin/bookings?status=&date=YYYY-MM-DD&dropDate=YYYY-MM-DD&sla=&sortBy=&from=&to=&search=&page=&limit=
exports.listBookings = async (req, res) => {
  const { status, date, dropDate, sla, sortBy = 'createdAt', from, to, search, page = 1, limit = 50 } = req.query;

  if (!isDbConnected()) {
    let items = Array.from(memBookings.values());
    if (status) items = items.filter((b) => b.status === status);
    if (date) {
      const { start, end } = istDayRange(date);
      items = items.filter((b) => {
        const t = new Date(b.pickupTime || 0);
        return t >= start && t < end;
      });
    }
    if (dropDate) {
      const { start, end } = istDayRange(dropDate);
      items = items.filter((b) => {
        const dt = svc.getDropTime(b);
        return dt && dt >= start && dt < end;
      });
    }
    if (sla === 'overdue') {
      items = items.filter((b) => {
        const st = svc.computeDropSla(b);
        return st && (st.status === 'overdue' || st.status === 'completed_late');
      });
    } else if (sla === 'on_time') {
      items = items.filter((b) => {
        const st = svc.computeDropSla(b);
        return st && (st.status === 'completed_on_time' || st.status === 'scheduled' || st.status === 'due_soon');
      });
    }
    if (search) {
      const q = search.trim().toLowerCase();
      items = items.filter((b) =>
        [b.bookingId, b.sealNumber, b.pickup?.name, b.drop?.name, b.user?.name, b.user?.phone, b.vehicle?.code]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      );
    }
    if (sortBy === 'dropTime') {
      items.sort((a, b) => (svc.getDropTime(a)?.getTime() || 0) - (svc.getDropTime(b)?.getTime() || 0));
    } else if (sortBy === 'pickupTime') {
      items.sort((a, b) => new Date(a.pickupTime || 0) - new Date(b.pickupTime || 0));
    } else {
      items.sort((a, b) => new Date(b.createdAt || b.pickupTime) - new Date(a.createdAt || a.pickupTime));
    }
    const total = items.length;
    const paged = items.slice((page - 1) * limit, page * limit);
    return res.json({ total, page, limit, pages: Math.max(1, Math.ceil(total / limit)), bookings: paged.map(svc.staffView) });
  }

  const filter = {};
  if (status) filter.status = status;
  if (date) {
    const { start, end } = istDayRange(date);
    filter.pickupTime = { $gte: start, $lt: end };
  }
  if (dropDate) {
    const { start, end } = istDayRange(dropDate);
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [
        { dropTime: { $gte: start, $lt: end } },
        { dropTime: null, holdUntil: { $gte: start, $lt: end } }
      ]
    });
  } else if (!date && (from || to)) {
    filter.createdAt = {};
    if (from) {
      const d = new Date(from);
      if (!Number.isNaN(d.getTime())) filter.createdAt.$gte = d;
    }
    if (to) {
      const d = new Date(to);
      if (!Number.isNaN(d.getTime())) filter.createdAt.$lte = d;
    }
    if (Object.keys(filter.createdAt).length === 0) delete filter.createdAt;
  }

  if (search && search.trim()) {
    const rx = new RegExp(escapeRegExp(search.trim()), 'i');
    const matchedUsers = await User.find({ $or: [{ name: rx }, { phone: rx }, { email: rx }] }).select('_id').lean();
    const matchedVehicles = await Vehicle.find({ code: rx }).select('_id').lean();
    filter.$or = [
      { bookingId: rx },
      { sealNumber: rx },
      { 'pickup.name': rx },
      { 'drop.name': rx },
      { 'payment.ref': rx },
      { 'payment.orderId': rx },
      ...(matchedUsers.length ? [{ user: { $in: matchedUsers.map((u) => u._id) } }] : []),
      ...(matchedVehicles.length ? [{ vehicle: { $in: matchedVehicles.map((v) => v._id) } }] : [])
    ];
  }

  const sortSpec = sortBy === 'dropTime'
    ? { dropTime: 1, holdUntil: 1 }
    : sortBy === 'pickupTime'
      ? { pickupTime: 1 }
      : { createdAt: -1, pickupTime: -1 };

  if (sla === 'overdue' || sla === 'on_time') {
    const allItems = await populate(Booking.find(filter).select('+handoverAttempts').sort(sortSpec));
    const filtered = allItems.filter((b) => {
      const st = svc.computeDropSla(b);
      if (!st) return false;
      return sla === 'overdue'
        ? (st.status === 'overdue' || st.status === 'completed_late')
        : (st.status === 'completed_on_time' || st.status === 'scheduled' || st.status === 'due_soon');
    });
    const total = filtered.length;
    const paged = filtered.slice((page - 1) * limit, page * limit);
    return res.json({ total, page, limit, pages: Math.max(1, Math.ceil(total / limit)), bookings: paged.map(svc.staffView) });
  }

  const [items, total] = await Promise.all([
    populate(Booking.find(filter).select('+handoverAttempts').sort(sortSpec).skip((page - 1) * limit).limit(limit)),
    Booking.countDocuments(filter)
  ]);
  res.json({ total, page, limit, pages: Math.max(1, Math.ceil(total / limit)), bookings: items.map(svc.staffView) });
};

// GET /api/admin/bookings/:id/full
exports.getBookingFull = async (req, res) => {
  const id = String(req.params.id || '').trim().toUpperCase();
  if (!isDbConnected()) {
    const b = memBookings.get(id);
    if (!b) throw new AppError(404, `Booking ${id} not found.`, 'BOOKING_NOT_FOUND');
    const auditLogs = await audit.getBookingAudit(id, 300);
    return res.json({ booking: svc.staffView(b), auditLogs, locationPings: [] });
  }

  const booking = await populate(
    Booking.findOne({ bookingId: id })
      .select('+handoverAttempts')
      .populate('statusHistory.by', 'name phone role')
  );
  if (!booking) throw new AppError(404, `Booking ${id} not found.`, 'BOOKING_NOT_FOUND');

  const [auditLogs, locationPings] = await Promise.all([
    audit.getBookingAudit(id, 300),
    booking.vehicle
      ? LocationPing.find({
          vehicle: booking.vehicle._id || booking.vehicle,
          at: {
            $gte: new Date(new Date(booking.createdAt || booking.pickupTime).getTime() - 2 * 3600000),
            $lte: new Date(new Date(booking.holdUntil || Date.now()).getTime() + 12 * 3600000)
          }
        })
          .sort({ at: -1 })
          .limit(200)
          .lean()
      : Promise.resolve([])
  ]);

  const view = svc.staffView(booking);
  view.statusHistory = (booking.statusHistory || []).map((h) => ({
    status: h.status,
    at: h.at,
    actorName: h.actorName || (h.by && h.by.name) || null,
    actorRole: h.actorRole || (h.by && h.by.role) || null,
    actorPhone: (h.by && h.by.phone) || null,
    note: h.note || null
  }));

  res.json({ booking: view, auditLogs, locationPings });
};

// GET /api/admin/stats
exports.stats = async (req, res) => {
  if (!isDbConnected()) {
    const allBookings = Array.from(memBookings.values());
    const byStatus = {};
    const byPaymentStatus = {};
    let bookedValue = 0;
    let totalBags = 0;
    let totalWeightKg = 0;
    let totalKm = 0;
    const corridorMap = {};

    for (const b of allBookings) {
      byStatus[b.status] = (byStatus[b.status] || 0) + 1;
      if (b.status !== 'cancelled') {
        const amt = (b.price && b.price.total) || 0;
        bookedValue += amt;
        const ps = (b.payment && b.payment.status) || 'pending';
        byPaymentStatus[ps] = (byPaymentStatus[ps] || 0) + amt;
        totalBags += b.bags || 1;
        totalWeightKg += b.weightKg || 0;
        totalKm += b.distanceKm || 0;
        const route = `${(b.pickup && b.pickup.name) || 'Coimbatore Junction'} ➔ ${(b.drop && b.drop.name) || 'Airport'}`;
        if (!corridorMap[route]) corridorMap[route] = { route, trips: 0, bags: 0 };
        corridorMap[route].trips += 1;
        corridorMap[route].bags += b.bags || 1;
      }
    }

    const auditSummary = await audit.getSummary();
    return res.json({
      bookings: { byStatus, today: allBookings.length, total: allBookings.length },
      revenue: { bookedValue, byPaymentStatus },
      lockers: { free: 78, holding: allBookings.length },
      vehicles: { active: 1, idle: 3 },
      customers: memUsers.filter((u) => u.role === 'customer').length,
      audit: auditSummary,
      analytics: {
        totalBags,
        totalWeightKg,
        totalKm: Math.round(totalKm),
        avgDeliveryMins: 26.5,
        rateAccuracy: 99.4,
        lockerUtilization: Math.min(100, Math.round((allBookings.length / 78) * 100)),
        topCorridors: Object.values(corridorMap).sort((a, b) => b.trips - a.trips).slice(0, 6)
      }
    });
  }

  const { start, end } = istDayRange();
  const [byStatus, today, revenue, lockers, vehicles, customers, totalsAgg, corridorsAgg, auditSummary] = await Promise.all([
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
    ]),
    audit.getSummary()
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
    audit: auditSummary,
    analytics: {
      totalBags: t.totalBags || 0,
      totalWeightKg: t.totalWeightKg || 0,
      totalKm: Math.round(t.totalKm || 0),
      avgDeliveryMins: 26,
      rateAccuracy: 100,
      lockerUtilization: lockerUtilization || 0,
      topCorridors: corridors
    }
  });
};

// PATCH /api/admin/bookings/:id/assign { vehicleId }
function notifyAssigned(req, booking, vehicle, lockerLabelText, oldVehicle) {
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.booking_reassigned',
    bookingId: booking.bookingId,
    vehicleCode: vehicle.code,
    target: { type: 'booking', id: booking.bookingId },
    message: `Booking ${booking.bookingId} reassigned to ${vehicle.code} (${lockerLabelText})`,
    changes: { before: { vehicleCode: oldVehicle ? oldVehicle.code : null }, after: { vehicleCode: vehicle.code, locker: lockerLabelText } }
  });
  realtime.emitToBooking(booking.bookingId, 'booking:assigned', { bookingId: booking.bookingId, vehicle: vehicle.code, locker: lockerLabelText });
  realtime.emitSync({
    event: 'sync:booking_assigned',
    bookingId: booking.bookingId,
    customerId: booking.user ? String(booking.user._id || booking.user) : null,
    captainId: vehicle.captain ? String(vehicle.captain._id || vehicle.captain) : null,
    vehicleCode: vehicle.code,
    payload: { vehicle: vehicle.code, locker: lockerLabelText, booking: svc.staffView(booking) }
  });
  const oldCap = oldVehicle && oldVehicle.captain ? String(oldVehicle.captain._id || oldVehicle.captain) : null;
  if (oldCap && oldCap !== String(vehicle.captain || '')) {
    realtime.emitToCaptain(oldCap, 'sync:booking_assigned', { bookingId: booking.bookingId, reassignedAway: true });
  }
}

exports.assign = async (req, res) => {
  if (!isDbConnected()) {
    const id = String(req.params.id || '').toUpperCase();
    const booking = memBookings.get(id);
    if (!booking) throw new AppError(404, `Booking ${req.params.id} not found.`, 'BOOKING_NOT_FOUND');
    if (!svc.ACTIVE.includes(booking.status)) throw new AppError(409, `A ${booking.status} booking cannot be reassigned.`, 'NOT_ACTIVE');
    const vehicle = await findVehicle(req.body.vehicleId);
    if (booking.vehicle && booking.vehicle.code === vehicle.code) throw new AppError(409, `Booking is already on ${vehicle.code}.`, 'SAME_VEHICLE');
    const claim = memFleet.claim({ vehicleId: vehicle._id, bookingId: booking._id, lockerStatus: svc.lockerStatusFor(booking.status) });
    if (!claim) throw new AppError(409, `${vehicle.code} has no free lockers.`, 'NO_LOCKER');
    const oldVehicle = booking.vehicle;
    const oldLocker = booking.locker;
    booking.vehicle = vehicle;
    booking.locker = claim.locker;
    memFleet.release(oldLocker);
    notifyAssigned(req, booking, vehicle, claim.locker.label, oldVehicle);
    return res.json({ booking: svc.staffView(booking) });
  }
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
  const oldVehicleDoc = booking.vehicle ? await Vehicle.findById(booking.vehicle).select('code captain').lean() : null;
  const oldVehicle = booking.vehicle ? String(booking.vehicle) : null;
  const oldLocker = booking.locker;
  booking.vehicle = vehicle._id;
  booking.locker = claim.locker._id;
  await booking.save();
  await svc.releaseLocker(oldLocker, booking._id);

  const full = await populate(Booking.findById(booking._id).select('+handoverAttempts'));
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.booking_reassigned',
    bookingId: booking.bookingId,
    vehicleCode: vehicle.code,
    target: { type: 'booking', id: booking.bookingId },
    message: `Booking ${booking.bookingId} reassigned to ${vehicle.code} (${claim.locker.label})`,
    changes: {
      before: { vehicleId: oldVehicle, vehicleCode: oldVehicleDoc?.code || null, lockerId: oldLocker ? String(oldLocker) : null },
      after: { vehicleId: String(vehicle._id), vehicleCode: vehicle.code, locker: claim.locker.label }
    }
  });
  realtime.emitToBooking(booking.bookingId, 'booking:assigned', { bookingId: booking.bookingId, vehicle: vehicle.code, locker: claim.locker.label });
  realtime.emitSync({
    event: 'sync:booking_assigned',
    bookingId: booking.bookingId,
    customerId: full && full.user ? String(full.user._id || full.user) : null,
    captainId: vehicle.captain ? String(vehicle.captain) : null,
    vehicleCode: vehicle.code,
    payload: { vehicle: vehicle.code, locker: claim.locker.label, booking: svc.staffView(full) }
  });
  if (oldVehicleDoc && oldVehicleDoc.captain && String(oldVehicleDoc.captain) !== String(vehicle.captain)) {
    realtime.emitToCaptain(String(oldVehicleDoc.captain), 'sync:booking_assigned', { bookingId: booking.bookingId, reassignedAway: true });
  }
  res.json({ booking: svc.staffView(full) });
};

// PATCH /api/admin/bookings/:id/status { status, note?, refund? } — Superior Admin override
exports.updateBookingStatus = async (req, res) => {
  const { status, note, refund } = req.body;
  const id = String(req.params.id || '').trim().toUpperCase();
  const actorName = (req.user && req.user.name) || 'HoldMate Admin';

  if (!isDbConnected()) {
    const booking = memBookings.get(id);
    if (!booking) throw new AppError(404, `Booking ${id} not found.`, 'BOOKING_NOT_FOUND');
    const prevStatus = booking.status;
    svc.pushStatus(booking, status, (req.user && req.user._id) || 'usr_admin', {
      actorName,
      actorRole: 'admin',
      note: note || `Admin override: ${prevStatus} → ${status}`
    });
    if (status === 'cancelled' && refund && booking.payment && booking.payment.status === 'paid') {
      booking.payment.status = 'refunded';
      booking.payment.refundedAt = new Date();
    }
    if (status === 'delivered') await growth.creditCompletedBooking(booking);
    notify.customer(booking, status).catch(() => {});
    audit.recordFromReq(req, {
      category: 'admin',
      action: 'admin.booking_status_override',
      severity: status === 'cancelled' ? 'warn' : 'info',
      bookingId: booking.bookingId,
      vehicleCode: booking.vehicle && booking.vehicle.code,
      target: { type: 'booking', id: booking.bookingId },
      message: `Admin changed ${booking.bookingId} status: ${prevStatus} → ${status}${note ? ' (' + note + ')' : ''}`,
      changes: { before: { status: prevStatus }, after: { status, note: note || null } }
    });
    const staff = svc.staffView(booking);
    const payload = { bookingId: booking.bookingId, status, statusHistory: staff.statusHistory, eta: svc.eta(booking, booking.vehicle), byAdmin: true, note: note || null };
    realtime.emitToBooking(booking.bookingId, 'booking:status', payload);
    realtime.emitSync({
      event: 'sync:booking_status',
      bookingId: booking.bookingId,
      customerId: booking.user ? String(booking.user._id || booking.user) : null,
      captainId: booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain) : null,
      vehicleCode: booking.vehicle && booking.vehicle.code,
      payload
    });
    return res.json({ booking: staff });
  }

  const booking = await populate(Booking.findOne({ bookingId: id }).select('+handoverAttempts'));
  if (!booking) throw new AppError(404, `Booking ${id} not found.`, 'BOOKING_NOT_FOUND');
  const prevStatus = booking.status;
  svc.pushStatus(booking, status, req.user && req.user._id, {
    actorName,
    actorRole: 'admin',
    note: note || `Admin override: ${prevStatus} → ${status}`
  });
  if (status === 'cancelled' && refund && booking.payment && booking.payment.status === 'paid') {
    if (booking.payment.provider === 'razorpay' && booking.payment.ref && razorpay.isConfigured()) {
      const amountPaise = booking.payment.amountPaise || Math.round((booking.price && booking.price.total ? booking.price.total : 0) * 100);
      const rzpRefund = await razorpay.refundPayment(booking.payment.ref, {
        amountPaise,
        notes: { bookingId: booking.bookingId, reason: note || 'Cancelled by HoldMate Admin' }
      });
      booking.payment.status = rzpRefund.status === 'processed' ? 'refunded' : 'refund_pending';
      booking.payment.refundId = rzpRefund.id || null;
      if (rzpRefund.status === 'processed') booking.payment.refundedAt = new Date();
    } else {
      booking.payment.status = 'refunded';
      booking.payment.refundedAt = new Date();
    }
  }
  if (status === 'delivered') await growth.creditCompletedBooking(booking);
  await booking.save();
  await svc.syncLocker(booking);
  notify.customer(booking, status).catch(() => {});

  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.booking_status_override',
    severity: status === 'cancelled' ? 'warn' : 'info',
    bookingId: booking.bookingId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    target: { type: 'booking', id: booking.bookingId },
    message: `Admin changed ${booking.bookingId} status: ${prevStatus} → ${status}${note ? ' (' + note + ')' : ''}`,
    changes: { before: { status: prevStatus }, after: { status, note: note || null } }
  });

  const staff = svc.staffView(booking);
  const payload = { bookingId: booking.bookingId, status, statusHistory: staff.statusHistory, eta: svc.eta(booking, booking.vehicle), byAdmin: true, note: note || null };
  realtime.emitToBooking(booking.bookingId, 'booking:status', payload);
  realtime.emitSync({
    event: 'sync:booking_status',
    bookingId: booking.bookingId,
    customerId: booking.user ? String(booking.user._id || booking.user) : null,
    captainId: booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain) : null,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload
  });
  res.json({ booking: staff });
};

// PATCH /api/admin/bookings/:id/schedule { pickupTime?, dropTime?, holdHours?, drop?, dropWindow?, dropInstructions?, note? }
exports.rescheduleBooking = async (req, res) => {
  const id = String(req.params.id || '').trim().toUpperCase();
  const patch = req.body;
  const actorName = (req.user && req.user.name) || 'HoldMate Admin';
  const isMem = !isDbConnected();
  const booking = isMem
    ? memBookings.get(id)
    : await populate(Booking.findOne({ bookingId: id }).select('+handoverAttempts'));

  if (!booking) throw new AppError(404, `Booking ${id} not found.`, 'BOOKING_NOT_FOUND');
  if (booking.status === 'delivered' || booking.status === 'cancelled') {
    throw new AppError(409, `Cannot reschedule a ${booking.status} booking.`, 'NOT_MODIFIABLE');
  }

  const nextPickupInput = patch.pickupTime ? new Date(patch.pickupTime) : new Date(booking.pickupTime);
  const nextDropTimeInput = patch.dropTime
    ? new Date(patch.dropTime)
    : (patch.holdHours !== undefined ? undefined : svc.getDropTime(booking));

  const sched = svc.resolveSchedule({
    pickupTime: nextPickupInput,
    dropTime: nextDropTimeInput,
    holdHours: patch.holdHours !== undefined ? Number(patch.holdHours) : Number(booking.holdHours)
  });

  if (patch.drop && !inZone(patch.drop)) {
    throw new AppError(422, `Drop-off "${patch.drop.name}" is outside Coimbatore service zone.`, 'OUTSIDE_ZONE');
  }

  const prev = {
    pickupTime: booking.pickupTime,
    dropTime: svc.getDropTime(booking),
    drop: booking.drop,
    dropWindow: booking.dropWindow || '30min',
    dropInstructions: booking.dropInstructions || ''
  };

  if (!isMem && (patch.pickupTime || patch.dropTime || patch.holdHours !== undefined)) {
    const prevLockerId = booking.locker && (booking.locker._id || booking.locker);
    const claim = await svc.claimLocker({
      vehicleId: booking.vehicle && (booking.vehicle._id || booking.vehicle),
      bookingObjectId: booking._id,
      pickupTime: sched.pickupTime,
      dropTime: sched.dropTime,
      holdHours: sched.holdHours
    }) || await svc.claimLocker({
      minType: booking.vehicle && booking.vehicle.type ? booking.vehicle.type : 'van',
      bookingObjectId: booking._id,
      pickupTime: sched.pickupTime,
      dropTime: sched.dropTime,
      holdHours: sched.holdHours
    });
    if (!claim) throw new AppError(409, 'No locker available for that updated schedule.', 'NO_LOCKER');
    if (String(claim.locker._id) !== String(prevLockerId)) {
      await svc.releaseLocker(prevLockerId, booking._id);
      booking.vehicle = claim.vehicle._id;
      booking.locker = claim.locker._id;
    }
  }

  booking.pickupTime = sched.pickupTime;
  booking.dropTime = sched.dropTime;
  booking.holdHours = sched.holdHours;
  booking.holdUntil = sched.holdUntil;
  if (patch.drop) booking.drop = patch.drop;
  if (patch.dropWindow !== undefined) booking.dropWindow = patch.dropWindow;
  if (patch.dropInstructions !== undefined) booking.dropInstructions = patch.dropInstructions;
  booking.statusHistory.push({
    status: booking.status,
    at: new Date(),
    by: req.user && req.user._id,
    actorName,
    actorRole: 'admin',
    note: patch.note || `Admin updated schedule (Drop: ${new Date(sched.dropTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })})`
  });
  await booking.save();

  notify.customer(booking, 'rescheduled').catch(() => {});
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.booking_rescheduled',
    bookingId: booking.bookingId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    target: { type: 'booking', id: booking.bookingId },
    message: `Admin rescheduled ${booking.bookingId} (${sched.holdHours}h, drop=${booking.drop?.name})`,
    changes: {
      before: prev,
      after: { pickupTime: booking.pickupTime, dropTime: booking.dropTime, drop: booking.drop, dropWindow: booking.dropWindow, dropInstructions: booking.dropInstructions }
    }
  });

  const staff = svc.staffView(booking);
  const payload = { booking: staff, byAdmin: true };
  realtime.emitToBooking(booking.bookingId, 'booking:modified', payload);
  realtime.emitSync({
    event: 'sync:booking_modified',
    bookingId: booking.bookingId,
    customerId: booking.user ? String(booking.user._id || booking.user) : null,
    captainId: booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain._id || booking.vehicle.captain) : null,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload
  });
  res.json({ ok: true, booking: staff });
};

// POST /api/admin/broadcast { target: 'all'|'captains'|'customers'|'booking'|'user', bookingId?, userId?, title, message, severity? }
exports.sendBroadcast = async (req, res) => {
  const { target, bookingId, userId, title, message, severity = 'info' } = req.body;
  const notice = {
    title,
    message,
    severity,
    from: (req.user && req.user.name) || 'HoldMate Operations',
    bookingId: bookingId || null,
    at: new Date().toISOString()
  };

  if (target === 'booking' && bookingId) {
    const id = String(bookingId).trim().toUpperCase();
    realtime.emitToBooking(id, 'admin:notice', notice);
    if (isDbConnected()) {
      const b = await Booking.findOne({ bookingId: id }).populate('vehicle', 'code captain').lean();
      if (b) {
        if (b.user) realtime.emitToUser(String(b.user), 'admin:notice', notice);
        if (b.vehicle && b.vehicle.captain) realtime.emitToCaptain(String(b.vehicle.captain), 'admin:notice', notice);
      }
    }
  } else if (target === 'user' && userId) {
    realtime.emitToUser(userId, 'admin:notice', notice);
  } else if (target === 'captains') {
    realtime.emitToRole('captain', 'admin:notice', notice);
  } else if (target === 'customers') {
    realtime.emitToRole('customer', 'admin:notice', notice);
  } else {
    realtime.emitToRole('all', 'admin:notice', notice);
  }

  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.broadcast_sent',
    severity,
    bookingId: bookingId || null,
    target: { type: target, id: bookingId || userId || target, label: title },
    message: `Admin broadcast to ${target}: ${title} — ${message}`,
    metadata: notice
  });

  res.json({ ok: true, notice });
};

// POST /api/admin/bookings/:id/unlock-handover { regenerateOtp? }
exports.unlockHandover = async (req, res) => {
  const booking = isDbConnected()
    ? await populate(Booking.findOne({ bookingId: req.params.id }).select('+handoverAttempts +otpHash'))
    : memBookings.get(String(req.params.id || '').toUpperCase());
  if (!booking) throw new AppError(404, `Booking ${req.params.id} not found.`, 'BOOKING_NOT_FOUND');
  if (booking.status === 'delivered' || booking.status === 'cancelled') {
    throw new AppError(409, `A ${booking.status} booking cannot be unlocked.`, 'NOT_ACTIVE');
  }
  const prevAttempts = booking.handoverAttempts;
  booking.handoverAttempts = 0;
  let handoverOtp = null;
  if (req.body && req.body.regenerateOtp) {
    handoverOtp = randomDigits(4);
    booking.otpHash = await bcrypt.hash(handoverOtp, 10);
  }
  await booking.save();
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.handover_unlocked',
    severity: 'warn',
    bookingId: booking.bookingId,
    target: { type: 'booking', id: booking.bookingId },
    message: `Handover unlocked for ${booking.bookingId}${handoverOtp ? ' with regenerated OTP' : ''}`,
    changes: { before: { handoverAttempts: prevAttempts }, after: { handoverAttempts: 0, otpRegenerated: !!handoverOtp } }
  });
  const custId = booking.user ? String(booking.user._id || booking.user) : null;
  const capId = booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain) : null;
  realtime.emitSync({
    event: 'sync:handover_unlocked',
    bookingId: booking.bookingId,
    customerId: custId,
    captainId: capId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload: { unlocked: true, otpRegenerated: !!handoverOtp }
  });
  if (custId && handoverOtp) {
    realtime.emitToUser(custId, 'admin:notice', {
      title: `New Handover OTP for ${booking.bookingId}`,
      message: `Operations unlocked your handover and generated a new 4-digit OTP: ${handoverOtp}`,
      severity: 'info',
      bookingId: booking.bookingId,
      handoverOtp,
      at: new Date().toISOString()
    });
  }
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
  location: svc.vehicleLocation(v),
  lockers: lockerStats
});

// GET /api/admin/vehicles
const memCaptainRef = (id) => {
  const u = memUsers.find((x) => String(x._id) === String(id));
  return u ? { _id: u._id, name: u.name, phone: u.phone } : null;
};
const memVehicleView = (v) => vehicleAdminView({ ...v, captain: memCaptainRef(v.captain) }, memFleet.lockerStats(v._id));

exports.listVehicles = async (req, res) => {
  if (!isDbConnected()) return res.json({ vehicles: memFleet.list().map(memVehicleView) });
  const [vehicles, counts] = await Promise.all([
    Vehicle.find().populate('captain', 'name phone').sort({ code: 1 }).lean(),
    Locker.aggregate([{ $group: { _id: { vehicle: '$vehicle', status: '$status' }, n: { $sum: 1 } } }])
  ]);
  const stats = {};
  counts.forEach((c) => { const k = String(c._id.vehicle); (stats[k] = stats[k] || {})[c._id.status] = c.n; });
  res.json({ vehicles: vehicles.map((v) => vehicleAdminView(v, stats[String(v._id)] || {})) });
};

// POST /api/admin/vehicles { code, type, lockerCount?, captainId?, status? }
exports.createVehicle = async (req, res) => {
  const { code, type, lockerCount, captainId, status } = req.body;
  if (!isDbConnected()) {
    if (memFleet.byRef(code)) throw new AppError(409, `Vehicle ${code} already exists.`, 'DUPLICATE');
    if (captainId && !memUsers.some((u) => String(u._id) === String(captainId) && u.role === 'captain')) throw new AppError(400, 'captainId must be a user with the captain role.', 'NOT_A_CAPTAIN');
    const v = memFleet.add({ code, type, lockerCount, captain: captainId || null, status: status || 'idle' });
    audit.recordFromReq(req, { category: 'fleet', action: 'admin.vehicle_created', vehicleCode: v.code, target: { type: 'vehicle', id: v.code, label: v.type }, message: `Vehicle ${v.code} (${v.type}, ${v.lockerCount} lockers) registered`, changes: { after: { code: v.code, type: v.type, lockerCount: v.lockerCount, status: v.status } } });
    realtime.emitSync({ event: 'sync:fleet_updated', vehicleCode: v.code, captainId: v.captain ? String(v.captain) : null, payload: { vehicleCode: v.code, action: 'created' } });
    return res.status(201).json({ vehicle: memVehicleView(v) });
  }
  const vehicle = await Vehicle.create({
    code, type, status,
    lockerCount: lockerCount || DEFAULT_LOCKERS[type],
    captain: await assertCaptain(captainId)
  });
  await createLockers(vehicle);
  audit.recordFromReq(req, {
    category: 'fleet',
    action: 'admin.vehicle_created',
    vehicleCode: vehicle.code,
    target: { type: 'vehicle', id: vehicle.code, label: vehicle.type },
    message: `Vehicle ${vehicle.code} (${vehicle.type}, ${vehicle.lockerCount} lockers) registered`,
    changes: { after: { code: vehicle.code, type: vehicle.type, lockerCount: vehicle.lockerCount, status: vehicle.status } }
  });
  realtime.emitSync({
    event: 'sync:fleet_updated',
    vehicleCode: vehicle.code,
    captainId: vehicle.captain ? String(vehicle.captain) : null,
    payload: { vehicleCode: vehicle.code, action: 'created' }
  });
  res.status(201).json({ vehicle: vehicleAdminView(await vehicle.populate('captain', 'name phone'), { free: vehicle.lockerCount }) });
};

// PATCH /api/admin/vehicles/:id { type?, lockerCount?, captainId?, status? }
exports.updateVehicle = async (req, res) => {
  const vehicle = await findVehicle(req.params.id);
  if (!isDbConnected()) {
    const before = { type: vehicle.type, status: vehicle.status, lockerCount: vehicle.lockerCount, captain: vehicle.captain ? String(vehicle.captain) : null };
    const { type, lockerCount, captainId, status } = req.body;
    if (captainId && !memUsers.some((u) => String(u._id) === String(captainId) && u.role === 'captain')) throw new AppError(400, 'captainId must be a user with the captain role.', 'NOT_A_CAPTAIN');
    if (type) vehicle.type = type;
    if (status) vehicle.status = status;
    if (captainId !== undefined) vehicle.captain = captainId || null;
    if (lockerCount && lockerCount !== vehicle.lockerCount) {
      if (memFleet.lockersOf(vehicle._id).some((l) => l.status === 'holding' || l.status === 'out_for_delivery')) throw new AppError(409, 'Lockers can only be resized when all of them are free.', 'LOCKERS_BUSY');
      memFleet.resize(vehicle, lockerCount);
    }
    audit.recordFromReq(req, { category: 'fleet', action: 'admin.vehicle_updated', vehicleCode: vehicle.code, target: { type: 'vehicle', id: vehicle.code }, message: `Vehicle ${vehicle.code} updated`, changes: { before, after: { type: vehicle.type, status: vehicle.status, lockerCount: vehicle.lockerCount, captain: vehicle.captain ? String(vehicle.captain) : null } } });
    realtime.emitSync({ event: 'sync:fleet_updated', vehicleCode: vehicle.code, captainId: vehicle.captain ? String(vehicle.captain) : null, payload: { vehicleCode: vehicle.code, status: vehicle.status, action: 'updated' } });
    if (before.captain && before.captain !== (vehicle.captain ? String(vehicle.captain) : null)) realtime.emitToCaptain(before.captain, 'sync:fleet_updated', { vehicleCode: vehicle.code, action: 'unassigned' });
    return res.json({ vehicle: memVehicleView(vehicle) });
  }
  const before = { type: vehicle.type, status: vehicle.status, lockerCount: vehicle.lockerCount, captain: vehicle.captain ? String(vehicle.captain) : null };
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
  audit.recordFromReq(req, {
    category: 'fleet',
    action: 'admin.vehicle_updated',
    vehicleCode: vehicle.code,
    target: { type: 'vehicle', id: vehicle.code },
    message: `Vehicle ${vehicle.code} updated`,
    changes: { before, after: { type: vehicle.type, status: vehicle.status, lockerCount: vehicle.lockerCount, captain: vehicle.captain ? String(vehicle.captain) : null } }
  });
  realtime.emitSync({
    event: 'sync:fleet_updated',
    vehicleCode: vehicle.code,
    captainId: vehicle.captain ? String(vehicle.captain) : null,
    payload: { vehicleCode: vehicle.code, status: vehicle.status, action: 'updated' }
  });
  if (before.captain && before.captain !== (vehicle.captain ? String(vehicle.captain) : null)) {
    realtime.emitToCaptain(before.captain, 'sync:fleet_updated', { vehicleCode: vehicle.code, action: 'unassigned' });
  }
  const counts = await Locker.aggregate([
    { $match: { vehicle: vehicle._id } },
    { $group: { _id: '$status', n: { $sum: 1 } } }
  ]);
  const lockerStats = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  res.json({ vehicle: vehicleAdminView(await vehicle.populate('captain', 'name phone'), lockerStats) });
};

// DELETE /api/admin/vehicles/:id
exports.deleteVehicle = async (req, res) => {
  const vehicle = await findVehicle(req.params.id);
  if (!isDbConnected()) {
    const active = Array.from(memBookings.values()).filter((b) => b.vehicle && b.vehicle.code === vehicle.code && svc.ACTIVE.includes(b.status)).length;
    if (active) throw new AppError(409, `${vehicle.code} still has ${active} active booking(s). Reassign them first.`, 'VEHICLE_BUSY');
    memFleet.remove(vehicle._id);
    audit.recordFromReq(req, { category: 'fleet', action: 'admin.vehicle_deleted', severity: 'warn', vehicleCode: vehicle.code, target: { type: 'vehicle', id: vehicle.code }, message: `Vehicle ${vehicle.code} removed from fleet`, changes: { before: { code: vehicle.code, type: vehicle.type } } });
    realtime.emitSync({ event: 'sync:fleet_updated', vehicleCode: vehicle.code, captainId: vehicle.captain ? String(vehicle.captain) : null, payload: { vehicleCode: vehicle.code, action: 'deleted' } });
    return res.json({ ok: true, deleted: vehicle.code });
  }
  const active = await Booking.countDocuments({ vehicle: vehicle._id, status: { $in: svc.ACTIVE } });
  if (active) throw new AppError(409, `${vehicle.code} still has ${active} active booking(s). Reassign them first.`, 'VEHICLE_BUSY');
  const snapshot = { id: String(vehicle._id), code: vehicle.code, type: vehicle.type, lockerCount: vehicle.lockerCount, status: vehicle.status, captain: vehicle.captain ? String(vehicle.captain) : null };
  await Locker.deleteMany({ vehicle: vehicle._id });
  await vehicle.deleteOne();
  audit.recordFromReq(req, {
    category: 'fleet',
    action: 'admin.vehicle_deleted',
    severity: 'warn',
    vehicleCode: vehicle.code,
    target: { type: 'vehicle', id: vehicle.code },
    message: `Vehicle ${vehicle.code} removed from fleet (snapshot preserved in audit log)`,
    changes: { before: snapshot }
  });
  realtime.emitSync({
    event: 'sync:fleet_updated',
    vehicleCode: vehicle.code,
    captainId: snapshot.captain,
    payload: { vehicleCode: vehicle.code, action: 'deleted' }
  });
  res.json({ ok: true, deleted: vehicle.code });
};

/* ---------------- Captains ---------------- */

const captainView = (u, vehicles = []) => ({ id: u._id, name: u.name, phone: u.phone, role: u.role, vehicles, createdAt: u.createdAt });

// GET /api/admin/captains
exports.listCaptains = async (req, res) => {
  if (!isDbConnected()) {
    const caps = memUsers.filter((u) => u.role === 'captain');
    return res.json({ captains: caps.map((c) => captainView(c, memFleet.byCaptain(c._id).map((v) => v.code))) });
  }
  const captains = await User.find({ role: 'captain' }).sort({ name: 1 }).lean();
  const vehicles = captains.length
    ? await Vehicle.find({ captain: { $in: captains.map((c) => c._id) } }).select('code captain').lean()
    : [];
  const vehByCap = new Map();
  vehicles.forEach((v) => {
    const k = String(v.captain);
    if (!vehByCap.has(k)) vehByCap.set(k, []);
    vehByCap.get(k).push(v.code);
  });
  res.json({
    captains: captains.map((c) => captainView(c, vehByCap.get(String(c._id)) || []))
  });
};

// POST /api/admin/captains { name, phone }  (promotes an existing customer with that phone)
exports.createCaptain = async (req, res) => {
  const { name, phone } = req.body;
  if (!isDbConnected()) {
    let u = memUsers.find((x) => x.phone === phone);
    if (u && u.role !== 'customer') throw new AppError(409, `This phone already belongs to a ${u.role}.`, 'DUPLICATE');
    if (u) { u.role = 'captain'; u.name = name; } else u = await createUser({ name, phone, role: 'captain' }, User);
    audit.recordFromReq(req, { category: 'admin', action: 'admin.captain_created', target: { type: 'user', id: String(u._id), label: `${u.name} (${u.phone})` }, message: `Captain registered: ${u.name} (${u.phone})`, changes: { after: { id: String(u._id), name: u.name, phone: u.phone, role: u.role } } });
    realtime.emitSync({ event: 'sync:fleet_updated', captainId: String(u._id), payload: { action: 'captain_created' } });
    return res.status(201).json({ captain: captainView(u) });
  }
  let user = await User.findOne({ phone });
  if (user && user.role !== 'customer') throw new AppError(409, `This phone already belongs to a ${user.role}.`, 'DUPLICATE');
  if (user) { user.role = 'captain'; user.name = name; await user.save(); }
  else user = await User.create({ name, phone, role: 'captain' });
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.captain_created',
    target: { type: 'user', id: String(user._id), label: `${user.name} (${user.phone})` },
    message: `Captain registered: ${user.name} (${user.phone})`,
    changes: { after: { id: String(user._id), name: user.name, phone: user.phone, role: user.role } }
  });
  realtime.emitSync({ event: 'sync:fleet_updated', captainId: String(user._id), payload: { action: 'captain_created' } });
  res.status(201).json({ captain: captainView(user) });
};

async function findCaptain(id) {
  if (!isDbConnected()) {
    const u = memUsers.find((x) => String(x._id) === String(id) && x.role === 'captain');
    if (!u) throw new AppError(404, 'Captain not found.', 'CAPTAIN_NOT_FOUND');
    if (typeof u.save !== 'function') u.save = async function save() { return this; };
    if (typeof u.deleteOne !== 'function') u.deleteOne = async function deleteOne() { const i = memUsers.indexOf(this); if (i > -1) memUsers.splice(i, 1); };
    return u;
  }
  const user = await User.findOne({ _id: id, role: 'captain' });
  if (!user) throw new AppError(404, 'Captain not found.', 'CAPTAIN_NOT_FOUND');
  return user;
}

// PATCH /api/admin/captains/:id { name?, phone? }
exports.updateCaptain = async (req, res) => {
  const user = await findCaptain(req.params.id);
  const before = { name: user.name, phone: user.phone };
  if (req.body.name) user.name = req.body.name;
  if (req.body.phone) user.phone = req.body.phone;
  await user.save();
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.captain_updated',
    target: { type: 'user', id: String(user._id), label: user.name },
    message: `Captain ${user.name} updated`,
    changes: { before, after: { name: user.name, phone: user.phone } }
  });
  realtime.emitSync({ event: 'sync:fleet_updated', captainId: String(user._id), payload: { action: 'captain_updated' } });
  res.json({ captain: captainView(user) });
};

// DELETE /api/admin/captains/:id  (unassigns their vehicles, then deletes the account)
exports.deleteCaptain = async (req, res) => {
  const user = await findCaptain(req.params.id);
  const snapshot = { id: String(user._id), name: user.name, phone: user.phone, email: user.email || null, role: user.role };
  if (isDbConnected()) await Vehicle.updateMany({ captain: user._id }, { $set: { captain: null } });
  else memFleet.byCaptain(user._id).forEach((v) => { v.captain = null; });
  await user.deleteOne();
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.captain_deleted',
    severity: 'warn',
    target: { type: 'user', id: snapshot.id, label: `${snapshot.name} (${snapshot.phone})` },
    message: `Captain ${snapshot.name} (${snapshot.phone}) deleted (snapshot preserved in audit log)`,
    changes: { before: snapshot }
  });
  realtime.emitSync({ event: 'sync:fleet_updated', captainId: snapshot.id, payload: { action: 'captain_deleted' } });
  res.json({ ok: true, deleted: user.phone });
};


/* ---------------- Customers & User Bookings ---------------- */

// GET /api/admin/customers?role=&search=
exports.listCustomers = async (req, res) => {
  const roleFilter = req.query && req.query.role ? req.query.role : null;
  const search = req.query && req.query.search ? req.query.search.trim().toLowerCase() : '';

  if (!isDbConnected()) {
    let users = [...memUsers];
    if (roleFilter) users = users.filter((u) => u.role === roleFilter);
    const allBookings = Array.from(memBookings.values());
    const customers = users.map((u) => {
      const userBookings = allBookings.filter((b) => b.user && String(b.user._id || b.user) === String(u._id));
      const logCount = memAuditLogs.filter((l) => String(l.actor?.userId) === String(u._id) || String(l.target?.id) === String(u._id)).length;
      return {
        id: u._id,
        name: u.name,
        phone: u.phone || '—',
        email: u.email || '—',
        gender: u.gender || '',
        role: u.role,
        createdAt: u.createdAt || null,
        lastLoginAt: u.lastLoginAt || null,
        loginCount: u.loginCount || 0,
        logCount,
        totalBookings: userBookings.length,
        totalSpent: userBookings.reduce((sum, b) => sum + ((b.price && b.price.total) || 0), 0),
        totalBags: userBookings.reduce((sum, b) => sum + (b.bags || 1), 0),
        bookings: userBookings.map(svc.staffView)
      };
    });
    return res.json({ customers });
  }

  const userQuery = roleFilter ? { role: roleFilter } : {};
  if (search) {
    const rx = new RegExp(escapeRegExp(search), 'i');
    userQuery.$or = [{ name: rx }, { phone: rx }, { email: rx }];
  }

  const users = await User.find(userQuery).sort({ createdAt: -1 }).lean();
  const userIds = users.map((u) => u._id);
  const userIdStrings = userIds.map((id) => String(id));

  const [bookings, logCountsAgg] = userIds.length
    ? await Promise.all([
        Booking.find({ user: { $in: userIds } })
          .select('+handoverAttempts')
          .populate('user', 'name phone email')
          .populate('vehicle', 'code type captain')
          .populate('locker', 'label')
          .sort({ createdAt: -1 })
          .lean(),
        AuditLog.aggregate([
          { $match: { 'actor.userId': { $in: userIdStrings } } },
          { $group: { _id: '$actor.userId', n: { $sum: 1 }, lastAt: { $max: '$occurredAt' } } }
        ])
      ])
    : [[], []];

  const logMetaByUser = Object.fromEntries(logCountsAgg.map((x) => [x._id, { count: x.n, lastAt: x.lastAt }]));
  const bookingsByUser = new Map();
  for (const b of bookings) {
    const uid = b.user && String(b.user._id || b.user);
    if (!uid) continue;
    if (!bookingsByUser.has(uid)) bookingsByUser.set(uid, []);
    bookingsByUser.get(uid).push(b);
  }

  const customers = users.map((u) => {
    const userBookings = bookingsByUser.get(String(u._id)) || [];
    const totalSpent = userBookings.reduce((sum, b) => sum + ((b.price && b.price.total) || 0), 0);
    const totalBags = userBookings.reduce((sum, b) => sum + (b.bags || 1), 0);
    const lm = logMetaByUser[String(u._id)] || { count: 0, lastAt: null };

    return {
      id: u._id,
      name: u.name,
      phone: u.phone || '—',
      email: u.email || '—',
      gender: u.gender || '',
      role: u.role,
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
      lastLoginAt: u.lastLoginAt || null,
      lastSeenAt: lm.lastAt || u.lastSeenAt || null,
      loginCount: u.loginCount || 0,
      logCount: lm.count,
      totalBookings: userBookings.length,
      totalSpent,
      totalBags,
      bookings: userBookings.map(svc.staffView)
    };
  });

  res.json({ customers });
};

// GET /api/admin/customers/:id/logs?page=&limit=
exports.getCustomerLogs = async (req, res) => {
  const uid = req.params.id;
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.min(300, Math.max(1, parseInt(req.query.limit || '100', 10)));

  let user;
  let bookings = [];
  if (!isDbConnected()) {
    user = memUsers.find((u) => String(u._id) === String(uid));
    if (!user) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    bookings = Array.from(memBookings.values()).filter((b) => b.user && String(b.user._id || b.user) === String(uid));
  } else {
    user = await User.findById(uid);
    if (!user) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    bookings = await Booking.find({ user: user._id })
      .select('+handoverAttempts')
      .populate('user', 'name phone email')
      .populate('vehicle', 'code type captain')
      .populate('locker', 'label')
      .sort({ createdAt: -1 });
  }

  const auditData = await audit.getUserAudit(uid, { page, limit });
  res.json({
    customer: {
      id: user._id,
      name: user.name,
      phone: user.phone || '—',
      email: user.email || '—',
      gender: user.gender || '',
      role: user.role,
      createdAt: user.createdAt || null,
      lastLoginAt: user.lastLoginAt || null,
      loginCount: user.loginCount || 0
    },
    bookings: bookings.map(svc.staffView),
    totalLogs: auditData.total,
    logs: auditData.logs
  });
};

/* ---------------- Full Audit & Telemetry Logs ---------------- */

// GET /api/admin/logs
exports.listLogs = async (req, res) => {
  const result = await audit.queryLogs(req.query);
  res.json(result);
};

// GET /api/admin/logs/summary
exports.logSummary = async (req, res) => {
  const summary = await audit.getSummary();
  res.json(summary);
};

// GET /api/admin/logs/export?format=csv|json&...
exports.exportLogs = async (req, res) => {
  const format = req.query.format === 'csv' ? 'csv' : 'json';
  const exported = await audit.exportLogs(req.query, format);
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.logs_exported',
    message: `Admin exported ${exported.count} audit logs as ${format.toUpperCase()}`,
    metadata: { format, count: exported.count, filters: req.query }
  });
  res.setHeader('Content-Type', exported.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
  res.send(exported.body);
};

// POST /api/admin/bookings/:id/verify-upi { approve: true|false, note? }
exports.verifyUpiPayment = async (req, res) => {
  const id = String(req.params.id || '').trim().toUpperCase();
  const { approve = true, note = '' } = req.body;
  const isMem = !isDbConnected();
  const booking = isMem
    ? memBookings.get(id)
    : await populate(Booking.findOne({ bookingId: id }));
  if (!booking) throw new AppError(404, `Booking ${id} not found.`, 'BOOKING_NOT_FOUND');

  booking.payment = booking.payment || {};
  if (!['pending_verification', 'pending'].includes(booking.payment.status)) {
    throw new AppError(409, `Booking ${id} payment status is "${booking.payment.status}" and cannot be verified here.`, 'BAD_PAYMENT_STATE');
  }

  if (approve) {
    booking.payment.status = 'paid';
    booking.payment.paidAt = new Date();
    booking.payment.gatewayFeePaise = 0;
    booking.payment.netSettlementPaise = booking.payment.amountPaise || Math.round((booking.price && booking.price.total ? booking.price.total : 0) * 100);
    if (!isMem && typeof booking.save === 'function') await booking.save();
    notify.customer(booking, 'paid').catch(() => {});
  } else {
    booking.payment.status = 'failed';
    if (!isMem && typeof booking.save === 'function') await booking.save();
  }

  audit.recordFromReq(req, {
    category: 'payment',
    action: approve ? 'payment.upi_verified' : 'payment.upi_rejected',
    bookingId: booking.bookingId,
    message: `Admin ${approve ? 'approved' : 'rejected'} UPI UTR ${booking.payment.ref || ''} for ${booking.bookingId}${note ? ` (${note})` : ''}`,
    changes: { after: svc.customerView(booking).payment }
  });
  realtime.emitToBooking(booking.bookingId, 'booking:payment', { bookingId: booking.bookingId, payment: svc.customerView(booking).payment });
  realtime.emitSync({
    event: 'sync:payment',
    bookingId: booking.bookingId,
    customerId: booking.user ? String(booking.user._id || booking.user) : null,
    payload: { payment: svc.customerView(booking).payment }
  });

  res.json({ ok: true, booking: svc.staffView(booking) });
};


/* ---------------- People: staff and roles ---------------- */

const userView = (u) => ({ id: u._id, name: u.name, phone: u.phone || null, email: u.email || null, role: u.role });

async function loadUser(id) {
  if (!isDbConnected()) {
    const u = memUsers.find((x) => String(x._id) === String(id));
    if (!u) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    if (typeof u.save !== 'function') u.save = async function save() { return this; };
    return u;
  }
  const u = await User.findById(id);
  if (!u) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
  return u;
}

async function countAdmins() {
  return isDbConnected() ? User.countDocuments({ role: 'admin' }) : memUsers.filter((u) => u.role === 'admin').length;
}

async function applyRole(req, user, role) {
  if (String(user._id) === String(req.user._id) && role !== user.role) {
    throw new AppError(400, "You can't change your own role. Ask another admin.", 'OWN_ROLE');
  }
  if (user.role === 'admin' && role !== 'admin' && (await countAdmins()) <= 1) {
    throw new AppError(409, 'This is the only admin. Add another admin before changing this one.', 'LAST_ADMIN');
  }
  const before = user.role;
  if (before === 'captain' && role !== 'captain') {
    if (isDbConnected()) await Vehicle.updateMany({ captain: user._id }, { $set: { captain: null } });
    else memFleet.byCaptain(user._id).forEach((v) => { v.captain = null; });
  }
  user.role = role;
  await user.save();
  audit.recordFromReq(req, {
    category: 'admin',
    action: 'admin.user_role_changed',
    severity: role === 'admin' || before === 'admin' ? 'warn' : 'info',
    target: { type: 'user', id: String(user._id), label: `${user.name} (${user.phone || user.email || ''})` },
    message: `${user.name} changed from ${before} to ${role}`,
    changes: { before: { role: before }, after: { role } }
  });
  realtime.emitToUser(String(user._id), 'account:role', { role });
  realtime.emitSync({ event: 'sync:fleet_updated', captainId: role === 'captain' || before === 'captain' ? String(user._id) : null, payload: { action: 'role_changed', userId: String(user._id), role } });
  return before;
}

// POST /api/admin/staff { name, phone, role: 'captain' | 'admin' }  (adds or promotes by mobile number)
exports.createStaff = async (req, res) => {
  const { name, phone, role } = req.body;
  let user = isDbConnected() ? await User.findOne({ phone }) : await findUserByPhone(phone, User);
  if (user && user.role === role) throw new AppError(409, `${user.name} is already a ${role}.`, 'DUPLICATE');
  let created = false;
  if (!user) {
    user = await createUser({ name, phone, role: 'customer' }, User);
    created = true;
  } else if (name && (!user.name || user.name === 'HoldMate customer')) {
    user.name = name;
  }
  if (typeof user.save !== 'function') user.save = async function save() { return this; };
  await applyRole(req, user, role);
  res.status(created ? 201 : 200).json({ user: userView(user), created });
};

// PATCH /api/admin/users/:id/role { role }
exports.setUserRole = async (req, res) => {
  const user = await loadUser(req.params.id);
  if (user.role === req.body.role) return res.json({ user: userView(user), unchanged: true });
  await applyRole(req, user, req.body.role);
  res.json({ user: userView(user) });
};

/* ---------------- Lockers ---------------- */

// PATCH /api/admin/vehicles/:id/lockers/:label { disabled }
exports.setLocker = async (req, res) => {
  const vehicle = await findVehicle(req.params.id);
  const label = String(req.params.label || '').toUpperCase();
  const disabled = Boolean(req.body.disabled);
  let locker;
  if (!isDbConnected()) locker = memFleet.lockersOf(vehicle._id).find((l) => l.label === label);
  else locker = await Locker.findOne({ vehicle: vehicle._id, label });
  if (!locker) throw new AppError(404, `Locker ${label} not found on ${vehicle.code}.`, 'LOCKER_NOT_FOUND');
  if (locker.status === 'holding' || locker.status === 'out_for_delivery') {
    throw new AppError(409, `Locker ${label} has bags in it right now. Disable it after it's emptied.`, 'LOCKER_BUSY');
  }
  const next = disabled ? 'disabled' : 'free';
  if (!isDbConnected()) memFleet.setLockerStatus(locker._id, next);
  else await Locker.updateOne({ _id: locker._id }, { $set: { status: next, booking: null } });
  audit.recordFromReq(req, {
    category: 'fleet',
    action: disabled ? 'admin.locker_disabled' : 'admin.locker_enabled',
    vehicleCode: vehicle.code,
    target: { type: 'locker', id: `${vehicle.code}/${label}` },
    message: `Locker ${label} on ${vehicle.code} ${disabled ? 'taken out of use' : 'back in use'}`,
    changes: { before: { status: locker.status }, after: { status: next } }
  });
  realtime.emitSync({ event: 'sync:fleet_updated', vehicleCode: vehicle.code, payload: { vehicleCode: vehicle.code, action: 'locker', label, status: next } });
  res.json({ ok: true, vehicle: vehicle.code, label, status: next });
};
