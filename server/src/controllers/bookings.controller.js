/**
 * Customer bookings.
 */
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { Booking } = require('../models');
const { memBookings } = require('../models/memStore');
const AppError = require('../utils/AppError');
const env = require('../config/env');
const settings = require('../services/settings.service');
const cancelMin = () => settings.get().limits.cancelBeforeMinutes;
const { haversine, kmFromHub, inZone, round1 } = require('../utils/geo');
const { randomDigits, newBookingId, newSealNumber } = require('../utils/ids');
const { calculateQuote } = require('../services/pricing.service');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const notif = require('../services/notification.service');
const notify = require('../services/notify.service');
const razorpay = require('../services/razorpay.service');
const audit = require('../services/audit.service');
const growth = require('../services/growth.service');

const RESERVED_IDS = new Set(['HM-4821']); // demo booking

function isBookingOwnerOrStaff(b, user) {
  if (!b || !user) return false;
  if (user.role === 'admin') return true;
  if (b.bookingId === 'HM-4821') return true;
  const ownerId = (b.user && b.user._id) || b.user;
  return String(ownerId) === String(user._id);
}

const populate = (q) => q.populate({ path: 'vehicle', select: 'code type captain', populate: { path: 'captain', select: 'name phone' } }).populate('locker', 'label');

