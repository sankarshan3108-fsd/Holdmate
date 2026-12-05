/**
 * Razorpay payment flow: public config, order creation, signature verification, and webhooks.
 */
const env = require('../config/env');
const { Booking } = require('../models');
const AppError = require('../utils/AppError');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const razorpay = require('../services/razorpay.service');
const notify = require('../services/notify.service');

const populate = (q) => q.populate('vehicle', 'code type').populate('locker', 'label');

function expectedPaise(booking) {
  return Math.round(Number(booking.price && booking.price.total) * 100);
}

function applyPaidState(booking, { orderId, paymentId, method, amountPaise }) {
  booking.payment = {
    status: 'paid',
    provider: 'razorpay',
    method: method || (booking.payment && booking.payment.method) || null,
    ref: paymentId,
    orderId,
    refundId: (booking.payment && booking.payment.refundId) || null,
    paidAt: (booking.payment && booking.payment.paidAt) || new Date(),
    refundedAt: null,
    amountPaise
  };
}

// GET /api/payments/config
exports.config = (req, res) => {
  const enabled = razorpay.isConfigured();
  res.json({
    enabled,
    provider: enabled ? 'razorpay' : null,
    keyId: enabled ? env.RAZORPAY_KEY_ID : null,
    currency: 'INR'
  });
};

// POST /api/payments/razorpay/order { bookingId }
exports.createOrder = async (req, res) => {
  razorpay.assertConfigured();
  const booking = await populate(Booking.findOne({ bookingId: req.body.bookingId, user: req.user._id }));
  if (!booking) throw new AppError(404, `No booking ${req.body.bookingId} found on your account.`, 'BOOKING_NOT_FOUND');
  if (booking.status === 'cancelled') throw new AppError(409, 'Cancelled bookings cannot be paid.', 'BOOKING_CANCELLED');
  if (booking.status === 'delivered') throw new AppError(409, 'Delivered bookings cannot be paid online here.', 'ALREADY_DELIVERED');
  if (booking.payment && booking.payment.status === 'paid') {
    throw new AppError(409, `Booking ${booking.bookingId} is already paid.`, 'ALREADY_PAID');
  }
  if (booking.payment && (booking.payment.status === 'refunded' || booking.payment.status === 'refund_pending')) {
    throw new AppError(409, `Booking ${booking.bookingId} has already been refunded.`, 'ALREADY_REFUNDED');
  }

  const amountPaise = expectedPaise(booking);
  if (!(amountPaise >= 100)) throw new AppError(400, 'Booking total must be at least ₹1.', 'BAD_AMOUNT');

  const order = await razorpay.createOrder({
    amountPaise,
    receipt: booking.bookingId,
    notes: {
      bookingId: booking.bookingId,
      userId: String(req.user._id),
      serviceType: booking.serviceType
    }
  });

  booking.payment = {
    ...(booking.payment && booking.payment.toObject ? booking.payment.toObject() : booking.payment || {}),
    status: 'pending',
    provider: 'razorpay',
    orderId: order.id,
    amountPaise
  };
  await booking.save();

  res.json({
    keyId: env.RAZORPAY_KEY_ID,
    bookingId: booking.bookingId,
    order: { id: order.id, amount: order.amount, currency: order.currency },
    prefill: {
      name: req.user.name && req.user.name !== 'HoldMate customer' ? req.user.name : '',
      contact: req.user.phone ? `+91${req.user.phone}` : ''
    }
  });
};

