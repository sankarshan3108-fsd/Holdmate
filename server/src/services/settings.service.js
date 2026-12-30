/**
 * Business settings the admin can edit: pricing rates, the four weight ranges
 * (and which vehicle each gets), the service radius, hold-time limits and the
 * free-cancellation window.
 *
 * One document in MongoDB (key "global"); the current values from config/ are
 * the defaults. Everything that prices, zones or schedules a booking reads
 * get(), so a saved change applies to the homepage quote, the dashboard and the
 * server at once. Without a database the values live in memory.
 */
const mongoose = require('mongoose');
const { RATES, LIMITS, VEHICLE_TYPES, VEHICLE_NAMES } = require('../config/pricing');
const env = require('../config/env');

const isDb = () => mongoose.connection.readyState === 1;

const DISPLAY_NAMES = { bike: '2-wheeler', auto: 'Auto', van: 'Van', truck: 'Truck' };
const FITS = { bike: 'A backpack and a cabin bag', auto: 'A family trip, check-in suitcases', van: 'Group travel, a hostel room', truck: 'Wedding guests, a house move' };

function defaults() {
  return {
    rates: JSON.parse(JSON.stringify(RATES)),
    // maxKg / maxBags of null means "no upper limit" (the last range)
    weightRanges: [
      { id: 'r1', vehicle: 'bike', maxKg: 15, maxBags: 2 },
      { id: 'r2', vehicle: 'auto', maxKg: 80, maxBags: 8 },
      { id: 'r3', vehicle: 'van', maxKg: 250, maxBags: 20 },
      { id: 'r4', vehicle: 'truck', maxKg: null, maxBags: null }
    ],
    serviceRadiusKm: env.SERVICE_RADIUS_KM,
    limits: { minHours: LIMITS.minHours, maxHours: LIMITS.maxHours, cancelBeforeMinutes: LIMITS.cancelBeforeMinutes },
    updatedAt: null,
    updatedBy: null
  };
}

let current = defaults();

/* ---------- Mongo model (defined lazily so tests without a DB never touch it) ---------- */
let Model = null;
function model() {
  if (Model) return Model;
  Model = mongoose.models.Setting || mongoose.model('Setting', new mongoose.Schema({
    key: { type: String, unique: true, required: true },
    value: { type: mongoose.Schema.Types.Mixed, required: true }
  }, { timestamps: true, minimize: false }));
  return Model;
}

/** Merge stored values over the defaults so new keys always have a value. */
function merge(stored) {
  const d = defaults();
  if (!stored || typeof stored !== 'object') return d;
  return {
    rates: { ...d.rates, ...(stored.rates || {}), multipliers: { ...d.rates.multipliers, ...((stored.rates || {}).multipliers || {}) } },
    weightRanges: Array.isArray(stored.weightRanges) && stored.weightRanges.length === 4 ? stored.weightRanges : d.weightRanges,
    serviceRadiusKm: Number(stored.serviceRadiusKm) || d.serviceRadiusKm,
    limits: { ...d.limits, ...(stored.limits || {}) },
    updatedAt: stored.updatedAt || null,
    updatedBy: stored.updatedBy || null
  };
}

/** Read the saved settings from MongoDB (called once the DB connects). */
async function load() {
  if (!isDb()) return current;
  try {
    const doc = await model().findOne({ key: 'global' }).lean();
    if (doc) current = merge(doc.value);
  } catch (e) {
    console.warn('[settings] could not load, using defaults:', e.message);
  }
  return current;
}

function get() { return current; }

/* ---------- Validation ---------- */
class SettingsError extends Error {
  constructor(message, field) { super(message); this.field = field; }
}

function validate(s) {
  const r = s.rates;
  const num = (v, name, min, max) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new SettingsError(`${name} must be a number between ${min} and ${max}.`, name);
  };
  num(r.base, 'Base fare', 0, 5000);
  num(r.perKm, 'Price per km', 0, 500);
  num(r.perHour, 'Price per hour (first day)', 0, 500);
  num(r.perHourAfter24, 'Price per hour (after a day)', 0, 500);
  num(r.freeKg, 'Free weight', 0, 100);
  num(r.perKgOver, 'Price per extra kg', 0, 500);
  num(r.eventBase, 'Event base price', 0, 100000);
  num(r.eventPerBag, 'Event price per bag', 0, 5000);
  ['standard', 'scheduled', 'express', 'store', 'events'].forEach((k) => num(r.multipliers[k], `${k} multiplier`, 0.1, 5));

  const ranges = s.weightRanges;
  if (!Array.isArray(ranges) || ranges.length !== 4) throw new SettingsError('There must be exactly four weight ranges.', 'weightRanges');
  let prevKg = 0;
  let prevBags = 0;
  ranges.forEach((x, i) => {
    if (!VEHICLE_TYPES.includes(x.vehicle)) throw new SettingsError(`Range ${i + 1}: choose a vehicle (bike, auto, van or truck).`, 'weightRanges');
    const last = i === ranges.length - 1;
    if (last) {
      if (x.maxKg !== null || x.maxBags !== null) throw new SettingsError('The last range has no upper limit.', 'weightRanges');
      return;
    }
    if (!Number.isInteger(x.maxKg) || x.maxKg <= prevKg || x.maxKg > 999) throw new SettingsError(`Range ${i + 1}: the weight limit must be a whole number above ${prevKg} kg.`, 'weightRanges');
    if (!Number.isInteger(x.maxBags) || x.maxBags < Math.max(1, prevBags) || x.maxBags > 99) throw new SettingsError(`Range ${i + 1}: the bag limit must be a whole number of at least ${Math.max(1, prevBags)}.`, 'weightRanges');
    prevKg = x.maxKg;
    prevBags = x.maxBags;
  });

  num(s.serviceRadiusKm, 'Service radius', 1, 100);
  const l = s.limits;
  if (!Number.isInteger(l.minHours) || l.minHours < 1 || l.minHours > 24) throw new SettingsError('Shortest hold must be 1 to 24 hours.', 'limits');
  if (!Number.isInteger(l.maxHours) || l.maxHours < l.minHours || l.maxHours > 720) throw new SettingsError('Longest hold must be at least the shortest hold and at most 720 hours.', 'limits');
  if (!Number.isInteger(l.cancelBeforeMinutes) || l.cancelBeforeMinutes < 0 || l.cancelBeforeMinutes > 2880) throw new SettingsError('Cancellation window must be 0 to 2880 minutes.', 'limits');
}

