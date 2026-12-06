/**
 * Customer bookings.
 */
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { Booking } = require('../models');
const { memBookings } = require('../models/memStore');
const AppError = require('../utils/AppError');
const env = require('../config/env');
const { LIMITS } = require('../config/pricing');
const { haversine, kmFromHub, inZone, round1 } = require('../utils/geo');
const { randomDigits, newBookingId, newSealNumber } = require('../utils/ids');
const { calculateQuote } = require('../services/pricing.service');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const notif = require('../services/notification.service');
const razorpay = require('../services/razorpay.service');
const { recordLog } = require('../services/log.service');

const RESERVED_IDS = new Set(['HM-4821']); // demo booking

const populate = (q) => q.populate('vehicle', 'code type').populate('locker', 'label');

// POST /api/bookings
exports.create = async (req, res) => {
  const b = req.body;
  const drop = b.drop || (b.serviceType === 'store' || b.serviceType === 'events' ? b.pickup : null);
  if (!drop) throw new AppError(400, 'drop: Drop-off location is required for this service.', 'VALIDATION_ERROR');

  // Zone checks (server-side, never trust the client)
  for (const [label, p] of [['Pickup', b.pickup], ['Drop-off', drop]]) {
    if (!inZone(p)) {
      throw new AppError(422, `${label} "${p.name}" is ${round1(kmFromHub(p))} km from Coimbatore Junction, outside our ${env.SERVICE_RADIUS_KM} km service zone.`, 'OUTSIDE_ZONE');
    }
  }
  if (['standard', 'scheduled', 'express'].includes(b.serviceType) && haversine(b.pickup, drop) < 0.05) {
    throw new AppError(422, 'Pickup and drop-off are the same place. Choose "Store & hold" to get your bags back where you left them.', 'SAME_PLACE');
  }
  const pickupTime = b.pickupTime;
  if (pickupTime.getTime() < Date.now() - 2 * 60 * 1000) throw new AppError(422, 'Pickup time must be in the future.', 'BAD_TIME');
  if (pickupTime.getTime() > Date.now() + 60 * 24 * 60 * 60 * 1000) throw new AppError(422, 'Bookings can be made up to 60 days ahead.', 'BAD_TIME');

  // Price is always recalculated here
  const quote = calculateQuote({ serviceType: b.serviceType, pickup: b.pickup, drop, hours: b.holdHours, bags: b.bags, weightKg: b.weightKg });

  // Reserve a locker on a suitable vehicle (time-window aware for future bookings)
  const bookingObjectId = new mongoose.Types.ObjectId();
  const claim = await svc.claimLocker({
    minType: quote.vehicle.type,
    bookingObjectId,
    pickupTime,
    holdHours: b.holdHours
  });
  if (!claim) throw new AppError(409, 'All suitable lockers are taken for that time window. Please try a later time or contact support.', 'NO_LOCKER');

  const otp = randomDigits(4);
  const otpHash = await bcrypt.hash(otp, 10);
  const holdUntil = new Date(pickupTime.getTime() + b.holdHours * 3600000);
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
      holdHours: b.holdHours,
      bags: b.bags,
      weightKg: b.weightKg,
      distanceKm: quote.distanceKm,
      price: quote.price,
      vehicle: claim.vehicle,
      locker: claim.locker,
      sealNumber: newSealNumber(),
      otpHash,
      status: 'booked',
      statusHistory: [{ status: 'booked', at: new Date(), by: req.user._id }],
      payment: { status: 'pending' },
      createdAt: new Date()
    };
    memBookings.set(bookingId, booking);
    await recordLog({
      category: 'booking',
      action: 'booking_created',
      bookingId,
      phone: req.user.phone,
      actor: req.user,
      summary: `Booking ${bookingId} created (${b.serviceType}, ${b.bags} bag(s), ₹${quote.price.total})`
    });
    const notifRes = await notif.notifyBookingConfirmed(booking, otp).catch(() => null);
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
          holdHours: b.holdHours,
          holdUntil,
          bags: b.bags,
          weightKg: b.weightKg,
          distanceKm: quote.distanceKm,
          price: quote.price,
          vehicle: claim.vehicle._id,
          locker: claim.locker._id,
          sealNumber: newSealNumber(),
          otpHash,
          status: 'booked',
          statusHistory: [{ status: 'booked', at: new Date(), by: req.user._id }],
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
  await recordLog({
    category: 'booking',
    action: 'booking_created',
    bookingId: booking.bookingId,
    phone: (booking.user && booking.user.phone) || req.user.phone,
    actor: req.user,
    summary: `Booking ${booking.bookingId} created (${b.serviceType}, ${b.bags} bag(s), ₹${quote.price.total})`,
    meta: { vehicle: claim.vehicle && claim.vehicle.code, locker: claim.locker && claim.locker.label, sealNumber: booking.sealNumber }
  });
  const notifRes = await notif.notifyBookingConfirmed(booking, otp).catch(() => null);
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

