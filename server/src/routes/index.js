/**
 * All API routes. Every route validates its input with zod.
 */
const express = require('express');
const a = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requireAuth, optionalAuth, requireRole } = require('../middleware/auth');
const { otpRequestPerIp, otpRequestPerPhone, otpVerifyPerIp, otpVerifyPerPhone, authLoginPerIp, authSignupPerIp, handoverLimiter, partnerLimiter, telemetryLimiter } = require('../middleware/rateLimit');
const s = require('../utils/schemas');
const { BOOKING_ID_RE } = require('../utils/ids');
const { z } = s;

const auth = require('../controllers/auth.controller');
const pub = require('../controllers/public.controller');
const bookings = require('../controllers/bookings.controller');
const vehicles = require('../controllers/vehicles.controller');
const captain = require('../controllers/captain.controller');
const admin = require('../controllers/admin.controller');
const upload = require('../controllers/upload.controller');
const payment = require('../controllers/payment.controller');
const partners = require('../controllers/partners.controller');
const telemetry = require('../controllers/telemetry.controller');
const growthCtrl = require('../controllers/growth.controller');
const settingsCtrl = require('../controllers/settings.controller');

const router = express.Router();
const empty = z.object({}).strict();
const vehicleParam = z.object({ id: s.vehicleRef });
const objectIdParam = z.object({ id: s.objectId });

/* ---------- Health ---------- */
const mongoose = require('mongoose');
const env = require('../config/env');
const redisSvc = require('../services/redis');

router.get('/health', validate({ query: z.object({}).passthrough() }), (req, res) => {
  const dbUp = mongoose.connection.readyState === 1;
  const payload = {
    ok: dbUp,
    db: dbUp ? 'up' : 'down',
    redis: redisSvc.status(),
    razorpay: env.razorpayEnabled ? 'configured' : 'disabled',
    smsProvider: env.SMS_PROVIDER,
    time: new Date().toISOString()
  };
  res.status(dbUp ? 200 : 503).json(payload);
});

/* ---------- Auth ---------- */
router.post(
  '/auth/signup',
  authSignupPerIp,
  validate({
    body: z.object({
      name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80).optional(),
      email: z.string().trim().email('Invalid email address'),
      password: z.string().min(6, 'Password must be at least 6 characters'),
      phone: s.phone.optional(),
      gender: z.string().trim().max(30).optional()
    }).passthrough()
  }),
  a(auth.signup)
);
router.post(
  '/auth/login',
  authLoginPerIp,
  validate({
    body: z.object({
      identifier: z.string().trim().min(1, 'Email or phone is required').optional(),
      email: z.string().trim().optional(),
      phone: z.string().trim().optional(),
      password: z.string().min(1, 'Password is required')
    }).passthrough()
  }),
  a(auth.login)
);
router.post('/auth/request-otp', otpRequestPerIp, otpRequestPerPhone, validate({ body: z.object({ phone: s.phone }).strict() }), a(auth.requestOtp));
router.post(
  '/auth/verify-otp',
  otpVerifyPerIp,
  otpVerifyPerPhone,
  validate({
    body: z.object({
      phone: s.phone,
      otp: z.string().trim().regex(/^\d{6}$/, 'OTP must be 6 digits'),
      name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80).optional()
    }).strict()
  }),
  a(auth.verifyOtp)
);
router.get('/auth/me', optionalAuth, a(auth.me));
router.post('/auth/quick-role', validate({ body: z.object({ role: z.string().optional(), phone: z.string().optional() }).passthrough() }), a(auth.quickRole)); // { user: null } when logged out
router.post('/auth/logout', validate({ body: z.object({}).passthrough() }), a(auth.logout));

/* ---------- Places & pricing ---------- */
router.get('/places', validate({ query: z.object({}).passthrough() }), pub.places);
// Weight ranges, service radius, hold limits and rates, as set by the admin
router.get('/settings', validate({ query: z.object({}).passthrough() }), settingsCtrl.publicSettings);
router.post(
  '/quote',
  validate({
    body: z.object({
      serviceType: s.serviceType.default('standard'),
      pickup: s.point.optional(),
      drop: s.point.optional(),
      distanceKm: z.coerce.number().min(0).max(100).optional(),
      pickupTime: z.coerce.date().optional(),
      dropTime: z.coerce.date().optional(),
      hours: s.hours.default(4),
      bags: s.bags.default(1),
      weightKg: s.weightKg.default(5)
    }).strict()
  }),
  a(pub.quote)
);

