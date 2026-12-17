/**
 * Transactional email notifications via Resend (HoldMate green-themed HTML).
 * Every helper resolves safely so callers can fire-and-forget cleanly.
 */
const env = require('../config/env');
const { sendEmail } = require('./email.service');

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const when = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const trackUrl = () => `${env.PUBLIC_BASE_URL}/dashboard.html`;

const EVENTS = {
  confirmed: (b) => ({
    subject: `Booking ${b.bookingId} confirmed — HoldMate`,
    lines: [
      'Your HoldMate luggage booking is confirmed.',
      `Pickup: ${b.pickup && b.pickup.name} on ${when(b.pickupTime)}.`,
      `Drop-off: ${b.drop && b.drop.name} on ${when(b.dropTime || b.holdUntil || b.pickupTime)} (${b.dropWindow || '30min'} window).`,
      b.dropInstructions ? `Drop instructions: ${b.dropInstructions}` : '',
      `Total: ${inr(b.price && b.price.total)}.`,
      'Keep your 4-digit handover OTP private and share it only with your captain at final delivery.'
    ]
  }),
  rescheduled: (b) => ({
    subject: `Schedule updated for ${b.bookingId} — HoldMate`,
    lines: [
      `Your reservation ${b.bookingId} has an updated pickup/drop-off schedule.`,
      `Pickup: ${b.pickup && b.pickup.name} at ${when(b.pickupTime)}.`,
      `Drop-off: ${b.drop && b.drop.name} at ${when(b.dropTime || b.holdUntil || b.pickupTime)} (${b.dropWindow || '30min'} window).`,
      b.dropInstructions ? `Drop instructions: ${b.dropInstructions}` : ''
    ]
  }),
  paid: (b) => ({
    subject: `Payment verified for ${b.bookingId} — HoldMate`,
    lines: [
      `Payment of ${inr(b.price && b.price.total)} for booking ${b.bookingId} is verified.`,
      b.payment && b.payment.receiptNumber ? `Digital Receipt: ${b.payment.receiptNumber}` : '',
      'Thank you for travelling light with HoldMate!'
    ]
  }),
  picked_up: (b) => ({
    subject: `Luggage picked up & sealed (${b.bookingId})`,
    lines: [
      `Your HoldMate captain has picked up your bags for booking ${b.bookingId}.`,
      b.sealNumber ? `Tamper-Evident Seal: ${b.sealNumber}` : ''
    ]
  }),
  in_locker: (b) => ({
    subject: `Luggage secured in locker (${b.bookingId})`,
    lines: [
      `Your bags for booking ${b.bookingId} are locked inside our smart mobile unit.`,
      b.sealNumber ? `Seal Reference: ${b.sealNumber}` : ''
    ]
  }),
  on_the_way: (b) => ({
    subject: `Captain on the way (${b.bookingId})`,
    lines: [
      `Your luggage for ${b.bookingId} is now on the way to ${b.drop && b.drop.name}.`,
      'Open your HoldMate dashboard to follow live GPS tracking.'
    ]
  }),
  arrived: (b) => ({
    subject: `Captain arrived at drop-off (${b.bookingId})`,
    lines: [
      `Your captain has arrived at ${b.drop && b.drop.name}.`,
      'Inspect the tamper-evident seal and present your 4-digit handover OTP or QR pass.'
    ]
  }),
  delivered: (b) => ({
    subject: `Handover completed (${b.bookingId}) — HoldMate`,
    lines: [
      `Your bags for booking ${b.bookingId} have been safely handed over.`,
      'Thank you for choosing HoldMate — we would love your rating in the dashboard!'
    ]
  }),
  cancelled: (b) => ({
    subject: `Booking ${b.bookingId} cancelled`,
    lines: [
      `Your booking ${b.bookingId} has been cancelled.`,
      b.payment && ['refunded', 'refund_pending'].includes(b.payment.status)
        ? 'Your refund has been initiated to the original payment source.'
        : 'No payment capture remains on this booking.'
    ]
  }),
  refunded: (b) => ({
    subject: `Refund processed for ${b.bookingId}`,
    lines: [
      `Your refund of ${inr(b.price && b.price.total)} for booking ${b.bookingId} has been processed.`,
      'Standard bank/UPI settlement takes 2–5 business days.'
    ]
  })
};