// POST /api/payments/razorpay/verify { bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature }
exports.verifyPayment = async (req, res) => {
  razorpay.assertConfigured();
  const { bookingId, razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;

  const booking = await populate(Booking.findOne({ bookingId, user: req.user._id }));
  if (!booking) throw new AppError(404, `No booking ${bookingId} found on your account.`, 'BOOKING_NOT_FOUND');

  // Idempotent success if the same payment was already verified (e.g., webhook beat the browser)
  if (booking.payment && booking.payment.status === 'paid' && booking.payment.ref === paymentId) {
    return res.json({ ok: true, booking: svc.customerView(booking), message: 'Payment already verified.' });
  }
  if (booking.payment && booking.payment.status === 'paid') {
    throw new AppError(409, `Booking ${bookingId} is already paid.`, 'ALREADY_PAID');
  }
  if (booking.status === 'cancelled') {
    throw new AppError(409, 'This booking was cancelled.', 'BOOKING_CANCELLED');
  }
  if (!booking.payment || booking.payment.orderId !== orderId) {
    throw new AppError(400, 'Payment order does not match this booking.', 'ORDER_MISMATCH');
  }

  if (!razorpay.verifyCheckoutSignature({ orderId, paymentId, signature })) {
    throw new AppError(400, 'Payment signature verification failed.', 'INVALID_SIGNATURE');
  }

  // Confirm amount, order binding, capture state, and payment method directly with Razorpay
  let payment = await razorpay.fetchPayment(paymentId);
  const wantPaise = expectedPaise(booking);
  if (payment.order_id !== orderId || payment.currency !== 'INR' || Number(payment.amount) !== wantPaise) {
    throw new AppError(400, 'Payment details do not match this booking.', 'PAYMENT_MISMATCH');
  }
  if (payment.status === 'authorized') {
    payment = await razorpay.capturePayment(paymentId, wantPaise);
  }
  if (payment.status !== 'captured') {
    throw new AppError(409, `Payment is currently "${payment.status}" and not yet captured.`, 'PAYMENT_NOT_CAPTURED');
  }

  applyPaidState(booking, {
    orderId,
    paymentId,
    method: payment.method || null,
    amountPaise: Number(payment.amount)
  });
  await booking.save();
  notify.customer(booking, 'paid');

  realtime.emitToBooking(booking.bookingId, 'booking:payment', {
    bookingId: booking.bookingId,
    payment: svc.customerView(booking).payment
  });

  res.json({ ok: true, booking: svc.customerView(booking), message: 'Payment verified.' });
};

// POST /api/payments/razorpay/webhook  (verified via X-Razorpay-Signature + raw body)
exports.webhook = async (req, res) => {
  if (!env.RAZORPAY_WEBHOOK_SECRET) {
    throw new AppError(503, 'Webhook secret is not configured.', 'WEBHOOK_NOT_CONFIGURED');
  }
  const sig = req.headers['x-razorpay-signature'];
  if (!req.rawBody || !razorpay.verifyWebhookSignature(req.rawBody, sig)) {
    throw new AppError(400, 'Invalid webhook signature.', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const event = req.body && req.body.event;
  const payload = (req.body && req.body.payload) || {};

  if (event === 'payment.captured') {
    const entity = payload.payment && payload.payment.entity;
    if (entity && entity.order_id && entity.id) {
      const booking = await populate(Booking.findOne({ 'payment.orderId': entity.order_id }));
      if (booking && booking.payment.status !== 'paid' && Number(entity.amount) === expectedPaise(booking)) {
        applyPaidState(booking, {
          orderId: entity.order_id,
          paymentId: entity.id,
          method: entity.method || null,
          amountPaise: Number(entity.amount)
        });
        await booking.save();
        notify.customer(booking, 'paid');
        realtime.emitToBooking(booking.bookingId, 'booking:payment', {
          bookingId: booking.bookingId,
          payment: svc.customerView(booking).payment
        });
      }
    }
  } else if (event === 'payment.failed') {
    const entity = payload.payment && payload.payment.entity;
    if (entity && entity.order_id) {
      const booking = await Booking.findOne({ 'payment.orderId': entity.order_id });
      if (booking && booking.payment.status === 'pending') {
        booking.payment.status = 'failed';
        booking.payment.ref = entity.id || booking.payment.ref;
        booking.payment.method = entity.method || booking.payment.method;
        await booking.save();
      }
    }
  } else if (event === 'refund.processed') {
    const entity = payload.refund && payload.refund.entity;
    if (entity && entity.payment_id) {
      const booking = await Booking.findOne({ 'payment.ref': entity.payment_id });
      if (booking) {
        const alreadyRefunded = booking.payment.status === 'refunded';
        booking.payment.status = 'refunded';
        booking.payment.refundId = entity.id || booking.payment.refundId;
        booking.payment.refundedAt = new Date();
        await booking.save();
        if (!alreadyRefunded) notify.customer(booking, 'refunded');
      }
    }
  }

  res.json({ ok: true });
};
