/* ==========================================================================
   HoldMate — telemetry.js
   Industry-standard client & user webpage activity tracker.
   Captures page views, navigation, clicks, form submits, selection changes,
   GPS/quote/payment interactions, and JS/API errors into an offline-resilient
   queue flushed to POST /api/telemetry/batch (and sendBeacon on page unload).
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});
  const API_BASE = typeof HM.API_BASE === 'string' ? HM.API_BASE : '';
  const ENDPOINT = `${API_BASE}/api/telemetry/batch`;
  const SESSION_KEY = 'hm_session_id';
  const TAB_KEY = 'hm_tab_id';
  const QUEUE_KEY = 'hm_telemetry_queue';
  const MAX_QUEUE = 200;
  const BATCH_SIZE = 20;
  const FLUSH_INTERVAL_MS = 4000;

  function genId(prefix) {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return `${prefix}_${window.crypto.randomUUID()}`;
      }
    } catch (e) {}
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function getSessionId() {
    if (HM.sessionId) return HM.sessionId;
    try {
      let sid = localStorage.getItem(SESSION_KEY);
      if (!sid) {
        sid = genId('sess');
        localStorage.setItem(SESSION_KEY, sid);
      }
      HM.sessionId = sid;
      return sid;
    } catch (e) {
      HM.sessionId = HM.sessionId || genId('sess');
      return HM.sessionId;
    }
  }

  function getTabId() {
    try {
      let tid = sessionStorage.getItem(TAB_KEY);
      if (!tid) {
        tid = genId('tab');
        sessionStorage.setItem(TAB_KEY, tid);
      }
      return tid;
    } catch (e) {
      return genId('tab');
    }
  }

  const sessionId = getSessionId();
  const tabId = getTabId();
  const pageEnteredAt = Date.now();
  let maxScrollPct = 0;
  let exitRecorded = false;
  let flushing = false;

  function readQueue() {
    try {
      const raw = localStorage.getItem(QUEUE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function writeQueue(q) {
    try {
      const trimmed = q.length > MAX_QUEUE ? q.slice(q.length - MAX_QUEUE) : q;
      localStorage.setItem(QUEUE_KEY, JSON.stringify(trimmed));
    } catch (e) {}
  }

  let queue = readQueue();

  function pageInfo() {
    return {
      url: window.location.href.slice(0, 500),
      path: (window.location.pathname + window.location.hash).slice(0, 240),
      title: (document.title || '').slice(0, 160),
      referrer: (document.referrer || '').slice(0, 300),
      viewport: `${window.innerWidth}x${window.innerHeight}`
    };
  }

  function isSensitiveField(el) {
    if (!el) return true;
    const type = (el.type || '').toLowerCase();
    if (type === 'password') return true;
    const idName = `${el.id || ''} ${el.name || ''} ${el.autocomplete || ''}`.toLowerCase();
    return /password|pass|otp|pin|cvv|card|secret|token/.test(idName);
  }

  function findBookingId(el) {
    if (!el) return null;
    const attrs = ['data-id', 'data-booking-id', 'data-pay-booking', 'data-track-booking', 'data-cancel-booking', 'data-whatsapp-booking'];
    for (const a of attrs) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v && /^HM-[A-Z0-9]{4,8}$/i.test(v.trim())) return v.trim().toUpperCase();
    }
    const text = (el.textContent || '').trim();
    const m = text.match(/\bHM-[A-Z0-9]{4,8}\b/i);
    return m ? m[0].toUpperCase() : null;
  }

  function track(action, opts = {}) {
    try {
      const ev = {
        action: String(action || 'client.event').slice(0, 120),
        category: opts.category || 'client_ui',
        severity: opts.severity || 'info',
        message: (opts.message || action || 'Client action').slice(0, 500),
        occurredAt: new Date().toISOString(),
        sessionId,
        bookingId: opts.bookingId || undefined,
        vehicleCode: opts.vehicleCode || undefined,
        target: opts.target || undefined,
        page: pageInfo(),
        metadata: {
          tabId,
          theme: document.documentElement.getAttribute('data-theme') || 'dark',
          ...(opts.metadata || {})
        }
      };
      queue.push(ev);
      if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
      writeQueue(queue);
      if (opts.immediate || queue.length >= BATCH_SIZE) {
        flush(false);
      }
    } catch (e) {}
  }

  async function flush(useBeacon = false) {
    if (!queue.length) return;
    if (useBeacon && navigator.sendBeacon) {
      const batch = queue.splice(0, 40);
      writeQueue(queue);
      try {
        const payload = JSON.stringify({ events: batch });
        const ok = navigator.sendBeacon(ENDPOINT, new Blob([payload], { type: 'text/plain' }));
        if (!ok) {
          queue = batch.concat(queue);
          writeQueue(queue);
        }
      } catch (e) {
        queue = batch.concat(queue);
        writeQueue(queue);
      }
      return;
    }

    if (flushing) return;
    flushing = true;
    const batch = queue.splice(0, BATCH_SIZE);
    writeQueue(queue);
    try {
      const headers = { 'Content-Type': 'application/json', 'X-HM-Session': sessionId };
      try {
        const bearer = sessionStorage.getItem('hm_bearer');
        if (bearer) headers.Authorization = `Bearer ${bearer}`;
      } catch (e) {}
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ events: batch }),
        keepalive: true
      });
      if (!res.ok) {
        queue = batch.concat(queue).slice(0, MAX_QUEUE);
        writeQueue(queue);
      }
    } catch (e) {
      queue = batch.concat(queue).slice(0, MAX_QUEUE);
      writeQueue(queue);
    } finally {
      flushing = false;
    }
  }

  HM.track = track;
  HM.telemetryFlush = flush;

  // 1. Page view on load
  function recordPageView() {
    track('client.page_view', {
      category: 'navigation',
      message: `Viewed ${window.location.pathname || '/'} (${document.title || 'HoldMate'})`,
      target: { type: 'page', id: window.location.pathname || '/', label: document.title || '' },
      metadata: {
        online: navigator.onLine,
        language: navigator.language,
        platform: navigator.platform || null
      },
      immediate: true
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', recordPageView);
  } else {
    recordPageView();
  }

  // 2. Scroll depth tracking
  window.addEventListener(
    'scroll',
    () => {
      try {
        const docH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const pct = Math.min(100, Math.max(0, Math.round((window.scrollY / docH) * 100)));
        if (pct > maxScrollPct) maxScrollPct = pct;
      } catch (e) {}
    },
    { passive: true }
  );

  // 3. Page exit / tab hide
  function recordPageExit() {
    if (exitRecorded) return;
    exitRecorded = true;
    track('client.page_exit', {
      category: 'navigation',
      message: `Left ${window.location.pathname || '/'} after ${Math.round((Date.now() - pageEnteredAt) / 1000)}s (${maxScrollPct}% scroll)`,
      metadata: { durationMs: Date.now() - pageEnteredAt, maxScrollPct }
    });
    flush(true);
  }
  window.addEventListener('pagehide', recordPageExit);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(true);
  });

  // 4. Delegated click tracking across all interactive elements
  document.addEventListener(
    'click',
    (e) => {
      const el =
        e.target &&
        e.target.closest &&
        e.target.closest(
          'button, a, [role="button"], [role="tab"], [data-tab], [data-action], [data-book], [data-account], [data-service], [data-quick-loc], [data-pay-booking], [data-track-booking], [data-cancel-booking], [data-whatsapp-booking], .size-card, summary, input[type="submit"], input[type="button"]'
        );
      if (!el) return;
      // Avoid noisy self-tracking while inspecting logs inside the admin log table
      if (el.closest('#pane-logs') && !el.closest('#btn-export-logs-csv, #btn-export-logs-json')) return;

      const tag = el.tagName.toLowerCase();
      const id = el.id || null;
      const dataAction = el.getAttribute('data-action') || el.getAttribute('data-tab') || el.getAttribute('data-service') || el.getAttribute('data-quick-loc') || null;
      const label = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 90);
      const href = tag === 'a' ? el.getAttribute('href') : null;
      const bookingId = findBookingId(el);
      const isTab = el.hasAttribute('data-tab') || el.getAttribute('role') === 'tab';

      track(isTab ? 'client.tab_switch' : 'client.click', {
        category: isTab ? 'navigation' : 'client_ui',
        bookingId,
        target: { type: 'ui_element', id: id || dataAction || tag, label: label || href || tag },
        message: `${isTab ? 'Switched tab' : 'Clicked'} "${label || id || dataAction || tag}" on ${window.location.pathname}`,
        metadata: { tag, id, dataAction, href, label }
      });
    },
    true
  );

  // 5. Delegated form submissions
  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target;
      if (!form || form.tagName !== 'FORM') return;
      const fields = Array.from(form.elements || [])
        .filter((f) => f.name || f.id)
        .map((f) => ({
          key: f.id || f.name,
          type: f.type || f.tagName.toLowerCase(),
          filled: !isSensitiveField(f) ? Boolean(String(f.value || '').trim()) : '[SENSITIVE]'
        }))
        .slice(0, 25);

      track('client.form_submit', {
        category: 'client_ui',
        target: { type: 'form', id: form.id || 'unnamed-form', label: form.id || window.location.pathname },
        message: `Submitted form #${form.id || 'unnamed'} on ${window.location.pathname}`,
        metadata: { formId: form.id || null, fields }
      });
    },
    true
  );

  // 6. Significant input/selection changes (never logs passwords or OTP values)
  document.addEventListener(
    'change',
    (e) => {
      const el = e.target;
      if (!el || isSensitiveField(el)) return;
      if (!el.matches('select, input[type="radio"], input[type="checkbox"], input[type="datetime-local"], input[type="date"], input[type="number"]')) return;
      const val = el.type === 'checkbox' ? el.checked : String(el.value || '').slice(0, 120);
      track('client.input_change', {
        category: 'client_ui',
        target: { type: 'input', id: el.id || el.name || el.type, label: String(val) },
        message: `Changed ${el.id || el.name || el.type} -> "${val}"`,
        metadata: { id: el.id || null, name: el.name || null, type: el.type || el.tagName.toLowerCase(), value: val }
      });
    },
    true
  );

  // 7. JS runtime & promise rejection errors
  window.addEventListener('error', (ev) => {
    track('client.js_error', {
      category: 'error',
      severity: 'error',
      message: `JS error: ${ev.message || 'Unknown error'}`,
      metadata: {
        filename: ev.filename || null,
        lineno: ev.lineno || null,
        colno: ev.colno || null
      },
      immediate: true
    });
  });

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev.reason && (ev.reason.message || String(ev.reason));
    track('client.unhandled_rejection', {
      category: 'error',
      severity: 'error',
      message: `Unhandled promise rejection: ${String(reason || 'Unknown').slice(0, 250)}`,
      metadata: { reason: String(reason || '').slice(0, 500) },
      immediate: true
    });
  });

  // 8. Periodic background flush
  setInterval(() => flush(false), FLUSH_INTERVAL_MS);
})();
