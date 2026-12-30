/* ==========================================================================
   HoldMate — captain.js
   The captain console (phone first). Shows only the jobs on this captain's
   vehicles and walks through one job at a time: at pickup, seal and photo,
   in locker, on the way, at drop-off, OTP or QR handover. Location sharing
   sends the vehicle's position while the captain drives. The server checks
   every step again (captains can only touch their own vehicle's jobs).
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (s, el) => (el || document).querySelector(s);
  const esc = HM.esc;
  const F = HM.quote.fmt;
  const STEPS = [['arrive', 'At pickup'], ['seal', 'Seal and photo'], ['locker', 'In locker'], ['road', 'On the way'], ['drop', 'At drop-off'], ['handover', 'Handover']];
  const STATUS = { booked: 'Booked', picked_up: 'Picked up', in_locker: 'In locker', on_the_way: 'On the way', arrived: 'At drop-off', delivered: 'Delivered', cancelled: 'Cancelled' };
  let me = null;
  let vehicles = [];
  let jobs = [];
  let currentId = null;

  /* ---------- Guard: captains (and admins checking in) only ---------- */
  HM.auth.ready.then((u) => {
    if (!u) { location.replace('/login.html?staff=1&redirect=' + encodeURIComponent('/captain.html')); return; }
    if (u.role !== 'captain' && u.role !== 'admin') { location.replace('/dashboard.html'); return; }
    me = u;
    start();
  });
  $('#signout').addEventListener('click', async () => { stopGps(); await HM.auth.logout(); location.href = '/'; });

  /* ---------- Jobs ---------- */
  async function load() {
    try {
      const d = await HM.api('/captain/jobs', { silent: true });
      vehicles = d.vehicles || [];
      jobs = (d.jobs || []).sort((a, b) => new Date(a.pickupTime) - new Date(b.pickupTime));
      $('#cap-vehicles').textContent = vehicles.length ? `Driving ${vehicles.map((v) => v.code).join(' or ')}` : 'No vehicle assigned yet';
      $('#cap-hello').textContent = `Hello, ${(me.name || 'Captain').replace(/^Captain\s+/i, '')}`;
      renderGpsChoice();
      renderList();
      if (currentId) renderJob();
    } catch (err) {
      $('#jobs').innerHTML = `<p class="notice notice--error">${esc(err.message)}</p>`;
    }
  }

  const nextLabel = (j) => ({ booked: arrivedLocally(j.bookingId) ? 'Seal and photograph the bags' : 'Go to the pickup', picked_up: 'Put the bags in the locker', in_locker: 'Start the drive', on_the_way: 'Mark arrival at drop-off', arrived: 'Hand over with the OTP' }[j.status] || '');

  function renderList() {
    const box = $('#jobs');
    if (!jobs.length) {
      box.innerHTML = `<div class="empty"><img class="empty__art" src="/assets/empty-bags.svg" alt="" width="132" height="88" /><p class="empty__title">No jobs right now</p><p class="empty__text">New jobs show up here as soon as HQ assigns them to your vehicle. Keep this page open.</p></div>`;
      return;
    }
    box.innerHTML = jobs.map((j) => `
      <button type="button" class="job" data-job="${esc(j.bookingId)}">
        <span class="job__top"><span class="job__id">${esc(j.bookingId)}</span><span class="badge badge--${esc(j.status)}">${esc(STATUS[j.status] || j.status)}</span></span>
        <span class="job__route">${esc(j.pickup && j.pickup.name)} to ${esc(j.drop && j.drop.name)}</span>
        <span class="job__meta">Pickup ${esc(F.fmtWhen(j.pickupTime))}, drop-off ${esc(F.fmtWhen(j.dropTime))}${j.vehicle ? `, ${esc(j.vehicle.code)}` : ''}</span>
        <span class="job__next">${esc(nextLabel(j))}</span>
      </button>`).join('');
  }
  $('#jobs').addEventListener('click', (e) => { const b = e.target.closest('[data-job]'); if (b) openJob(b.dataset.job); });
  $('#refresh').addEventListener('click', load);

  function openJob(id) {
    currentId = id;
    $('#view-list').hidden = true;
    $('#view-job').hidden = false;
    renderJob();
    window.scrollTo(0, 0);
  }
  $('#back').addEventListener('click', () => { currentId = null; $('#view-job').hidden = true; $('#view-list').hidden = false; renderList(); });

  /* "At pickup" is the captain's own check-in; it is kept on this phone only */
  const arrivedKey = (id) => `hm_cap_arrived_${id}`;
  const arrivedLocally = (id) => { try { return sessionStorage.getItem(arrivedKey(id)) === '1'; } catch (e) { return false; } };

  function stepIndex(j) {
    return { booked: arrivedLocally(j.bookingId) ? 1 : 0, picked_up: 2, in_locker: 3, on_the_way: 4, arrived: 5, delivered: 6 }[j.status] ?? 0;
  }

  function renderJob() {
    const j = jobs.find((x) => x.bookingId === currentId);
    if (!j) {
      $('#step-panel').innerHTML = '<p class="notice notice--warn">This job is no longer on your list. HQ may have moved it to another vehicle.</p>';
      return;
    }
    const cust = j.customer || {};
    $('#job-title').textContent = j.bookingId;
    $('#job-status').textContent = STATUS[j.status] || j.status;
    $('#job-from').textContent = j.pickup ? j.pickup.name : '';
    $('#job-to').textContent = j.drop ? j.drop.name : '';
    $('#job-pickup').textContent = `Pickup ${F.fmtWhen(j.pickupTime)}`;
    $('#job-drop').textContent = `Drop-off ${F.fmtWhen(j.dropTime)}${j.dropWindow ? `, ${j.dropWindow === 'exact' ? 'within 10 min' : j.dropWindow === '1hr' ? 'within 1 hour' : 'within 30 min'}` : ''}`;
    $('#job-facts').innerHTML = [
      ['Customer', cust.name], ['Bags', `${j.bags} bag${j.bags === 1 ? '' : 's'}, about ${j.weightKg} kg`],
      ['Seal', j.sealNumber], ['Locker', j.locker], ['Vehicle', j.vehicle && j.vehicle.code],
      ['Receiver', j.dropContact ? `${j.dropContact.name} (${j.dropContact.phone})` : '']
    ].filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
    const notes = [j.dropInstructions && `Drop-off note: ${j.dropInstructions}`, j.notes && `Customer note: ${j.notes}`].filter(Boolean);
    $('#job-notes').hidden = !notes.length;
    $('#job-notes').textContent = notes.join(' ');
    const call = $('#call-customer');
    call.hidden = !cust.phone;
    if (cust.phone) call.href = `tel:+91${cust.phone}`;
    const target = ['booked'].includes(j.status) ? j.pickup : j.drop;
    $('#maps-link').href = target ? `https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lng}` : '#';

    const idx = stepIndex(j);
    $('#steps').innerHTML = STEPS.map(([, label], i) => `<li class="${i < idx ? 'is-done' : i === idx ? 'is-now' : ''}"${i === idx ? ' aria-current="step"' : ''}>${label}</li>`).join('');
    renderStep(j, idx);
  }

  /* ---------- Step panels ---------- */
  function renderStep(j, idx) {
    const p = $('#step-panel');
    if (j.status === 'cancelled') { p.innerHTML = '<h2>This job was cancelled</h2><p class="muted">HQ cancelled it. You don\'t need to do anything.</p>'; return; }
    if (j.status === 'delivered' || idx >= 6) {
      p.innerHTML = `<img class="done-art" src="/assets/empty-bags.svg" alt="" width="160" height="107" /><h2>Delivered</h2><p class="muted">Handed over with the customer's OTP. Locker ${esc(j.locker || '')} is free again.</p><button type="button" class="btn btn--block" data-back>Back to jobs</button>`;
      return;
    }
    const views = [
      () => `<h2>Go to the pickup</h2><p>Meet the customer at <b>${esc(j.pickup.name)}</b> at ${esc(F.fmtWhen(j.pickupTime))}.</p><button type="button" class="btn btn--block" data-do="arrive">I'm at the pickup</button>`,
      () => `<h2>Seal and photograph the bags</h2><p>Put the seal on each bag, then take a photo that shows the seal number.</p>
        <div class="fld photo-pick"><label for="ph-file">Photos (${(j.photos || []).length} uploaded)</label><input id="ph-file" type="file" accept="image/*" capture="environment" multiple /></div>
        ${(j.photos || []).length ? `<div class="photos">${j.photos.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Seal photo" loading="lazy" /></a>`).join('')}</div>` : ''}
        <div class="fld seal-check"><label for="seal-in">Seal number on the bag</label><input id="seal-in" autocomplete="off" placeholder="#HM-00000" /><span class="fld__hint">Type it from the seal to confirm it matches this booking.</span></div>
        <p class="fld__error" id="step-err" role="alert"></p>
        <button type="button" class="btn btn--block" data-do="picked_up">Bags sealed, mark as picked up</button>`,
      () => `<h2>Put the bags in the locker</h2><p>Lock them in <b>locker ${esc(j.locker || '')}</b> on ${esc(j.vehicle ? j.vehicle.code : 'your vehicle')}.</p><p class="fld__error" id="step-err" role="alert"></p><button type="button" class="btn btn--block" data-do="in_locker">Bags are in the locker</button>`,
      () => `<h2>Start the drive</h2><p>Head to <b>${esc(j.drop.name)}</b>. Drop-off is due ${esc(F.fmtWhen(j.dropTime))}.</p>${gpsOn ? '' : '<p class="notice notice--warn">Location sharing is off, so the customer can\'t follow you. Turn it on from your job list.</p>'}<p class="fld__error" id="step-err" role="alert"></p><button type="button" class="btn btn--block" data-do="on_the_way">I'm on my way</button>`,
      () => `<h2>At the drop-off?</h2><p>Tap when you reach <b>${esc(j.drop.name)}</b>. The customer gets told you're there.</p><p class="fld__error" id="step-err" role="alert"></p><button type="button" class="btn btn--block" data-do="arrived">I've arrived</button>`,
      () => `<h2>Hand over the bags</h2><p>Let the customer check the seal first. Then ask for their 4-digit OTP, or scan their QR pass. Don't hand over without a match.</p>
        <div class="fld" style="margin-top:14px"><label for="otp-in">Customer's OTP</label><input id="otp-in" class="otp-input" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="0000" /></div>
        <p class="fld__error" id="step-err" role="alert"></p>
        ${j.handoverLocked ? '<p class="notice notice--error">Too many wrong OTPs. Call HQ to unlock this handover.</p>' : ''}
        <button type="button" class="btn btn--block" data-do="handover"${j.handoverLocked ? ' disabled' : ''}>Check OTP and hand over</button>
        <button type="button" class="btn btn--secondary btn--block" data-do="scan"${j.handoverLocked ? ' disabled' : ''}>Scan QR pass instead</button>`
    ];
    p.innerHTML = views[idx]();
  }

  const normSeal = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^HM/, '');

  async function setStatus(j, status, btn) {
    btn.disabled = true;
    try {
      await HM.api(`/captain/bookings/${encodeURIComponent(j.bookingId)}/status`, { method: 'PATCH', body: { status }, silent: true });
      HM.toast(`${j.bookingId}: ${STATUS[status]}`);
      await load();
    } catch (err) {
      const e = $('#step-err'); if (e) e.textContent = err.message; else HM.toast(err.message, 'err');
      btn.disabled = false;
    }
  }

  async function handover(j, body, btn) {
    if (btn) btn.disabled = true;
    try {
      const d = await HM.api(`/captain/bookings/${encodeURIComponent(j.bookingId)}/handover`, { method: 'POST', body, silent: true });
      HM.toast(d.message || 'OTP matched. Hand over the bags.');
      await load();
    } catch (err) {
      const e = $('#step-err'); if (e) e.textContent = err.message;
      if (btn) btn.disabled = false;
      if (err.code === 'HANDOVER_LOCKED') load();
    }
  }

  $('#step-panel').addEventListener('click', async (e) => {
    if (e.target.closest('[data-back]')) { $('#back').click(); return; }
    const b = e.target.closest('[data-do]');
    if (!b) return;
    const j = jobs.find((x) => x.bookingId === currentId);
    if (!j) return;
    const act = b.dataset.do;
    if (act === 'arrive') {
      try { sessionStorage.setItem(arrivedKey(j.bookingId), '1'); } catch (err) { /* ignore */ }
      renderJob();
    } else if (act === 'picked_up') {
      const err = $('#step-err');
      if (!(j.photos || []).length) { err.textContent = 'Add at least one photo showing the seal.'; return; }
      if (j.sealNumber && normSeal($('#seal-in').value) !== normSeal(j.sealNumber)) {
        err.textContent = `That doesn't match this booking's seal (${j.sealNumber}). Check the seal, or call HQ if it's a different one.`;
        $('#seal-in').focus();
        return;
      }
      setStatus(j, 'picked_up', b);
    } else if (['in_locker', 'on_the_way', 'arrived'].includes(act)) {
      setStatus(j, act, b);
    } else if (act === 'handover') {
      const otp = ($('#otp-in').value || '').replace(/\D/g, '');
      if (otp.length !== 4) { $('#step-err').textContent = 'Enter the 4-digit OTP from the customer.'; return; }
      handover(j, { otp }, b);
    } else if (act === 'scan') {
      scanQr(j);
    }
  });

  /* Seal photos: shrink on the phone, then upload as a JPEG */
  async function shrink(file) {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.82));
    } catch (e) { return file; }
  }
  $('#step-panel').addEventListener('change', async (e) => {
    if (e.target.id !== 'ph-file') return;
    const j = jobs.find((x) => x.bookingId === currentId);
    const files = Array.from(e.target.files || []);
    if (!j || !files.length) return;
    const err = $('#step-err');
    err.textContent = 'Uploading';
    let bearer = '';
    try { bearer = sessionStorage.getItem('hm_bearer') || ''; } catch (ex) { /* ignore */ }
    for (const f of files) {
      const blob = await shrink(f);
      const res = await fetch(`${HM.API_BASE}/api/captain/bookings/${encodeURIComponent(j.bookingId)}/photos`, {
        method: 'POST', credentials: 'include', body: blob,
        headers: { 'Content-Type': blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg', Accept: 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(HM.sessionId ? { 'X-HM-Session': HM.sessionId } : {}) }
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { err.textContent = (d.error && d.error.message) || 'Photo upload failed. Try again.'; return; }
      j.photos = d.photos || j.photos;
    }
    renderJob();
    HM.toast('Photo saved to the booking.');
  });

  /* QR pass scanning (phones with BarcodeDetector); typing the OTP always works */
  let scanStream = null;
  async function scanQr(j) {
    const dlg = $('#dlg-scan');
    const msg = $('#scan-msg');
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) {
      msg.textContent = "This phone can't scan QR codes in the browser. Type the customer's 4-digit OTP instead.";
      dlg.showModal();
      return;
    }
    dlg.showModal();
    try {
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      const video = $('#scan-video');
      video.srcObject = scanStream;
      await video.play();
      const tick = async () => {
        if (!dlg.open) return;
        const codes = await detector.detect(video).catch(() => []);
        const hit = codes.map((c) => c.rawValue).find((v) => String(v).toUpperCase().startsWith('HOLDMATE|'));
        if (hit) { dlg.close(); handover(j, { qrToken: hit }); return; }
        setTimeout(tick, 350);
      };
      tick();
    } catch (err) {
      msg.textContent = "The camera didn't start. Allow camera access, or type the OTP instead.";
    }
  }
  $('#dlg-scan').addEventListener('close', () => { if (scanStream) { scanStream.getTracks().forEach((t) => t.stop()); scanStream = null; } });

  /* ---------- Location sharing ---------- */
  let gpsOn = false;
  let watchId = null;
  let lastSent = 0;
  let lastPos = null;
  let wakeLock = null;
  const gpsVehicle = () => {
    let saved = null;
    try { saved = localStorage.getItem('hm_cap_vehicle'); } catch (e) { /* ignore */ }
    return (vehicles.find((v) => v.code === saved) || vehicles[0] || {}).code || null;
  };
  function renderGpsChoice() {
    const sub = $('#gps-sub');
    if (!vehicles.length) { $('#gps-btn').disabled = true; sub.textContent = 'HQ hasn\'t given you a vehicle yet.'; return; }
    $('#gps-btn').disabled = false;
    if (vehicles.length > 1 && !gpsOn) {
      sub.innerHTML = `<label class="small" for="gps-veh">Sharing for</label> <select id="gps-veh" class="select" style="min-height:38px;max-width:180px">${vehicles.map((v) => `<option value="${esc(v.code)}"${v.code === gpsVehicle() ? ' selected' : ''}>${esc(v.code)}</option>`).join('')}</select>`;
    } else if (!gpsOn) sub.textContent = 'Turn it on while you drive so customers and HQ can follow you.';
  }
  document.addEventListener('change', (e) => { if (e.target.id === 'gps-veh') { try { localStorage.setItem('hm_cap_vehicle', e.target.value); } catch (err) { /* ignore */ } } });

  const metres = (a, b) => {
    const R = 6371000; const toR = (d) => (d * Math.PI) / 180;
    const dLat = toR(b.lat - a.lat); const dLng = toR(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  };

  async function send(pos) {
    const code = gpsVehicle();
    if (!code) return;
    const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    const now = Date.now();
    if (lastPos && now - lastSent < 10000 && metres(lastPos, here) < 30) return; // every 10 s or 30 m
    lastSent = now;
    lastPos = here;
    const body = { lat: here.lat, lng: here.lng };
    if (pos.coords.speed != null && pos.coords.speed >= 0) body.speed = Math.min(200, Math.round(pos.coords.speed * 3.6));
    if (pos.coords.heading != null && !Number.isNaN(pos.coords.heading)) body.heading = Math.round(pos.coords.heading) % 360;
    try {
      await HM.api(`/vehicles/${encodeURIComponent(code)}/location`, { method: 'POST', body, silent: true });
      $('#gps-sub').textContent = `Sharing ${code}, last sent ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}.`;
    } catch (err) { $('#gps-sub').textContent = err.message; }
  }

  async function startGps() {
    if (!navigator.geolocation) { HM.toast('This phone can\'t share location from the browser.', 'err'); return; }
    gpsOn = true;
    $('#gps').classList.add('is-on');
    $('#gps-title').textContent = 'Sharing your location';
    $('#gps-btn').textContent = 'Stop sharing';
    $('#gps-btn').setAttribute('aria-pressed', 'true');
    $('#gps-sub').textContent = `Finding you for ${gpsVehicle()}`;
    watchId = navigator.geolocation.watchPosition(send, (err) => {
      $('#gps-sub').textContent = err.code === 1 ? 'Location permission was blocked. Allow it in your browser settings.' : "We can't get your location right now.";
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* screen may still sleep */ }
  }
  function stopGps() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    gpsOn = false;
    lastPos = null;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    $('#gps').classList.remove('is-on');
    $('#gps-title').textContent = 'Location sharing is off';
    $('#gps-btn').textContent = 'Start sharing';
    $('#gps-btn').setAttribute('aria-pressed', 'false');
    renderGpsChoice();
  }
  $('#gps-btn').addEventListener('click', () => (gpsOn ? stopGps() : startGps()));
  document.addEventListener('visibilitychange', async () => {
    if (gpsOn && document.visibilityState === 'visible' && 'wakeLock' in navigator) { try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* ignore */ } }
  });

  /* ---------- Live updates ---------- */
  let reloadTimer = null;
  const reload = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(load, 300); };
  function startLive() {
    HM.live.on('sync:booking_assigned', (p) => {
      HM.toast(p && p.reassignedAway ? `${p.bookingId} was moved to another vehicle.` : `New job: ${p && p.bookingId ? p.bookingId : ''}`);
      reload();
    });
    HM.live.on('sync:update', reload);
    HM.live.on('sync:fleet_updated', reload);
    HM.live.on('admin:notice', (n) => HM.toast(`${n.title}: ${n.message}`, n.severity === 'critical' ? 'err' : 'ok', 8000));
    HM.live.on('account:role', (p) => { if (p && p.role !== 'captain') location.reload(); });
    HM.live.onStatus((on) => { $('#live-dot').hidden = !on; });
    HM.live.start();
  }

  function start() {
    load();
    startLive();
  }
})();
