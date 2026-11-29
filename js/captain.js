/* ==========================================================================
   HoldMate — captain.js
   Captain Dispatch Console: jobs queue, status progression, photo URL proof,
   OTP handover verification, locker view, and live GPS streaming.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const { $, $$, esc, inr, fmtTime, fmtPhone, busy, toast, STATUS_LABEL, VEHICLE_NAMES, SERVICE_NAMES } = HM.ops;

  const NEXT_LABEL = {
    picked_up: 'Mark picked up & sealed',
    in_locker: 'Place in smart locker',
    on_the_way: 'Start delivery run',
    arrived: 'Mark arrived at drop'
  };

  let state = {
    vehicles: [],
    jobs: [],
    tab: 'active',
    selectedVehicle: '',
    watchId: null,
    lastSentAt: 0,
    pollTimer: null
  };

  function isActiveStatus(s) {
    return ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived'].includes(s);
  }

  function renderVehicles() {
    const sel = $('#cap-vehicle-select');
    if (!state.vehicles.length) {
      sel.innerHTML = '<option value="">No vehicles assigned</option>';
      sel.disabled = true;
      $('#cap-gps-toggle').disabled = true;
      $('#cap-gps-ping').disabled = true;
      $('#cap-lockers').innerHTML = '<p class="muted small">No vehicle assigned to your account yet.</p>';
      return;
    }
    sel.disabled = false;
    $('#cap-gps-toggle').disabled = false;
    $('#cap-gps-ping').disabled = false;
    if (!state.selectedVehicle || !state.vehicles.some((v) => v.code === state.selectedVehicle)) {
      state.selectedVehicle = state.vehicles[0].code;
    }
    sel.innerHTML = state.vehicles
      .map((v) => `<option value="${esc(v.code)}"${v.code === state.selectedVehicle ? ' selected' : ''}>${esc(v.code)} · ${esc(VEHICLE_NAMES[v.type] || v.type)}</option>`)
      .join('');
    loadLockers();
  }

  async function loadLockers() {
    const grid = $('#cap-lockers');
    if (!state.selectedVehicle) return;
    try {
      const d = await HM.api(`/vehicles/${encodeURIComponent(state.selectedVehicle)}/lockers`, { silent: true });
      const labels = { free: 'Free', holding: 'Holding', out_for_delivery: 'Out' };
      grid.innerHTML = d.lockers.map((l) => `
        <div class="locker-mini ${l.status === 'holding' ? 'is-holding' : l.status === 'out_for_delivery' ? 'is-out' : ''}">
          <b>${esc(l.label)}</b>
          <span>${labels[l.status] || esc(l.status)}</span>
        </div>`).join('');
    } catch (e) {
      grid.innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
    }
  }

  function renderJobs() {
    const active = state.jobs.filter((j) => isActiveStatus(j.status));
    const done = state.jobs.filter((j) => !isActiveStatus(j.status));
    $('#cnt-active').textContent = String(active.length);
    $('#cnt-done').textContent = String(done.length);
    $('#cnt-all').textContent = String(state.jobs.length);

    const list = state.tab === 'active' ? active : state.tab === 'done' ? done : state.jobs;
    const container = $('#cap-jobs');
    if (!list.length) {
      container.innerHTML = `<div class="ops-empty" style="grid-column:1 / -1">No jobs in this view right now.</div>`;
      return;
    }

    container.innerHTML = list.map((j) => {
      const pillCls = j.status === 'delivered' ? ' is-done' : j.status === 'cancelled' ? ' is-cancelled' : j.status === 'arrived' ? ' is-warn' : '';
      const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${j.pickup.lat},${j.pickup.lng}&destination=${j.drop.lat},${j.drop.lng}`;
      const payTxt = j.payment && j.payment.status ? j.payment.status : 'pending';
      const custPhone = j.customer && j.customer.phone ? j.customer.phone : '';
      const photosHtml = (j.photos && j.photos.length)
        ? `<div class="photo-thumbs">${j.photos.map((u, idx) => `<a class="photo-thumb" href="${esc(u)}" target="_blank" rel="noopener" title="Seal photo ${idx + 1}"><img src="${esc(u)}" alt="Seal photo ${idx + 1}" loading="lazy" /></a>`).join('')}</div>`
        : '';

      let actionHtml = '';
      if (j.nextStatus) {
        const photoInput = j.nextStatus === 'picked_up'
          ? `<div class="field">
              <label for="file-${esc(j.bookingId)}">Seal / bag photos (JPEG, PNG, WebP · up to 5 MB)</label>
              <div class="job-inline-form">
                <input id="file-${esc(j.bookingId)}" type="file" accept="image/jpeg,image/png,image/webp" multiple capture="environment" data-cap-file="${esc(j.bookingId)}" style="font-size:.82rem" />
              </div>
            </div>`
          : '';
        actionHtml = `
          ${photosHtml}
          ${photoInput}
          <div class="job-inline-form">
            <button type="button" class="btn btn--primary btn--sm" data-cap-next="${esc(j.bookingId)}" data-next-status="${esc(j.nextStatus)}">
              <span>${NEXT_LABEL[j.nextStatus] || j.nextStatus}</span>
            </button>
            <a href="${mapsUrl}" target="_blank" rel="noopener" class="btn btn--ghost-dark btn--sm"><span>Directions</span></a>
          </div>`;
      } else if (j.status === 'arrived') {
        actionHtml = `
          ${photosHtml}
          <form class="job-inline-form" data-cap-handover="${esc(j.bookingId)}">
            <div class="field__row"><input type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="4-digit handover OTP" required aria-label="4-digit handover OTP" /></div>
            <button type="submit" class="btn btn--primary btn--sm"><svg class="ic"><use href="#i-check"/></svg><span>Verify &amp; Deliver</span></button>
            <button type="button" class="btn btn--ghost-dark btn--sm" data-cap-scan="${esc(j.bookingId)}"><span>Scan QR</span></button>
          </form>
          <div class="qr-scan-box" id="scan-${esc(j.bookingId)}" hidden></div>
          ${j.handoverLocked ? '<p class="field-error" style="min-height:0">Handover locked after 5 wrong OTPs — ask admin to unlock.</p>' : ''}
          <p class="field-error" id="err-${esc(j.bookingId)}" aria-live="polite" style="min-height:0"></p>`;
      } else {
        actionHtml = `${photosHtml}<span class="muted small">${j.status === 'delivered' ? 'Handover completed.' : 'Booking cancelled.'}</span>`;
      }

      return `
        <article class="job-card">
          <div class="job-card__top">
            <span class="job-card__id">${esc(j.bookingId)}</span>
            <span class="status-pill${pillCls}">${esc(STATUS_LABEL[j.status] || j.status)}</span>
          </div>
          <p class="job-card__route">${esc(j.pickup.name)} → ${esc(j.drop.name)}</p>
          <div class="job-card__meta">
            <div><span>Customer</span><b>${esc(j.customer ? j.customer.name : '—')}</b>${custPhone ? ` · <a href="tel:+91${esc(custPhone)}" class="link-btn">${esc(fmtPhone(custPhone))}</a>` : ''}</div>
            <div><span>Pickup time</span><b>${esc(fmtTime(j.pickupTime))}</b></div>
            <div><span>Vehicle · Locker</span><b>${j.vehicle ? esc(j.vehicle.code) : '—'}${j.locker ? ' · ' + esc(j.locker) : ''}</b></div>
            <div><span>Seal · Bags</span><b>${esc(j.sealNumber || '—')} · ${j.bags} (${j.weightKg} kg)</b></div>
            <div><span>Service</span><b>${esc(SERVICE_NAMES[j.serviceType] || j.serviceType)}</b></div>
            <div><span>Total · Payment</span><b>${inr(j.price && j.price.total)} · ${esc(payTxt)}</b></div>
          </div>
          <div class="job-card__actions">${actionHtml}</div>
        </article>`;
    }).join('');
  }

  async function refreshJobs(silent = false) {
    try {
      const d = await HM.api('/captain/jobs', { silent });
      state.vehicles = d.vehicles || [];
      state.jobs = d.jobs || [];
      renderVehicles();
      renderJobs();
    } catch (e) {
      if (!silent) toast(e.message, 'err');
    }
  }

  /* ---------- GPS Broadcasting ---------- */
  function setGpsUi(live, text) {
    const pill = $('#cap-gps-pill');
    const stateEl = $('#cap-gps-state');
    const metaEl = $('#cap-gps-meta');
    const btn = $('#cap-gps-toggle');
    pill.classList.toggle('is-live', live);
    stateEl.textContent = live ? 'Broadcasting live' : 'GPS idle';
    if (text) metaEl.textContent = text;
    $('span', btn).textContent = live ? 'Stop live GPS' : 'Start live GPS';
  }

  async function sendLocationPing(lat, lng, speed = 0, heading = 0) {
    if (!state.selectedVehicle) return;
    const d = await HM.api(`/vehicles/${encodeURIComponent(state.selectedVehicle)}/location`, {
      method: 'POST',
      body: { lat, lng, speed, heading }
    });
    const at = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setGpsUi(state.watchId !== null, `${state.selectedVehicle} @ ${lat.toFixed(4)}, ${lng.toFixed(4)} · ${at} · notified ${d.notifiedBookings} booking(s)`);
    return d;
  }

  function stopGps() {
    if (state.watchId !== null) {
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
    }
    setGpsUi(false, 'GPS stopped. Click Start live GPS to resume.');
  }

  function toggleGps() {
    if (state.watchId !== null) return stopGps();
    if (!('geolocation' in navigator)) {
      toast('Geolocation is not supported in this browser.', 'err');
      return;
    }
    if (!window.isSecureContext) {
      toast('GPS requires https:// or http://localhost.', 'err');
      return;
    }
    setGpsUi(true, 'Waiting for GPS fix…');
    state.watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const now = Date.now();
        if (now - state.lastSentAt < 4000) return;
        state.lastSentAt = now;
        const speedKmh = pos.coords.speed ? Math.max(0, Math.round(pos.coords.speed * 3.6)) : 0;
        const heading = Number.isFinite(pos.coords.heading) && pos.coords.heading >= 0 ? Math.round(pos.coords.heading) : 0;
        try {
          await sendLocationPing(pos.coords.latitude, pos.coords.longitude, speedKmh, heading);
        } catch (e) {
          toast(e.message, 'err');
        }
      },
      (err) => {
        toast(`GPS error: ${err.message}`, 'err');
        stopGps();
      },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
    );
  }

  /* ---------- Event Wiring ---------- */
  $('#cap-refresh').addEventListener('click', () => refreshJobs(false));
  $('#cap-lockers-refresh').addEventListener('click', () => loadLockers());
  $('#cap-vehicle-select').addEventListener('change', (e) => {
    state.selectedVehicle = e.target.value;
    loadLockers();
  });
  $('#cap-gps-toggle').addEventListener('click', toggleGps);
  $('#cap-gps-ping').addEventListener('click', async () => {
    const btn = $('#cap-gps-ping');
    busy(btn, true, 'Pinging…');
    try {
      // Coimbatore Junction hub coordinates + tiny jitter for quick desktop verification
      const lat = 10.9965 + (Math.random() - 0.5) * 0.004;
      const lng = 76.9667 + (Math.random() - 0.5) * 0.004;
      const d = await sendLocationPing(lat, lng, 24, 300);
      toast(`Sent test ping for ${d.vehicle} (${d.notifiedBookings} live tracker(s) notified).`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      busy(btn, false);
    }
  });

  $$('[data-cap-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      state.tab = tabBtn.dataset.capTab;
      $$('[data-cap-tab]').forEach((b) => b.classList.toggle('is-active', b === tabBtn));
      renderJobs();
    });
  });

  $('#cap-jobs').addEventListener('change', async (e) => {
    const input = e.target.closest('[data-cap-file]');
    if (!input || !input.files || !input.files.length) return;
    const id = input.dataset.capFile;
    const files = Array.from(input.files).slice(0, 5);
    input.disabled = true;
    let uploaded = 0;
    try {
      for (const file of files) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
          toast(`Skipped ${file.name}: use JPEG, PNG, or WebP.`, 'err');
          continue;
        }
        const res = await fetch(`${HM.API_BASE}/api/captain/bookings/${encodeURIComponent(id)}/photos`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': file.type, Accept: 'application/json' },
          body: file
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error && data.error.message) || `Upload failed (${res.status})`);
        uploaded++;
      }
      if (uploaded) {
        toast(`Uploaded ${uploaded} seal photo${uploaded > 1 ? 's' : ''} for ${id}.`, 'ok');
        await refreshJobs(true);
      }
    } catch (ex) {
      toast(ex.message || 'Photo upload failed.', 'err');
    } finally {
      input.disabled = false;
      input.value = '';
    }
  });

  let activeScanner = null;
  function stopScanner() {
    if (!activeScanner) return;
    clearInterval(activeScanner.timer);
    if (activeScanner.stream) activeScanner.stream.getTracks().forEach((t) => t.stop());
    if (activeScanner.box) {
      activeScanner.box.innerHTML = '';
      activeScanner.box.hidden = true;
    }
    activeScanner = null;
  }

  $('#cap-jobs').addEventListener('click', async (e) => {
    const scanBtn = e.target.closest('[data-cap-scan]');
    if (scanBtn) {
      const id = scanBtn.dataset.capScan;
      if (activeScanner && activeScanner.id === id) { stopScanner(); return; }
      stopScanner();
      if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        toast('Camera QR scanning is not supported in this browser. Enter the 4-digit OTP.', 'info', 4500);
        return;
      }
      const box = $(`#scan-${id}`);
      const form = $(`[data-cap-handover="${id}"]`);
      const otpInput = $('input', form);
      try {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const video = document.createElement('video');
        video.setAttribute('playsinline', '');
        video.muted = true;
        video.srcObject = stream;
        await video.play();
        box.innerHTML = '';
        box.appendChild(video);
        box.hidden = false;
        const timer = setInterval(async () => {
          try {
            const codes = await detector.detect(video);
            for (const c of codes) {
              const raw = String(c.rawValue || '').trim();
              const m = raw.match(/^(HM-[A-Z0-9]{4,8}):(\d{4})$/i);
              if (m) {
                if (m[1].toUpperCase() !== id.toUpperCase()) {
                  toast(`QR belongs to ${m[1].toUpperCase()}, not ${id}.`, 'err');
                  return;
                }
                otpInput.value = m[2];
                stopScanner();
                form.requestSubmit();
                return;
              }
            }
          } catch (err) { /* frame decode skipped */ }
        }, 350);
        activeScanner = { id, stream, timer, box };
      } catch (err) {
        stopScanner();
        toast('Could not open camera for QR scan. Enter the 4-digit OTP manually.', 'err');
      }
      return;
    }

    const btn = e.target.closest('[data-cap-next]');
    if (!btn) return;
    const id = btn.dataset.capNext;
    const status = btn.dataset.nextStatus;
    const body = { status };
    busy(btn, true, 'Updating…');
    try {
      await HM.api(`/captain/bookings/${encodeURIComponent(id)}/status`, { method: 'PATCH', body });
      toast(`${id} → ${STATUS_LABEL[status] || status}`, 'ok');
      await refreshJobs(true);
    } catch (ex) {
      toast(ex.message, 'err');
      busy(btn, false);
    }
  });

  $('#cap-jobs').addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-cap-handover]');
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.capHandover;
    const input = $('input', form);
    const btn = $('button[type="submit"]', form);
    const errEl = $(`#err-${id}`);
    const otp = input.value.trim();
    errEl.textContent = '';
    if (!/^\d{4}$/.test(otp)) {
      errEl.textContent = 'Enter the 4-digit handover OTP.';
      input.focus();
      return;
    }
    busy(btn, true, 'Verifying…');
    try {
      const d = await HM.api(`/captain/bookings/${encodeURIComponent(id)}/handover`, {
        method: 'POST',
        body: { otp },
        silent: true
      });
      toast(d.message || `${id} delivered!`, 'ok');
      await refreshJobs(true);
    } catch (ex) {
      errEl.textContent = ex.message;
      busy(btn, false);
    }
  });

  HM.ops.mountAuthGate({
    authEl: $('#ops-auth'),
    appEl: $('#ops-app'),
    userEl: $('#ops-user'),
    logoutBtn: $('#ops-logout'),
    roles: ['captain', 'admin'],
    title: 'Captain sign in',
    subtitle: 'Enter your registered captain mobile number to manage pickups and stream live GPS.',
    hintHtml: '<b>Demo accounts (with <code>SMS_PROVIDER=console</code>):</b><br>Captain Van/Truck: <code>9000000002</code> · Captain Bike/Auto: <code>9000000003</code> · Admin: <code>9000000001</code>',
    onReady: (user) => {
      $('#cap-admin-link').hidden = user.role !== 'admin';
      refreshJobs(false);
      clearInterval(state.pollTimer);
      state.pollTimer = setInterval(() => {
        if (!document.hidden) refreshJobs(true);
      }, 20000);
    }
  });
})();
