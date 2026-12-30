/**
 * Locker assignment, status rules, ETA and the different views of a booking.
 */
const mongoose = require('mongoose');
const { Vehicle, Locker, Booking } = require('../models');
const { memBookings } = require('../models/memStore');
const memFleet = require('../models/memFleet');
const { VEHICLE_TYPES, VEHICLE_NAMES, DEFAULT_LOCKERS, AVG_SPEED_KMH, LIMITS } = require('../config/pricing');
const { suggestVehicle } = require('./pricing.service');
const { roadKm, fromPoint, round1 } = require('../utils/geo');
const { byLabel } = require('../utils/ids');
const AppError = require('../utils/AppError');
const settings = require('./settings.service');
const notif = require('./notification.service');

const ACTIVE = Booking.ACTIVE_STATUSES;
const NEXT_STATUS = { booked: 'picked_up', picked_up: 'in_locker', in_locker: 'on_the_way', on_the_way: 'arrived' };
const LIVE_WINDOW_MS = 5 * 60 * 1000; // a position newer than this counts as "live"
const IMMEDIATE_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Resolve canonical pickup/drop schedule and holdHours on the server.
 * When dropTime is passed, holdHours is always computed server-side as ceil((dropTime - pickupTime) / 1h).
 * When dropTime is omitted, legacy callers passing pickupTime + holdHours compute dropTime = pickupTime + holdHours.
 */
function resolveSchedule({ pickupTime, dropTime, holdHours }) {
  const start = pickupTime ? new Date(pickupTime) : new Date();
  if (Number.isNaN(start.getTime())) {
    throw new AppError(422, 'Pickup time must be a valid date/time.', 'BAD_TIME');
  }
  if (dropTime) {
    const end = new Date(dropTime);
    if (Number.isNaN(end.getTime())) {
      throw new AppError(422, 'Drop-off time must be a valid date/time.', 'BAD_TIME');
    }
    const diffMs = end.getTime() - start.getTime();
    if (diffMs <= 0) {
      throw new AppError(422, 'Drop-off time must be later than pickup time.', 'BAD_TIME');
    }
    const { minHours, maxHours } = settings.get().limits;
    if (diffMs < minHours * 3600000 - 5 * 60 * 1000) {
      throw new AppError(422, `Minimum storage & drop-off duration is ${minHours} hour${minHours === 1 ? '' : 's'}.`, 'BAD_TIME');
    }
    const derivedHours = Math.max(1, Math.ceil(diffMs / 3600000));
    if (derivedHours > maxHours) {
      throw new AppError(422, `Hold duration between pickup and drop-off cannot exceed ${maxHours} hours.`, 'BAD_TIME');
    }
    return { pickupTime: start, dropTime: end, holdHours: derivedHours, holdUntil: end };
  }
  const lim = settings.get().limits;
  const hours = Math.max(lim.minHours, Math.min(lim.maxHours, Math.round(Number(holdHours) || 4)));
  const end = new Date(start.getTime() + hours * 3600000);
  return { pickupTime: start, dropTime: end, holdHours: hours, holdUntil: end };
}

function getDropTime(b) {
  if (!b) return null;
  if (b.dropTime) return new Date(b.dropTime);
  if (b.holdUntil) return new Date(b.holdUntil);
  if (b.pickupTime) return new Date(new Date(b.pickupTime).getTime() + (Number(b.holdHours) || 4) * 3600000);
  return null;
}

function computeDropSla(b) {
  const target = getDropTime(b);
  if (!target || Number.isNaN(target.getTime())) return null;
  const win = b.dropWindow || '30min';
  const graceMin = win === '1hr' ? 60 : win === '30min' ? 30 : 10;
  const graceMs = graceMin * 60000;
  if (b.status === 'delivered') {
    const doneAt = b.actualDeliveredAt ? new Date(b.actualDeliveredAt) : new Date(b.updatedAt || target);
    const delayMinutes = Math.round((doneAt.getTime() - target.getTime()) / 60000);
    const onTime = doneAt.getTime() <= target.getTime() + graceMs;
    return { status: onTime ? 'completed_on_time' : 'completed_late', delayMinutes: Math.max(0, delayMinutes), targetAt: target.toISOString(), deliveredAt: doneAt.toISOString() };
  }
  if (b.status === 'cancelled') {
    return { status: 'cancelled', targetAt: target.toISOString() };
  }
  const remainingMin = Math.round((target.getTime() - Date.now()) / 60000);
  if (Date.now() > target.getTime() + graceMs) {
    return { status: 'overdue', overdueMinutes: Math.abs(remainingMin), targetAt: target.toISOString() };
  }
  if (remainingMin <= 60) {
    return { status: 'due_soon', minutesRemaining: Math.max(0, remainingMin), targetAt: target.toISOString() };
  }
  return { status: 'scheduled', minutesRemaining: remainingMin, targetAt: target.toISOString() };
}

