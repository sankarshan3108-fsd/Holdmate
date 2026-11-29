/* ==========================================================================
   HoldMate — ops-auth.js
   Shared helpers, toast, formatting, 6-box OTP input, and staff auth gate
   for Captain (/captain) and Admin (/admin) portals.
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});
  const $ = (s, p = document) => p.querySelector(s);
  const $$ = (s, p = document) => Array.from(p.querySelectorAll(s));

  const VEHICLE_NAMES = {
    bike: 'HoldMate Bike',
    auto: 'HoldMate Auto',
    van: 'HoldMate Van',
    truck: 'HoldMate Truck'
  };
  const SERVICE_NAMES = {
    standard: 'Pickup & delivery',
    scheduled: 'Scheduled run',
    express: 'Express',
    store: 'Store & hold',
    events: 'Events & groups'
  };
  const STATUS_LABEL = {
    booked: 'Booked',
    picked_up: 'Picked up & sealed',
    in_locker: 'In locker',
    on_the_way: 'On the way',
    arrived: 'Arrived',
    delivered: 'Delivered',
    cancelled: 'Cancelled'
  };

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
  const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
  const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const fmtPhone = (p) => (p && p.length === 10 ? `+91 ${p.slice(0, 5)} ${p.slice(5)}` : p || '');
  const maskPhone = (p) => (p && p.length === 10 ? `+91 XXXXX XX${p.slice(-3)}` : p || '');

  function toast(msg, type = 'info', ms = 3600) {
    const el = $('#toasts');
    if (!el) return;
    const t = document.createElement('div');
    t.className = `toast${type === 'ok' ? ' toast--ok' : type === 'err' ? ' toast--err' : ''}`;
    t.setAttribute('role', type === 'err' ? 'alert' : 'status');
    t.textContent = msg;
    el.appendChild(t);
    requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('is-in')));
    setTimeout(() => {
      t.classList.remove('is-in');
      setTimeout(() => t.remove(), 500);
    }, ms);
  }
  HM.toast = toast;

  function busy(btn, on, label) {
    if (!btn) return;
    btn.disabled = on;
    const span = $('span', btn);
    if (!span) return;
    if (!btn.dataset.label) btn.dataset.label = span.textContent;
    span.textContent = on ? label : btn.dataset.label;
  }

  function otpBoxes(container, { onComplete } = {}) {
    container.innerHTML = '';
    const boxes = Array.from({ length: 6 }, (_, i) => {
      const b = document.createElement('input');
      b.className = 'otp-box';
      b.type = 'text';
      b.inputMode = 'numeric';
      b.pattern = '[0-9]*';
      b.maxLength = 6;
      b.autocomplete = i === 0 ? 'one-time-code' : 'off';
      b.setAttribute('aria-label', `Digit ${i + 1} of 6`);
      container.appendChild(b);
      return b;
    });
    let lastSubmitted = '';
    const value = () => boxes.map((b) => b.value).join('');
    const refresh = () => {
      boxes.forEach((b) => b.classList.toggle('is-filled', !!b.value));
      container.classList.remove('is-invalid');
    };
    function check() {
      const v = value();
      if (/^\d{6}$/.test(v) && v !== lastSubmitted) {
        lastSubmitted = v;
        if (onComplete) onComplete(v);
      }
    }
    function fill(from, digits) {
      let i = from;
      for (const d of digits) {
        if (i > 5) break;
        boxes[i].value = d;
        i++;
      }
      refresh();
      boxes[Math.min(i, 5)].focus();
      check();
    }
    boxes.forEach((b, i) => {
      b.addEventListener('input', () => {
        const digits = b.value.replace(/\D/g, '');
        if (!digits) { b.value = ''; refresh(); return; }
        if (digits.length > 1) { fill(digits.length >= 6 ? 0 : i, digits.slice(0, 6)); return; }
        b.value = digits;
        refresh();
        if (i < 5) boxes[i + 1].focus();
        check();
      });
      b.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !b.value && i > 0) {
          e.preventDefault(); boxes[i - 1].value = ''; boxes[i - 1].focus(); refresh();
        } else if (e.key === 'ArrowLeft' && i > 0) {
          e.preventDefault(); boxes[i - 1].focus();
        } else if (e.key === 'ArrowRight' && i < 5) {
          e.preventDefault(); boxes[i + 1].focus();
        } else if (e.key === 'Enter') {
          e.preventDefault(); lastSubmitted = ''; check();
        }
      });
      b.addEventListener('paste', (e) => {
        const t = ((e.clipboardData || window.clipboardData).getData('text') || '').replace(/\D/g, '');
        if (!t) return;
        e.preventDefault();
        fill(t.length >= 6 ? 0 : i, t.slice(0, 6));
      });
      b.addEventListener('focus', () => b.select());
    });
    return {
      value,
      clear() { boxes.forEach((b) => { b.value = ''; }); lastSubmitted = ''; refresh(); },
      focus() { (boxes.find((b) => !b.value) || boxes[5]).focus(); },
      invalid() { container.classList.remove('is-invalid'); void container.offsetWidth; container.classList.add('is-invalid'); lastSubmitted = ''; },
      busy(on) { container.classList.toggle('is-busy', on); boxes.forEach((b) => { b.disabled = on; }); }
    };
  }

  const PHONE_RE = /^(?:\+?91|0)?[6-9]\d{9}$/;
  const cleanPhone = (v) => String(v || '').replace(/[\s\-()]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '');

  function resendCountdown(btn, until) {
    clearInterval(btn._cd);
    const tick = () => {
      const s = Math.ceil((until - Date.now()) / 1000);
      btn.disabled = s > 0;
      btn.textContent = s > 0 ? `Resend code in ${s}s` : 'Resend code';
      if (s <= 0) clearInterval(btn._cd);
    };
    tick();
    btn._cd = setInterval(tick, 1000);
  }

  async function mountAuthGate({ authEl, appEl, userEl, logoutBtn, roles, title, subtitle, hintHtml, onReady }) {
    let booted = false;

    function renderForbidden(user) {
      appEl.hidden = true;
      authEl.hidden = false;
      userEl.innerHTML = `Signed in as <b>${esc(user.name)}</b> (${esc(user.role)})`;
      logoutBtn.hidden = false;
      authEl.innerHTML = `
        <div class="ops-auth__head">
          <h1>Access restricted</h1>
          <p>This portal requires ${roles.map((r) => `<b>${esc(r)}</b>`).join(' or ')} permissions.</p>
        </div>
        <p class="muted" style="margin-bottom:16px">You are currently signed in as <b>${esc(user.name)}</b> (${esc(fmtPhone(user.phone))}, role: <code>${esc(user.role)}</code>).</p>
        <button type="button" class="btn btn--primary btn--block" id="ops-switch"><span>Log out &amp; switch account</span></button>`;
      $('#ops-switch', authEl).addEventListener('click', async () => {
        await HM.auth.logout();
        booted = false;
        renderLogin();
      });
    }

    function renderLogin() {
      appEl.hidden = true;
      authEl.hidden = false;
      userEl.textContent = 'Not signed in';
      logoutBtn.hidden = true;

      authEl.innerHTML = `
        <div class="ops-auth__head">
          <h1>${esc(title)}</h1>
          <p>${esc(subtitle)}</p>
        </div>
        <form id="ops-login-form" novalidate>
          <div id="ops-step-phone">
            <div class="field">
              <label for="ops-phone">Registered mobile number</label>
              <div class="field__row">
                <svg class="ic field__ic"><use href="#i-phone"/></svg>
                <input id="ops-phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="90000 00002" autofocus />
              </div>
            </div>
            <p class="field-error" id="ops-err-phone" aria-live="polite"></p>
            <button type="submit" class="btn btn--primary btn--block" id="ops-send"><span>Send OTP</span></button>
          </div>
          <div id="ops-step-code" class="acct-code" hidden>
            <div class="otp-intro">
              <span class="otp-intro__ic"><svg class="ic"><use href="#i-phone"/></svg></span>
              <div><b>Enter 6-digit OTP</b><p class="muted small" id="ops-code-msg"></p></div>
            </div>
            <div class="field">
              <span class="label">Verification code</span>
              <div class="otp-boxes" id="ops-otp-boxes"></div>
            </div>
            <p class="muted small dev-note" id="ops-dev" hidden>Development mode: OTP is printed in the server console.</p>
            <p class="field-error" id="ops-err-code" aria-live="polite"></p>
            <div class="otp-links">
              <button type="button" class="link-btn small" id="ops-resend">Resend code</button>
              <button type="button" class="link-btn small" id="ops-change">Change number</button>
            </div>
            <button type="button" class="btn btn--primary btn--block" id="ops-verify"><span>Verify &amp; sign in</span></button>
          </div>
        </form>
        ${hintHtml ? `<div class="ops-hint">${hintHtml}</div>` : ''}`;

      let phone = null;
      let verifying = false;
      const boxes = otpBoxes($('#ops-otp-boxes', authEl), { onComplete: () => verify() });

      async function sendOtp(targetPhone) {
        try {
          const r = await HM.auth.requestOtp(targetPhone);
          return { resendAt: Date.now() + (r.resendAfterSeconds || 60) * 1000, channel: r.channel };
        } catch (e) {
          if (e.code === 'OTP_TOO_SOON') {
            const s = (e.details && e.details[0] && e.details[0].retryAfterSeconds) || 60;
            e.resendAt = Date.now() + s * 1000;
          }
          throw e;
        }
      }

      function showCode(resendAt, channel, note) {
        $('#ops-step-phone', authEl).hidden = true;
        $('#ops-step-code', authEl).hidden = false;
        $('#ops-code-msg', authEl).textContent = `Code sent to ${maskPhone(phone)}.${note || ''}`;
        if (channel) $('#ops-dev', authEl).hidden = channel !== 'console';
        boxes.clear();
        setTimeout(() => boxes.focus(), 40);
        resendCountdown($('#ops-resend', authEl), resendAt);
      }

      $('#ops-login-form', authEl).addEventListener('submit', async (e) => {
        e.preventDefault();
        if (phone) return verify();
        const err = $('#ops-err-phone', authEl);
        const btn = $('#ops-send', authEl);
        err.textContent = '';
        const raw = $('#ops-phone', authEl).value;
        if (!PHONE_RE.test(raw.replace(/[\s\-()]/g, ''))) {
          err.textContent = 'Enter a valid 10-digit Indian mobile number.';
          return;
        }
        const p = cleanPhone(raw);
        busy(btn, true, 'Sending…');
        try {
          const r = await sendOtp(p);
          phone = p;
          showCode(r.resendAt, r.channel, '');
        } catch (ex) {
          if (ex.code === 'OTP_TOO_SOON') {
            phone = p;
            showCode(ex.resendAt, null, ' A code was sent moments ago.');
          } else {
            err.textContent = ex.message;
          }
        } finally {
          busy(btn, false);
        }
      });

      $('#ops-resend', authEl).addEventListener('click', async () => {
        const err = $('#ops-err-code', authEl);
        err.textContent = '';
        try {
          const r = await sendOtp(phone);
          $('#ops-dev', authEl).hidden = r.channel !== 'console';
          boxes.clear();
          boxes.focus();
          resendCountdown($('#ops-resend', authEl), r.resendAt);
          toast(`New code sent to ${maskPhone(phone)}.`);
        } catch (ex) {
          err.textContent = ex.message;
          if (ex.resendAt) resendCountdown($('#ops-resend', authEl), ex.resendAt);
        }
      });

      $('#ops-change', authEl).addEventListener('click', () => {
        phone = null;
        clearInterval($('#ops-resend', authEl)._cd);
        $('#ops-step-code', authEl).hidden = true;
        $('#ops-step-phone', authEl).hidden = false;
        $('#ops-err-code', authEl).textContent = '';
        $('#ops-phone', authEl).focus();
      });

      $('#ops-verify', authEl).addEventListener('click', () => verify());

      async function verify() {
        if (verifying || !phone) return;
        const err = $('#ops-err-code', authEl);
        const btn = $('#ops-verify', authEl);
        const code = boxes.value();
        err.textContent = '';
        if (!/^\d{6}$/.test(code)) {
          boxes.invalid();
          err.textContent = 'Enter the 6-digit code.';
          boxes.focus();
          return;
        }
        verifying = true;
        busy(btn, true, 'Verifying…');
        boxes.busy(true);
        try {
          const user = await HM.auth.verifyOtp(phone, code);
          clearInterval($('#ops-resend', authEl)._cd);
          toast(`Signed in as ${user.name}`, 'ok');
          sync(user);
        } catch (ex) {
          boxes.busy(false);
          boxes.invalid();
          err.textContent = ex.message;
          if (ex.code === 'OTP_LOCKED' || ex.code === 'OTP_EXPIRED' || ex.code === 'OTP_USED') boxes.clear();
          boxes.focus();
          busy(btn, false);
          verifying = false;
        }
      }
    }

    function sync(user) {
      if (!user) return renderLogin();
      if (!roles.includes(user.role)) return renderForbidden(user);
      authEl.hidden = true;
      appEl.hidden = false;
      userEl.innerHTML = `<b>${esc(user.name)}</b> · ${esc(user.role)}`;
      logoutBtn.hidden = false;
      if (!booted) {
        booted = true;
        onReady(user);
      }
    }

    logoutBtn.addEventListener('click', async () => {
      await HM.auth.logout();
      booted = false;
      toast('Signed out.');
      renderLogin();
    });

    await HM.auth.ready;
    sync(HM.auth.user);
  }

  HM.ops = {
    $, $$, esc, inr, fmtTime, fmtPhone, maskPhone, busy, toast,
    VEHICLE_NAMES, SERVICE_NAMES, STATUS_LABEL,
    mountAuthGate
  };
})();
