/* ==========================================================================
   HoldMate — api.js
   Small fetch helper for the HoldMate backend + login state.
   Loaded before every other script.
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});

  /* ------------------------------------------------------------------
     CONFIG — where the API lives.
     '' = same origin: the normal case, because the backend serves the site
     (http://localhost:5000 in development, your domain in production).
     Only when the page is opened another way — file:// or VS Code Live Server
     (ports 5500/5501) — it talks to http://localhost:5000.
     Override with window.HOLDMATE_API_BASE.
     ------------------------------------------------------------------ */
  const STATIC_DEV_PORTS = ['5500', '5501'];
  const API_BASE =
    typeof window.HOLDMATE_API_BASE === 'string'
      ? window.HOLDMATE_API_BASE
      : location.protocol.startsWith('http') && !STATIC_DEV_PORTS.includes(location.port)
        ? ''
        : 'http://localhost:5000';
  HM.API_BASE = API_BASE;

  class ApiError extends Error {
    constructor(status, message, code, details) {
      super(message);
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }
  HM.ApiError = ApiError;

  const toast = (msg) => { if (HM.toast) HM.toast(msg, 'err', 5000); };

  const TOKEN_KEY = 'hm_bearer';
  const SESSION_KEY = 'hm_session_id';
  const readToken = () => { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } };
  const writeToken = (t) => { try { if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY); } catch (e) {} };
  const getSessionId = () => {
    if (HM.sessionId) return HM.sessionId;
    try {
      let sid = localStorage.getItem(SESSION_KEY);
      if (!sid) {
        sid = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem(SESSION_KEY, sid);
      }
      HM.sessionId = sid;
      return sid;
    } catch (e) {
      return '';
    }
  };
  HM.sessionId = getSessionId();

  /**
   * HM.api('/quote', { method: 'POST', body: {...} })
   * Sends cookies (+ Bearer fallback if present), parses JSON, throws ApiError and shows it as a toast (unless silent: true).
   */
  HM.api = async function api(path, { method = 'GET', body, silent = false, timeout = 15000 } = {}) {
    const ctrl = 'AbortController' in window ? new AbortController() : null;
    const timer = setTimeout(() => ctrl && ctrl.abort(), timeout);
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const sid = getSessionId();
    if (sid) headers['X-HM-Session'] = sid;
    const bearer = readToken();
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    let res;
    try {
      res = await fetch(`${API_BASE}/api${path}`, {
        method,
        credentials: 'include',
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl ? ctrl.signal : undefined
      });
    } catch (e) {
      const err = new ApiError(0, "Can't reach the HoldMate server. Check your connection, or start the backend (npm run dev in server/).", 'NETWORK');
      if (HM.track && !String(path).startsWith('/telemetry')) {
        HM.track('client.api_network_error', { category: 'error', severity: 'error', message: `Network failure calling ${method} ${path}`, metadata: { method, path } });
      }
      if (!silent) toast(err.message);
      throw err;
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty or non-JSON body */ }
    if (!res.ok) {
      const e = (data && data.error) || {};
      const err = new ApiError(res.status, e.message || `Request failed (${res.status}).`, e.code, e.details);
      if (HM.track && !String(path).startsWith('/telemetry') && res.status >= 400) {
        HM.track('client.api_error', {
          category: 'error',
          severity: res.status >= 500 ? 'error' : 'warn',
          message: `${method} ${path} failed (${res.status}): ${err.message}`,
          metadata: { method, path, status: res.status, code: e.code || null }
        });
      }
      if (!silent) toast(err.message);
      throw err;
    }
    return data;
  };

  /* ------------------------------------------------------------------
     AUTH STATE (the session itself is an httpOnly cookie set by the server)
     ------------------------------------------------------------------ */
  const listeners = new Set();
  HM.auth = {
    user: null,
    onChange(fn) { listeners.add(fn); fn(this.user); return () => listeners.delete(fn); },
    set(user) { this.user = user || null; listeners.forEach((fn) => fn(this.user)); },
    setSession(user, token) { if (token) writeToken(token); this.set(user); },
    async refresh() {
      try { const d = await HM.api('/auth/me', { silent: true }); this.set(d.user); }
      catch (e) { this.set(null); }
      return this.user;
    },
    async signup(name, email, password, phone, gender) {
      const d = await HM.api('/auth/signup', {
        method: 'POST',
        body: { name, email, password, ...(phone ? { phone } : {}), ...(gender ? { gender } : {}) },
        silent: true
      });
      this.setSession(d.user, d.token);
      return d.user;
    },
    async login(identifier, password) {
      const d = await HM.api('/auth/login', {
        method: 'POST',
        body: { identifier, password },
        silent: true
      });
      this.setSession(d.user, d.token);
      return d.user;
    },
    requestOtp(phone) { return HM.api('/auth/request-otp', { method: 'POST', body: { phone }, silent: true }); },
    async verifyOtp(phone, otp, name) {
      const d = await HM.api('/auth/verify-otp', { method: 'POST', body: { phone, otp, ...(name ? { name } : {}) }, silent: true });
      this.setSession(d.user, d.token);
      return d.user;
    },
    async logout() {
      writeToken('');
      clearSessionOtps();
      try { await HM.api('/auth/logout', { method: 'POST', body: {}, silent: true }); } catch (e) { /* ignore */ }
      this.set(null);
    }
  };
  HM.auth.ready = HM.auth.refresh();

  /* Places, hub and zone radius come from the server (GET /api/places), cached per browser session */
  const PLACES_CACHE_KEY = 'hm_places_v1';
  const PLACES_TTL_MS = 15 * 60 * 1000;
  function readCachedPlaces() {
    try {
      const raw = sessionStorage.getItem(PLACES_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.at && Date.now() - parsed.at < PLACES_TTL_MS && parsed.data) return parsed.data;
    } catch (e) {}
    return null;
  }
  function writeCachedPlaces(data) {
    try {
      if (data && Array.isArray(data.places)) {
        sessionStorage.setItem(PLACES_CACHE_KEY, JSON.stringify({ at: Date.now(), data }));
      }
    } catch (e) {}
  }

  let placesReq = null;
  HM.ensurePlaces = function ensurePlaces() {
    if (placesReq) return placesReq;
    const cached = readCachedPlaces();
    if (cached) {
      placesReq = Promise.resolve(cached);
      return placesReq;
    }
    placesReq = HM.api('/places', { silent: true })
      .then((d) => { writeCachedPlaces(d); return d; })
      .catch(() => null);
    return placesReq;
  };
  const needsPlacesOnBoot =
    typeof document !== 'undefined' &&
    Boolean(document.getElementById('places') || document.getElementById('map') || document.getElementById('quote') || document.getElementById('booking-modal'));
  HM.placesReady = needsPlacesOnBoot ? HM.ensurePlaces() : Promise.resolve(readCachedPlaces());

  /* Lazy-load Razorpay Checkout SDK only when a payment checkout is initiated */
  let razorpayLoadPromise = null;
  HM.loadRazorpay = function loadRazorpay() {
    if (typeof window.Razorpay === 'function') return Promise.resolve(window.Razorpay);
    if (razorpayLoadPromise) return razorpayLoadPromise;
    razorpayLoadPromise = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.async = true;
      const timer = setTimeout(() => resolve(window.Razorpay || null), 6000);
      s.onload = () => { clearTimeout(timer); resolve(window.Razorpay || null); };
      s.onerror = () => { clearTimeout(timer); razorpayLoadPromise = null; resolve(null); };
      document.head.appendChild(s);
    });
    return razorpayLoadPromise;
  };

  /* Handover OTPs shown in this browser session (sessionStorage — cleared on logout) */
  const OTP_KEY = 'hm_session_otps';
  function readSessionOtps() {
    try { return JSON.parse(sessionStorage.getItem(OTP_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveSessionOtp(bookingId, otp) {
    if (!bookingId || !otp) return;
    HM.sessionOtps[bookingId] = otp;
    try { sessionStorage.setItem(OTP_KEY, JSON.stringify(HM.sessionOtps)); } catch (e) {}
  }
  function clearSessionOtps() {
    HM.sessionOtps = {};
    try { sessionStorage.removeItem(OTP_KEY); } catch (e) {}
  }
  HM.sessionOtps = readSessionOtps();
  HM.saveSessionOtp = saveSessionOtp;

  /**
   * Themed non-blocking replacement for browser confirm().
   * Returns Promise<boolean>.
   */
  HM.confirm = function confirmDialog({
    title = 'Please Confirm',
    message = 'Are you sure you want to proceed?',
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    danger = false
  } = {}) {
    return new Promise((resolve) => {
      let overlay = document.getElementById('hm-confirm-dialog');
      if (overlay) overlay.remove();

      overlay = document.createElement('div');
      overlay.id = 'hm-confirm-dialog';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.72);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;';

      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const panel = document.createElement('div');
      panel.style.cssText = `max-width:420px;width:100%;border-radius:18px;padding:24px;border:1px solid ${isLight ? 'rgba(10,107,91,0.22)' : 'rgba(255,255,255,0.16)'};background:${isLight ? '#FFFFFF' : '#0B111B'};color:${isLight ? '#0F172A' : '#F8FAFC'};box-shadow:0 24px 60px rgba(0,0,0,0.45);`;

      const h3 = document.createElement('h3');
      h3.textContent = title;
      h3.style.cssText = 'margin:0 0 8px;font-size:1.12rem;font-weight:800;';

      const p = document.createElement('p');
      p.textContent = message;
      p.style.cssText = `margin:0 0 20px;font-size:0.92rem;line-height:1.5;color:${isLight ? '#475569' : '#94A3B8'};`;

      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';

      const btnCancel = document.createElement('button');
      btnCancel.type = 'button';
      btnCancel.textContent = cancelText;
      btnCancel.style.cssText = `padding:9px 16px;border-radius:10px;font-weight:700;font-size:0.86rem;cursor:pointer;border:1px solid ${isLight ? '#CBD5E1' : 'rgba(255,255,255,0.2)'};background:transparent;color:inherit;`;

      const btnOk = document.createElement('button');
      btnOk.type = 'button';
      btnOk.textContent = confirmText;
      btnOk.style.cssText = `padding:9px 18px;border-radius:10px;font-weight:700;font-size:0.86rem;cursor:pointer;border:none;color:${danger ? '#fff' : '#03120E'};background:${danger ? '#EF4444' : '#24D3B5'};`;

      actions.append(btnCancel, btnOk);
      panel.append(h3, p, actions);
      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      const close = (val) => {
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(val);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') close(false);
      };
      document.addEventListener('keydown', onKey);
      btnCancel.addEventListener('click', () => close(false));
      btnOk.addEventListener('click', () => close(true));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
      btnOk.focus();
    });
  };
})();