function isImmediatePickup(pickupTime) {
  if (!pickupTime) return true;
  return new Date(pickupTime).getTime() <= Date.now() + IMMEDIATE_WINDOW_MS;
}

/** Locker status that matches a booking status. */
function lockerStatusFor(bookingStatus) {
  if (bookingStatus === 'on_the_way' || bookingStatus === 'arrived') return 'out_for_delivery';
  if (ACTIVE.includes(bookingStatus)) return 'holding';
  return 'free';
}

/**
 * Reserve a locker on the smallest suitable vehicle (or on one specific vehicle) using
 * time-window overlap checks so future bookings do not lock physical lockers prematurely.
 * Returns { vehicle, locker, deferred } or null when every suitable locker is taken.
 */
async function claimLocker({ minType, vehicleId, bookingObjectId, lockerStatus = 'holding', pickupTime, dropTime, holdHours = 4 }) {
  if (mongoose.connection.readyState !== 1) {
    return memFleet.claim({ minType, vehicleId, bookingId: bookingObjectId, lockerStatus });
  }
  let vehicles;
  if (vehicleId) {
    vehicles = await Vehicle.find({ _id: vehicleId });
  } else {
    const allowed = VEHICLE_TYPES.slice(Math.max(0, VEHICLE_TYPES.indexOf(minType)));
    vehicles = await Vehicle.find({ type: { $in: allowed }, status: { $ne: 'offline' } });
    // smallest suitable type first; prefer vehicles that have a captain assigned
    vehicles.sort((a, b) => VEHICLE_TYPES.indexOf(a.type) - VEHICLE_TYPES.indexOf(b.type) || (b.captain ? 1 : 0) - (a.captain ? 1 : 0));
  }

  const start = pickupTime ? new Date(pickupTime) : new Date();
  const end = dropTime ? new Date(dropTime) : new Date(start.getTime() + (Number(holdHours) || 4) * 3600000);
  const immediate = isImmediatePickup(start);

  for (const vehicle of vehicles) {
    const [candidates, overlapping] = await Promise.all([
      Locker.find(immediate ? { vehicle: vehicle._id, status: 'free' } : { vehicle: vehicle._id, status: { $ne: 'disabled' } }).select('_id label status').lean(),
      Booking.find({
        _id: { $ne: bookingObjectId },
        vehicle: vehicle._id,
        status: { $in: ACTIVE },
        pickupTime: { $lt: end },
        $or: [{ dropTime: { $gt: start } }, { holdUntil: { $gt: start } }, { holdUntil: null }]
      }).select('locker').lean()
    ]);

    const takenIds = new Set(overlapping.map((b) => String(b.locker)));
    candidates.sort(byLabel);

    for (const candidate of candidates) {
      if (takenIds.has(String(candidate._id))) continue;
      if (!immediate) {
        return { vehicle, locker: candidate, deferred: true };
      }
      const locker = await Locker.findOneAndUpdate(
        { _id: candidate._id, status: 'free' },
        { $set: { status: lockerStatus, booking: bookingObjectId } },
        { returnDocument: 'after' }
      );
      if (locker) return { vehicle, locker, deferred: false };
    }
  }
  return null;
}

async function releaseLocker(lockerId, bookingObjectId) {
  if (!lockerId) return;
  if (mongoose.connection.readyState !== 1) return memFleet.release(lockerId);
  const filter = { _id: lockerId._id || lockerId, status: { $ne: 'disabled' } };
  if (bookingObjectId) filter.$or = [{ booking: bookingObjectId }, { booking: null }];
  await Locker.updateOne(filter, { $set: { status: 'free', booking: null } });
}

