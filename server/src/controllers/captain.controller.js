/**
 * Captain actions: jobs, status updates and OTP handover.
 */
const bcrypt = require('bcryptjs');
const { Vehicle, Booking } = require('../models');
const AppError = require('../utils/AppError');
const { istDayRange } = require('../utils/time');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const notif = require('../services/notification.service');
const { saveSealPhoto } = require('../services/upload.service');
const { recordLog } = require('../services/log.service');

const MAX_HANDOVER_ATTEMPTS = 5;

const populate = (q) => q.populate('user', 'name phone').populate('vehicle', 'code type captain currentLocation speed lastSeenAt').populate('locker', 'label');

/** Load a booking the current captain is allowed to act on (admins can act on any). */
async function loadOwnBooking(req, extraSelect) {
  let q = Booking.findOne({ bookingId: req.params.id });
  if (extraSelect) q = q.select(extraSelect);
  const booking = await populate(q);
  if (!booking) throw new AppError(404, `Booking ${req.params.id} not found.`, 'BOOKING_NOT_FOUND');
  if (req.user.role === 'captain' && (!booking.vehicle || String(booking.vehicle.captain) !== String(req.user._id))) {
    throw new AppError(403, 'This booking is not assigned to your vehicle.', 'NOT_YOUR_BOOKING');
  }
  return booking;
}

function broadcastStatus(booking) {
  realtime.emitToBooking(booking.bookingId, 'booking:status', {
    bookingId: booking.bookingId,
    status: booking.status,
    statusHistory: booking.statusHistory.map((h) => ({ status: h.status, at: h.at })),
    eta: svc.eta(booking, booking.vehicle)
  });
}

// GET /api/captain/jobs  — active jobs plus anything scheduled for today (IST)
exports.jobs = async (req, res) => {
  const vehicles = await Vehicle.find(req.user.role === 'admin' ? {} : { captain: req.user._id }).select('_id code type');
  const { start, end } = istDayRange();
  const bookings = await populate(
    Booking.find({
      vehicle: { $in: vehicles.map((v) => v._id) },
      $or: [{ status: { $in: svc.ACTIVE } }, { pickupTime: { $gte: start, $lt: end } }]
    }).select('+handoverAttempts').sort({ pickupTime: 1 })
  );

  // Pure execution view: strictly remove all prices and invoices for drivers
  const safeJobs = bookings.map((b) => {
    const v = svc.staffView(b);
    delete v.price;
    delete v.payment;
    return {
      ...v,
      nextStatus: svc.NEXT_STATUS[b.status] || null,
      supportPhone: '9000000001',
      driverPhone: (req.user && req.user.phone) || '9000000002'
    };
  });

  res.json({
    captain: {
      id: req.user._id,
      name: req.user.name,
      phone: req.user.phone || '9000000002',
      supportPhone: '9000000001'
    },
    vehicles: vehicles.map((v) => ({ code: v.code, type: v.type })),
    jobs: safeJobs
  });
};

// PATCH /api/captain/bookings/:id/status { status, photos? }
exports.updateStatus = async (req, res) => {
  const booking = await loadOwnBooking(req);
  const next = svc.NEXT_STATUS[booking.status];
  const { status, photos } = req.body;
  if (!next) throw new AppError(409, `Booking is "${booking.status}" and cannot move further here.`, 'BAD_TRANSITION');
  if (status !== next) throw new AppError(409, `Booking is "${booking.status}"; the next status must be "${next}".`, 'BAD_TRANSITION');
  if (status === 'picked_up' && photos && photos.length) booking.photos.push(...photos);
  svc.pushStatus(booking, status, req.user._id);
  await booking.save();
  await svc.syncLocker(booking);
  broadcastStatus(booking);
  await recordLog({
    category: 'booking',
    action: 'status_updated',
    bookingId: booking.bookingId,
    phone: booking.user && booking.user.phone,
    actor: req.user,
    summary: `Captain updated ${booking.bookingId} status to "${status}"`
  });
  notif.notifyStatusUpdate(booking, status).catch(() => {});
  res.json({ booking: { ...svc.staffView(booking), nextStatus: svc.NEXT_STATUS[booking.status] || null } });
};

// POST /api/captain/bookings/:id/handover { otp }
exports.handover = async (req, res) => {
  const booking = await loadOwnBooking(req, '+otpHash +handoverAttempts');
  if (booking.status === 'delivered') throw new AppError(409, 'This booking is already delivered.', 'ALREADY_DELIVERED');
  if (booking.status !== 'arrived') throw new AppError(409, `Mark the booking as "arrived" before handover (current: "${booking.status}").`, 'NOT_ARRIVED');
  if (booking.handoverAttempts >= MAX_HANDOVER_ATTEMPTS) {
    throw new AppError(423, 'Too many wrong OTPs for this booking. Contact the HoldMate admin to unlock it.', 'HANDOVER_LOCKED');
  }
  const ok = await bcrypt.compare(req.body.otp, booking.otpHash);
  if (!ok) {
    booking.handoverAttempts += 1;
    await booking.save();
    const left = MAX_HANDOVER_ATTEMPTS - booking.handoverAttempts;
    await recordLog({
      category: 'handover',
      level: left <= 0 ? 'error' : 'warn',
      action: 'handover_failed',
      bookingId: booking.bookingId,
      phone: booking.user && booking.user.phone,
      actor: req.user,
      summary: `Wrong handover OTP entered for ${booking.bookingId} (${booking.handoverAttempts}/${MAX_HANDOVER_ATTEMPTS} attempts)`
    });
    throw new AppError(400, `Incorrect OTP. Do not hand over the bags. ${left} attempt${left === 1 ? '' : 's'} left.`, 'OTP_INVALID');
  }
  svc.pushStatus(booking, 'delivered', req.user._id);
  await booking.save();
  await svc.releaseLocker(booking.locker, booking._id);
  broadcastStatus(booking);
  await recordLog({
    category: 'handover',
    action: 'handover_verified',
    bookingId: booking.bookingId,
    phone: booking.user && booking.user.phone,
    actor: req.user,
    summary: `Handover OTP verified and luggage released for ${booking.bookingId}`
  });
  notif.notifyStatusUpdate(booking, 'delivered').catch(() => {});
  res.json({ ok: true, message: 'OTP verified. Hand over the bags.', booking: svc.staffView(booking) });
};

// POST /api/captain/bookings/:id/photos  (raw image/jpeg | image/png | image/webp body)
exports.uploadPhoto = async (req, res) => {
  const booking = await loadOwnBooking(req);
  if (booking.status === 'delivered' || booking.status === 'cancelled') {
    throw new AppError(409, `Cannot attach photos to a ${booking.status} booking.`, 'BAD_STATUS');
  }
  if ((booking.photos || []).length >= 10) {
    throw new AppError(409, 'Maximum 10 photos per booking reached.', 'TOO_MANY_PHOTOS');
  }
  const saved = await saveSealPhoto(req.body, booking.bookingId);
  booking.photos = [...(booking.photos || []), saved.url];
  await booking.save();
  await recordLog({
    category: 'booking',
    action: 'seal_photo_uploaded',
    bookingId: booking.bookingId,
    actor: req.user,
    summary: `Seal photo uploaded for ${booking.bookingId} (${saved.storage})`,
    meta: { url: saved.url, storage: saved.storage }
  });
  res.status(201).json({ ok: true, url: saved.url, storage: saved.storage, photos: booking.photos });
};
