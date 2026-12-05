/**
 * Transactional email via the Resend API (https://resend.com/docs/api-reference/emails/send-email).
 * - RESEND_API_KEY empty  -> nothing is sent, the email is only logged.
 * - sendEmail() NEVER throws or rejects: an email problem must not block a booking or payment.
 */
const env = require('../config/env');

const RESEND_URL = 'https://api.resend.com/emails';

const toList = (to) => (Array.isArray(to) ? to : [to]).map((s) => String(s || '').trim()).filter(Boolean);

/** @returns {Promise<{sent:boolean, skipped?:boolean, error?:string, id?:string}>} */
async function sendEmail({ to, subject, html, text }) {
  const recipients = toList(to);
  if (!recipients.length) return { sent: false, skipped: true };
  if (!env.RESEND_API_KEY) {
    console.log(`[email] RESEND_API_KEY not set, not sending "${subject}" to ${recipients.join(', ')}`);
    return { sent: false, skipped: true };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: recipients, subject, html, text }),
      signal: ctrl.signal
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* non-JSON body */ }
    if (!res.ok) {
      const msg = `http=${res.status}${data && data.message ? ` message="${String(data.message).slice(0, 200)}"` : ''}`;
      console.error(`[email] Resend rejected "${subject}": ${msg}`);
      return { sent: false, error: msg };
    }
    return { sent: true, id: data && data.id };
  } catch (err) {
    const msg = err && err.name === 'AbortError' ? 'timed out' : (err && err.message) || 'unknown error';
    console.error(`[email] could not send "${subject}": ${msg}`);
    return { sent: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { sendEmail };