/** Check real locker availability across suitable vehicles for an advance or immediate time slot. */
async function getSlotAvailability({ pickupTime, dropTime, holdHours = 4, serviceType = 'standard', bags = 1, weightKg = 5 }) {
  const minType = suggestVehicle({ serviceType, bags: Number(bags) || 1, weightKg: Number(weightKg) || 5 });
  const allowed = VEHICLE_TYPES.slice(Math.max(0, VEHICLE_TYPES.indexOf(minType)));
  const start = pickupTime ? new Date(pickupTime) : new Date();
  const end = dropTime ? new Date(dropTime) : new Date(start.getTime() + (Number(holdHours) || 4) * 3600000);
  const immediate = isImmediatePickup(start);

  if (mongoose.connection.readyState !== 1) {
    const fleet = [
      { code: 'HM-B4', type: 'bike', total: DEFAULT_LOCKERS.bike },
      { code: 'HM-A2', type: 'auto', total: DEFAULT_LOCKERS.auto },
      { code: 'HM-01', type: 'van', total: DEFAULT_LOCKERS.van },
      { code: 'HM-T1', type: 'truck', total: DEFAULT_LOCKERS.truck }
    ].filter((v) => allowed.includes(v.type));

    const overlapping = Array.from(memBookings.values()).filter((b) => {
      if (!ACTIVE.includes(b.status)) return false;
      const bStart = new Date(b.pickupTime || 0);
      const bEnd = getDropTime(b) || new Date(bStart.getTime() + (b.holdHours || 4) * 3600000);
      return bStart < end && bEnd > start;
    });
    const totalSuitableLockers = fleet.reduce((s, v) => s + v.total, 0);
    const availableLockers = Math.max(0, totalSuitableLockers - overlapping.length);
    return {
      available: availableLockers > 0,
      immediate,
      pickupTime: start.toISOString(),
      dropTime: end.toISOString(),
      holdUntil: end.toISOString(),
      recommendedVehicle: { type: minType, name: VEHICLE_NAMES[minType] },
      suitableVehicles: fleet.map((v) => v.code),
      totalSuitableLockers,
      overlappingBookings: overlapping.length,
      availableLockers
    };
  }

  const vehicles = await Vehicle.find({ type: { $in: allowed }, status: { $ne: 'offline' } }).select('_id code').lean();
  const vehicleIds = vehicles.map((v) => v._id);
  let totalSuitableLockers = 0;
  let availableLockers = 0;
  let overlappingBookings = 0;
  const suitableVehicles = [];

  if (vehicleIds.length > 0) {
    const [allCandidates, allOverlapping] = await Promise.all([
      Locker.find(immediate ? { vehicle: { $in: vehicleIds }, status: 'free' } : { vehicle: { $in: vehicleIds } }).select('_id vehicle').lean(),
      Booking.find({
        vehicle: { $in: vehicleIds },
        status: { $in: ACTIVE },
        pickupTime: { $lt: end },
        $or: [{ dropTime: { $gt: start } }, { holdUntil: { $gt: start } }, { holdUntil: null }]
      }).select('vehicle locker').lean()
    ]);

    const candsByVeh = new Map();
    for (const c of allCandidates) {
      const k = String(c.vehicle);
      if (!candsByVeh.has(k)) candsByVeh.set(k, []);
      candsByVeh.get(k).push(c);
    }
    const takenByVeh = new Map();
    for (const o of allOverlapping) {
      const k = String(o.vehicle);
      if (!takenByVeh.has(k)) takenByVeh.set(k, new Set());
      if (o.locker) takenByVeh.get(k).add(String(o.locker));
    }

    for (const v of vehicles) {
      const k = String(v._id);
      const candidates = candsByVeh.get(k) || [];
      const takenIds = takenByVeh.get(k) || new Set();
      const freeInSlot = candidates.filter((c) => !takenIds.has(String(c._id))).length;
      totalSuitableLockers += candidates.length;
      availableLockers += freeInSlot;
      if (freeInSlot > 0) suitableVehicles.push(v.code);
    }
    overlappingBookings = allOverlapping.length;
  }

  return {
    available: availableLockers > 0,
    immediate,
    pickupTime: start.toISOString(),
    dropTime: end.toISOString(),
    holdUntil: end.toISOString(),
    recommendedVehicle: { type: minType, name: VEHICLE_NAMES[minType] },
    suitableVehicles,
    totalSuitableLockers,
    overlappingBookings,
    availableLockers
  };
}

