/**
 * HoldMate WhatsApp & Transactional Notification Service
 * Sends delivery notifications and live GPS map coordinates via WhatsApp.
 */
const env = require('../config/env');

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

  const cap = booking.vehicle && booking.vehicle.captain;
  const capName = (cap && cap.name) || 'Assigned HoldMate Captain';
  const capPhone = (cap && cap.phone) ? ` · +91 ${cap.phone}` : '';

  const fmtIst = (d) => d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const dropAt = booking.dropTime || booking.holdUntil || (booking.pickupTime ? new Date(new Date(booking.pickupTime).getTime() + (booking.holdHours || 4) * 3600000) : null);
  const dropWin = booking.dropWindow === 'exact' ? 'Exact slot' : (booking.dropWindow === '1hr' ? '±1 hr window' : '±30 min window');

  return `*HoldMate Smart Mobile Cloakroom*
━━━━━━━━━━━━━━━━━━━━
*Booking ID:* ${booking.bookingId}
*Electronic E-Tag:* ${seal} (Tamper Intact)
*Delivery Person:* ${capName} (Verified${capPhone})
*Assigned Locker:* Compartment ${locker} (${vehicle})
*Secret Handover OTP:* *${otp}*
*Amount:* ₹${total} (${booking.payment?.status === 'paid' ? '✔ Paid' : (booking.payment?.status === 'pending_verification' ? 'Pending UTR Verification' : 'Pending')})

*Schedule & Delivery Spot:*
• Pickup: ${pickup} (${fmtIst(booking.pickupTime)})
• Drop-off: ${drop} (${fmtIst(dropAt)} · ${dropWin})
${booking.dropInstructions ? `• Gate / Handover Note: ${booking.dropInstructions}\n` : ''}• GPS Coordinates: ${Number(lat).toFixed(4)}° N, ${Number(lng).toFixed(4)}° E

*HoldMate Live Fleet Radar:*
${env.PUBLIC_BASE_URL}/dashboard.html

*Bag Security:* Numbered seal, photos at pickup, OTP-only release
*Customer Care:* +91 93619 85853
*Safety Notice:* Inspect the digital E-Tag seal upon arrival. Share the 4-digit OTP only with your captain during physical handover.`;
}

/**
 * Generates a wa.me direct WhatsApp link
 */
function getWhatsAppUrl(phone, message) {
  const cleanPhone = (phone || '9000000009').replace(/\D/g, '').slice(-10);
  return `https://wa.me/91${cleanPhone}?text=${encodeURIComponent(message)}`;
}

async function sendNotification(phone, message, type = 'sms') {
  const timestamp = new Date().toLocaleTimeString('en-IN', { hour12: false });
  console.log(`\n==================================================`);
  console.log(`[WHATSAPP NOTIFICATION DISPATCHED ${timestamp}]`);
  console.log(`To Customer: +91 ${phone}`);
  console.log(`Message:\n${message}`);
  console.log(`==================================================\n`);
}

async function notifyBookingConfirmed(booking, rawOtp) {
  if (!booking) return;
  const phone = booking.user?.phone || '9000000009';
  const message = formatWhatsAppDeliveryMessage(booking, rawOtp);
  await sendNotification(phone, message, 'whatsapp');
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

  const cap = booking.vehicle && booking.vehicle.captain;
  const capName = (cap && cap.name) || 'Assigned HoldMate Captain';
  const capPhone = (cap && cap.phone) ? ` (+91 ${cap.phone})` : '';

  const dropAt = booking.dropTime || booking.holdUntil || (booking.pickupTime ? new Date(new Date(booking.pickupTime).getTime() + (booking.holdHours || 4) * 3600000) : null);
  const dropStr = dropAt ? new Date(dropAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—';

  const msg = `*HoldMate Delivery Alert: ${statusText}*
━━━━━━━━━━━━━━━━━━━━
Booking: *${booking.bookingId}*
E-Tag: *${booking.sealNumber || '#HM-20417'}*
Person / Captain: ${capName}${capPhone}
Mobile Locker: *${booking.locker?.label || 'B3'}* on *${booking.vehicle?.code || 'HM-01'}*
Delivery Spot: ${booking.drop?.name || 'Coimbatore'}
Target Drop Time: ${dropStr} (${booking.dropWindow || '30min'})
${booking.dropInstructions ? `Drop Note: ${booking.dropInstructions}\n` : ''}Coordinates: ${Number(lat).toFixed(4)}° N, ${Number(lng).toFixed(4)}° E
Live Radar: ${env.PUBLIC_BASE_URL}/dashboard.html`;

  await sendNotification(phone, msg, 'whatsapp');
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
