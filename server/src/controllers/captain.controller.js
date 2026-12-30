/**
 * Captain actions: jobs, status updates and OTP handover.
 */
const bcrypt = require('bcryptjs');
const { Vehicle, Booking } = require('../models');
const { isDbConnected, memBookings } = require('../models/memStore');
const AppError = require('../utils/AppError');
const { istDayRange } = require('../utils/time');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const notif = require('../services/notification.service');
const notify = require('../services/notify.service');
const { saveSealPhoto } = require('../services/upload.service');
const audit = require('../services/audit.service');
const growth = require('../services/growth.service');

const MAX_HANDOVER_ATTEMPTS = 5;

const populate = (q) => q.populate('user', 'name phone').populate('vehicle', 'code type captain currentLocation speed lastSeenAt').populate('locker', 'label');

/** Load a booking the current captain is allowed to act on (admins can act on any). */
async function loadOwnBooking(req, extraSelect) {
  const id = String(req.params.id || '').trim().toUpperCase();
  if (!isDbConnected() && memBookings.has(id)) {
    const b = memBookings.get(id);
    if (req.user.role === 'captain' && (!b.vehicle || String(b.vehicle.captain) !== String(req.user._id))) {
      throw new AppError(403, 'This booking is not assigned to your vehicle.', 'NOT_YOUR_BOOKING');
    }
    return b;
  }
  let q = Booking.findOne({ bookingId: req.params.id });
  if (extraSelect) q = q.select(extraSelect);
  const booking = await populate(q);
  if (!booking) throw new AppError(404, `Booking ${req.params.id} not found.`, 'BOOKING_NOT_FOUND');
  if (req.user.role === 'captain' && (!booking.vehicle || String(booking.vehicle.captain) !== String(req.user._id))) {
    throw new AppError(403, 'This booking is not assigned to your vehicle.', 'NOT_YOUR_BOOKING');
  }
  return booking;
}

function broadcastStatus(booking, extra = {}) {
  const payload = {
    bookingId: booking.bookingId,
    status: booking.status,
    statusHistory: (booking.statusHistory || []).map((h) => ({ status: h.status, at: h.at, actorName: h.actorName, actorRole: h.actorRole })),
    eta: svc.eta(booking, booking.vehicle)
  };
  realtime.emitToBooking(booking.bookingId, 'booking:status', payload);
  realtime.emitSync({
    event: 'sync:booking_status',
    bookingId: booking.bookingId,
    customerId: booking.user ? String(booking.user._id || booking.user) : null,
    captainId: booking.vehicle && booking.vehicle.captain ? String(booking.vehicle.captain) : null,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload,
    adminAlert: extra.adminAlert || null
  });
}

