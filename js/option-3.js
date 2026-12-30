/* ==========================================================================
   HoldMate — option-3.js
   Homepage option 3 (station board). Same booking logic as the main homepage:
   places from /api/places, prices from /api/quote (one per weight range),
   tracking from /api/track/:id, and the same hand-off to the dashboard.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (sel) => document.querySelector(sel);
  const RANGES = HM.WEIGHT_RANGES;
  const HOUR = 3600000;
  const FALLBACK_KM = 5;

  const state = { from: '', to: '', pickup: null, drop: null, range: 'bike', places: [], quotes: {} };
  const el = {
    form: $('#book'), from: $('#b-from'), to: $('#b-to'), pickup: $('#b-pickup'), drop: $('#b-drop'), range: $('#b-range'),
    price: $('#b-price'), stateText: $('#b-state'), msg: $('#b-msg'), zone: $('#b-zone'), campus: $('#b-campus'),
    rows: $('#rows'), rowsNote: $('#rows-note')
  };

  /* ---------- Helpers ---------- */
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const durationLabel = (h) => (h < 24 ? plural(h, 'hour') : plural(Math.floor(h / 24), 'day') + (h % 24 ? ' ' + plural(h % 24, 'hour') : ''));
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fromLocalInput = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
  const holdHours = () => (state.pickup && state.drop ? Math.max(1, Math.ceil((state.drop - state.pickup) / HOUR)) : 4);
  const placeByName = (n) => state.places.find((p) => p.name === n) || null;
  const fmtClock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fmtWhen = (d) => { const t = new Date(d); return Number.isNaN(t.getTime()) ? '' : t.toLocaleString('en-IN', { day: 'numeric', month: 'short' }) + ', ' + fmtClock(t); };
  const fmtLate = (min) => (min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : plural(Math.floor(min / 1440), 'day'));

  /* Station clock in the top bar (the visitor's own time) */
  const clock = document.querySelector('[data-clock]');
  if (clock) { const tick = () => { clock.textContent = fmtClock(new Date()); }; tick(); setInterval(tick, 15000); }

  /* Campus QR links carry through to the booking */
  const qs = new URLSearchParams(window.location.search);
  const campus = { college: (qs.get('college') || '').trim().toUpperCase().slice(0, 24), coupon: (qs.get('coupon') || '').trim().toUpperCase().slice(0, 32) };
  if (campus.college || campus.coupon) {
    el.campus.hidden = false;
    el.campus.textContent = campus.coupon ? `Campus code ${campus.coupon} will be applied when you book.` : `Campus pickup for ${campus.college}.`;
  }

  /* ---------- Weight ranges: board select + rows ---------- */
  el.range.innerHTML = RANGES.map((r) => `<option value="${r.id}">${r.label}</option>`).join('');
  el.rows.insertAdjacentHTML('beforeend', RANGES.map((r) => `
    <button type="button" class="wrow" data-range="${r.id}" aria-pressed="${r.id === state.range}">
      ${HM.vehicleSvg(r.vehicle)}
      <span class="wrow__w">${r.label}</span>
      <span class="wrow__v">${r.name}</span>
      <span class="wrow__f">${r.bagsNote}. ${r.fits}.</span>
      <span class="wrow__p" data-price-for="${r.id}">₹ ...</span>
    </button>`).join(''));

  function selectRange(id) {
    state.range = id;
    el.range.value = id;
    $('#b-vehicle').textContent = `${HM.rangeById(id).name} comes`;
    el.rows.querySelectorAll('.wrow').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === id)));
    renderBoard();
  }
  el.range.addEventListener('change', () => selectRange(el.range.value));
  el.rows.addEventListener('click', (e) => { const b = e.target.closest('[data-range]'); if (b) selectRange(b.dataset.range); });

  /* ---------- Times ---------- */
  function setTimes(p, d) {
    state.pickup = p; state.drop = d;
    el.pickup.value = toLocalInput(p); el.drop.value = toLocalInput(d);
    el.pickup.min = toLocalInput(new Date());
    el.drop.min = toLocalInput(new Date(p.getTime() + HOUR));
    el.drop.max = toLocalInput(new Date(p.getTime() + 48 * HOUR));
  }
  (function () {
    const p = new Date(Date.now() + 30 * 60000);
    p.setSeconds(0, 0);
    p.setMinutes(p.getMinutes() <= 30 ? 30 : 60);
    setTimes(p, new Date(p.getTime() + 4 * HOUR));
  })();
  function scheduleProblem() {
    if (!state.pickup || !state.drop) return 'Choose pickup and drop-off times.';
    if (state.pickup.getTime() < Date.now() - 5 * 60000) return 'That pickup time has passed. Choose a later one.';
    const diff = state.drop - state.pickup;
    if (diff <= 0) return 'Drop-off has to be after pickup.';
    if (diff < 55 * 60000) return 'Drop-off has to be at least 1 hour after pickup.';
    if (diff > 48 * HOUR) return 'We hold bags for up to 48 hours. Choose an earlier drop-off.';
    return '';
  }
  el.pickup.addEventListener('change', () => {
    const p = fromLocalInput(el.pickup.value);
    if (!p) { state.pickup = null; requestQuotes(); return; }
    const keep = state.pickup && state.drop ? state.drop - state.pickup : 4 * HOUR;
    setTimes(p, new Date(p.getTime() + Math.min(Math.max(keep, HOUR), 48 * HOUR)));
    requestQuotes();
  });
  el.drop.addEventListener('change', () => { state.drop = fromLocalInput(el.drop.value); requestQuotes(); });

  /* ---------- Places ---------- */
  function fillPlaces(data) {
    state.places = (data && Array.isArray(data.places)) ? data.places : [];
    if (data && data.radiusKm) document.querySelectorAll('[data-radius]').forEach((n) => { n.textContent = data.radiusKm; });
    if (!state.places.length) {
      el.from.innerHTML = el.to.innerHTML = '<option value="">Unavailable</option>';
      el.msg.textContent = "We couldn't load pickup places. Refresh the page or call +91 93619 85853.";
      return;
    }
    const opts = state.places.map((p) => `<option value="${HM.esc(p.name)}">${HM.esc(p.name)}</option>`).join('');
    el.from.innerHTML = opts;
    el.to.innerHTML = '<option value="">Choose</option>' + opts;
    state.from = state.places[0].name;
    el.from.value = state.from;
  }
  el.from.addEventListener('change', () => { state.from = el.from.value; requestQuotes(); });
  el.to.addEventListener('change', () => { state.to = el.to.value; requestQuotes(); });

  /* ---------- Quotes ---------- */
  let seq = 0; let timer = null;
  function requestQuotes() { clearTimeout(timer); timer = setTimeout(fetchQuotes, 180); }
  async function fetchQuotes() {
    const mine = ++seq;
    const problem = scheduleProblem();
    if (problem) { state.quotes = {}; renderRows(); renderBoard(problem); return; }
    const from = placeByName(state.from); const to = placeByName(state.to);
    const base = { serviceType: 'standard', hours: holdHours(), pickupTime: state.pickup.toISOString(), dropTime: state.drop.toISOString() };
    if (from && to) { base.pickup = { lat: from.lat, lng: from.lng }; base.drop = { lat: to.lat, lng: to.lng }; } else base.distanceKm = FALLBACK_KM;
    const res = await Promise.all(RANGES.map((r) =>
      HM.api('/quote', { method: 'POST', body: { ...base, bags: r.bags, weightKg: r.weightKg }, silent: true }).then((d) => d.quote).catch(() => null)));
    if (mine !== seq) return;
    state.quotes = {};
    RANGES.forEach((r, i) => { state.quotes[r.id] = res[i]; });
    renderRows();
    renderBoard();
  }
  function renderRows() {
    RANGES.forEach((r) => {
      const q = state.quotes[r.id];
      const slot = el.rows.querySelector(`[data-price-for="${r.id}"]`);
      if (slot) slot.textContent = q ? HM.rupees(q.price.total) : '₹ ...';
    });
    el.rowsNote.textContent = state.to
      ? `Starting prices from ${state.from} to ${state.to}, held for ${durationLabel(holdHours())}.`
      : `Starting prices for a ${FALLBACK_KM} km trip, held for ${durationLabel(holdHours())}.`;
  }
  function renderBoard(problem) {
    el.zone.hidden = true;
    if (problem) { el.price.textContent = '₹ ...'; el.stateText.textContent = 'Check times'; el.msg.textContent = problem; return; }
    const q = state.quotes[state.range];
    const r = HM.rangeById(state.range);
    if (!q) { el.price.textContent = '₹ ...'; el.stateText.textContent = 'Checking price'; return; }
    el.price.textContent = HM.rupees(q.price.total);
    if (state.to) {
      el.stateText.textContent = 'Ready to book';
      el.msg.textContent = `${r.name}, ${q.distanceKm} km, bags held for ${durationLabel(q.hours || holdHours())}.`;
      if (q.zone && q.zone.allInside === false) {
        el.zone.hidden = false;
        el.zone.textContent = `One of these places is outside our ${q.zone.radiusKm} km area. Call +91 93619 85853 and we'll see what we can do.`;
      }
    } else {
      el.stateText.textContent = 'Choose a drop-off';
      el.msg.textContent = `Starting price for a ${FALLBACK_KM} km trip. Choose where to for yours.`;
    }
  }

  /* ---------- Book this pickup (same hand-off as the main homepage) ---------- */
  el.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.from || !state.to) { el.msg.textContent = 'Choose where your bags should go first.'; (state.from ? el.to : el.from).focus(); return; }
    const problem = scheduleProblem();
    if (problem) { el.msg.textContent = problem; (problem.startsWith('That pickup') ? el.pickup : el.drop).focus(); return; }
    const r = HM.rangeById(state.range);
    const draft = {
      from: placeByName(state.from), to: placeByName(state.to),
      pickupTime: state.pickup.toISOString(), dropTime: state.drop.toISOString(), hours: holdHours(),
      range: r.id, bags: r.bags, weightKg: r.weightKg,
      collegeCode: campus.college || null, couponCode: campus.coupon || null
    };
    try { sessionStorage.setItem('hm_booking_draft', JSON.stringify(draft)); } catch (err) { /* private mode */ }
    const q = new URLSearchParams({ from: state.from, to: state.to, pickup: toLocalInput(state.pickup), drop: toLocalInput(state.drop), hours: String(holdHours()), range: r.id });
    if (campus.college) q.set('college', campus.college);
    if (campus.coupon) q.set('coupon', campus.coupon);
    const target = '/dashboard.html#book?' + q.toString();
    const user = await HM.auth.ready.then(() => HM.auth.user).catch(() => null);
    window.location.href = user ? target : '/login.html?redirect=' + encodeURIComponent(target);
  });

  /* ---------- Track a bag: shown as a board entry ---------- */
  const STATUS = {
    booked: ['Booked', (t) => `A captain will come to ${t.pickup && t.pickup.name ? t.pickup.name : 'your pickup point'} at the pickup time.`],
    picked_up: ['Picked up', () => 'Your bags are sealed and with the captain.'],
    in_locker: ['Held', () => 'Your bags are locked in at the hub or on the vehicle.'],
    on_the_way: ['On the way', (t) => `Heading to ${t.drop && t.drop.name ? t.drop.name : 'the drop point'}.`],
    arrived: ['Arrived', () => 'The captain is at the drop point. Share your 4-digit OTP to get your bags.'],
    delivered: ['Delivered', () => 'Handed over with your OTP.'],
    cancelled: ['Cancelled', () => 'This booking was cancelled.']
  };
  const STEPS = [['booked', 'Booked'], ['picked_up', 'Picked up'], ['in_locker', 'Held'], ['on_the_way', 'On the way'], ['arrived', 'Arrived'], ['delivered', 'Delivered']];
  const tf = $('#track-form'); const ti = $('#track-id'); const te = $('#track-err'); const tout = $('#track-result'); const tb = $('#track-btn');

  function renderTrack(t) {
    const [title, say] = STATUS[t.status] || [t.status, () => ''];
    const idx = STEPS.findIndex(([k]) => k === t.status);
    const live = !['delivered', 'cancelled'].includes(t.status);
    let status = title;
    if (t.dropSla && t.dropSla.status === 'overdue') status += `, ${fmtLate(t.dropSla.overdueMinutes)} late`;
    else if (live && t.eta && t.eta.minutes > 0) status += `, ${t.eta.minutes} min`;
    const extra = [t.sealNumber ? `Seal ${t.sealNumber}` : '', t.locker ? `Locker ${t.locker}` : ''].filter(Boolean).join(', ');
    tout.innerHTML = `
      <div class="eq-row">
        <div class="eq-cell"><span>Booking</span><b class="mono">${HM.esc(t.bookingId)}</b></div>
        <div class="eq-cell"><span>From</span><b>${HM.esc(t.pickup && t.pickup.name ? t.pickup.name : '')}</b></div>
        <div class="eq-cell"><span>To</span><b>${HM.esc(t.drop && t.drop.name ? t.drop.name : '')}</b></div>
        <div class="eq-cell"><span>Drop-off</span><b class="mono">${t.dropTime ? HM.esc(fmtWhen(t.dropTime)) : ''}</b></div>
        <div class="eq-cell eq-cell--status"><span>Status</span><b>${HM.esc(status)}</b></div>
      </div>
      <p class="eq-say">${HM.esc(say(t))}${extra ? ' ' + HM.esc(extra) + '.' : ''}</p>
      ${t.status === 'cancelled' ? '' : `<ol class="eq-steps" aria-label="Progress">${STEPS.map(([k, label], i) => `<li class="${i < idx ? 'done' : i === idx ? 'now' : ''}"${i === idx ? ' aria-current="step"' : ''}>${label}</li>`).join('')}</ol>`}
      ${live ? `<a class="eq-map" href="/dashboard.html#gps?id=${encodeURIComponent(t.bookingId)}">Open live map</a>` : ''}`;
    tout.hidden = false;
  }
  tf.addEventListener('submit', async (e) => {
    e.preventDefault();
    te.textContent = '';
    const ref = ti.value.trim().toUpperCase().replace(/^#/, '').replace(/\s+/g, '');
    if (!ref) { te.textContent = 'Enter your booking ID or seal number.'; ti.focus(); return; }
    if (!/^HM-(?:SEAL-)?[A-Z0-9]{3,10}$/.test(ref)) { te.textContent = 'Booking IDs and seal numbers start with HM-, like HM-4821.'; ti.focus(); return; }
    tb.disabled = true; tb.textContent = 'Checking';
    try {
      const d = await HM.api('/track/' + encodeURIComponent(ref), { silent: true });
      renderTrack(d.tracking);
    } catch (err) {
      tout.hidden = true;
      te.textContent = err.status === 404 ? "We couldn't find a booking or seal with that number. Check it and try again." : err.message;
    } finally {
      tb.disabled = false; tb.textContent = 'Track bag';
    }
  });

  /* ---------- Start ---------- */
  (HM.ensurePlaces ? HM.ensurePlaces() : HM.placesReady).then((data) => { fillPlaces(data); fetchQuotes(); });
})();