/* ---------- Customer bookings ---------- */
const createBooking = z.object({
  serviceType: s.serviceType,
  pickup: s.place,
  drop: s.place.optional(),
  pickupTime: z.coerce.date({ errorMap: () => ({ message: 'Pickup time must be a valid date/time' }) }),
  dropTime: z.coerce.date({ errorMap: () => ({ message: 'Drop-off time must be a valid date/time' }) }).optional(),
  dropWindow: s.dropWindow.optional(),
  dropInstructions: z.string().trim().max(300).optional(),
  dropContact: s.dropContact.nullable().optional(),
  holdHours: s.hours.optional(),
  bags: s.bags,
  weightKg: s.weightKg,
  collegeCode: z.string().trim().toUpperCase().max(24).optional().nullable(),
  couponCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
  redeemPoints: z.coerce.number().int().min(0).max(5000).optional(),
  groupSize: z.coerce.number().int().min(1).max(50).optional(),
  notes: z.string().trim().max(300).optional(),
  contactEmail: z.string().trim().email().max(160).optional().nullable(),
  reminderRequested: z.boolean().optional()
}).strict();

const modifyBookingBody = z.object({
  pickupTime: z.coerce.date().optional(),
  dropTime: z.coerce.date().optional(),
  holdHours: s.hours.optional(),
  drop: s.place.optional(),
  dropWindow: s.dropWindow.optional(),
  dropInstructions: z.string().trim().max(300).optional(),
  dropContact: s.dropContact.nullable().optional(),
  notes: z.string().trim().max(300).optional(),
  reminderRequested: z.boolean().optional()
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to modify' });

const groupBookingBody = z.object({
  serviceType: s.serviceType.default('standard'),
  pickup: s.place,
  drop: s.place.optional(),
  pickupTime: z.coerce.date({ errorMap: () => ({ message: 'Pickup time must be a valid date/time' }) }),
  dropTime: z.coerce.date().optional(),
  dropWindow: s.dropWindow.optional(),
  dropInstructions: z.string().trim().max(300).optional(),
  holdHours: s.hours.default(4),
  bags: s.bags.default(2),
  weightKg: s.weightKg.default(15),
  collegeCode: z.string().trim().toUpperCase().max(24).optional().nullable(),
  couponCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
  members: z.array(z.object({
    label: z.string().trim().min(1).max(80),
    bags: s.bags,
    weightKg: s.weightKg
  }).strict()).min(2).max(20).optional()
}).strict();

router.get('/availability', validate({ query: z.object({}).passthrough() }), a(bookings.availability));
router.post('/bookings', requireAuth, validate({ body: createBooking }), a(bookings.create));
router.get('/bookings', requireAuth, validate({ query: z.object({}).passthrough() }), a(bookings.listMine));
router.get('/bookings/me/insights', requireAuth, validate({ query: empty }), a(bookings.myInsights));
router.post('/bookings/group', requireAuth, validate({ body: groupBookingBody }), a(bookings.createGroupBooking));
router.get('/bookings/group/:groupId', requireAuth, validate({ params: z.object({ groupId: z.string().trim().min(4).max(32) }) }), a(bookings.getGroupBooking));
router.get('/bookings/:id', requireAuth, validate({ params: s.trackRefParam }), a(bookings.getMine));
router.patch('/bookings/:id', requireAuth, validate({ params: s.bookingIdParam, body: modifyBookingBody }), a(bookings.modifyMine));
router.get('/bookings/:id/receipt', requireAuth, validate({ params: s.bookingIdParam }), a(payment.receipt));
router.get('/bookings/:id/whatsapp', requireAuth, validate({ params: s.bookingIdParam }), a(bookings.getWhatsApp));
router.patch('/bookings/:id/cancel', requireAuth, validate({ params: s.bookingIdParam, body: z.object({}).passthrough() }), a(bookings.cancelMine));

/* ---------- Photo Uploads (Seal & Luggage Photos) ---------- */
// Seal photos come from captains (and admins); customers never upload here
router.post('/upload', requireAuth, requireRole('captain', 'admin'), a(upload.uploadPhoto));

/* ---------- Payments (Modular: Razorpay + Direct Merchant UPI) ---------- */
const bookingIdBody = z.object({
  bookingId: z.string().trim().toUpperCase().regex(BOOKING_ID_RE, 'Invalid booking ID format'),
  provider: z.enum(['razorpay', 'upi_direct']).optional()
}).strict();
const verifyRazorpayBody = z.object({
  bookingId: z.string().trim().toUpperCase().regex(BOOKING_ID_RE, 'Invalid booking ID format'),
  razorpay_order_id: z.string().optional(),
  razorpay_payment_id: z.string().optional(),
  razorpay_signature: z.string().optional(),
  method: z.string().optional()
}).passthrough();

router.get('/payments/config', validate({ query: empty }), payment.config);
router.get('/payments/providers', validate({ query: empty }), payment.providers);
router.post('/payments/create-order', requireAuth, validate({ body: bookingIdBody }), a(payment.createOrder));
router.post('/payments/razorpay/order', requireAuth, validate({ body: bookingIdBody }), a(payment.createOrder));
router.post('/payments/verify', requireAuth, validate({ body: verifyRazorpayBody }), a(payment.verifyPayment));
router.post('/payments/razorpay/verify', requireAuth, validate({ body: verifyRazorpayBody }), a(payment.verifyPayment));
router.post('/payments/razorpay/webhook', a(payment.webhook));

/* ---------- Public tracking ---------- */
router.get('/track/:bookingId', validate({ params: s.trackRefParamAlt }), a(pub.track));

/* ---------- Vehicles & live location ---------- */
// Fleet positions and lockers are staff-only; customers follow their own booking through /track
router.get('/vehicles', requireAuth, requireRole('captain', 'admin'), validate({ query: z.object({}).passthrough() }), a(vehicles.list));
router.get('/vehicles/:id/lockers', requireAuth, requireRole('captain', 'admin'), validate({ params: vehicleParam }), a(vehicles.lockers));
router.post(
  '/vehicles/:id/location',
  requireAuth,
  requireRole('captain', 'admin'),
  validate({
    params: vehicleParam,
    body: z.object({
      lat: s.lat,
      lng: s.lng,
      speed: z.coerce.number().min(0).max(200).optional(),
      heading: z.coerce.number().min(0).max(360).optional()
    }).strict()
  }),
  a(vehicles.updateLocation)
);

/* ---------- Captain ---------- */
const captainOnly = [requireAuth, requireRole('captain', 'admin')];
const photoUrl = z.string().trim().max(500).refine(
  (v) => /^https?:\/\/.+|^\/uploads\/.+/.test(v),
  'Photo must be an http(s) URL or uploaded /uploads/ path'
);
router.get('/captain/jobs', ...captainOnly, validate({ query: z.object({}).passthrough() }), a(captain.jobs));
router.post(
  '/captain/bookings/:id/photos',
  ...captainOnly,
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' }),
  validate({ params: s.bookingIdParam }),
  a(captain.uploadPhoto)
);
router.patch(
  '/captain/bookings/:id/status',
  ...captainOnly,
  validate({
    params: s.bookingIdParam,
    body: z.object({
      status: z.enum(['picked_up', 'in_locker', 'on_the_way', 'arrived']),
      photos: z.array(photoUrl).max(10).optional()
    }).strict()
  }),
  a(captain.updateStatus)
);
router.post(
  '/captain/bookings/:id/handover',
  ...captainOnly,
  handoverLimiter,
  validate({
    params: s.bookingIdParam,
    body: z.object({
      otp: z.string().trim().regex(/^\d{4}$/, 'Handover OTP must be 4 digits').optional(),
      qrToken: z.string().trim().min(10).max(80).optional()
    }).strict().refine((b) => b.otp || b.qrToken, { message: 'Either handover OTP or scanned QR pass token is required' })
  }),
  a(captain.handover)
);

/* ---------- Client & User Webpage Telemetry ---------- */
router.post(
  '/telemetry/batch',
  telemetryLimiter,
  optionalAuth,
  express.text({ type: 'text/plain', limit: '256kb' }),
  a(telemetry.ingestBatch)
);

/* ---------- Admin ---------- */
const adminOnly = [requireAuth, requireRole('admin')];
router.get(
  '/admin/bookings',
  ...adminOnly,
  validate({
    query: z.object({
      status: z.enum(['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived', 'delivered', 'cancelled']).optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').optional(),
      dropDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dropDate must be YYYY-MM-DD').optional(),
      sla: z.enum(['all', 'overdue', 'on_time']).optional(),
      sortBy: z.enum(['createdAt', 'pickupTime', 'dropTime']).optional(),
      from: z.string().max(40).optional(),
      to: z.string().max(40).optional(),
      search: z.string().max(120).optional(),
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(500).default(50)
    }).strict()
  }),
  a(admin.listBookings)
);
router.get('/admin/bookings/:id/full', ...adminOnly, validate({ params: s.bookingIdParam }), a(admin.getBookingFull));
router.get('/admin/stats', ...adminOnly, validate({ query: empty }), a(admin.stats));
router.patch('/admin/bookings/:id/assign', ...adminOnly, validate({ params: s.bookingIdParam, body: z.object({ vehicleId: s.vehicleRef }).strict() }), a(admin.assign));
router.patch(
  '/admin/bookings/:id/schedule',
  ...adminOnly,
  validate({
    params: s.bookingIdParam,
    body: z.object({
      pickupTime: z.coerce.date().optional(),
      dropTime: z.coerce.date().optional(),
      holdHours: s.hours.optional(),
      drop: s.place.optional(),
      dropWindow: s.dropWindow.optional(),
      dropInstructions: z.string().trim().max(300).optional(),
      note: z.string().trim().max(300).optional()
    }).strict().refine((b) => Object.keys(b).length > 0, { message: 'Provide at least one schedule field to update' })
  }),
  a(admin.rescheduleBooking)
);
router.patch(
  '/admin/bookings/:id/status',
  ...adminOnly,
  validate({
    params: s.bookingIdParam,
    body: z.object({
      status: z.enum(['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived', 'delivered', 'cancelled']),
      note: z.string().trim().max(300).optional(),
      refund: z.boolean().optional()
    }).strict()
  }),
  a(admin.updateBookingStatus)
);
router.post(
  '/admin/broadcast',
  ...adminOnly,
  validate({
    body: z.object({
      target: z.enum(['all', 'captains', 'customers', 'booking', 'user']),
      bookingId: z.string().trim().toUpperCase().regex(BOOKING_ID_RE).optional(),
      userId: z.string().trim().max(80).optional(),
      title: z.string().trim().min(2).max(120),
      message: z.string().trim().min(2).max(500),
      severity: z.enum(['info', 'warn', 'critical']).optional()
    }).strict()
  }),
  a(admin.sendBroadcast)
);
router.post(
  '/admin/bookings/:id/unlock-handover',
  ...adminOnly,
  validate({ params: s.bookingIdParam, body: z.object({ regenerateOtp: z.boolean().optional() }).strict() }),
  a(admin.unlockHandover)
);
router.post(
  '/admin/bookings/:id/verify-upi',
  ...adminOnly,
  validate({
    params: s.bookingIdParam,
    body: z.object({
      approve: z.boolean().default(true),
      note: z.string().trim().max(300).optional()
    }).strict()
  }),
  a(admin.verifyUpiPayment)
);

const vehicleType = z.enum(['bike', 'auto', 'van', 'truck']);
const vehicleStatus = z.enum(['active', 'idle', 'offline']);
router.get('/admin/vehicles', ...adminOnly, validate({ query: empty }), a(admin.listVehicles));
router.post(
  '/admin/vehicles',
  ...adminOnly,
  validate({
    body: z.object({
      code: z.string().trim().toUpperCase().regex(/^HM-[A-Z0-9]{1,6}$/, 'Code must look like HM-01'),
      type: vehicleType,
      lockerCount: z.coerce.number().int().min(1).max(60).optional(),
      captainId: s.objectId.nullable().optional(),
      status: vehicleStatus.optional()
    }).strict()
  }),
  a(admin.createVehicle)
);
router.patch(
  '/admin/vehicles/:id',
  ...adminOnly,
  validate({
    params: vehicleParam,
    body: z.object({
      type: vehicleType.optional(),
      lockerCount: z.coerce.number().int().min(1).max(60).optional(),
      captainId: s.objectId.nullable().optional(),
      status: vehicleStatus.optional()
    }).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' })
  }),
  a(admin.updateVehicle)
);
router.delete('/admin/vehicles/:id', ...adminOnly, validate({ params: vehicleParam }), a(admin.deleteVehicle));
router.patch(
  '/admin/vehicles/:id/lockers/:label',
  ...adminOnly,
  validate({
    params: z.object({ id: s.vehicleRef, label: z.string().trim().toUpperCase().regex(/^[A-Z]\d{1,2}$/, 'Locker labels look like A1') }),
    body: z.object({ disabled: z.boolean() }).strict()
  }),
  a(admin.setLocker)
);

router.get('/admin/captains', ...adminOnly, validate({ query: empty }), a(admin.listCaptains));
router.post('/admin/captains', ...adminOnly, validate({ body: z.object({ name: z.string().trim().min(2).max(80), phone: s.phone }).strict() }), a(admin.createCaptain));
router.patch(
  '/admin/captains/:id',
  ...adminOnly,
  validate({
    params: objectIdParam,
    body: z.object({ name: z.string().trim().min(2).max(80).optional(), phone: s.phone.optional() }).strict()
      .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' })
  }),
  a(admin.updateCaptain)
);
router.delete('/admin/captains/:id', ...adminOnly, validate({ params: objectIdParam }), a(admin.deleteCaptain));

/* ---------- People: add staff and change roles ---------- */
const userIdParam = z.object({ id: z.string().trim().min(1).max(80) });
router.post(
  '/admin/staff',
  ...adminOnly,
  validate({ body: z.object({ name: z.string().trim().min(2).max(80), phone: s.phone, role: z.enum(['captain', 'admin']) }).strict() }),
  a(admin.createStaff)
);
router.patch(
  '/admin/users/:id/role',
  ...adminOnly,
  validate({ params: userIdParam, body: z.object({ role: z.enum(['customer', 'captain', 'admin']) }).strict() }),
  a(admin.setUserRole)
);

/* ---------- Business settings (prices, weight ranges, radius, limits) ---------- */
const money = z.coerce.number().min(0).max(100000);
const settingsBody = z.object({
  rates: z.object({
    base: money, perKm: money, perHour: money, perHourAfter24: money, freeKg: money, perKgOver: money, eventBase: money, eventPerBag: money,
    multipliers: z.object({ standard: z.coerce.number(), scheduled: z.coerce.number(), express: z.coerce.number(), store: z.coerce.number(), events: z.coerce.number() }).partial().strict()
  }).partial().strict().optional(),
  weightRanges: z.array(z.object({
    vehicle: z.enum(['bike', 'auto', 'van', 'truck']),
    maxKg: z.coerce.number().int().min(1).max(999).nullable(),
    maxBags: z.coerce.number().int().min(1).max(99).nullable()
  }).passthrough()).length(4).optional(),
  serviceRadiusKm: z.coerce.number().min(1).max(100).optional(),
  limits: z.object({
    minHours: z.coerce.number().int(), maxHours: z.coerce.number().int(), cancelBeforeMinutes: z.coerce.number().int()
  }).partial().strict().optional()
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });
router.get('/admin/settings', ...adminOnly, validate({ query: empty }), settingsCtrl.adminGet);
router.put('/admin/settings', ...adminOnly, validate({ body: settingsBody }), a(settingsCtrl.adminUpdate));
router.post('/admin/settings/reset', ...adminOnly, validate({ body: z.object({}).strict() }), a(settingsCtrl.adminReset));

/* ---------- Customers & User Bookings Directory ---------- */
router.get(
  '/admin/customers',
  ...adminOnly,
  validate({
    query: z.object({
      role: z.enum(['customer', 'captain', 'admin']).optional(),
      search: z.string().max(120).optional()
    }).strict()
  }),
  a(admin.listCustomers)
);
router.get(
  '/admin/customers/:id/logs',
  ...adminOnly,
  validate({
    params: z.object({ id: z.string().trim().min(1).max(80) }),
    query: z.object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(300).default(100)
    }).strict()
  }),
  a(admin.getCustomerLogs)
);

