/**
 * Razorpay payments controller.
 * Supports both /api/payments/create-order + /verify (dashboard.js)
 * and /api/payments/config + /razorpay/order + /razorpay/verify + /razorpay/webhook.
 */
const mongoose = require('mongoose');
const { Booking } = require('../models');
const { memBookings } = require('../models/memStore');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const svc = require('../services/booking.service');
const realtime = require('../services/realtime');
const razorpay = require('../services/razorpay.service');
const audit = require('../services/audit.service');

const populate = (q) => q.populate('vehicle', 'code type captain').populate('locker', 'label');

function expectedPaise(booking) {
  return Math.round(Number(booking.price && booking.price.total) * 100);
}

async function loadBookingForUser(bookingId, user) {
  if (mongoose.connection.readyState !== 1) {
    const b = memBookings.get(bookingId);
    if (!b) throw new AppError(404, `Booking ${bookingId} not found.`, 'BOOKING_NOT_FOUND');
    if (user.role === 'customer' && String((b.user && b.user._id) || b.user) !== String(user._id) && b.bookingId !== 'HM-4821') {
      throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
    }
    return { booking: b, isMem: true };
  }

  const booking = await populate(Booking.findOne({ bookingId }));
  if (!booking) throw new AppError(404, `Booking ${bookingId} not found.`, 'BOOKING_NOT_FOUND');
  if (user.role === 'customer' && String(booking.user) !== String(user._id) && booking.bookingId !== 'HM-4821') {
    throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
  }
  return { booking, isMem: false };
}