/** Apply a partial update, validate the result, save it and return it. */
async function update(patch, actor) {
  const next = merge({ ...current, ...patch, rates: { ...current.rates, ...(patch.rates || {}), multipliers: { ...current.rates.multipliers, ...((patch.rates || {}).multipliers || {}) } }, limits: { ...current.limits, ...(patch.limits || {}) } });
  if (patch.weightRanges) {
    next.weightRanges = patch.weightRanges.map((x, i) => ({
      id: `r${i + 1}`,
      vehicle: x.vehicle,
      maxKg: x.maxKg === null || x.maxKg === '' || x.maxKg === undefined ? null : Number(x.maxKg),
      maxBags: x.maxBags === null || x.maxBags === '' || x.maxBags === undefined ? null : Number(x.maxBags)
    }));
  }
  validate(next);
  next.updatedAt = new Date().toISOString();
  next.updatedBy = actor ? { id: String(actor._id), name: actor.name || null } : null;
  if (isDb()) {
    await model().findOneAndUpdate({ key: 'global' }, { $set: { value: next } }, { upsert: true, returnDocument: 'after' });
  }
  const before = current;
  current = next;
  return { before, after: next };
}

async function reset(actor) {
  const d = defaults();
  return update({ rates: d.rates, weightRanges: d.weightRanges, serviceRadiusKm: d.serviceRadiusKm, limits: d.limits }, actor);
}

/* ---------- Derived values ---------- */
function rangeLabel(r, prev) {
  if (r.maxKg === null) return `Over ${prev ? prev.maxKg : 0} kg`;
  if (!prev) return `Up to ${r.maxKg} kg`;
  return `${prev.maxKg} to ${r.maxKg} kg`;
}
function bagsNote(r, prev) {
  if (r.maxBags === null) return r.vehicle === 'truck' ? 'Events and moves' : 'Any number of bags';
  if (!prev) return r.maxBags === 1 ? '1 bag' : r.maxBags === 2 ? '1 or 2 bags' : `Up to ${r.maxBags} bags`;
  return `Up to ${r.maxBags} bags`;
}

/**
 * The ranges as the website shows them. Each range sends the smallest weight
 * and bag count that lands in it, so "from ₹X" is the true starting price.
 */
function publicRanges() {
  const ranges = current.weightRanges;
  return ranges.map((r, i) => {
    const prev = i > 0 ? ranges[i - 1] : null;
    return {
      // The vehicle name is the id (bike, auto...) unless two ranges share a vehicle
      id: ranges.filter((x) => x.vehicle === r.vehicle).length === 1 ? r.vehicle : r.id,
      vehicle: r.vehicle,
      name: DISPLAY_NAMES[r.vehicle],
      label: rangeLabel(r, prev),
      bagsNote: bagsNote(r, prev),
      fits: FITS[r.vehicle],
      maxKg: r.maxKg,
      maxBags: r.maxBags,
      scaleTo: r.maxKg,
      weightKg: prev ? prev.maxKg + 1 : 5,
      bags: prev ? prev.maxBags + 1 : 1
    };
  });
}

/** Which vehicle a booking needs (the first range it fits in). */
function vehicleFor({ serviceType, bags, weightKg }) {
  const ranges = current.weightRanges;
  if (serviceType === 'events') return ranges[ranges.length - 1].vehicle;
  for (const r of ranges) {
    if ((r.maxKg === null || weightKg <= r.maxKg) && (r.maxBags === null || bags <= r.maxBags)) return r.vehicle;
  }
  return ranges[ranges.length - 1].vehicle;
}

function publicView() {
  return {
    weightRanges: publicRanges(),
    serviceRadiusKm: current.serviceRadiusKm,
    limits: current.limits,
    rates: current.rates,
    vehicleNames: VEHICLE_NAMES,
    updatedAt: current.updatedAt
  };
}

module.exports = { get, load, update, reset, validate, defaults, publicView, publicRanges, vehicleFor, SettingsError, _setForTests: (s) => { current = merge(s); } };