// POST /api/bookings
exports.create = async (req, res) => {
  const b = req.body;
  const drop = b.drop || (b.serviceType === 'store' || b.serviceType === 'events' ? b.pickup : null);
  if (!drop) throw new AppError(400, 'drop: Drop-off location is required for this service.', 'VALIDATION_ERROR');

  // Zone checks (server-side, never trust the client)
  for (const [label, p] of [['Pickup', b.pickup], ['Drop-off', drop]]) {
    if (!inZone(p)) {
      throw new AppError(422, `${label} "${p.name}" is ${round1(kmFromHub(p))} km from Coimbatore Junction, outside our ${settings.get().serviceRadiusKm} km service zone.`, 'OUTSIDE_ZONE');
    }
  }
  if (['standard', 'scheduled', 'express'].includes(b.serviceType) && haversine(b.pickup, drop) < 0.05) {
    throw new AppError(422, 'Pickup and drop-off are the same place. Choose "Store & hold" to get your bags back where you left them.', 'SAME_PLACE');
  }
  const sched = svc.resolveSchedule({ pickupTime: b.pickupTime, dropTime: b.dropTime, holdHours: b.holdHours });
  const pickupTime = sched.pickupTime;
  const dropTime = sched.dropTime;
  const holdHours = sched.holdHours;
  const holdUntil = sched.holdUntil;
  if (pickupTime.getTime() < Date.now() - 2 * 60 * 1000) throw new AppError(422, 'Pickup time must be in the future.', 'BAD_TIME');
  if (pickupTime.getTime() > Date.now() + 60 * 24 * 60 * 60 * 1000) throw new AppError(422, 'Bookings can be made up to 60 days ahead.', 'BAD_TIME');

  // Price is always recalculated here
  const quote = calculateQuote({ serviceType: b.serviceType, pickup: b.pickup, drop, hours: holdHours, bags: b.bags, weightKg: b.weightKg });
  let discountInfo = {
    couponCode: null,
    ambassadorCode: null,
    couponDiscount: 0,
    groupDiscount: 0,
    loyaltyDiscount: 0,
    pointsRedeemed: 0,
    discountTotal: 0,
    finalTotal: quote.price.total
  };
  if (b.couponCode || b.redeemPoints || (b.groupSize && b.groupSize > 1)) {
    discountInfo = await growth.validateAndComputeDiscount({
      couponCode: b.couponCode,
      subtotal: quote.price.total,
      collegeCode: b.collegeCode,
      redeemPoints: b.redeemPoints || 0,
      groupSize: b.groupSize || 1,
      user: req.user
    });
    quote.price = {
      ...quote.price,
      couponDiscount: discountInfo.couponDiscount,
      loyaltyDiscount: discountInfo.loyaltyDiscount,
      groupDiscount: discountInfo.groupDiscount,
      discountTotal: discountInfo.discountTotal,
      total: discountInfo.finalTotal
    };
  }

  // Reserve a locker on a suitable vehicle (time-window aware for future bookings)
  const bookingObjectId = new mongoose.Types.ObjectId();
  const claim = await svc.claimLocker({
    minType: quote.vehicle.type,
    bookingObjectId,
    pickupTime,
    dropTime,
    holdHours
  });
  if (!claim) throw new AppError(409, 'All suitable lockers are taken for that time window. Please try a later time or contact support.', 'NO_LOCKER');

  const otp = randomDigits(4);
  const otpHash = await bcrypt.hash(otp, 10);
  const cleanDropContact = b.dropContact && b.dropContact.name ? { name: b.dropContact.name, phone: b.dropContact.phone } : null;
  let booking = null;

  if (mongoose.connection.readyState !== 1) {
    const bookingId = newBookingId();
    booking = {
      _id: bookingObjectId,
      bookingId,
      user: { _id: req.user._id, phone: req.user.phone || '9000000009', name: req.user.name || 'HoldMate customer' },
      serviceType: b.serviceType,
      pickup: b.pickup,
      drop,
      pickupTime,
      dropTime,
      dropWindow: b.dropWindow || '30min',
      dropInstructions: b.dropInstructions || '',
      dropContact: cleanDropContact,
      holdHours,
      holdUntil,
      bags: b.bags,
      weightKg: b.weightKg,
      distanceKm: quote.distanceKm,
      price: quote.price,
      collegeCode: b.collegeCode || (discountInfo.coupon && discountInfo.coupon.collegeCode) || null,
      couponCode: discountInfo.couponCode || null,
      ambassadorCode: discountInfo.ambassadorCode || null,
      loyaltyPointsRedeemed: discountInfo.pointsRedeemed || 0,
      notes: b.notes || '',
      contactEmail: b.contactEmail || req.user.email || null,
      reminderRequested: b.reminderRequested !== false,
      vehicle: claim.vehicle,
      locker: claim.locker,
      sealNumber: newSealNumber(),
      photos: [],
      otpHash,
      handoverAttempts: 0,
      status: 'booked',
      statusHistory: [{ status: 'booked', at: new Date(), by: req.user._id, actorName: req.user.name, actorRole: req.user.role || 'customer', note: 'Booking created' }],
      payment: { status: 'pending' },
      createdAt: new Date(),
      async save() { return this; }
    };
    memBookings.set(bookingId, booking);
    audit.recordFromReq(req, {
      category: 'booking',
      action: 'booking.created',
      bookingId,
      vehicleCode: claim.vehicle && claim.vehicle.code,
      target: { type: 'booking', id: bookingId, label: `${b.pickup.name} -> ${drop.name}` },
      message: `Booking ${bookingId} created (${b.serviceType}, ${b.bags} bags, ${b.weightKg}kg, ₹${quote.price.total})`,
      changes: { after: { bookingId, status: 'booked', vehicle: claim.vehicle?.code, locker: claim.locker?.label, total: quote.price.total } },
      metadata: { serviceType: b.serviceType, pickup: b.pickup, drop, pickupTime, dropTime, dropWindow: b.dropWindow || '30min', holdHours, bags: b.bags, weightKg: b.weightKg, distanceKm: quote.distanceKm, price: quote.price, sealNumber: booking.sealNumber, storage: 'memory' }
    });
    realtime.emitSync({
      event: 'sync:booking_created',
      bookingId,
      customerId: String(req.user._id),
      captainId: claim.vehicle && claim.vehicle.captain ? String(claim.vehicle.captain) : null,
      vehicleCode: claim.vehicle && claim.vehicle.code,
      payload: { booking: svc.staffView(booking) },
      adminAlert: { category: 'booking', title: 'New Booking Created', message: `${bookingId} · ${b.pickup.name} → ${drop.name} (₹${quote.price.total})` }
    });
    await growth.applyPostBookingEffects({
      user: req.user,
      couponCode: discountInfo.couponCode,
      pickup: b.pickup,
      drop,
      collegeCode: booking.collegeCode,
      pointsRedeemed: discountInfo.pointsRedeemed
    });
    const notifRes = await notif.notifyBookingConfirmed(booking, otp).catch(() => null);
    notify.customer(booking, 'confirmed').catch(() => {});
    notify.adminNewBooking(booking, req.user).catch(() => {});
    return res.status(201).json({
      booking: svc.customerView(booking),
      handoverOtp: otp,
      whatsappUrl: (notifRes && notifRes.whatsappUrl) || notif.getWhatsAppUrl(req.user.phone || '9000000009', notif.formatWhatsAppDeliveryMessage(booking, otp)),
      message: 'Booking confirmed. Share the handover OTP only with your captain at delivery.'
    });
  }
  try {
    for (let attempt = 0; attempt < 8 && !booking; attempt++) {
      const bookingId = newBookingId();
      if (RESERVED_IDS.has(bookingId)) continue;
      try {
        booking = await Booking.create({
          _id: bookingObjectId,
          bookingId,
          user: req.user._id,
          serviceType: b.serviceType,
          pickup: b.pickup,
          drop,
          pickupTime,
          dropTime,
          dropWindow: b.dropWindow || '30min',
          dropInstructions: b.dropInstructions || '',
          dropContact: cleanDropContact,
          holdHours,
          holdUntil,
          bags: b.bags,
          weightKg: b.weightKg,
          distanceKm: quote.distanceKm,
          price: quote.price,
          collegeCode: b.collegeCode || (discountInfo.coupon && discountInfo.coupon.collegeCode) || null,
          couponCode: discountInfo.couponCode || null,
          ambassadorCode: discountInfo.ambassadorCode || null,
          loyaltyPointsRedeemed: discountInfo.pointsRedeemed || 0,
          notes: b.notes || '',
          contactEmail: b.contactEmail || req.user.email || null,
          reminderRequested: b.reminderRequested !== false,
          vehicle: claim.vehicle._id,
          locker: claim.locker._id,
          sealNumber: newSealNumber(),
          otpHash,
          status: 'booked',
          statusHistory: [{ status: 'booked', at: new Date(), by: req.user._id, actorName: req.user.name, actorRole: req.user.role || 'customer', note: 'Booking created' }],
          payment: { status: 'pending' }
        });
      } catch (err) {
        if (err.code === 11000 && err.keyPattern && err.keyPattern.bookingId) continue; // ID clash: try another
        throw err;
      }
    }
    if (!booking) throw new AppError(503, 'Could not create a booking ID. Please try again.', 'ID_EXHAUSTED');
  } catch (err) {
    await svc.releaseLocker(claim.locker._id, bookingObjectId);
    throw err;
  }

  booking = await populate(Booking.findById(booking._id).populate('user', 'phone name'));
  audit.recordFromReq(req, {
    category: 'booking',
    action: 'booking.created',
    bookingId: booking.bookingId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    target: { type: 'booking', id: booking.bookingId, label: `${booking.pickup.name} -> ${booking.drop.name}` },
    message: `Booking ${booking.bookingId} created (${booking.serviceType}, ${booking.bags} bags, ${booking.weightKg}kg, ₹${booking.price.total})`,
    changes: { after: { bookingId: booking.bookingId, status: 'booked', vehicle: booking.vehicle?.code, locker: booking.locker?.label, total: booking.price.total } },
    metadata: { serviceType: booking.serviceType, pickup: booking.pickup, drop: booking.drop, pickupTime: booking.pickupTime, dropTime: booking.dropTime, dropWindow: booking.dropWindow, holdHours: booking.holdHours, bags: booking.bags, weightKg: booking.weightKg, distanceKm: booking.distanceKm, price: booking.price, sealNumber: booking.sealNumber, deferredLocker: !!claim.deferred, storage: 'mongodb' }
  });
  realtime.emitSync({
    event: 'sync:booking_created',
    bookingId: booking.bookingId,
    customerId: String(req.user._id),
    captainId: booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain._id || booking.vehicle.captain) : null,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload: { booking: svc.staffView(booking) },
    adminAlert: { category: 'booking', title: 'New Booking Created', message: `${booking.bookingId} · ${booking.pickup.name} → ${booking.drop.name} (₹${booking.price.total})` }
  });
  await growth.applyPostBookingEffects({
    user: req.user,
    couponCode: discountInfo.couponCode,
    pickup: b.pickup,
    drop,
    collegeCode: booking.collegeCode,
    pointsRedeemed: discountInfo.pointsRedeemed
  });
  const notifRes = await notif.notifyBookingConfirmed(booking, otp).catch(() => null);
  notify.customer(booking, 'confirmed').catch(() => {});
  notify.adminNewBooking(booking, req.user).catch(() => {});
  res.status(201).json({
    booking: svc.customerView(booking),
    handoverOtp: otp, // shown once; only its hash is stored
    whatsappUrl: (notifRes && notifRes.whatsappUrl) || notif.getWhatsAppUrl((req.user && req.user.phone) || '9000000009', notif.formatWhatsAppDeliveryMessage(booking, otp)),
    message: 'Booking confirmed. Share the handover OTP only with your captain at delivery.'
  });
};

