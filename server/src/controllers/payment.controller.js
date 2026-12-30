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
const payProvider = require('../services/payments/provider');
const audit = require('../services/audit.service');
const notify = require('../services/notify.service');

const populate = (q) => q.populate('vehicle', 'code type captain').populate('locker', 'label');

function expectedPaise(booking) {
  return Math.round(Number(booking.price && booking.price.total) * 100);
}

async function loadBookingForUser(bookingId, user) {
  if (mongoose.connection.readyState !== 1) {
    const b = memBookings.get(bookingId);
    if (!b) throw new AppError(404, `Booking ${bookingId} not found.`, 'BOOKING_NOT_FOUND');
    if (user.role !== 'admin' && String((b.user && b.user._id) || b.user) !== String(user._id)) {
      throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
    }
    return { booking: b, isMem: true };
  }

  const booking = await populate(Booking.findOne({ bookingId }));
  if (!booking) throw new AppError(404, `Booking ${bookingId} not found.`, 'BOOKING_NOT_FOUND');
  // Only the customer who booked (or an admin) can pay or see the receipt; captains never handle money here
  if (user.role !== 'admin' && String((booking.user && booking.user._id) || booking.user) !== String(user._id)) {
    throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
  }
  return { booking, isMem: false };
}

function applyPaidState(booking, { orderId, paymentId, method, amountPaise, provider }) {
  const prov = provider || 'razorpay';
  const m = method || (booking.payment && booking.payment.method) || 'upi';
  const fees = payProvider.calculateGatewayFee({ provider: prov, method: m, amountPaise });
  booking.payment = {
    status: 'paid',
    provider: prov,
    method: m,
    ref: paymentId,
    orderId: orderId || null,
    refundId: (booking.payment && booking.payment.refundId) || null,
    paidAt: (booking.payment && booking.payment.paidAt) || new Date(),
    refundedAt: null,
    amountPaise,
    gatewayFeePaise: fees.totalFeePaise,
    netSettlementPaise: fees.netSettlementPaise,
    receiptNumber: (booking.payment && booking.payment.receiptNumber) || payProvider.generateReceiptNumber(booking.bookingId)
  };
}

// GET /api/payments/providers
exports.providers = (req, res) => {
  res.json(payProvider.listProviderComparison());
};

