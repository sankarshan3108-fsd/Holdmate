/* ==========================================================================
   HoldMate — option-2.js
   Homepage option 2 (map first). Same booking logic as the main homepage:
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

  const state = { from: '', to: '', pickup: null, drop: null, range: 'bike', places: [], hub: null, radiusKm: 15, quotes: {} };
  const el = {
    form: $('#book'), from: $('#o-from'), to: $('#o-to'), pickup: $('#o-pickup'), drop: $('#o-drop'),
    rides: $('#o-rides'), msg: $('#o-msg'), zone: $('#o-zone'), campus: $('#o-campus'),
    price: $('#o-price'), sumLabel: $('#o-sum-label')
  };

  /* ---------- Helpers ---------- */
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const durationLabel = (h) => (h < 24 ? plural(h, 'hour') : plural(Math.floor(h / 24), 'day') + (h % 24 ? ' ' + plural(h % 24, 'hour') : ''));
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fromLocalInput = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
  const holdHours = () => (state.pickup && state.drop ? Math.max(1, Math.ceil((state.drop - state.pickup) / HOUR)) : 4);
  const placeByName = (n) => state.places.find((p) => p.name === n) || null;
  const fmtLate = (min) => (min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : plural(Math.floor(min / 1440), 'day'));
  const fmtTime = (d) => { const t = new Date(d); return Number.isNaN(t.getTime()) ? '' : t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };

  /* Campus QR links carry through to the booking */
  const qs = new URLSearchParams(window.location.search);
  const campus = { college: (qs.get('college') || '').trim().toUpperCase().slice(0, 24), coupon: (qs.get('coupon') || '').trim().toUpperCase().slice(0, 32) };
  if (campus.college || campus.coupon) {
    el.campus.hidden = false;
    el.campus.textContent = campus.coupon ? `Campus code ${campus.coupon} will be applied when you book.` : `Campus pickup for ${campus.college}.`;
  }

  /* ---------- Vehicle list ---------- */
  el.rides.innerHTML = RANGES.map((r) => `
    <div class="ride">
      <input type="radio" name="o-ride" id="or-${r.id}" value="${r.id}"${r.id === state.range ? ' checked' : ''} />
      <label for="or-${r.id}">
        ${HM.vehicleSvg(r.vehicle)}
        <span><span class="ride__name">${r.name}</span><span class="ride__meta">${r.label}, ${r.bagsNote.charAt(0).toLowerCase() + r.bagsNote.slice(1)}</span></span>
        <span class="ride__price" data-price-for="${r.id}">₹ ...<small>from</small></span>
      </label>
    </div>`).join('');
  el.rides.addEventListener('change', (e) => { if (e.target.name === 'o-ride') { state.range = e.target.value; renderSummary(); } });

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
    if (data && data.hub) state.hub = data.hub;
    if (data && data.radiusKm) {
      state.radiusKm = data.radiusKm;
      document.querySelectorAll('[data-radius]').forEach((n) => { n.textContent = data.radiusKm; });
    }
    if (!state.places.length) {
      el.from.innerHTML = el.to.innerHTML = '<option value="">Places unavailable</option>';
      el.msg.textContent = "We couldn't load pickup places. Refresh the page or call +91 93619 85853.";
      return;
    }
    const opts = state.places.map((p) => `<option value="${HM.esc(p.name)}">${HM.esc(p.name)}</option>`).join('');
    el.from.innerHTML = '<option value="">Pickup from</option>' + opts;
    el.to.innerHTML = '<option value="">Drop-off at</option>' + opts;
    state.from = state.places[0].name;
    el.from.value = state.from;
  }
  function setPlace(which, name) {
    state[which] = name;
    el[which].value = name;
    drawTrip();
    requestQuotes();
  }
  el.from.addEventListener('change', () => setPlace('from', el.from.value));
  el.to.addEventListener('change', () => setPlace('to', el.to.value));

  /* ---------- Quotes ---------- */
  let seq = 0; let timer = null;
  function requestQuotes() { clearTimeout(timer); timer = setTimeout(fetchQuotes, 180); }
  async function fetchQuotes() {
    const mine = ++seq;
    const problem = scheduleProblem();
    if (problem) { state.quotes = {}; el.msg.textContent = problem; el.zone.hidden = true; renderPrices(); renderSummary(); return; }
    const from = placeByName(state.from); const to = placeByName(state.to);
    const base = { serviceType: 'standard', hours: holdHours(), pickupTime: state.pickup.toISOString(), dropTime: state.drop.toISOString() };
    if (from && to) { base.pickup = { lat: from.lat, lng: from.lng }; base.drop = { lat: to.lat, lng: to.lng }; } else base.distanceKm = FALLBACK_KM;
    const res = await Promise.all(RANGES.map((r) =>
      HM.api('/quote', { method: 'POST', body: { ...base, bags: r.bags, weightKg: r.weightKg }, silent: true }).then((d) => d.quote).catch(() => null)));
    if (mine !== seq) return;
    state.quotes = {};
    RANGES.forEach((r, i) => { state.quotes[r.id] = res[i]; });
    renderPrices();
    renderSummary();
  }
  function renderPrices() {
    RANGES.forEach((r) => {
      const q = state.quotes[r.id];
      const slot = el.rides.querySelector(`[data-price-for="${r.id}"]`);
      if (slot) slot.innerHTML = q ? `${HM.rupees(q.price.total)}<small>from</small>` : '₹ ...<small>from</small>';
    });
  }
  function renderSummary() {
    const q = state.quotes[state.range];
    const r = HM.rangeById(state.range);
    el.zone.hidden = true;
    if (!q) { el.price.textContent = '₹ ...'; return; }
    el.price.textContent = HM.rupees(q.price.total);
    if (state.to) {
      el.sumLabel.textContent = `${r.name}, ${q.distanceKm} km`;
      el.msg.textContent = `Held for ${durationLabel(q.hours || holdHours())}, handed back with your OTP.`;
      if (q.zone && q.zone.allInside === false) {
        el.zone.hidden = false;
        el.zone.textContent = `One of these places is outside our ${q.zone.radiusKm} km area. Call +91 93619 85853 and we'll see what we can do.`;
      }
    } else {
      el.sumLabel.textContent = 'Starting from';
      el.msg.textContent = `Prices shown for a ${FALLBACK_KM} km trip. Choose a drop-off for yours, or tap a stop on the map.`;
    }
  }

  /* ---------- Book this pickup (same hand-off as the main homepage) ---------- */
  el.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.from || !state.to) { el.msg.textContent = 'Choose where to pick up and drop off first.'; (state.from ? el.to : el.from).focus(); return; }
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

  /* ---------- Map ---------- */
  const map = { L: null, m: null, pick: null, drop: null, line: null, routeSeq: 0 };
  const mobile = window.matchMedia('(max-width: 900px)');

  function initMap() {
    const L = window.L;
    if (!L) { $('#map-fallback').hidden = false; return; }
    map.L = L;
    const hub = state.hub || { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 };
    const m = L.map('map', { zoomControl: false, scrollWheelZoom: false, dragging: !L.Browser.mobile, tap: false, attributionControl: true });
    map.m = m;
    m.setView([hub.lat, hub.lng], 12);
    L.control.zoom({ position: 'topright' }).addTo(m);
    // Esri light grey base + labels (the hosts the server's CSP already allows for the live map)
    const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/';
    L.tileLayer(ESRI + 'World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, attribution: 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors' }).addTo(m);
    L.tileLayer(ESRI + 'World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16 }).addTo(m);

    L.circle([hub.lat, hub.lng], { radius: state.radiusKm * 1000, color: '#017869', weight: 2, fillColor: '#017869', fillOpacity: 0.07, interactive: false }).addTo(m);
    L.marker([hub.lat, hub.lng], { icon: L.divIcon({ className: '', html: '<div class="pin pin--hub"></div>', iconSize: [14, 14] }), keyboard: false, title: hub.name }).addTo(m);

    // Every bookable stop; tapping one offers pickup or drop-off
    state.places.forEach((p) => {
      const mk = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', html: '<div class="stop"></div>', iconSize: [9, 9] }), title: p.name, alt: p.name }).addTo(m);
      mk.bindPopup(`<div class="pop"><b>${HM.esc(p.name)}</b><button type="button" data-set="from">Pick up here</button><button type="button" data-set="to">Drop off here</button></div>`, { closeButton: false });
      mk.on('popupopen', (ev) => {
        ev.popup.getElement().querySelectorAll('[data-set]').forEach((b) => b.addEventListener('click', () => {
          setPlace(b.dataset.set, p.name);
          m.closePopup();
        }));
      });
    });

    fitView(L.latLng(hub.lat, hub.lng).toBounds(state.radiusKm * 2000));
    drawTrip();
  }

  function padding() {
    // keep the trip clear of the docked panel on desktop
    return mobile.matches ? { paddingTopLeft: [24, 24], paddingBottomRight: [24, 48] } : { paddingTopLeft: [460, 40], paddingBottomRight: [40, 60] };
  }
  function fitView(bounds) { if (map.m) map.m.fitBounds(bounds, { ...padding(), maxZoom: 14 }); }

  async function drawTrip() {
    if (!map.m) return;
    const L = map.L;
    const from = placeByName(state.from); const to = placeByName(state.to);
    if (map.pick) { map.pick.remove(); map.pick = null; }
    if (map.drop) { map.drop.remove(); map.drop = null; }
    if (map.line) { map.line.remove(); map.line = null; }
    if (from) map.pick = L.marker([from.lat, from.lng], { icon: L.divIcon({ className: '', html: '<div class="pin"></div>', iconSize: [18, 18] }), title: 'Pickup: ' + from.name, zIndexOffset: 1000 }).addTo(map.m);
    if (to) map.drop = L.marker([to.lat, to.lng], { icon: L.divIcon({ className: '', html: '<div class="pin pin--drop"></div>', iconSize: [18, 18] }), title: 'Drop-off: ' + to.name, zIndexOffset: 1000 }).addTo(map.m);
    if (!from || !to) { if (from) map.m.panTo([from.lat, from.lng]); return; }

    const mine = ++map.routeSeq;
    let pts = [[from.lat, from.lng], [to.lat, to.lng]];
    let road = false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`, { signal: ctrl.signal });
      clearTimeout(t);
      const d = await r.json();
      if (d.routes && d.routes[0]) { pts = d.routes[0].geometry.coordinates.map(([lng, lat]) => [lat, lng]); road = true; }
    } catch (e) { /* fall back to a straight line */ }
    if (mine !== map.routeSeq) return;
    map.line = L.polyline(pts, { color: '#0B2E29', weight: 4, opacity: 0.85, dashArray: road ? null : '6 8', interactive: false }).addTo(map.m);
    fitView(map.line.getBounds());
  }

  /* ---------- Track a bag ---------- */
  const STATUS = {
    booked: ['Booked', (t) => `A captain will come to ${t.pickup && t.pickup.name ? t.pickup.name : 'your pickup point'} at the pickup time.`],
    picked_up: ['Picked up', () => 'Your bags are sealed and with the captain.'],
    in_locker: ['Held safely', () => 'Your bags are locked in at the hub or on the vehicle.'],
    on_the_way: ['On the way', (t) => `Heading to ${t.drop && t.drop.name ? t.drop.name : 'the drop point'}.`],
    arrived: ['Captain has arrived', () => 'Share your 4-digit OTP to get your bags.'],
    delivered: ['Delivered', () => 'Handed over with your OTP.'],
    cancelled: ['Cancelled', () => 'This booking was cancelled.']
  };
  const ORDER = ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived', 'delivered'];
  const WINDOW = { exact: 'within 10 min', '30min': 'within 30 min', '1hr': 'within 1 hour' };
  const tf = $('#track-form'); const ti = $('#track-id'); const te = $('#track-err'); const to = $('#track-result'); const tb = $('#track-btn');

  function renderTrack(t) {
    const [title, say] = STATUS[t.status] || [t.status, () => ''];
    const idx = ORDER.indexOf(t.status);
    const live = !['delivered', 'cancelled'].includes(t.status);
    const facts = [
      t.sealNumber ? `Seal <b>${HM.esc(t.sealNumber)}</b>` : '',
      t.locker ? `Locker <b>${HM.esc(t.locker)}</b>` : '',
      live && t.eta && t.eta.minutes > 0 ? `Arrives in about <b>${t.eta.minutes} min</b>` : '',
      t.dropSla && t.dropSla.status === 'overdue' ? `Running <b>${fmtLate(t.dropSla.overdueMinutes)} late</b>` : '',
      t.dropSla && t.dropSla.status === 'completed_on_time' ? '<b>Handed back on time</b>' : ''
    ].filter(Boolean);
    to.innerHTML = `
      <div class="tc-top">
        <div><p class="tc-status">${HM.esc(title)}</p><p class="tc-say">${HM.esc(say(t))}</p></div>
        <span class="tc-id">${HM.esc(t.bookingId)}</span>
      </div>
      <ul class="tc-route">
        <li><span class="trip__dot trip__dot--pick" aria-hidden="true"></span><span>${HM.esc(t.pickup && t.pickup.name ? t.pickup.name : 'Pickup')}</span><small>${t.pickupTime ? HM.esc(fmtTime(t.pickupTime)) : ''}</small></li>
        <li><span class="trip__dot trip__dot--drop" aria-hidden="true"></span><span>${HM.esc(t.drop && t.drop.name ? t.drop.name : 'Drop-off')}</span><small>${t.dropTime ? HM.esc(fmtTime(t.dropTime) + (live ? ', ' + (WINDOW[t.dropWindow] || WINDOW['30min']) : '')) : ''}</small></li>
      </ul>
      ${facts.length ? `<p class="tc-facts">${facts.map((f) => `<span>${f}</span>`).join('')}</p>` : ''}
      ${t.status === 'cancelled' ? '' : `<div class="tc-bar" role="img" aria-label="Step ${idx + 1} of ${ORDER.length}">${ORDER.map((s, i) => `<i class="${i <= idx ? 'on' : ''}"></i>`).join('')}</div>`}
      <div class="tc-foot">${live ? `<a href="/dashboard.html#gps?id=${encodeURIComponent(t.bookingId)}">Open live map</a>` : ''}</div>`;
    to.hidden = false;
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
      to.hidden = true;
      te.textContent = err.status === 404 ? "We couldn't find a booking or seal with that number. Check it and try again." : err.message;
    } finally {
      tb.disabled = false; tb.textContent = 'Track bag';
    }
  });

  /* ---------- Start ---------- */
  (HM.ensurePlaces ? HM.ensurePlaces() : HM.placesReady).then((data) => {
    fillPlaces(data);
    fetchQuotes();
    try { initMap(); } catch (e) { $('#map-fallback').hidden = false; }
  });
})();