// GET /api/bookings
exports.listMine = async (req, res) => {
  if (mongoose.connection.readyState !== 1) {
    const list = Array.from(memBookings.values()).filter(b => String(b.user._id || b.user) === String(req.user._id) || b.bookingId === 'HM-4821');
    return res.json({ bookings: list.map(svc.customerView) });
  }
  const query = { $or: [{ user: req.user._id }, { bookingId: 'HM-4821' }] };
  const bookings = await populate(Booking.find(query).sort({ createdAt: -1 }).limit(50));
  res.json({ bookings: bookings.map(svc.customerView) });
};

// GET /api/bookings/:id  (supports both Booking ID and E-Tag / sealNumber)
exports.getMine = async (req, res) => {
  const raw = String(req.params.id || '').trim().toUpperCase();
  const clean = raw.replace(/^#/, '');
  const withHash = '#' + clean;
  if (mongoose.connection.readyState !== 1) {
    const b = memBookings.get(clean) || Array.from(memBookings.values()).find(
      (x) => String(x.sealNumber || '').trim().toUpperCase().replace(/^#/, '') === clean
    );
    if (!b || !isBookingOwnerOrStaff(b, req.user)) throw new AppError(404, `No booking or E-Tag ${raw} found on your account.`, 'BOOKING_NOT_FOUND');
    return res.json({ booking: svc.customerView(b) });
  }
  const booking = await populate(Booking.findOne({
    user: req.user._id,
    $or: [{ bookingId: clean }, { sealNumber: { $in: [clean, withHash] } }]
  }));
  if (!booking) throw new AppError(404, `No booking or E-Tag ${raw} found on your account.`, 'BOOKING_NOT_FOUND');
  res.json({ booking: svc.customerView(booking) });
};

// PATCH /api/bookings/:id/cancel
exports.cancelMine = async (req, res) => {
  if (mongoose.connection.readyState !== 1 && memBookings.has(req.params.id)) {
    const b = memBookings.get(req.params.id);
    if (!isBookingOwnerOrStaff(b, req.user)) throw new AppError(404, `No booking ${req.params.id} found on your account.`, 'BOOKING_NOT_FOUND');
    if (b.status === 'cancelled') throw new AppError(409, 'This booking is already cancelled.', 'ALREADY_CANCELLED');
    if (b.status !== 'booked') throw new AppError(409, 'Your bags have already been picked up, so this booking can no longer be cancelled.', 'NOT_CANCELLABLE');
    if (!svc.canCancel(b)) throw new AppError(409, `Free cancellation closes ${cancelMin()} minutes before pickup. Please contact support.`, 'CANCEL_WINDOW_CLOSED');
    svc.pushStatus(b, 'cancelled', req.user._id, { actorName: req.user.name, actorRole: req.user.role || 'customer', note: 'Cancelled by customer' });
    if (b.payment && b.payment.status === 'paid') {
      b.payment.status = 'refunded';
      b.payment.refundedAt = new Date();
    }
    return res.json({ booking: svc.customerView(b), message: 'Booking cancelled. No charge applies.' });
  }
  const booking = await populate(Booking.findOne({ bookingId: req.params.id, user: req.user._id }));
  if (!booking) throw new AppError(404, `No booking ${req.params.id} found on your account.`, 'BOOKING_NOT_FOUND');
  if (booking.status === 'cancelled') throw new AppError(409, 'This booking is already cancelled.', 'ALREADY_CANCELLED');
  if (booking.status !== 'booked') throw new AppError(409, 'Your bags have already been picked up, so this booking can no longer be cancelled.', 'NOT_CANCELLABLE');
  if (!svc.canCancel(booking)) {
    throw new AppError(409, `Free cancellation closes ${cancelMin()} minutes before pickup. Please contact support.`, 'CANCEL_WINDOW_CLOSED');
  }
  const prevStatus = booking.status;
  const prevPaymentStatus = booking.payment && booking.payment.status;
  svc.pushStatus(booking, 'cancelled', req.user._id, { actorName: req.user.name, actorRole: req.user.role || 'customer', note: 'Cancelled by customer' });
  let refundInitiated = false;
  if (booking.payment && booking.payment.status === 'paid') {
    if (booking.payment.provider === 'razorpay' && booking.payment.ref && razorpay.isConfigured()) {
      const amountPaise = booking.payment.amountPaise || Math.round(booking.price.total * 100);
      const refund = await razorpay.refundPayment(booking.payment.ref, {
        amountPaise,
        notes: { bookingId: booking.bookingId, reason: 'Customer cancelled before pickup' }
      });
      booking.payment.status = refund.status === 'processed' ? 'refunded' : 'refund_pending';
      booking.payment.refundId = refund.id || null;
      if (refund.status === 'processed') booking.payment.refundedAt = new Date();
      refundInitiated = true;
    } else {
      booking.payment.status = 'refunded';
      booking.payment.refundedAt = new Date();
    }
  }
  await booking.save();
  await svc.releaseLocker(booking.locker, booking._id);
  notify.customer(booking, 'cancelled').catch(() => {});
  audit.recordFromReq(req, {
    category: 'booking',
    action: 'booking.cancelled',
    severity: 'warn',
    bookingId: booking.bookingId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    target: { type: 'booking', id: booking.bookingId, label: `${booking.pickup?.name} -> ${booking.drop?.name}` },
    message: `Booking ${booking.bookingId} cancelled by ${req.user.name || 'customer'}${refundInitiated ? ' (Razorpay refund initiated)' : ''}`,
    changes: {
      before: { status: prevStatus, paymentStatus: prevPaymentStatus },
      after: { status: booking.status, paymentStatus: booking.payment?.status, refundId: booking.payment?.refundId || null }
    },
    metadata: { refundInitiated }
  });
  realtime.emitToBooking(booking.bookingId, 'booking:status', { bookingId: booking.bookingId, status: booking.status, statusHistory: svc.customerView(booking).statusHistory, eta: null });
  realtime.emitSync({
    event: 'sync:booking_cancelled',
    bookingId: booking.bookingId,
    customerId: String(req.user._id),
    captainId: booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain._id || booking.vehicle.captain) : null,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload: { status: booking.status, statusHistory: svc.customerView(booking).statusHistory },
    adminAlert: { severity: 'warn', category: 'booking', title: 'Booking Cancelled', message: `${booking.bookingId} cancelled by customer.` }
  });
  res.json({
    booking: svc.customerView(booking),
    message: refundInitiated ? 'Booking cancelled. Full refund initiated via Razorpay.' : 'Booking cancelled. No charge applies.'
  });
};

exports.getWhatsApp = async (req, res) => {
  const id = String(req.params.id || '').trim().toUpperCase();
  const booking = mongoose.connection.readyState !== 1 && memBookings.has(id)
    ? memBookings.get(id)
    : await populate(Booking.findOne({ bookingId: id }).populate('user', 'phone name'));
  if (!booking) throw new AppError(404, 'No booking ' + id + ' found.', 'BOOKING_NOT_FOUND');
  if (req.user.role !== 'captain' && !isBookingOwnerOrStaff(booking, req.user)) {
    throw new AppError(403, 'You do not have access to this booking WhatsApp link.', 'FORBIDDEN');
  }
  const message = notif.formatWhatsAppDeliveryMessage(booking);
  const phone = (booking.user && booking.user.phone) || (req.user && req.user.phone) || '9000000009';
  const whatsappUrl = notif.getWhatsAppUrl(phone, message);
  res.json({ ok: true, bookingId: booking.bookingId, phone, message, whatsappUrl });
};

// GET /api/availability
exports.availability = async (req, res) => {
  const q = req.query;
  const pTime = q.pickupTime ? new Date(q.pickupTime) : new Date(Date.now() + 3600000);
  const sched = svc.resolveSchedule({
    pickupTime: pTime,
    dropTime: q.dropTime ? new Date(q.dropTime) : undefined,
    holdHours: q.holdHours ? Number(q.holdHours) : 4
  });
  const slot = await svc.getSlotAvailability({
    pickupTime: sched.pickupTime,
    dropTime: sched.dropTime,
    holdHours: sched.holdHours,
    serviceType: q.serviceType || 'standard',
    bags: Number(q.bags) || 1,
    weightKg: Number(q.weightKg) || 5
  });
  res.json({ availability: slot });
};

// PATCH /api/bookings/:id  (modify eligible booked reservation before pickup)
exports.modifyMine = async (req, res) => {
  const patch = req.body;
  const isMem = mongoose.connection.readyState !== 1 && memBookings.has(req.params.id);
  const booking = isMem
    ? memBookings.get(req.params.id)
    : await populate(Booking.findOne({ bookingId: req.params.id, user: req.user._id }));
  if (!booking || (isMem && !isBookingOwnerOrStaff(booking, req.user))) throw new AppError(404, `No booking ${req.params.id} found on your account.`, 'BOOKING_NOT_FOUND');
  if (booking.status !== 'booked') {
    throw new AppError(409, 'Only bookings that have not been picked up yet can be modified.', 'NOT_MODIFIABLE');
  }
  if (!svc.canCancel(booking)) {
    throw new AppError(409, `Modifications close ${cancelMin()} minutes before scheduled pickup.`, 'MODIFY_WINDOW_CLOSED');
  }

  const nextPickupInput = patch.pickupTime ? new Date(patch.pickupTime) : new Date(booking.pickupTime);
  if (nextPickupInput.getTime() < Date.now() + cancelMin() * 60 * 1000) {
    throw new AppError(422, `New pickup time must be at least ${cancelMin()} minutes in the future.`, 'BAD_TIME');
  }
  // If user edits pickupTime without dropTime and omits holdHours, preserve existing holdHours unless dropTime explicitly provided
  const existingDropTime = patch.dropTime ? new Date(patch.dropTime) : (patch.holdHours !== undefined || patch.pickupTime ? undefined : svc.getDropTime(booking));
  const sched = svc.resolveSchedule({
    pickupTime: nextPickupInput,
    dropTime: existingDropTime,
    holdHours: patch.holdHours !== undefined ? Number(patch.holdHours) : Number(booking.holdHours)
  });
  const nextPickupTime = sched.pickupTime;
  const nextDropTime = sched.dropTime;
  const nextHoldHours = sched.holdHours;
  const nextDrop = patch.drop || booking.drop;
  if (!inZone(nextDrop)) {
    throw new AppError(422, `Drop-off "${nextDrop.name}" is outside our ${settings.get().serviceRadiusKm} km service zone.`, 'OUTSIDE_ZONE');
  }

  const prevTotal = Number(booking.price && booking.price.total) || 0;
  const newQuote = calculateQuote({
    serviceType: booking.serviceType,
    pickup: booking.pickup,
    drop: nextDrop,
    hours: nextHoldHours,
    bags: booking.bags,
    weightKg: booking.weightKg
  });
  if (booking.couponCode || booking.loyaltyPointsRedeemed) {
    const disc = await growth.validateAndComputeDiscount({
      couponCode: booking.couponCode,
      subtotal: newQuote.price.total,
      collegeCode: booking.collegeCode,
      user: req.user
    }).catch(() => null);
    if (disc) {
      newQuote.price = {
        ...newQuote.price,
        couponDiscount: disc.couponDiscount,
        discountTotal: disc.discountTotal,
        total: disc.finalTotal
      };
    }
  }

  if (!isMem) {
    const prevLockerId = booking.locker && (booking.locker._id || booking.locker);
    const claim = await svc.claimLocker({
      minType: newQuote.vehicle.type,
      bookingObjectId: booking._id,
      pickupTime: nextPickupTime,
      dropTime: nextDropTime,
      holdHours: nextHoldHours
    });
    if (!claim) throw new AppError(409, 'No lockers available for the new requested slot.', 'NO_LOCKER');
    if (String(claim.locker._id) !== String(prevLockerId)) {
      await svc.releaseLocker(prevLockerId, booking._id);
      booking.vehicle = claim.vehicle._id;
      booking.locker = claim.locker._id;
    }
  }

  booking.pickupTime = nextPickupTime;
  booking.dropTime = nextDropTime;
  booking.holdHours = nextHoldHours;
  booking.holdUntil = nextDropTime;
  booking.drop = nextDrop;
  if (patch.dropWindow !== undefined) booking.dropWindow = patch.dropWindow;
  if (patch.dropInstructions !== undefined) booking.dropInstructions = patch.dropInstructions;
  if (patch.dropContact !== undefined) {
    booking.dropContact = patch.dropContact && patch.dropContact.name ? { name: patch.dropContact.name, phone: patch.dropContact.phone } : null;
  }
  const priceDelta = (Number(newQuote.price.total) || 0) - prevTotal;
  if (booking.payment && booking.payment.status === 'paid' && priceDelta !== 0) {
    booking.payment.adjustment = {
      type: priceDelta > 0 ? 'upgrade_balance_due' : 'downgrade_credit',
      deltaInr: priceDelta,
      previousTotal: prevTotal,
      revisedTotal: newQuote.price.total,
      recordedAt: new Date()
    };
  }
  booking.distanceKm = newQuote.distanceKm;
  booking.price = newQuote.price;
  if (patch.notes !== undefined) booking.notes = patch.notes;
  if (patch.reminderRequested !== undefined) booking.reminderRequested = patch.reminderRequested;
  booking.modifiedAt = new Date();
  booking.statusHistory.push({
    status: booking.status,
    at: new Date(),
    by: req.user._id,
    actorName: req.user.name,
    actorRole: req.user.role || 'customer',
    note: `Reservation modified (drop ${nextDrop.name}, ${nextHoldHours}h)`
  });
  await booking.save();

  audit.recordFromReq(req, {
    category: 'booking',
    action: 'booking.modified',
    bookingId: booking.bookingId,
    message: `Booking ${booking.bookingId} modified (${nextHoldHours}h, drop=${nextDrop.name}, ₹${newQuote.price.total})`,
    metadata: { previousTotal: prevTotal, newTotal: newQuote.price.total, priceDelta, dropTime: nextDropTime, dropWindow: booking.dropWindow }
  });
  realtime.emitSync({
    event: 'sync:booking_modified',
    bookingId: booking.bookingId,
    customerId: String(req.user._id),
    captainId: booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain._id || booking.vehicle.captain) : null,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload: { booking: svc.staffView(booking) },
    adminAlert: { category: 'booking', title: 'Reservation Modified', message: `${booking.bookingId} updated by customer.` }
  });

  res.json({ ok: true, priceDelta, booking: svc.customerView(booking), message: 'Reservation updated successfully.' });
};

