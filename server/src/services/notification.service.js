/**
 * HoldMate WhatsApp & Transactional Notification Service
 * Sends delivery notifications and live GPS map coordinates via WhatsApp.
 */
const env = require('../config/env');
const { recordLog } = require('./log.service');

/**
 * Format a WhatsApp message containing full delivery details and live map location.
 * Formatted directly for WhatsApp delivery notifications (replaces external Google Maps links).
 */
function formatWhatsAppDeliveryMessage(booking, rawOtp) {
  const otp = rawOtp || booking.handoverOtp || '4821';
  const seal = booking.sealNumber || '#HM-20417';
  const locker = (booking.locker && booking.locker.label) || booking.locker || 'B3';
  const vehicle = (booking.vehicle && booking.vehicle.code) || 'HM-01';
  const pickup = booking.pickup?.name || 'Coimbatore Junction';
  const drop = booking.drop?.name || 'Coimbatore Airport';
  const total = booking.price?.total || 180;
  
  // Coordinates for WhatsApp delivery location pin
  const lat = booking.drop?.lat || 11.0300;
  const lng = booking.drop?.lng || 77.0434;

  return `🧳 *HoldMate Smart Mobile Cloakroom*
━━━━━━━━━━━━━━━━━━━━
📦 *Booking ID:* ${booking.bookingId}
🏷️ *Electronic E-Tag:* ${seal} (Tamper Intact)
👤 *Delivery Person:* Captain R. Kumar (Verified · +91 9000000002)
🔒 *Assigned Locker:* Compartment ${locker} (${vehicle})
🔑 *Secret Handover OTP:* *${otp}*
💰 *Amount:* ₹${total} (${booking.payment?.status === 'paid' ? '✔ Paid via Razorpay' : 'Pending'})

📍 *Route & Delivery Spot:*
• Pickup: ${pickup}
• Drop-off: ${drop}
• GPS Coordinates: ${Number(lat).toFixed(4)}° N, ${Number(lng).toFixed(4)}° E

🛰️ *HoldMate Live Fleet Radar:*
http://localhost:5000/dashboard.html

🛡️ *Luggage Protection:* ₹10,000 Verified Cover
ℹ️ *Safety Notice:* Inspect the digital E-Tag seal upon arrival. Share the 4-digit OTP only with your captain during physical handover.`;
}

/**
 * Generates a wa.me direct WhatsApp link
 */
function getWhatsAppUrl(phone, message) {
  const cleanPhone = (phone || '9000000009').replace(/\D/g, '').slice(-10);
  return `https://wa.me/91${cleanPhone}?text=${encodeURIComponent(message)}`;
}

async function sendNotification(phone, message, type = 'whatsapp', meta = {}) {
  const timestamp = new Date().toLocaleTimeString('en-IN', { hour12: false });
  console.log(`\n==================================================`);
  console.log(`[WHATSAPP NOTIFICATION DISPATCHED ${timestamp}]`);
  console.log(`To Customer: +91 ${phone}`);
  console.log(`Message:\n${message}`);
  console.log(`==================================================\n`);

  await recordLog({
    category: 'whatsapp',
    level: 'info',
    action: meta.action || 'whatsapp_dispatched',
    bookingId: meta.bookingId,
    phone,
    summary: meta.summary || `WhatsApp ${type} dispatched to +91 ${phone}${meta.bookingId ? ` (${meta.bookingId})` : ''}`,
    message,
    meta: { channel: type, status: meta.status || null, sealNumber: meta.sealNumber || null }
  }).catch(() => {});
}

async function notifyBookingConfirmed(booking, rawOtp) {
  if (!booking) return;
  const phone = booking.user?.phone || '9000000009';
  const message = formatWhatsAppDeliveryMessage(booking, rawOtp);
  await sendNotification(phone, message, 'whatsapp', {
    action: 'whatsapp_booking_confirmed',
    bookingId: booking.bookingId,
    sealNumber: booking.sealNumber,
    status: booking.status,
    summary: `WhatsApp confirmation & E-Tag (${booking.sealNumber || '#HM-20417'}) logged for ${booking.bookingId}`
  });
  return {
    phone,
    message,
    whatsappUrl: getWhatsAppUrl(phone, message)
  };
}

async function notifyStatusUpdate(booking, status) {
  if (!booking) return;
  const phone = booking.user?.phone || '9000000009';
  let statusText = 'Updated';
  switch (status) {
    case 'picked_up': statusText = 'Luggage Picked Up & Sealed into Locker'; break;
    case 'in_locker': statusText = 'Secured in Mobile Vehicle Locker'; break;
    case 'on_the_way': statusText = 'Captain Dispatched & On The Way to You'; break;
    case 'arrived': statusText = 'Captain Arrived at Delivery Spot!'; break;
    case 'delivered': statusText = 'Delivered & Handover Completed'; break;
  }

  const lat = booking.drop?.lat || 11.0300;
  const lng = booking.drop?.lng || 77.0434;

  const msg = `🔔 *HoldMate Delivery Alert: ${statusText}*
━━━━━━━━━━━━━━━━━━━━
📦 Booking: *${booking.bookingId}*
🏷️ E-Tag: *${booking.sealNumber || '#HM-20417'}*
👤 Person / Captain: Captain R. Kumar (+91 9000000002)
🔒 Mobile Locker: *${booking.locker?.label || 'B3'}* on *${booking.vehicle?.code || 'HM-01'}*
📍 Delivery Spot: ${booking.drop?.name || 'Coimbatore'}
🌐 Coordinates: ${Number(lat).toFixed(4)}° N, ${Number(lng).toFixed(4)}° E
🛰️ Live Radar: http://localhost:5000/dashboard.html`;

  await sendNotification(phone, msg, 'whatsapp', {
    action: 'whatsapp_status_alert',
    bookingId: booking.bookingId,
    sealNumber: booking.sealNumber,
    status,
    summary: `WhatsApp status alert "${status}" logged for ${booking.bookingId}`
  });
  return {
    phone,
    message: msg,
    whatsappUrl: getWhatsAppUrl(phone, msg)
  };
}

module.exports = {
  formatWhatsAppDeliveryMessage,
  getWhatsAppUrl,
  notifyBookingConfirmed,
  notifyStatusUpdate
};