function render(heading, lines, url) {
  const body = lines.filter(Boolean);
  const html = `<div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;max-width:540px;margin:auto;background:#060A10;color:#F8FAFC;border:1px solid #1E3A34;border-radius:14px;padding:24px;">
  <div style="font-size:13px;font-weight:700;letter-spacing:0.08em;color:#24D3B5;text-transform:uppercase;margin-bottom:6px;">HoldMate · Coimbatore</div>
  <h2 style="color:#10B981;margin:0 0 14px;">${esc(heading)}</h2>
  ${body.map((l) => `<p style="color:#CBD5E1;line-height:1.55;margin:8px 0;">${esc(l)}</p>`).join('\n  ')}
  ${url ? `<p style="margin-top:16px;"><a href="${esc(url)}" style="display:inline-block;padding:10px 18px;background:#10B981;color:#042F2E;font-weight:700;text-decoration:none;border-radius:8px;">Open HoldMate Portal</a></p>` : ''}
  <p style="color:#64748B;font-size:12px;margin-top:18px;border-top:1px solid #1E293B;padding-top:10px;">HoldMate Smart Mobile Cloakroom · Support: +91 93619 85853</p>
</div>`;
  return { html, text: [heading, '', ...body, ...(url ? ['', url] : [])].join('\n') };
}

async function customer(booking, event) {
  try {
    const tpl = EVENTS[event];
    if (!tpl) throw new Error(`unknown email event "${event}"`);
    const to = (booking && booking.contactEmail) || (booking && booking.user && booking.user.email);
    if (!to) return { sent: false, skipped: true };
    const { subject, lines } = tpl(booking);
    return await sendEmail({ to, subject, ...render(subject, lines, trackUrl()) });
  } catch (err) {
    console.error('[email] customer notification failed:', err.message);
    return { sent: false, error: err.message };
  }
}

async function adminNewBooking(booking, customerInfo = {}) {
  try {
    const lines = [
      `Booking ${booking.bookingId} (${booking.serviceType})`,
      `Customer: ${customerInfo.name || '-'} ${customerInfo.phone || ''}${booking.contactEmail ? ` <${booking.contactEmail}>` : ''}`,
      `Pickup: ${booking.pickup && booking.pickup.name} at ${when(booking.pickupTime)}`,
      `Drop-off: ${booking.drop && booking.drop.name}`,
      `Bags: ${booking.bags}, ${booking.weightKg} kg, hold ${booking.holdHours} h`,
      `Total: ${inr(booking.price && booking.price.total)}`
    ];
    const subject = `New booking ${booking.bookingId}`;
    return await sendEmail({ to: env.ADMIN_ALERT_EMAILS, subject, ...render(subject, lines, `${env.PUBLIC_BASE_URL}/admin.html`) });
  } catch (err) {
    console.error('[email] admin booking alert failed:', err.message);
    return { sent: false, error: err.message };
  }
}

async function adminPartnerEnquiry(enquiry) {
  try {
    const lines = [`Name: ${enquiry.name}`, `Organisation: ${enquiry.organisation}`, `Email: ${enquiry.email}`];
    const subject = `New partner enquiry from ${enquiry.organisation}`;
    return await sendEmail({ to: env.ADMIN_ALERT_EMAILS, subject, ...render(subject, lines, `${env.PUBLIC_BASE_URL}/admin.html`) });
  } catch (err) {
    console.error('[email] admin partner alert failed:', err.message);
    return { sent: false, error: err.message };
  }
}

module.exports = { customer, adminNewBooking, adminPartnerEnquiry, EVENTS, render };