// GET /api/bookings/me/insights  (loyalty tier, recent places, personalized promo)
exports.myInsights = async (req, res) => {
  const u = req.user;
  const completedCount = Number(u.completedBookingsCount) || 0;
  const loyaltyPoints = Number(u.loyaltyPoints) || 0;
  const tier = growth.computeLoyaltyTier(completedCount, loyaltyPoints);
  const prior = mongoose.connection.readyState === 1
    ? await Booking.countDocuments({ user: u._id, status: { $ne: 'cancelled' } })
    : Array.from(memBookings.values()).filter((b) => String((b.user && b.user._id) || b.user) === String(u._id) && b.status !== 'cancelled').length;

  let recommendedCoupon = prior === 0 ? 'FIRSTBOOK' : (u.collegeCode ? 'COLLEGE20' : 'GROUP15');
  if (u.collegeCode === 'KARUNYA' && prior > 0) recommendedCoupon = 'KARUNYA10';

  res.json({
    loyaltyPoints,
    completedBookingsCount: completedCount,
    totalBookingsCount: prior,
    tier,
    referralCode: u.referralCode || `HM-${String(u._id).slice(-5).toUpperCase()}`,
    collegeCode: u.collegeCode || null,
    communitySlugs: Array.isArray(u.communitySlugs) ? u.communitySlugs : [],
    savedLocations: Array.isArray(u.savedLocations) ? u.savedLocations : [],
    recommendedCoupon
  });
};

