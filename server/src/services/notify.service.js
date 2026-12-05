/**
 * Customer + admin email notifications. Every function returns a promise that always resolves,
 * so callers can fire-and-forget (`notify.customer(booking, 'delivered')`) without risking a failed request.
 */
const env = require('../config/env');
const { sendEmail } = require('./email.service');

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const when = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const trackUrl = () => `${env.PUBLIC_BASE_URL}/#gps`;

const EVENTS = {
  confirmed: (b) => ({
    subject: `Booking ${b.bookingId} confirmed`,
    lines: ['Your HoldMate booking is confirmed.', `Pickup: ${b.pickup.name} on ${when(b.pickupTime)}.`, `Drop-off: ${b.drop.name}.`, `Total: ${inr(b.price && b.price.total)}.`, 'Your 4-digit handover OTP was shown when you booked. Share it only with your captain at delivery.']
  }),
  paid: (b) => ({
    subject: `Payment received for ${b.bookingId}`,
    lines: [`We received your payment of ${inr(b.price && b.price.total)} for booking ${b.bookingId}.`, 'Thank you!']
  }),
  picked_up: (b) => ({
    subject: `Your bags were picked up (${b.bookingId})`,
    lines: [`Your captain has picked up your bags for booking ${b.bookingId}.`, b.sealNumber ? `Seal number: ${b.sealNumber}.` : '']
  }),
  on_the_way: (b) => ({
    subject: `Your bags are on the way (${b.bookingId})`,
    lines: [`Your bags are on the way to ${b.drop.name}.`, 'Track them live using your booking ID.']
  }),
  arrived: (b) => ({
    subject: `Your captain has arrived (${b.bookingId})`,
    lines: [`Your captain has arrived at ${b.drop.name}.`, 'Have your 4-digit handover OTP ready.']
  }),
  delivered: (b) => ({
    subject: `Your bags were delivered (${b.bookingId})`,
    lines: [`Your bags for booking ${b.bookingId} have been handed over. Thanks for using HoldMate!`]
  }),
  cancelled: (b) => ({
    subject: `Booking ${b.bookingId} cancelled`,
    lines: [`Your booking ${b.bookingId} has been cancelled.`, b.payment && ['refunded', 'refund_pending'].includes(b.payment.status) ? 'A full refund has been initiated.' : 'No charge applies.']
  }),
  refunded: (b) => ({
    subject: `Refund processed for ${b.bookingId}`,
    lines: [`Your refund of ${inr(b.price && b.price.total)} for booking ${b.bookingId} has been processed.`, 'It can take 5-7 working days to show up with your bank, card or UPI app.']
  })
};

function render(heading, lines, url) {
  const body = lines.filter(Boolean);
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#0b1b3f">
<h2 style="color:#0B49C6">${esc(heading)}</h2>
${body.map((l) => `<p>${esc(l)}</p>`).join('\n')}
${url ? `<p><a href="${esc(url)}">${esc(url)}</a></p>` : ''}
<p style="color:#667;font-size:12px">HoldMate · Lock Smart, Travel Light.</p></div>`;
  return { html, text: [heading, '', ...body, ...(url ? ['', url] : [])].join('\n') };
}

/** Email the customer about a booking event (confirmed, paid, picked_up, on_the_way, arrived, delivered, cancelled, refunded). */
async function customer(booking, event) {
  try {
    const tpl = EVENTS[event];
    if (!tpl) throw new Error(`unknown email event "${event}"`);
    const to = booking && booking.contactEmail;
    if (!to) return { sent: false, skipped: true };
    const { subject, lines } = tpl(booking);
    return await sendEmail({ to, subject, ...render(subject, lines, trackUrl()) });
  } catch (err) {
    console.error('[email] customer notification failed:', err.message);
    return { sent: false, error: err.message };
  }
}

/** Alert the admin address(es) about a new booking. */
async function adminNewBooking(booking, customerInfo = {}) {
  try {
    const lines = [
      `Booking ${booking.bookingId} (${booking.serviceType})`,
      `Customer: ${customerInfo.name || '-'} ${customerInfo.phone || ''}${booking.contactEmail ? ` <${booking.contactEmail}>` : ''}`,
      `Pickup: ${booking.pickup.name} at ${when(booking.pickupTime)}`,
      `Drop-off: ${booking.drop.name}`,
      `Bags: ${booking.bags}, ${booking.weightKg} kg, hold ${booking.holdHours} h`,
      `Total: ${inr(booking.price && booking.price.total)}`
    ];
    const subject = `New booking ${booking.bookingId}`;
    return await sendEmail({ to: env.ADMIN_ALERT_EMAILS, subject, ...render(subject, lines, `${env.PUBLIC_BASE_URL}/admin`) });
  } catch (err) {
    console.error('[email] admin booking alert failed:', err.message);
    return { sent: false, error: err.message };
  }
}

/** Alert the admin address(es) about a new partner enquiry. */
async function adminPartnerEnquiry(enquiry) {
  try {
    const lines = [`Name: ${enquiry.name}`, `Organisation: ${enquiry.organisation}`, `Email: ${enquiry.email}`];
    const subject = `New partner enquiry from ${enquiry.organisation}`;
    return await sendEmail({ to: env.ADMIN_ALERT_EMAILS, subject, ...render(subject, lines, `${env.PUBLIC_BASE_URL}/admin`) });
  } catch (err) {
    console.error('[email] admin partner alert failed:', err.message);
    return { sent: false, error: err.message };
  }
}

module.exports = { customer, adminNewBooking, adminPartnerEnquiry, EVENTS };