/** Keep the physical locker status in step with the booking status. */
async function syncLocker(booking) {
  if (!booking.locker) return;
  const status = lockerStatusFor(booking.status);
  if (status === 'free') return releaseLocker(booking.locker, booking._id);
  if (mongoose.connection.readyState !== 1) return memFleet.setLockerStatus(booking.locker, status);
  const lockerId = booking.locker._id || booking.locker;
  const updated = await Locker.findOneAndUpdate(
    { _id: lockerId, $or: [{ booking: booking._id }, { booking: null }, { status: 'free' }] },
    { $set: { status, booking: booking._id } },
    { returnDocument: 'after' }
  );
  if (!updated && booking.vehicle) {
    const vehicleId = booking.vehicle._id || booking.vehicle;
    const alt = await Locker.findOneAndUpdate(
      { vehicle: vehicleId, status: 'free' },
      { $set: { status, booking: booking._id } },
      { returnDocument: 'after' }
    );
    if (alt) {
      booking.locker = alt._id;
      await booking.save();
    }
  }
}

function canCancel(booking) {
  return booking.status === 'booked' && new Date(booking.pickupTime).getTime() - Date.now() >= settings.get().limits.cancelBeforeMinutes * 60 * 1000;
}

function isLive(vehicle) {
  return !!(vehicle && vehicle.lastSeenAt && Date.now() - new Date(vehicle.lastSeenAt).getTime() < LIVE_WINDOW_MS);
}

/** ETA to the drop-off (via the pickup if not yet picked up). Uses the vehicle position when known. */
function eta(booking, vehicle) {
  if (booking.status === 'delivered' || booking.status === 'cancelled') return null;
  if (booking.status === 'arrived') return { minutes: 0, distanceKm: 0, basis: 'arrived' };
  const loc = vehicle && vehicle.currentLocation ? fromPoint(vehicle.currentLocation) : null;
  let km;
  let basis = 'estimate';
  if (loc) {
    km = booking.status === 'booked' ? roadKm(loc, booking.pickup) + roadKm(booking.pickup, booking.drop) : roadKm(loc, booking.drop);
    basis = isLive(vehicle) ? 'live' : 'last_known';
  } else {
    km = roadKm(booking.pickup, booking.drop);
  }
  const speed = vehicle && vehicle.speed >= 8 && isLive(vehicle) ? vehicle.speed : AVG_SPEED_KMH;
  return { minutes: Math.max(1, Math.round((km / speed) * 60)), distanceKm: round1(km), basis };
}

function vehicleLocation(vehicle) {
  const loc = vehicle && vehicle.currentLocation ? fromPoint(vehicle.currentLocation) : null;
  if (!loc) return null;
  return { ...loc, speed: vehicle.speed || 0, heading: vehicle.heading || 0, at: vehicle.lastSeenAt, live: isLive(vehicle) };
}

const history = (b) => (b.statusHistory || []).map((h) => ({
  status: h.status,
  at: h.at,
  ...(h.actorName ? { actorName: h.actorName } : {}),
  ...(h.actorRole ? { actorRole: h.actorRole } : {}),
  ...(h.note ? { note: h.note } : {})
}));
const vehicleRef = (v) => (v && v._id ? { code: v.code, type: v.type } : null);
const captainRef = (v) => {
  if (!v) return null;
  if (v.captain && typeof v.captain === 'object' && v.captain.name) {
    return { name: v.captain.name, ...(v.captain.phone ? { phone: v.captain.phone } : {}) };
  }
  return v.captainInfo || null;
};
const lockerLabel = (l) => (l && l.label ? l.label : null);

/** Public tracking view: no names, phone numbers, dropContact or OTPs. */
function publicView(b) {
  const dropTime = getDropTime(b);
  return {
    bookingId: b.bookingId,
    status: b.status,
    statusHistory: history(b),
    serviceType: b.serviceType,
    pickup: b.pickup,
    drop: b.drop,
    pickupTime: b.pickupTime,
    dropTime,
    dropWindow: b.dropWindow || '30min',
    actualPickedUpAt: b.actualPickedUpAt || null,
    actualDeliveredAt: b.actualDeliveredAt || null,
    dropSla: computeDropSla(b),
    vehicle: b.vehicle && b.vehicle._id ? { ...vehicleRef(b.vehicle), location: vehicleLocation(b.vehicle) } : null,
    locker: lockerLabel(b.locker),
    sealNumber: b.sealNumber || null,
    eta: eta(b, b.vehicle && b.vehicle._id ? b.vehicle : null)
  };
}