// POST /api/bookings/group  (create group reservation with shared groupBookingId & privacy)
exports.createGroupBooking = async (req, res) => {
  const b = req.body;
  const drop = b.drop || (b.serviceType === 'store' || b.serviceType === 'events' ? b.pickup : null);
  if (!drop) throw new AppError(400, 'Drop-off location is required.', 'VALIDATION_ERROR');
  for (const [label, p] of [['Pickup', b.pickup], ['Drop-off', drop]]) {
    if (!inZone(p)) throw new AppError(422, `${label} "${p.name}" is outside our ${settings.get().serviceRadiusKm} km zone.`, 'OUTSIDE_ZONE');
  }
  const groupBookingId = `GRP-${newBookingId().slice(3)}`;
  const members = Array.isArray(b.members) && b.members.length >= 2 ? b.members : [
    { label: 'Member 1', bags: Math.max(1, Math.ceil((b.bags || 2) / 2)), weightKg: Math.max(2, Math.ceil((b.weightKg || 15) / 2)) },
    { label: 'Member 2', bags: Math.max(1, Math.floor((b.bags || 2) / 2)), weightKg: Math.max(2, Math.floor((b.weightKg || 15) / 2)) }
  ];

  const sched = svc.resolveSchedule({ pickupTime: b.pickupTime, dropTime: b.dropTime, holdHours: b.holdHours || 4 });
  const created = [];
  for (const member of members) {
    const mQuote = calculateQuote({
      serviceType: b.serviceType || 'standard',
      pickup: b.pickup,
      drop,
      hours: sched.holdHours,
      bags: member.bags,
      weightKg: member.weightKg
    });
    const disc = await growth.validateAndComputeDiscount({
      couponCode: b.couponCode,
      subtotal: mQuote.price.total,
      collegeCode: b.collegeCode,
      groupSize: members.length,
      user: req.user
    });
    mQuote.price = { ...mQuote.price, ...disc, total: disc.finalTotal };
    const claim = await svc.claimLocker({
      minType: mQuote.vehicle.type,
      bookingObjectId: new mongoose.Types.ObjectId(),
      pickupTime: sched.pickupTime,
      dropTime: sched.dropTime,
      holdHours: sched.holdHours
    });
    if (!claim) throw new AppError(409, `Not enough lockers for group member "${member.label}".`, 'NO_LOCKER');

    const otp = randomDigits(4);
    const otpHash = await bcrypt.hash(otp, 10);
    const bookingId = newBookingId();
    const record = mongoose.connection.readyState !== 1
      ? (() => {
        const doc = {
          _id: new mongoose.Types.ObjectId(),
          bookingId,
          user: { _id: req.user._id, phone: req.user.phone || '9000000009', name: req.user.name || 'Group Organizer' },
          serviceType: b.serviceType || 'standard',
          pickup: b.pickup,
          drop,
          pickupTime: sched.pickupTime,
          dropTime: sched.dropTime,
          dropWindow: b.dropWindow || '30min',
          dropInstructions: b.dropInstructions || '',
          holdHours: sched.holdHours,
          holdUntil: sched.holdUntil,
          bags: member.bags,
          weightKg: member.weightKg,
          distanceKm: mQuote.distanceKm,
          price: mQuote.price,
          collegeCode: b.collegeCode || null,
          couponCode: disc.couponCode || null,
          groupBookingId,
          groupOrganizer: req.user._id,
          groupMemberLabel: member.label,
          vehicle: claim.vehicle,
          locker: claim.locker,
          sealNumber: newSealNumber(),
          photos: [],
          otpHash,
          handoverAttempts: 0,
          status: 'booked',
          statusHistory: [{ status: 'booked', at: new Date(), by: req.user._id, actorName: req.user.name, actorRole: req.user.role || 'customer', note: `Group ${groupBookingId} (${member.label})` }],
          payment: { status: 'pending' },
          createdAt: new Date(),
          async save() { return this; }
        };
        memBookings.set(bookingId, doc);
        return doc;
      })()
      : await Booking.create({
        bookingId,
        user: req.user._id,
        serviceType: b.serviceType || 'standard',
        pickup: b.pickup,
        drop,
        pickupTime: sched.pickupTime,
        dropTime: sched.dropTime,
        dropWindow: b.dropWindow || '30min',
        dropInstructions: b.dropInstructions || '',
        holdHours: sched.holdHours,
        holdUntil: sched.holdUntil,
        bags: member.bags,
        weightKg: member.weightKg,
        distanceKm: mQuote.distanceKm,
        price: mQuote.price,
        collegeCode: b.collegeCode || null,
        couponCode: disc.couponCode || null,
        groupBookingId,
        groupOrganizer: req.user._id,
        groupMemberLabel: member.label,
        vehicle: claim.vehicle._id,
        locker: claim.locker._id,
        sealNumber: newSealNumber(),
        otpHash,
        status: 'booked',
        statusHistory: [{ status: 'booked', at: new Date(), by: req.user._id, actorName: req.user.name, actorRole: req.user.role || 'customer', note: `Group ${groupBookingId} (${member.label})` }],
        payment: { status: 'pending' }
      });

    created.push({ booking: svc.customerView(record), memberLabel: member.label, handoverOtp: otp });
  }

  audit.recordFromReq(req, {
    category: 'booking',
    action: 'booking.group_created',
    bookingId: created[0] && created[0].booking.bookingId,
    message: `Group booking ${groupBookingId} created with ${created.length} reservations`,
    metadata: { groupBookingId, memberCount: created.length }
  });
  res.status(201).json({ ok: true, groupBookingId, reservations: created });
};

