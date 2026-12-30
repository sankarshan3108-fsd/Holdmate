/**
 * Reusable zod schemas.
 */
const { z } = require('zod');
const { LIMITS } = require('../config/pricing');

/** Indian mobile: accepts "98765 43210", "+91 9876543210", "09876543210"; normalises to 10 digits. */
const phone = z
  .string({ error: (issue) => (issue.input === undefined ? 'Phone number is required' : 'Enter a valid 10-digit Indian mobile number') })
  .transform((v) => v.replace(/[\s\-()]/g, ''))
  .transform((v) => v.replace(/^(\+91|91|0)(?=\d{10}$)/, ''))
  .refine((v) => /^[6-9]\d{9}$/.test(v), { message: 'Enter a valid 10-digit Indian mobile number' });

const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);

const point = z.object({ lat, lng, name: z.string().trim().max(160).optional() }).strict();
const place = z.object({ name: z.string().trim().min(1, 'Place name is required').max(160), lat, lng }).strict();

const serviceType = z.enum(['standard', 'scheduled', 'express', 'store', 'events']);
// Hold limits are admin settings, checked when the schedule is resolved; this is only a sanity bound
const hours = z.coerce.number().int().min(1).max(720);
const bags = z.coerce.number().int().min(1).max(LIMITS.maxBags);
const weightKg = z.coerce.number().min(1).max(LIMITS.maxWeightKg);

const { BOOKING_ID_RE, TRACK_REF_RE } = require('./ids');

const bookingIdParam = z.object({
  id: z.string().trim().toUpperCase().regex(BOOKING_ID_RE, 'Booking IDs look like HM-4821 or HM-9K4P2X')
});
const bookingIdParamAlt = z.object({
  bookingId: z.string().trim().toUpperCase().regex(BOOKING_ID_RE, 'Booking IDs look like HM-4821 or HM-9K4P2X')
});
const trackRefParam = z.object({
  id: z.string().trim().toUpperCase().regex(TRACK_REF_RE, 'Enter a Booking ID (HM-4821) or E-Tag (#HM-20417)')
});
const trackRefParamAlt = z.object({
  bookingId: z.string().trim().toUpperCase().regex(TRACK_REF_RE, 'Enter a Booking ID (HM-4821) or E-Tag (#HM-20417)')
});
/** A vehicle can be referenced by its Mongo id or its code (e.g. HM-01). */
const vehicleRef = z.string().trim().min(1).max(40);
const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const dropWindow = z.enum(['exact', '30min', '1hr']);
const dropContact = z.object({
  name: z.string().trim().min(1, 'Recipient name is required').max(80),
  phone
}).strict();

module.exports = { z, phone, lat, lng, point, place, serviceType, hours, bags, weightKg, dropWindow, dropContact, bookingIdParam, bookingIdParamAlt, trackRefParam, trackRefParamAlt, vehicleRef, objectId };