/* ---------- Immutable Audit & Telemetry Logs ---------- */
const logFilterQuery = z.object({
  category: z.string().max(40).optional(),
  source: z.enum(['server', 'client', 'webhook', 'socket', 'system']).optional(),
  severity: z.enum(['info', 'warn', 'error', 'critical']).optional(),
  action: z.string().max(120).optional(),
  bookingId: z.string().max(40).optional(),
  userId: z.string().max(80).optional(),
  sessionId: z.string().max(120).optional(),
  search: z.string().max(160).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  format: z.enum(['json', 'csv']).optional()
}).strict();

router.get('/admin/logs', ...adminOnly, validate({ query: logFilterQuery }), a(admin.listLogs));
router.get('/admin/logs/summary', ...adminOnly, validate({ query: empty }), a(admin.logSummary));
router.get('/admin/logs/export', ...adminOnly, validate({ query: logFilterQuery }), a(admin.exportLogs));

/* ---------- Partner enquiries ---------- */
router.post(
  '/partners',
  partnerLimiter,
  validate({
    body: z.object({
      name: z.string().trim().min(2, 'Please enter your name').max(80),
      organisation: z.string().trim().min(2, 'Please enter your organisation').max(120),
      email: z.string().trim().email('Please enter a valid email address').max(160)
    }).strict()
  }),
  a(partners.submit)
);
router.get(
  '/admin/partners',
  ...adminOnly,
  validate({ query: z.object({ status: z.enum(['new', 'contacted', 'closed']).optional() }).strict() }),
  a(partners.listAdmin)
);
router.patch(
  '/admin/partners/:id',
  ...adminOnly,
  validate({
    params: objectIdParam,
    body: z.object({
      status: z.enum(['new', 'contacted', 'closed']).optional(),
      notes: z.string().trim().max(500).optional()
    }).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' })
  }),
  a(partners.updateAdmin)
);

