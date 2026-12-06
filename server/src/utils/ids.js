const crypto = require('crypto');

const ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const BOOKING_ID_RE = /^HM-[A-Z0-9]{4,8}$/;
const TRACK_REF_RE = /^#?HM-(?:SEAL-)?[A-Z0-9]{3,10}$/;

/** n random digits (cryptographically secure), may start with any digit except when noLeadingZero. */
function randomDigits(n, noLeadingZero = true) {
  let s = '';
  for (let i = 0; i < n; i++) s += crypto.randomInt(0, 10);
  if (noLeadingZero && s[0] === '0') s = String(crypto.randomInt(1, 10)) + s.slice(1);
  return s;
}

function randomCode(n = 6) {
  let s = '';
  for (let i = 0; i < n; i++) s += ID_ALPHABET[crypto.randomInt(0, ID_ALPHABET.length)];
  return s;
}

const newBookingId = () => `HM-${randomCode(6)}`;
const newSealNumber = () => `#HM-${randomDigits(5)}`;

/** Locker labels: rows A, B, C… with 2/4/5/8 columns depending on size (A1–D5 for 20). */
function lockerLabels(count) {
  const cols = count <= 2 ? count : count <= 8 ? 4 : count <= 20 ? 5 : 8;
  const labels = [];
  for (let i = 0; i < count; i++) labels.push(String.fromCharCode(65 + Math.floor(i / cols)) + ((i % cols) + 1));
  return labels;
}
/** Sort A1, A2 … B1 naturally. */
const byLabel = (a, b) => (a.label[0] === b.label[0] ? parseInt(a.label.slice(1), 10) - parseInt(b.label.slice(1), 10) : a.label.localeCompare(b.label));

module.exports = { BOOKING_ID_RE, TRACK_REF_RE, randomDigits, randomCode, newBookingId, newSealNumber, lockerLabels, byLabel };
