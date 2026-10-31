/**
 * Transactional notifications for booking lifecycle events:
 * - Confirmed
 * - Captain Arriving (On the way)
 * - Arrived
 * - Delivered
 */
const env = require('../config/env');

async function sendNotification(phone, message) {
  const timestamp = new Date().toLocaleTimeString('en-IN', { hour12: false });
  console.log(`\n[notification ${timestamp}] To +91 ${phone}:`);
  console.log(`  "${message}"\n`);
  // If Message Central or another provider has an outbound SMS endpoint, it can be called here.
  // In dev / console mode, printing to the terminal provides immediate real-time feedback.
}

async function notifyBookingConfirmed(booking, rawOtp) {
  if (!booking || !booking.user) return;
  const phone = booking.user.phone || '';
  const msg = `HoldMate: Booking ${booking.bookingId} confirmed! Pickup: ${booking.pickup.name}. Handover OTP: ${rawOtp}. Total: Rs ${booking.price.total}. Track live at http://localhost:${env.PORT}/#gps`;
  await sendNotification(phone, msg);
}

async function notifyStatusUpdate(booking, status) {
  if (!booking || !booking.user) return;
  const phone = booking.user.phone || '';
  let msg = '';
  switch (status) {
    case 'picked_up':
      msg = `HoldMate: Bags picked up for booking ${booking.bookingId} and locked into vehicle. Seal #${booking.sealNumber || 'HM-SEAL'}.`;
      break;
    case 'in_locker':
      msg = `HoldMate: Bags safely secured in locker for booking ${booking.bookingId}. Moving to destination.`;
      break;
    case 'on_the_way':
      msg = `HoldMate: Captain is on the way to your drop-off location (${booking.drop.name}) for booking ${booking.bookingId}.`;
      break;
    case 'arrived':
      msg = `HoldMate: Captain has arrived at ${booking.drop.name} for booking ${booking.bookingId}! Have your 4-digit handover OTP ready.`;
      break;
    case 'delivered':
      msg = `HoldMate: Bags delivered safely for booking ${booking.bookingId}. Handover verified. Thank you for using HoldMate!`;
      break;
  }
  if (msg) {
    await sendNotification(phone, msg);
  }
}

module.exports = {
  notifyBookingConfirmed,
  notifyStatusUpdate
};