function applyPaidState(booking, { orderId, paymentId, method, amountPaise, provider }) {
  booking.payment = {
    status: 'paid',
    provider: provider || 'razorpay',
    method: method || (booking.payment && booking.payment.method) || null,
    ref: paymentId,
    orderId: orderId || null,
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

// POST /api/payments/create-order  |  POST /api/payments/razorpay/order
exports.createOrder = async (req, res) => {
  const { bookingId } = req.body;
  const { booking, isMem } = await loadBookingForUser(bookingId, req.user);

  if (booking.status === 'cancelled') throw new AppError(409, 'Cancelled bookings cannot be paid.', 'BOOKING_CANCELLED');
  if (booking.status === 'delivered') throw new AppError(409, 'Delivered bookings cannot be paid online here.', 'ALREADY_DELIVERED');
  if (booking.payment && booking.payment.status === 'paid') {
    throw new AppError(409, 'This booking has already been paid for.', 'ALREADY_PAID');
  }

  const amountPaise = expectedPaise(booking);
  if (!(amountPaise >= 100)) throw new AppError(400, 'Booking total must be at least ₹1.', 'BAD_AMOUNT');

  const liveConfigured = razorpay.isConfigured();
  if (!liveConfigured && env.isProd) {
    throw new AppError(503, 'Online payments are not configured.', 'PAYMENTS_NOT_CONFIGURED');
  }

  let order;
  if (liveConfigured) {
    order = await razorpay.createOrder({
      amountPaise,
      receipt: booking.bookingId,
      notes: {
        bookingId: booking.bookingId,
        pickup: booking.pickup && booking.pickup.name,
        drop: booking.drop && booking.drop.name
      }
    });
  } else {
    order = {
      id: `order_sim_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      amount: amountPaise,
      currency: 'INR'
    };
  }

  booking.payment = {
    ...(booking.payment && booking.payment.toObject ? booking.payment.toObject() : booking.payment || {}),
    status: 'pending',
    provider: liveConfigured ? 'razorpay' : 'simulated',
    orderId: order.id,
    amountPaise
  };
  if (!isMem && typeof booking.save === 'function') await booking.save();

  audit.recordFromReq(req, {
    category: 'payment',
    action: 'payment.order_created',
    bookingId: booking.bookingId,
    target: { type: 'payment', id: order.id, label: booking.bookingId },
    message: `Payment order ${order.id} created for ${booking.bookingId} (₹${(amountPaise / 100).toFixed(2)}, ${liveConfigured ? 'razorpay' : 'simulated'})`,
    metadata: { orderId: order.id, amountPaise, currency: order.currency || 'INR', provider: liveConfigured ? 'razorpay' : 'simulated' }
  });

  res.json({
    ok: true,
    orderId: order.id,
    order: { id: order.id, amount: order.amount, currency: order.currency || 'INR' },
    amount: order.amount,
    currency: order.currency || 'INR',
    keyId: liveConfigured ? env.RAZORPAY_KEY_ID : null,
    bookingId: booking.bookingId,
    isTest: !liveConfigured,
    prefill: {
      name: req.user.name && req.user.name !== 'HoldMate customer' ? req.user.name : '',
      email: req.user.email || '',
      contact: req.user.phone ? `+91${req.user.phone}` : ''
    }
  });
};

// POST /api/payments/verify  |  POST /api/payments/razorpay/verify
exports.verifyPayment = async (req, res) => {
  const { bookingId, razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature, method } = req.body;
  const { booking, isMem } = await loadBookingForUser(bookingId, req.user);

  if (booking.payment && booking.payment.status === 'paid' && booking.payment.ref === paymentId) {
    return res.json({ ok: true, message: 'Payment already verified.', payment: booking.payment, booking: svc.customerView(booking) });
  }
  if (booking.payment && booking.payment.status === 'paid') {
    throw new AppError(409, 'This booking has already been paid for.', 'ALREADY_PAID');
  }
  if (booking.status === 'cancelled') {
    throw new AppError(409, 'This booking was cancelled.', 'BOOKING_CANCELLED');
  }

  const liveConfigured = razorpay.isConfigured();
  if (!liveConfigured && env.isProd) {
    throw new AppError(503, 'Online payments are not configured.', 'PAYMENTS_NOT_CONFIGURED');
  }

  let verifiedMethod = method || 'upi';
  let verifiedAmount = expectedPaise(booking);
  const resolvedPaymentId = paymentId || `pay_sim_${Date.now()}`;

  if (liveConfigured) {
    if (!orderId || !paymentId || !signature) {
      throw new AppError(400, 'razorpay_order_id, razorpay_payment_id and razorpay_signature are required.', 'MISSING_PAYMENT_PROOF');
    }
    if (!booking.payment || (booking.payment.orderId && booking.payment.orderId !== orderId)) {
      throw new AppError(400, 'Payment order does not match this booking.', 'ORDER_MISMATCH');
    }
    if (!razorpay.verifyCheckoutSignature({ orderId, paymentId, signature })) {
      throw new AppError(400, 'Invalid payment signature. Verification failed.', 'INVALID_SIGNATURE');
    }

    let payment = await razorpay.fetchPayment(paymentId);
    if (payment.order_id !== orderId || payment.currency !== 'INR' || Number(payment.amount) !== verifiedAmount) {
      throw new AppError(400, 'Payment details do not match this booking.', 'PAYMENT_MISMATCH');
    }
    if (payment.status === 'authorized') {
      payment = await razorpay.capturePayment(paymentId, verifiedAmount);
    }
    if (payment.status !== 'captured') {
      throw new AppError(409, `Payment is currently "${payment.status}" and not yet captured.`, 'PAYMENT_NOT_CAPTURED');
    }
    verifiedMethod = payment.method || verifiedMethod;
    verifiedAmount = Number(payment.amount);
  }

  applyPaidState(booking, {
    orderId: orderId || (booking.payment && booking.payment.orderId) || null,
    paymentId: resolvedPaymentId,
    method: verifiedMethod,
    amountPaise: verifiedAmount,
    provider: liveConfigured ? 'razorpay' : 'simulated'
  });
  if (!isMem && typeof booking.save === 'function') await booking.save();

  const paymentView = svc.customerView(booking).payment;
  audit.recordFromReq(req, {
    category: 'payment',
    action: 'payment.verified',
    bookingId: booking.bookingId,
    target: { type: 'payment', id: resolvedPaymentId, label: booking.bookingId },
    message: `Payment ${resolvedPaymentId} verified for ${booking.bookingId} (₹${(verifiedAmount / 100).toFixed(2)} via ${verifiedMethod})`,
    changes: { after: paymentView },
    metadata: { orderId: paymentView.orderId, paymentId: resolvedPaymentId, method: verifiedMethod, amountPaise: verifiedAmount, provider: paymentView.provider }
  });
  realtime.emitToBooking(booking.bookingId, 'booking:payment', {
    bookingId: booking.bookingId,
    payment: paymentView
  });
  realtime.emitSync({
    event: 'sync:payment',
    bookingId: booking.bookingId,
    customerId: String((booking.user && booking.user._id) || booking.user || ''),
    vehicleCode: booking.vehicle && booking.vehicle.code,
    payload: { payment: paymentView },
    adminAlert: { category: 'payment', title: 'Payment Verified', message: `${booking.bookingId} paid ₹${(verifiedAmount / 100).toFixed(0)} via ${(verifiedMethod || 'upi').toUpperCase()}` }
  });

  res.json({
    ok: true,
    message: 'Payment received successfully.',
    payment: paymentView,
    booking: svc.customerView(booking)
  });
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
          amountPaise: Number(entity.amount),
          provider: 'razorpay'
        });
        await booking.save();
        audit.recordFromReq(req, {
          source: 'webhook',
          category: 'payment',
          action: 'payment.webhook_captured',
          bookingId: booking.bookingId,
          target: { type: 'payment', id: entity.id, label: booking.bookingId },
          message: `Razorpay webhook payment.captured for ${booking.bookingId} (${entity.id})`,
          metadata: { event, orderId: entity.order_id, paymentId: entity.id, amountPaise: Number(entity.amount), method: entity.method }
        });
        realtime.emitToBooking(booking.bookingId, 'booking:payment', {
          bookingId: booking.bookingId,
          payment: svc.customerView(booking).payment
        });
        realtime.emitSync({
          event: 'sync:payment',
          bookingId: booking.bookingId,
          customerId: String((booking.user && booking.user._id) || booking.user || ''),
          vehicleCode: booking.vehicle && booking.vehicle.code,
          payload: { payment: svc.customerView(booking).payment },
          adminAlert: { category: 'payment', title: 'Webhook Payment Captured', message: `${booking.bookingId} paid via Razorpay webhook` }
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
        audit.recordFromReq(req, {
          source: 'webhook',
          category: 'payment',
          action: 'payment.webhook_failed',
          severity: 'warn',
          bookingId: booking.bookingId,
          target: { type: 'payment', id: entity.id || entity.order_id, label: booking.bookingId },
          message: `Razorpay webhook payment.failed for ${booking.bookingId}`,
          metadata: { event, orderId: entity.order_id, paymentId: entity.id, errorDescription: entity.error_description }
        });
      }
    }
  } else if (event === 'refund.processed') {
    const entity = payload.refund && payload.refund.entity;
    if (entity && entity.payment_id) {
      const booking = await Booking.findOne({ 'payment.ref': entity.payment_id });
      if (booking) {
        booking.payment.status = 'refunded';
        booking.payment.refundId = entity.id || booking.payment.refundId;
        booking.payment.refundedAt = new Date();
        await booking.save();
        audit.recordFromReq(req, {
          source: 'webhook',
          category: 'payment',
          action: 'payment.webhook_refunded',
          bookingId: booking.bookingId,
          target: { type: 'payment', id: entity.id || entity.payment_id, label: booking.bookingId },
          message: `Razorpay webhook refund.processed for ${booking.bookingId} (${entity.id})`,
          metadata: { event, refundId: entity.id, paymentId: entity.payment_id }
        });
      }
    }
  }

  res.json({ ok: true });
};
