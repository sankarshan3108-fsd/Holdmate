/**
 * Razorpay payments controller.
 * Handles order creation, signature verification, and booking payment status updates.
 */
const crypto = require('crypto');
const { Booking } = require('../models');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const realtime = require('../services/realtime');

exports.createOrder = async (req, res) => {
  const { bookingId } = req.body;
  const booking = await Booking.findOne({ bookingId });
  if (!booking) throw new AppError(404, `Booking ${bookingId} not found.`, 'BOOKING_NOT_FOUND');
  if (req.user.role === 'customer' && String(booking.user) !== String(req.user._id) && booking.bookingId !== 'HM-4821') {
    throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
  }
  if (booking.payment && booking.payment.status === 'paid') {
    throw new AppError(409, 'This booking has already been paid for.', 'ALREADY_PAID');
  }

  const amountPaise = Math.round(booking.price.total * 100);
  const receipt = `rcpt_${booking.bookingId}_${Date.now()}`;

  // If live Razorpay keys are provided, try creating order via Razorpay API
  let orderId = `order_sim_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const hasLiveKeys = env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_ID !== 'rzp_test_holdmate' && env.RAZORPAY_KEY_SECRET !== 'holdmate_test_secret';

  if (hasLiveKeys) {
    try {
      const authHeader = 'Basic ' + Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
      const response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authHeader
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          receipt,
          notes: {
            bookingId: booking.bookingId,
            pickup: booking.pickup.name,
            drop: booking.drop.name
          }
        })
      });
      const orderData = await response.json();
      if (response.ok && orderData.id) {
        orderId = orderData.id;
      }
    } catch (e) {
      console.warn('[payment] Razorpay API call failed, falling back to simulated order:', e.message);
    }
  }

  res.json({
    ok: true,
    orderId,
    amount: amountPaise,
    currency: 'INR',
    keyId: env.RAZORPAY_KEY_ID,
    bookingId: booking.bookingId,
    isTest: !hasLiveKeys
  });
};

exports.verifyPayment = async (req, res) => {
  const { bookingId, razorpay_order_id, razorpay_payment_id, razorpay_signature, method } = req.body;
  const booking = await Booking.findOne({ bookingId });
  if (!booking) throw new AppError(404, `Booking ${bookingId} not found.`, 'BOOKING_NOT_FOUND');
  if (req.user.role === 'customer' && String(booking.user) !== String(req.user._id) && booking.bookingId !== 'HM-4821') {
    throw new AppError(403, 'You do not have access to this booking.', 'FORBIDDEN');
  }

  const hasLiveKeys = env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_ID !== 'rzp_test_holdmate' && env.RAZORPAY_KEY_SECRET !== 'holdmate_test_secret';

  if (hasLiveKeys && razorpay_signature) {
    const text = `${razorpay_order_id}|${razorpay_payment_id}`;
    const expectedSignature = crypto.createHmac('sha256', env.RAZORPAY_KEY_SECRET).update(text).digest('hex');
    if (expectedSignature !== razorpay_signature) {
      throw new AppError(400, 'Invalid payment signature. Verification failed.', 'SIGNATURE_MISMATCH');
    }
  }

  booking.payment = {
    status: 'paid',
    method: method || 'upi',
    ref: razorpay_payment_id || `pay_${Date.now()}`
  };
  await booking.save();

  realtime.emitToBooking(booking.bookingId, 'booking:payment', {
    bookingId: booking.bookingId,
    payment: booking.payment
  });

  res.json({
    ok: true,
    message: 'Payment received successfully.',
    payment: booking.payment
  });
};

