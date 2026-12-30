/* ==========================================================================
   HoldMate — live.js
   Real-time updates over Socket.IO, shared by the dashboard, captain and
   admin consoles. Joins the signed-in user's rooms (portal:join), lets a
   page follow one booking (track:join) and re-joins after reconnecting.
   Needs /socket.io/socket.io.js on the page. Load after api.js.
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});
  let socket = null;
  let tracking = null;
  const handlers = [];
  const statusListeners = new Set();

  function setStatus(online) { statusListeners.forEach((fn) => fn(online)); }

  function bearer() {
    try { return sessionStorage.getItem('hm_bearer') || undefined; } catch (e) { return undefined; }
  }

  function connect() {
    if (socket || typeof window.io !== 'function') return socket;
    socket = window.io({ transports: ['websocket', 'polling'], auth: { token: bearer() }, withCredentials: true });
    handlers.forEach(([ev, fn]) => socket.on(ev, fn));
    socket.on('connect', () => {
      socket.emit('portal:join', bearer(), (r) => setStatus(Boolean(r && r.ok)));
      if (tracking) socket.emit('track:join', tracking, () => {});
    });
    socket.on('disconnect', () => setStatus(false));
    return socket;
  }

  HM.live = {
    /** Start the connection (safe to call more than once). */
    start() { return connect(); },
    /** Listen for a server event; works before or after start(). */
    on(event, fn) {
      handlers.push([event, fn]);
      if (socket) socket.on(event, fn);
    },
    /** Follow one booking's room (vehicle location and status for that booking). */
    track(bookingId) {
      const id = String(bookingId || '').toUpperCase();
      if (tracking && socket && tracking !== id) socket.emit('track:leave', tracking);
      tracking = id || null;
      if (socket && socket.connected && tracking) socket.emit('track:join', tracking, () => {});
    },
    /** Called with true/false whenever the live connection goes up or down. */
    onStatus(fn) { statusListeners.add(fn); },
    get connected() { return Boolean(socket && socket.connected); }
  };
})();