/* ---------- Trust, Reviews, Colleges, Coupons, Communities & Admin BI ---------- */
router.get('/trust/summary', validate({ query: empty }), a(growthCtrl.getTrustSummary));
router.get('/reviews/mine', requireAuth, validate({ query: empty }), a(growthCtrl.myReviewedBookingIds));
router.post(
  '/reviews',
  requireAuth,
  validate({
    body: z.object({
      bookingId: z.string().trim().toUpperCase().regex(BOOKING_ID_RE, 'Invalid booking ID'),
      rating: z.coerce.number().int().min(1).max(5),
      comment: z.string().trim().max(800).optional(),
      photoUrl: z.string().trim().max(500).optional().nullable(),
      isAnonymous: z.boolean().optional(),
      consentToPublish: z.boolean().optional()
    }).strict()
  }),
  a(growthCtrl.submitReview)
);
router.get('/admin/reviews', ...adminOnly, validate({ query: z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }).strict() }), a(growthCtrl.adminListReviews));
router.patch(
  '/admin/reviews/:id',
  ...adminOnly,
  validate({
    params: z.object({ id: z.string().trim().min(1).max(80) }),
    body: z.object({
      status: z.enum(['pending', 'approved', 'rejected']),
      moderationNote: z.string().trim().max(300).optional()
    }).strict()
  }),
  a(growthCtrl.adminModerateReview)
);

