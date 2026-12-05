/**
 * Socket.IO Real-Time Sync Hub across all 3 portals:
 * - Customer rooms: "booking:<bookingId>" and "user:<userId>"
 * - Captain rooms:  "captain:<userId>" and "vehicle:<code>"
 * - Admin rooms:    "admin:logs" and "admin:all"
 */
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { Booking, User, Vehicle } = require('../models');
const { findUserById, isDbConnected } = require('../models/memStore');
const { BOOKING_ID_RE } = require('../utils/ids');
const env = require('../config/env');
const redisSvc = require('./redis');
const audit = require('./audit.service');

let io = null;
const room = (bookingId) => `booking:${bookingId}`;
const userRoom = (userId) => `user:${userId}`;
const captainRoom = (userId) => `captain:${userId}`;
const vehicleRoom = (code) => `vehicle:${String(code).toUpperCase()}`;
const ADMIN_ROOM = 'admin:logs';
const ADMIN_ALL_ROOM = 'admin:all';
const CUSTOMERS_ROOM = 'role:customer';
const CAPTAINS_ROOM = 'role:captain';
const ID_RE = BOOKING_ID_RE;

function parseCookieToken(cookieHeader) {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === env.COOKIE_NAME) {
      return decodeURIComponent(part.slice(i + 1).trim());
    }
  }
  return null;
}

async function resolveSocketUser(socket, tokenArg) {
  const token =
    (typeof tokenArg === 'string' && tokenArg) ||
    (socket.handshake && socket.handshake.auth && socket.handshake.auth.token) ||
    parseCookieToken(socket.handshake && socket.handshake.headers && socket.handshake.headers.cookie);
  if (!token) return null;
  const payload = jwt.verify(token, env.JWT_SECRET);
  return findUserById(payload.sub, User);
}

function init(httpServer, corsOrigins) {
  io = new Server(httpServer, {
    cors: { origin: corsOrigins, credentials: true },
    serveClient: true
  });
  redisSvc.attachSocketAdapter(io);

  io.on('connection', (socket) => {
    socket.on('track:join', async (bookingId, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const id = String(bookingId || '').toUpperCase();
        if (!ID_RE.test(id)) return reply({ ok: false, error: 'Invalid booking ID' });
        if (isDbConnected()) {
          const exists = await Booking.exists({ bookingId: id });
          if (!exists) return reply({ ok: false, error: 'Booking not found' });
        }
        for (const r of socket.rooms) if (r.startsWith('booking:')) socket.leave(r);
        socket.join(room(id));
        audit.record({
          source: 'socket',
          category: 'realtime',
          action: 'socket.track_join',
          message: `Socket joined live tracking for ${id}`,
          bookingId: id,
          metadata: { socketId: socket.id }
        });
        return reply({ ok: true });
      } catch (e) {
        return reply({ ok: false, error: 'Could not join tracking' });
      }
    });

    socket.on('portal:join', async (tokenArg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const user = await resolveSocketUser(socket, tokenArg);
        if (!user) return reply({ ok: false, error: 'Authentication required' });
        const uid = String(user._id);
        socket.join(userRoom(uid));
        if (user.role === 'customer') {
          socket.join(CUSTOMERS_ROOM);
        } else if (user.role === 'captain') {
          socket.join(CAPTAINS_ROOM);
          socket.join(captainRoom(uid));
          if (isDbConnected()) {
            const vehs = await Vehicle.find({ captain: user._id }).select('code').lean();
            vehs.forEach((v) => socket.join(vehicleRoom(v.code)));
          } else {
            if (user.phone === '9000000002') {
              socket.join(vehicleRoom('HM-01'));
              socket.join(vehicleRoom('HM-T1'));
            } else {
              socket.join(vehicleRoom('HM-B4'));
              socket.join(vehicleRoom('HM-A2'));
            }
          }
        } else if (user.role === 'admin') {
          socket.join(ADMIN_ROOM);
          socket.join(ADMIN_ALL_ROOM);
          socket.join(CAPTAINS_ROOM);
        }
        return reply({ ok: true, role: user.role, userId: uid });
      } catch (e) {
        return reply({ ok: false, error: 'Invalid session' });
      }
    });

    socket.on('admin:join', async (tokenArg, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const user = await resolveSocketUser(socket, tokenArg);
        if (!user || user.role !== 'admin') return reply({ ok: false, error: 'Admin role required' });
        socket.join(ADMIN_ROOM);
        socket.join(ADMIN_ALL_ROOM);
        socket.join(userRoom(String(user._id)));
        return reply({ ok: true });
      } catch (e) {
        return reply({ ok: false, error: 'Invalid session' });
      }
    });

    socket.on('track:leave', (bookingId) => socket.leave(room(String(bookingId || '').toUpperCase())));
  });
  return io;
}