// GET /api/bookings/:id/receipt
exports.receipt = async (req, res) => {
  const { booking } = await loadBookingForUser(req.params.id, req.user);
  res.json({ receipt: payProvider.buildReceipt(booking) });
};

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

  const requestedProvider = (req.body && req.body.provider) || 'razorpay';
  const liveConfigured = requestedProvider === 'upi_direct' ? false : razorpay.isConfigured();
  if (!liveConfigured && requestedProvider !== 'upi_direct' && env.isProd) {
    throw new AppError(503, 'Online payments are not configured.', 'PAYMENTS_NOT_CONFIGURED');
  }

  let order;
  let upiUri = null;
  if (requestedProvider === 'upi_direct') {
    order = {
      id: `upi_dir_${booking.bookingId}_${Date.now().toString(36).toUpperCase()}`,
      amount: amountPaise,
      currency: 'INR'
    };
    upiUri = payProvider.buildDirectUpiUri({ bookingId: booking.bookingId, amountInr: amountPaise / 100 });
  } else if (liveConfigured) {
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

  const resolvedProvider = requestedProvider === 'upi_direct' ? 'upi_direct' : (liveConfigured ? 'razorpay' : 'simulated');
  booking.payment = {
    ...(booking.payment && booking.payment.toObject ? booking.payment.toObject() : booking.payment || {}),
    status: 'pending',
    provider: resolvedProvider,
    orderId: order.id,
    amountPaise
  };
  if (!isMem && typeof booking.save === 'function') await booking.save();

  audit.recordFromReq(req, {
    category: 'payment',
    action: 'payment.order_created',
    bookingId: booking.bookingId,
    target: { type: 'payment', id: order.id, label: booking.bookingId },
    message: `Payment order ${order.id} created for ${booking.bookingId} (₹${(amountPaise / 100).toFixed(2)}, ${resolvedProvider})`,
    metadata: { orderId: order.id, amountPaise, currency: order.currency || 'INR', provider: resolvedProvider }
  });

  res.json({
    ok: true,
    orderId: order.id,
    order: { id: order.id, amount: order.amount, currency: order.currency || 'INR' },
    amount: order.amount,
    currency: order.currency || 'INR',
    provider: resolvedProvider,
    upiUri,
    feeEstimate: payProvider.calculateGatewayFee({ provider: resolvedProvider, method: requestedProvider === 'upi_direct' ? 'upi' : 'upi', amountPaise }),
    keyId: liveConfigured ? env.RAZORPAY_KEY_ID : null,
    bookingId: booking.bookingId,
    isTest: !liveConfigured && requestedProvider !== 'upi_direct',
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

  const isUpiDirectOrder = booking.payment && booking.payment.provider === 'upi_direct';
  const liveConfigured = !isUpiDirectOrder && razorpay.isConfigured();
  if (!liveConfigured && !isUpiDirectOrder && env.isProd) {
    throw new AppError(503, 'Online payments are not configured.', 'PAYMENTS_NOT_CONFIGURED');
  }

  let verifiedMethod = method || 'upi';
  let verifiedAmount = expectedPaise(booking);
  const resolvedPaymentId = paymentId || `${isUpiDirectOrder ? 'utr' : 'pay_sim'}_${Date.now()}`;

  if (isUpiDirectOrder) {
    if (!resolvedPaymentId || String(resolvedPaymentId).trim().length < 6) {
      throw new AppError(400, 'Enter a valid 6+ character UPI UTR / transaction reference.', 'INVALID_UTR');
    }
    const fees = payProvider.calculateGatewayFee({ provider: 'upi_direct', method: 'upi', amountPaise: verifiedAmount });
    booking.payment = {
      ...(booking.payment && booking.payment.toObject ? booking.payment.toObject() : booking.payment || {}),
      status: 'pending_verification',
      provider: 'upi_direct',
      method: 'upi',
      ref: String(resolvedPaymentId).trim(),
      orderId: orderId || (booking.payment && booking.payment.orderId) || null,
      amountPaise: verifiedAmount,
      gatewayFeePaise: fees.totalFeePaise,
      netSettlementPaise: fees.netSettlementPaise,
      receiptNumber: (booking.payment && booking.payment.receiptNumber) || payProvider.generateReceiptNumber(booking.bookingId)
    };
    if (!isMem && typeof booking.save === 'function') await booking.save();

    const paymentView = svc.customerView(booking).payment;
    audit.recordFromReq(req, {
      category: 'payment',
      action: 'payment.upi_utr_submitted',
      bookingId: booking.bookingId,
      target: { type: 'payment', id: booking.payment.ref, label: booking.bookingId },
      message: `Customer submitted UPI UTR ${booking.payment.ref} for ${booking.bookingId} (₹${(verifiedAmount / 100).toFixed(2)}) — awaiting verification`,
      changes: { after: paymentView }
    });
    realtime.emitToBooking(booking.bookingId, 'booking:payment', { bookingId: booking.bookingId, payment: paymentView });
    realtime.emitSync({
      event: 'sync:payment',
      bookingId: booking.bookingId,
      customerId: String((booking.user && booking.user._id) || booking.user || ''),
      vehicleCode: booking.vehicle && booking.vehicle.code,
      payload: { payment: paymentView },
      adminAlert: { category: 'payment', severity: 'warn', title: 'Verify UPI UTR', message: `${booking.bookingId} UTR ${booking.payment.ref} awaiting bank confirmation.` }
    });
    return res.json({
      ok: true,
      pendingVerification: true,
      message: 'UPI UTR submitted. Operations will verify and mark Paid shortly.',
      payment: paymentView,
      booking: svc.customerView(booking)
    });
  } else if (liveConfigured) {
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
    provider: isUpiDirectOrder ? 'upi_direct' : (liveConfigured ? 'razorpay' : 'simulated')
  });
  if (!isMem && typeof booking.save === 'function') await booking.save();
  notify.customer(booking, 'paid').catch(() => {});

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
        notify.customer(booking, 'paid').catch(() => {});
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
        notify.customer(booking, 'refunded').catch(() => {});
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