// GET /api/bookings/:id
exports.getMine = async (req, res) => {
  if (mongoose.connection.readyState !== 1) {
    const b = memBookings.get(req.params.id);
    if (!b) throw new AppError(404, `No booking ${req.params.id} found on your account.`, 'BOOKING_NOT_FOUND');
    return res.json({ booking: svc.customerView(b) });
  }
  const booking = await populate(Booking.findOne({ bookingId: req.params.id, user: req.user._id }));
  if (!booking) throw new AppError(404, `No booking ${req.params.id} found on your account.`, 'BOOKING_NOT_FOUND');
  res.json({ booking: svc.customerView(booking) });
};

// PATCH /api/bookings/:id/cancel
exports.cancelMine = async (req, res) => {
  const booking = await populate(Booking.findOne({ bookingId: req.params.id, user: req.user._id }));
  if (!booking) throw new AppError(404, `No booking ${req.params.id} found on your account.`, 'BOOKING_NOT_FOUND');
  if (booking.status === 'cancelled') throw new AppError(409, 'This booking is already cancelled.', 'ALREADY_CANCELLED');
  if (booking.status !== 'booked') throw new AppError(409, 'Your bags have already been picked up, so this booking can no longer be cancelled.', 'NOT_CANCELLABLE');
  if (!svc.canCancel(booking)) {
    throw new AppError(409, `Free cancellation closes ${LIMITS.cancelBeforeMinutes} minutes before pickup. Please contact support.`, 'CANCEL_WINDOW_CLOSED');
  }
  svc.pushStatus(booking, 'cancelled', req.user._id);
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
  realtime.emitToBooking(booking.bookingId, 'booking:status', { bookingId: booking.bookingId, status: booking.status, statusHistory: svc.customerView(booking).statusHistory, eta: null });
  await recordLog({
    category: 'booking',
    action: 'booking_cancelled',
    bookingId: booking.bookingId,
    phone: req.user && req.user.phone,
    actor: req.user,
    summary: `Booking ${booking.bookingId} cancelled${refundInitiated ? ' (Razorpay refund initiated)' : ''}`,
    meta: { refundId: booking.payment && booking.payment.refundId }
  });
  res.json({
    booking: svc.customerView(booking),
    message: refundInitiated ? 'Booking cancelled. Full refund initiated via Razorpay.' : 'Booking cancelled. No charge applies.'
  });
};

exports.getWhatsApp = async (req, res) => {
  const booking = await populate(Booking.findOne({ bookingId: req.params.id }).populate('user', 'phone name'));
  if (!booking) throw new AppError(404, 'No booking ' + req.params.id + ' found.', 'BOOKING_NOT_FOUND');
  const message = notif.formatWhatsAppDeliveryMessage(booking);
  const phone = (booking.user && booking.user.phone) || (req.user && req.user.phone) || '9000000009';
  const whatsappUrl = notif.getWhatsAppUrl(phone, message);
  await recordLog({
    category: 'whatsapp',
    action: 'whatsapp_voucher_opened',
    bookingId: booking.bookingId,
    phone,
    actor: req.user,
    summary: `WhatsApp voucher link generated for ${booking.bookingId} (+91 ${phone})`,
    message,
    meta: { whatsappUrl }
  });
  res.json({ ok: true, bookingId: booking.bookingId, phone, message, whatsappUrl });
};