router.get('/colleges', validate({ query: empty }), a(growthCtrl.listColleges));
router.get('/colleges/:code/dashboard', optionalAuth, validate({ params: z.object({ code: z.string().trim().min(2).max(24) }) }), a(growthCtrl.getCollegeDashboard));
router.post(
  '/admin/colleges',
  ...adminOnly,
  validate({
    body: z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,24}$/),
      name: z.string().trim().min(2).max(160),
      shortName: z.string().trim().min(2).max(60),
      address: z.string().trim().max(240).optional(),
      lat: s.lat,
      lng: s.lng,
      pickupSpots: z.array(s.place).max(10).optional(),
      storageCapacity: z.coerce.number().int().min(1).max(500).optional(),
      defaultCouponCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
      ambassadorCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
      eventPricingNote: z.string().trim().max(240).optional()
    }).strict()
  }),
  a(growthCtrl.adminCreateCollege)
);
router.patch(
  '/admin/colleges/:code',
  ...adminOnly,
  validate({
    params: z.object({ code: z.string().trim().min(2).max(24) }),
    body: z.object({
      name: z.string().trim().min(2).max(160).optional(),
      shortName: z.string().trim().min(2).max(60).optional(),
      address: z.string().trim().max(240).optional(),
      lat: s.lat.optional(),
      lng: s.lng.optional(),
      storageCapacity: z.coerce.number().int().min(1).max(500).optional(),
      defaultCouponCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
      ambassadorCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
      eventPricingNote: z.string().trim().max(240).optional(),
      active: z.boolean().optional()
    }).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' })
  }),
  a(growthCtrl.adminUpdateCollege)
);
router.delete('/admin/colleges/:code', ...adminOnly, validate({ params: z.object({ code: z.string().trim().min(2).max(24) }) }), a(growthCtrl.adminDeleteCollege));