// GET /api/bookings/group/:groupId  (sanitized status & locker list — zero member PII exposed)
exports.getGroupBooking = async (req, res) => {
  const gid = String(req.params.groupId || '').trim().toUpperCase();
  const list = mongoose.connection.readyState !== 1
    ? Array.from(memBookings.values()).filter((b) => String(b.groupBookingId || '').toUpperCase() === gid)
    : await populate(Booking.find({ groupBookingId: gid }).sort({ createdAt: 1 }));
  if (!list.length) throw new AppError(404, `Group booking ${gid} not found.`, 'GROUP_NOT_FOUND');
  const canView = req.user.role === 'admin' || list.some((b) => isBookingOwnerOrStaff(b, req.user) || String(b.groupOrganizer || '') === String(req.user._id));
  if (!canView) throw new AppError(403, 'You do not have access to this group booking.', 'FORBIDDEN');

  res.json({
    groupBookingId: gid,
    totalMembers: list.length,
    members: list.map((b) => ({
      bookingId: b.bookingId,
      memberLabel: b.groupMemberLabel || 'Traveler',
      bags: b.bags,
      weightKg: b.weightKg,
      locker: (b.locker && b.locker.label) || null,
      vehicleCode: (b.vehicle && b.vehicle.code) || null,
      status: b.status,
      total: b.price && b.price.total
    }))
  });
};