/** The customer's own view of a booking. */
function customerView(b) {
  const vBase = vehicleRef(b.vehicle);
  const cap = captainRef(b.vehicle);
  const dropTime = getDropTime(b);
  return {
    bookingId: b.bookingId,
    serviceType: b.serviceType,
    status: b.status,
    statusHistory: history(b),
    pickup: b.pickup,
    drop: b.drop,
    pickupTime: b.pickupTime,
    dropTime,
    dropWindow: b.dropWindow || '30min',
    dropInstructions: b.dropInstructions || '',
    dropContact: b.dropContact && (b.dropContact.name || b.dropContact.phone)
      ? { name: b.dropContact.name || '', phone: b.dropContact.phone || '' }
      : null,
    holdHours: b.holdHours,
    holdUntil: dropTime,
    actualPickedUpAt: b.actualPickedUpAt || null,
    actualDeliveredAt: b.actualDeliveredAt || null,
    dropSla: computeDropSla(b),
    bags: b.bags,
    weightKg: b.weightKg,
    distanceKm: b.distanceKm,
    price: b.price,
    vehicle: vBase ? { ...vBase, ...(cap ? { captain: cap } : {}) } : null,
    locker: lockerLabel(b.locker),
    sealNumber: b.sealNumber,
    photos: b.photos || [],
    payment: {
      status: b.payment && b.payment.status,
      provider: b.payment && b.payment.provider,
      method: b.payment && b.payment.method,
      ref: b.payment && b.payment.ref,
      orderId: b.payment && b.payment.orderId,
      refundId: b.payment && b.payment.refundId,
      paidAt: b.payment && b.payment.paidAt,
      ...(b.payment && b.payment.receiptNumber ? { receiptNumber: b.payment.receiptNumber } : {}),
      ...(b.payment && b.payment.adjustment ? { adjustment: b.payment.adjustment } : {}),
      ...(b.payment && b.payment.gatewayFeePaise != null ? { gatewayFeePaise: b.payment.gatewayFeePaise } : {}),
      ...(b.payment && b.payment.netSettlementPaise != null ? { netSettlementPaise: b.payment.netSettlementPaise } : {})
    },
    ...(b.collegeCode ? { collegeCode: b.collegeCode } : {}),
    ...(b.couponCode ? { couponCode: b.couponCode } : {}),
    ...(b.groupBookingId ? { groupBookingId: b.groupBookingId } : {}),
    ...(b.loyaltyPointsEarned ? { loyaltyPointsEarned: b.loyaltyPointsEarned } : {}),
    ...(b.loyaltyPointsRedeemed ? { loyaltyPointsRedeemed: b.loyaltyPointsRedeemed } : {}),
    ...(b.notes ? { notes: b.notes } : {}),
    ...(b.reminderRequested !== undefined ? { reminderRequested: b.reminderRequested } : {}),
    canCancel: canCancel(b),
    createdAt: b.createdAt,
    whatsappUrl: notif.getWhatsAppUrl((b.user && b.user.phone) || '9000000009', notif.formatWhatsAppDeliveryMessage(b))
  };
}

/** Captain/admin view: adds the customer's name and phone so the captain can call. */
function staffView(b) {
  const attempts = Number(b.handoverAttempts) || 0;
  return {
    ...customerView(b),
    customer: b.user && b.user._id ? { id: b.user._id, name: b.user.name, phone: b.user.phone, email: b.user.email || null } : null,
    photos: b.photos || [],
    holdUntil: b.holdUntil || null,
    updatedAt: b.updatedAt || null,
    handoverAttempts: attempts,
    handoverLocked: attempts >= 5
  };
}

function pushStatus(booking, status, byUserId, extra = {}) {
  const now = new Date();
  booking.status = status;
  if (status === 'picked_up' && !booking.actualPickedUpAt) {
    booking.actualPickedUpAt = now;
  }
  if (status === 'delivered' && !booking.actualDeliveredAt) {
    booking.actualDeliveredAt = now;
  }
  booking.statusHistory.push({
    status,
    at: now,
    by: byUserId,
    ...(extra.actorName ? { actorName: extra.actorName } : {}),
    ...(extra.actorRole ? { actorRole: extra.actorRole } : {}),
    ...(extra.note ? { note: extra.note } : {})
  });
}

module.exports = {
  ACTIVE, NEXT_STATUS, LIVE_WINDOW_MS, IMMEDIATE_WINDOW_MS, isImmediatePickup,
  resolveSchedule, getDropTime, computeDropSla,
  lockerStatusFor, claimLocker, releaseLocker, syncLocker, getSlotAvailability, canCancel, isLive,
  eta, vehicleLocation, publicView, customerView, staffView, pushStatus
};