router.post(
  '/coupons/validate',
  optionalAuth,
  validate({
    body: z.object({
      code: z.string().trim().min(3).max(32).optional().nullable(),
      subtotal: z.coerce.number().min(1).max(500000).optional(),
      collegeCode: z.string().trim().toUpperCase().max(24).optional().nullable(),
      redeemPoints: z.coerce.number().int().min(0).max(5000).optional(),
      groupSize: z.coerce.number().int().min(1).max(50).optional()
    }).strict()
  }),
  a(growthCtrl.validateCoupon)
);
router.get('/admin/coupons', ...adminOnly, validate({ query: empty }), a(growthCtrl.adminListCoupons));
router.post(
  '/admin/coupons',
  ...adminOnly,
  validate({
    body: z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,32}$/),
      title: z.string().trim().max(120).optional(),
      collegeCode: z.string().trim().toUpperCase().max(24).optional().nullable(),
      discountType: z.enum(['percent', 'flat']),
      discountValue: z.coerce.number().min(1).max(5000),
      maxDiscount: z.coerce.number().min(1).optional().nullable(),
      minOrderTotal: z.coerce.number().min(0).optional(),
      firstBookingOnly: z.boolean().optional(),
      ambassadorCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
      maxUses: z.coerce.number().int().min(1).optional().nullable(),
      expiresAt: z.coerce.date().optional().nullable(),
      active: z.boolean().optional()
    }).strict()
  }),
  a(growthCtrl.adminCreateCoupon)
);
router.post(
  '/admin/coupons/bulk',
  ...adminOnly,
  validate({
    body: z.object({
      prefix: z.string().trim().toUpperCase().min(2).max(10),
      count: z.coerce.number().int().min(1).max(100),
      collegeCode: z.string().trim().toUpperCase().max(24).optional().nullable(),
      discountType: z.enum(['percent', 'flat']).default('percent'),
      discountValue: z.coerce.number().min(1).max(5000),
      maxDiscount: z.coerce.number().min(1).optional().nullable(),
      ambassadorCode: z.string().trim().toUpperCase().max(32).optional().nullable(),
      batchTag: z.string().trim().max(64).optional()
    }).strict()
  }),
  a(growthCtrl.adminCreateBulkCoupons)
);
router.patch(
  '/admin/coupons/:code',
  ...adminOnly,
  validate({
    params: z.object({ code: z.string().trim().min(3).max(32) }),
    body: z.object({
      title: z.string().trim().max(120).optional(),
      discountValue: z.coerce.number().min(1).max(5000).optional(),
      maxDiscount: z.coerce.number().min(1).optional().nullable(),
      maxUses: z.coerce.number().int().min(1).optional().nullable(),
      active: z.boolean().optional()
    }).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' })
  }),
  a(growthCtrl.adminUpdateCoupon)
);

router.get('/communities', optionalAuth, validate({ query: empty }), a(growthCtrl.listCommunities));
router.post(
  '/communities/:slug/join',
  requireAuth,
  validate({
    params: z.object({ slug: z.string().trim().min(3).max(40) }),
    body: z.object({ action: z.enum(['join', 'leave']).optional() }).passthrough()
  }),
  a(growthCtrl.joinCommunity)
);

router.get('/admin/analytics', ...adminOnly, validate({ query: empty }), a(growthCtrl.adminBIAnalytics));
router.get('/admin/analytics/export', ...adminOnly, validate({ query: z.object({ format: z.enum(['csv']).optional() }).strict() }), a(growthCtrl.exportAdminBI));

module.exports = router;
