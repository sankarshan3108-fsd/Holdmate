/**
 * In-memory fleet (vehicles and lockers) used when MongoDB is not connected:
 * local development without a database and the automated tests. Mirrors the
 * Vehicle and Locker models closely enough for assignment, captain jobs,
 * live location and the admin fleet screens to behave the same way.
 */
const { lockerLabels, byLabel } = require('../utils/ids');
const { VEHICLE_TYPES, DEFAULT_LOCKERS } = require('../config/pricing');

const vehicles = new Map(); // id -> vehicle
const lockers = new Map();  // vehicleId -> [locker]

function makeLockers(vehicle) {
  lockers.set(vehicle._id, lockerLabels(vehicle.lockerCount).map((label) => ({
    _id: `lck_${vehicle.code}_${label}`, vehicle: vehicle._id, label, status: 'free', booking: null
  })));
}

function add({ _id, code, type, lockerCount, captain = null, status = 'idle' }) {
  const v = {
    _id: _id || `veh_${code.replace(/^HM-/, '').toLowerCase()}`,
    code: code.toUpperCase(), type, lockerCount: lockerCount || DEFAULT_LOCKERS[type],
    captain, status, currentLocation: undefined, speed: 0, heading: 0, lastSeenAt: null,
    async save() { return this; }
  };
  // Captain name and phone for booking views, always read from the current user list
  Object.defineProperty(v, 'captainInfo', {
    enumerable: false,
    get() {
      const u = require('./memStore').memUsers.find((x) => String(x._id) === String(v.captain));
      return u ? { name: u.name, phone: u.phone } : null;
    }
  });
  vehicles.set(v._id, v);
  makeLockers(v);
  return v;
}

function seed() {
  vehicles.clear();
  lockers.clear();
  add({ _id: 'veh_b4', code: 'HM-B4', type: 'bike', captain: 'usr_cap_priya' });
  add({ _id: 'veh_a2', code: 'HM-A2', type: 'auto', captain: 'usr_cap_priya' });
  add({ _id: 'veh_01', code: 'HM-01', type: 'van', captain: 'usr_cap_kumar', status: 'active' });
  add({ _id: 'veh_t1', code: 'HM-T1', type: 'truck', captain: 'usr_cap_kumar' });
}
seed();

const list = () => Array.from(vehicles.values()).sort((a, b) => a.code.localeCompare(b.code));
const byRef = (ref) => vehicles.get(String(ref)) || list().find((v) => v.code === String(ref).toUpperCase()) || null;
const byCaptain = (userId) => list().filter((v) => String(v.captain) === String(userId));
const lockersOf = (vehicleId) => (lockers.get(vehicleId) || []).slice().sort(byLabel);

function lockerStats(vehicleId) {
  const out = { free: 0, holding: 0, out_for_delivery: 0, disabled: 0 };
  lockersOf(vehicleId).forEach((l) => { out[l.status] = (out[l.status] || 0) + 1; });
  return out;
}

/** Reserve a free locker on the smallest suitable vehicle (or on one specific vehicle). */
function claim({ minType, vehicleId, bookingId, lockerStatus = 'holding' }) {
  let candidates;
  if (vehicleId) candidates = [byRef(vehicleId)].filter(Boolean);
  else {
    const allowed = VEHICLE_TYPES.slice(Math.max(0, VEHICLE_TYPES.indexOf(minType)));
    candidates = list()
      .filter((v) => allowed.includes(v.type) && v.status !== 'offline')
      .sort((a, b) => VEHICLE_TYPES.indexOf(a.type) - VEHICLE_TYPES.indexOf(b.type) || (b.captain ? 1 : 0) - (a.captain ? 1 : 0));
  }
  for (const v of candidates) {
    const free = lockersOf(v._id).find((l) => l.status === 'free');
    if (free) {
      free.status = lockerStatus;
      free.booking = bookingId || null;
      return { vehicle: v, locker: free, deferred: false };
    }
  }
  return null;
}

function findLocker(lockerId) {
  const id = String((lockerId && lockerId._id) || lockerId || '');
  for (const arr of lockers.values()) {
    const l = arr.find((x) => x._id === id);
    if (l) return l;
  }
  return null;
}

function release(lockerId) {
  const l = findLocker(lockerId);
  if (l && l.status !== 'disabled') { l.status = 'free'; l.booking = null; }
}

function setLockerStatus(lockerId, status) {
  const l = findLocker(lockerId);
  if (l) l.status = status;
}

function remove(id) {
  const v = byRef(id);
  if (!v) return null;
  vehicles.delete(v._id);
  lockers.delete(v._id);
  return v;
}

function resize(vehicle, count) {
  vehicle.lockerCount = count;
  makeLockers(vehicle);
}

module.exports = { list, byRef, byCaptain, lockersOf, lockerStats, claim, release, setLockerStatus, findLocker, add, remove, resize, seed };
