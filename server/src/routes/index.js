/**
 * All API routes. Every route validates its input with zod.
 */
const express = require('express');
const a = require('../utils/asyncHandler');
const validate = require('../middleware/validate');
const { requireAuth, optionalAuth, requireRole } = require('../middleware/auth');
const { otpRequestPerIp, otpRequestPerPhone, otpVerifyPerIp, otpVerifyPerPhone, handoverLimiter, partnerLimiter, telemetryLimiter } = require('../middleware/rateLimit');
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
router.post(
  '/quote',
  validate({
    body: z.object({
      serviceType: s.serviceType.default('standard'),
      pickup: s.point.optional(),
      drop: s.point.optional(),
      distanceKm: z.coerce.number().min(0).max(100).optional(),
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
  holdHours: s.hours,
  bags: s.bags,
  weightKg: s.weightKg
}).strict();

router.post('/bookings', requireAuth, validate({ body: createBooking }), a(bookings.create));
router.get('/bookings', requireAuth, validate({ query: z.object({}).passthrough() }), a(bookings.listMine));
router.get('/bookings/:id', requireAuth, validate({ params: s.bookingIdParam }), a(bookings.getMine));
router.get('/bookings/:id/whatsapp', validate({ params: s.bookingIdParam }), a(bookings.getWhatsApp));
router.patch('/bookings/:id/cancel', requireAuth, validate({ params: s.bookingIdParam, body: z.object({}).passthrough() }), a(bookings.cancelMine));

/* ---------- Photo Uploads (Seal & Luggage Photos) ---------- */
router.post('/upload', requireAuth, a(upload.uploadPhoto));

/* ---------- Razorpay Payments ---------- */
const bookingIdBody = z.object({
  bookingId: z.string().trim().toUpperCase().regex(BOOKING_ID_RE, 'Invalid booking ID format')
}).strict();
const verifyRazorpayBody = z.object({
  bookingId: z.string().trim().toUpperCase().regex(BOOKING_ID_RE, 'Invalid booking ID format'),
  razorpay_order_id: z.string().optional(),
  razorpay_payment_id: z.string().optional(),
  razorpay_signature: z.string().optional(),
  method: z.string().optional()
}).passthrough();

router.get('/payments/config', validate({ query: empty }), payment.config);
router.post('/payments/create-order', requireAuth, validate({ body: bookingIdBody }), a(payment.createOrder));
router.post('/payments/razorpay/order', requireAuth, validate({ body: bookingIdBody }), a(payment.createOrder));
router.post('/payments/verify', requireAuth, validate({ body: verifyRazorpayBody }), a(payment.verifyPayment));
router.post('/payments/razorpay/verify', requireAuth, validate({ body: verifyRazorpayBody }), a(payment.verifyPayment));
router.post('/payments/razorpay/webhook', a(payment.webhook));

/* ---------- Public tracking ---------- */
router.get('/track/:bookingId', validate({ params: s.bookingIdParamAlt }), a(pub.track));

/* ---------- Vehicles & live location ---------- */
router.get('/vehicles', validate({ query: z.object({}).passthrough() }), a(vehicles.list));
router.get('/vehicles/:id/lockers', validate({ params: vehicleParam }), a(vehicles.lockers));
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
  validate({ params: s.bookingIdParam, body: z.object({ otp: z.string().trim().regex(/^\d{4}$/, 'Handover OTP must be 4 digits') }).strict() }),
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

module.exports = router;
