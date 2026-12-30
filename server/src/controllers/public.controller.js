/**
 * Public endpoints: places, quotes and booking tracking.
 */
const mongoose = require('mongoose');
const env = require('../config/env');
const PLACES = require('../config/places');
const { Booking } = require('../models');
const { memBookings } = require('../models/memStore');
const AppError = require('../utils/AppError');
const { calculateQuote } = require('../services/pricing.service');
const { publicView, resolveSchedule } = require('../services/booking.service');
const settings = require('../services/settings.service');
const audit = require('../services/audit.service');

// GET /api/places
exports.places = (req, res) => {
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({ hub: env.HUB, radiusKm: settings.get().serviceRadiusKm, places: PLACES });
};

// POST /api/quote
exports.quote = (req, res) => {
  const input = { ...req.body };
  if (input.pickupTime && input.dropTime) {
    const sched = resolveSchedule({ pickupTime: input.pickupTime, dropTime: input.dropTime, holdHours: input.hours });
    input.hours = sched.holdHours;
  }
  const { minHours, maxHours } = settings.get().limits;
  if (input.hours < minHours || input.hours > maxHours) throw new AppError(422, `Hold time must be between ${minHours} and ${maxHours} hours.`, 'BAD_TIME');
  const quote = calculateQuote(input);
  audit.recordFromReq(req, {
    category: 'quote',
    action: 'quote.calculated',
    target: { type: 'quote', label: `${input.serviceType || 'standard'} (${quote.distanceKm} km)` },
    message: `Quote ₹${quote.price.total} (${input.serviceType || 'standard'}, ${quote.distanceKm} km, ${input.bags || 1} bags, ${input.hours || 4}h)`,
    metadata: { input: req.body, price: quote.price, distanceKm: quote.distanceKm, vehicle: quote.vehicle && quote.vehicle.type }
  });
  res.json({ quote });
};

// GET /api/track/:bookingId  (supports both Booking ID e.g. HM-4821 and E-Tag / Seal e.g. #HM-99999)
exports.track = async (req, res) => {
  const raw = String(req.params.bookingId || '').trim().toUpperCase();
  const clean = raw.replace(/^#/, '');
  const withHash = '#' + clean;

  if (mongoose.connection.readyState !== 1) {
    let b = memBookings.get(clean) || Array.from(memBookings.values()).find(
      (x) => String(x.sealNumber || '').trim().toUpperCase().replace(/^#/, '') === clean
    );
    if (!b && (clean === 'HM-4821' || clean === 'HM-99999')) {
      b = {
        bookingId: 'HM-4821',
        sealNumber: 'HM-99999',
        status: 'in_locker',
        serviceType: 'standard',
        pickup: { name: 'Coimbatore Junction', lat: 10.9994, lng: 76.9661 },
        drop: { name: 'RS Puram', lat: 11.0089, lng: 76.9500 },
        pickupTime: new Date(Date.now() - 3600000),
        statusHistory: [
          { status: 'booked', at: new Date(Date.now() - 5400000), note: 'Booking created' },
          { status: 'picked_up', at: new Date(Date.now() - 3600000), note: 'Picked up at Junction' },
          { status: 'in_locker', at: new Date(Date.now() - 2700000), note: 'Sealed in Locker B3' }
        ],
        vehicle: { _id: 'veh_01', code: 'HM-01', type: 'van', currentLocation: { coordinates: [76.958, 11.004] }, speed: 22, heading: 305, lastSeenAt: new Date() },
        locker: { label: 'B3' }
      };
    }
    if (!b) throw new AppError(404, `No booking or E-Tag found matching ${raw}.`, 'BOOKING_NOT_FOUND');
    return res.json({ tracking: publicView(b) });
  }
  const booking = await Booking.findOne({
    $or: [{ bookingId: clean }, { sealNumber: { $in: [clean, withHash] } }]
  })
    .populate('vehicle', 'code type currentLocation speed heading lastSeenAt')
    .populate('locker', 'label');
  if (!booking) throw new AppError(404, `No booking or E-Tag found matching ${raw}.`, 'BOOKING_NOT_FOUND');
  audit.recordFromReq(req, {
    category: 'gps',
    action: 'tracking.lookup',
    bookingId: booking.bookingId,
    target: { type: 'booking', id: booking.bookingId },
    message: `Live tracking checked for ${booking.bookingId} via "${raw}" (${booking.status})`
  });
  res.json({ tracking: publicView(booking) });
};