function emitToBooking(bookingId, event, payload) {
  if (io && bookingId) io.to(room(String(bookingId).toUpperCase())).emit(event, payload);
}

function emitToUser(userId, event, payload) {
  if (io && userId) io.to(userRoom(String(userId))).emit(event, payload);
}

function emitToCaptain(captainId, event, payload) {
  if (io && captainId) io.to(captainRoom(String(captainId))).emit(event, payload);
}

function emitToVehicle(vehicleCode, event, payload) {
  if (io && vehicleCode) io.to(vehicleRoom(vehicleCode)).emit(event, payload);
}

function emitToAdmin(event, payload) {
  if (io) io.to(ADMIN_ROOM).to(ADMIN_ALL_ROOM).emit(event, payload);
}

function emitToRole(role, event, payload) {
  if (!io) return;
  if (role === 'admin') io.to(ADMIN_ALL_ROOM).emit(event, payload);
  else if (role === 'captain') io.to(CAPTAINS_ROOM).emit(event, payload);
  else if (role === 'customer') io.to(CUSTOMERS_ROOM).emit(event, payload);
  else if (role === 'all') io.emit(event, payload);
}

/**
 * Unified cross-portal sync emitter:
 * Notifies Admin, assigned Captain/Vehicle, and Customer simultaneously.
 */
function emitSync({
  event = 'sync:update',
  bookingId = null,
  customerId = null,
  captainId = null,
  vehicleCode = null,
  payload = {},
  adminAlert = null
}) {
  if (!io) return;
  const data = { event, bookingId, vehicleCode, at: new Date().toISOString(), ...payload };

  io.to(ADMIN_ALL_ROOM).emit('sync:update', data);
  if (event !== 'sync:update') io.to(ADMIN_ALL_ROOM).emit(event, data);
  if (adminAlert) {
    io.to(ADMIN_ALL_ROOM).emit('admin:alert', {
      at: data.at,
      bookingId,
      vehicleCode,
      severity: adminAlert.severity || 'info',
      title: adminAlert.title || 'Operations Update',
      message: adminAlert.message || '',
      category: adminAlert.category || 'system'
    });
  }

  if (bookingId) io.to(room(String(bookingId).toUpperCase())).emit(event, data);
  if (customerId) {
    io.to(userRoom(String(customerId))).emit('sync:update', data);
    if (event !== 'sync:update') io.to(userRoom(String(customerId))).emit(event, data);
  }
  if (captainId) {
    io.to(captainRoom(String(captainId))).emit('sync:update', data);
    if (event !== 'sync:update') io.to(captainRoom(String(captainId))).emit(event, data);
  }
  if (vehicleCode) {
    io.to(vehicleRoom(vehicleCode)).emit('sync:update', data);
    if (event !== 'sync:update') io.to(vehicleRoom(vehicleCode)).emit(event, data);
  }
}

module.exports = {
  init,
  emitToBooking,
  emitToUser,
  emitToCaptain,
  emitToVehicle,
  emitToAdmin,
  emitToRole,
  emitSync
};