// GET /api/captain/jobs  — active jobs plus anything scheduled for today (IST)
exports.jobs = async (req, res) => {
  if (!isDbConnected()) {
    const vehicles = req.user.role === 'admin'
      ? [{ code: 'HM-01', type: 'van' }, { code: 'HM-A2', type: 'auto' }, { code: 'HM-B4', type: 'bike' }, { code: 'HM-T1', type: 'truck' }]
      : req.user.phone === '9000000002'
        ? [{ code: 'HM-01', type: 'van' }, { code: 'HM-T1', type: 'truck' }]
        : [{ code: 'HM-B4', type: 'bike' }, { code: 'HM-A2', type: 'auto' }];
    const codes = new Set(vehicles.map((v) => v.code));
    const list = Array.from(memBookings.values()).filter((b) => !b.vehicle || codes.has(b.vehicle.code) || req.user.role === 'admin');
    const safeJobs = list.map((b) => {
      const v = svc.staffView(b);
      delete v.price;
      delete v.payment;
      if (v.dropContact && v.dropContact.phone) {
        v.dropContact = { name: v.dropContact.name || 'Authorized Receiver', phone: `******${String(v.dropContact.phone).slice(-4)}` };
      }
      return { ...v, nextStatus: svc.NEXT_STATUS[b.status] || null, supportPhone: '9361985853', driverPhone: req.user.phone || '9000000002' };
    });
    return res.json({
      captain: { id: req.user._id, name: req.user.name, phone: req.user.phone || '9000000002', supportPhone: '9361985853' },
      vehicles,
      jobs: safeJobs
    });
  }
  const vehicles = await Vehicle.find(req.user.role === 'admin' ? {} : { captain: req.user._id }).select('_id code type');
  const { start, end } = istDayRange();
  const bookings = await populate(
    Booking.find({
      vehicle: { $in: vehicles.map((v) => v._id) },
      $or: [
        { status: { $in: svc.ACTIVE } },
        { pickupTime: { $gte: start, $lt: end } },
        { dropTime: { $gte: start, $lt: end } }
      ]
    }).select('+handoverAttempts').sort({ dropTime: 1, pickupTime: 1 })
  );

  // Pure execution view: strictly remove all prices and invoices for drivers, and mask receiver phone
  const safeJobs = bookings.map((b) => {
    const v = svc.staffView(b);
    delete v.price;
    delete v.payment;
    if (v.dropContact && v.dropContact.phone) {
      v.dropContact = { name: v.dropContact.name || 'Authorized Receiver', phone: `******${String(v.dropContact.phone).slice(-4)}` };
    }
    return {
      ...v,
      nextStatus: svc.NEXT_STATUS[b.status] || null,
      supportPhone: '9361985853',
      driverPhone: (req.user && req.user.phone) || '9000000002'
    };
  });

  res.json({
    captain: {
      id: req.user._id,
      name: req.user.name,
      phone: req.user.phone || '9000000002',
      supportPhone: '9361985853'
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
  const prevStatus = booking.status;
  if (status === 'picked_up' && photos && photos.length) booking.photos.push(...photos);
  svc.pushStatus(booking, status, req.user._id, { actorName: req.user.name, actorRole: req.user.role || 'captain' });
  await booking.save();
  if (isDbConnected()) await svc.syncLocker(booking);
  broadcastStatus(booking, {
    adminAlert: {
      category: 'captain',
      title: `Captain Updated ${booking.bookingId}`,
      message: `${req.user.name || 'Captain'} moved ${booking.bookingId} (${prevStatus} → ${status})`
    }
  });
  notif.notifyStatusUpdate(booking, status).catch(() => {});
  notify.customer(booking, status).catch(() => {});
  audit.recordFromReq(req, {
    category: 'captain',
    action: 'captain.status_updated',
    bookingId: booking.bookingId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    target: { type: 'booking', id: booking.bookingId, label: `${prevStatus} -> ${status}` },
    message: `Booking ${booking.bookingId} moved ${prevStatus} -> ${status} by ${req.user.name || 'captain'}`,
    changes: { before: { status: prevStatus }, after: { status } },
    metadata: { photosAttached: (photos && photos.length) || 0, locker: booking.locker && booking.locker.label }
  });
  res.json({ booking: { ...svc.staffView(booking), nextStatus: svc.NEXT_STATUS[booking.status] || null } });
};

// POST /api/captain/bookings/:id/handover { otp?, qrToken? }
exports.handover = async (req, res) => {
  const booking = await loadOwnBooking(req, '+otpHash +handoverAttempts');
  if (booking.status === 'delivered') throw new AppError(409, 'This booking is already delivered.', 'ALREADY_DELIVERED');
  if (booking.status !== 'arrived') throw new AppError(409, `Mark the booking as "arrived" before handover (current: "${booking.status}").`, 'NOT_ARRIVED');
  if (booking.handoverAttempts >= MAX_HANDOVER_ATTEMPTS) {
    throw new AppError(423, 'Too many wrong OTPs for this booking. Contact the HoldMate admin to unlock it.', 'HANDOVER_LOCKED');
  }
  let candidateOtp = String(req.body.otp || '').trim();
  const qrToken = String(req.body.qrToken || '').trim();
  if (!candidateOtp && qrToken) {
    const parts = qrToken.split('|');
    if (parts[0] !== 'HOLDMATE' || String(parts[1] || '').toUpperCase() !== booking.bookingId || !/^\d{4}$/.test(parts[3] || '')) {
      throw new AppError(400, 'QR pass does not match this booking ID or OTP.', 'INVALID_QR_PASS');
    }
    candidateOtp = parts[3];
  }
  const ok = await bcrypt.compare(candidateOtp, booking.otpHash);
  if (!ok) {
    booking.handoverAttempts += 1;
    await booking.save();
    const left = MAX_HANDOVER_ATTEMPTS - booking.handoverAttempts;
    audit.recordFromReq(req, {
      category: 'captain',
      action: 'captain.handover_failed',
      severity: left <= 0 ? 'critical' : 'warn',
      bookingId: booking.bookingId,
      vehicleCode: booking.vehicle && booking.vehicle.code,
      target: { type: 'booking', id: booking.bookingId },
      message: `Incorrect handover OTP for ${booking.bookingId} (attempt ${booking.handoverAttempts}/${MAX_HANDOVER_ATTEMPTS})`,
      metadata: { attempts: booking.handoverAttempts, locked: left <= 0 }
    });
    realtime.emitSync({
      event: 'sync:handover_alert',
      bookingId: booking.bookingId,
      customerId: booking.user ? String(booking.user._id || booking.user) : null,
      captainId: req.user && req.user._id ? String(req.user._id) : null,
      vehicleCode: booking.vehicle && booking.vehicle.code,
      payload: { attempts: booking.handoverAttempts, locked: left <= 0 },
      adminAlert: {
        severity: left <= 0 ? 'critical' : 'warn',
        category: 'captain',
        title: left <= 0 ? `Handover OTP LOCKED (${booking.bookingId})` : `Wrong Handover OTP (${booking.bookingId})`,
        message: `${req.user.name || 'Captain'} entered wrong OTP (${booking.handoverAttempts}/${MAX_HANDOVER_ATTEMPTS}).`
      }
    });
    throw new AppError(400, `Incorrect OTP. Do not hand over the bags. ${left} attempt${left === 1 ? '' : 's'} left.`, 'OTP_INVALID');
  }
  svc.pushStatus(booking, 'delivered', req.user._id, {
    actorName: req.user.name,
    actorRole: req.user.role || 'captain',
    note: req.body.qrToken ? 'QR + OTP verified handover' : 'OTP verified handover'
  });
  await growth.creditCompletedBooking(booking);
  await booking.save();
  if (isDbConnected()) await svc.releaseLocker(booking.locker, booking._id);
  broadcastStatus(booking, {
    adminAlert: {
      category: 'captain',
      title: `Delivered: ${booking.bookingId}`,
      message: `${req.user.name || 'Captain'} completed OTP handover & released locker.`
    }
  });
  notif.notifyStatusUpdate(booking, 'delivered').catch(() => {});
  notify.customer(booking, 'delivered').catch(() => {});
  audit.recordFromReq(req, {
    category: 'captain',
    action: 'captain.handover_success',
    bookingId: booking.bookingId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    target: { type: 'booking', id: booking.bookingId },
    message: `Booking ${booking.bookingId} handed over & delivered (OTP verified)`,
    changes: { before: { status: 'arrived' }, after: { status: 'delivered' } }
  });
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
  audit.recordFromReq(req, {
    category: 'upload',
    action: 'captain.photo_uploaded',
    bookingId: booking.bookingId,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    target: { type: 'booking', id: booking.bookingId },
    message: `Seal photo uploaded for ${booking.bookingId} (${saved.storage})`,
    metadata: { url: saved.url, storage: saved.storage, totalPhotos: booking.photos.length }
  });
  realtime.emitSync({
    event: 'sync:photo_uploaded',
    bookingId: booking.bookingId,
    customerId: booking.user ? String(booking.user._id || booking.user) : null,
    captainId: req.user && req.user._id ? String(req.user._id) : null,
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload: { url: saved.url, photos: booking.photos },
    adminAlert: { category: 'upload', title: `Seal Photo Uploaded (${booking.bookingId})`, message: `${req.user.name || 'Captain'} uploaded luggage seal photo.` }
  });
  res.status(201).json({ ok: true, url: saved.url, storage: saved.storage, photos: booking.photos });
};
