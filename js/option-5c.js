/* ==========================================================================
   HoldMate — option-5c.js
   Homepage option 5c (illustrated, miniature isometric city). Same booking logic as the main homepage:
   places from /api/places, prices from /api/quote (one per weight range),
   tracking from /api/track/:id, and the same hand-off to the dashboard.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (sel) => document.querySelector(sel);
  const RANGES = HM.WEIGHT_RANGES;
  const HOUR = 3600000;
  const FALLBACK_KM = 5; // "from" prices use a short trip until a drop-off is chosen

  /* ---------- Formatting ---------- */
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const durationLabel = (h) => (h < 24 ? plural(h, 'hour') : plural(Math.floor(h / 24), 'day') + (h % 24 ? ' ' + plural(h % 24, 'hour') : ''));
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fromLocalInput = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
  const fmtWhen = (d) => { const t = new Date(d); return Number.isNaN(t.getTime()) ? '' : t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };
  /** Overdue minutes as plain words: 40 min, 3 hours 10 min, 24 days */
  const fmtLate = (min) => {
    if (min < 60) return `${min} min`;
    if (min < 1440) return plural(Math.floor(min / 60), 'hour') + (min % 60 ? ` ${min % 60} min` : '');
    return plural(Math.floor(min / 1440), 'day');
  };
  const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);

  /* ---------- Booking state shared by the quote, the prices and the hand-off ---------- */
  const state = { from: '', to: '', pickup: null, drop: null, range: 'bike', places: [], hub: null, radiusKm: 15, quotes: {} };
  const placeByName = (n) => state.places.find((p) => p.name === n) || null;
  const holdHours = () => (state.pickup && state.drop ? Math.max(1, Math.ceil((state.drop - state.pickup) / HOUR)) : 4);

  /* Campus QR links: ?college=KARUNYA&coupon=KARUNYA10 carry through to the booking */
  const qs = new URLSearchParams(window.location.search);
  const campus = {
    college: (qs.get('college') || '').trim().toUpperCase().slice(0, 24),
    coupon: (qs.get('coupon') || '').trim().toUpperCase().slice(0, 32)
  };
  const campusNote = () => (campus.coupon ? `Campus code ${campus.coupon} will be applied when you book.` : campus.college ? `Campus pickup for ${campus.college}.` : '');

  /**
   * Wires a quote form. cfg: { form, from, to, pickup, drop, fromPlaceholder, toPlaceholder,
   *   onPrices(), onSummary(ctx), onRange(id) }  ctx: { problem, quote, range, hasRoute, zone, hold }
   */
  function quoteForm(cfg) {
    const view = {
      prices: cfg.onPrices || (() => {}),
      summary: cfg.onSummary || (() => {}),
      range: cfg.onRange || (() => {})
    };

    function setTimes(p, d) {
      state.pickup = p; state.drop = d;
      cfg.pickup.value = toLocalInput(p);
      cfg.drop.value = toLocalInput(d);
      cfg.pickup.min = toLocalInput(new Date());
      cfg.drop.min = toLocalInput(new Date(p.getTime() + HOUR));
      cfg.drop.max = toLocalInput(new Date(p.getTime() + 48 * HOUR));
    }
    // Next half hour, at least 30 minutes away; bags back 4 hours later
    const first = new Date(Date.now() + 30 * 60000);
    first.setSeconds(0, 0);
    first.setMinutes(first.getMinutes() <= 30 ? 30 : 60);
    setTimes(first, new Date(first.getTime() + 4 * HOUR));

    function scheduleProblem() {
      if (!state.pickup || !state.drop) return 'Choose pickup and drop-off times.';
      if (state.pickup.getTime() < Date.now() - 5 * 60000) return 'That pickup time has passed. Choose a later one.';
      const diff = state.drop - state.pickup;
      if (diff <= 0) return 'Drop-off has to be after pickup.';
      if (diff < 55 * 60000) return 'Drop-off has to be at least 1 hour after pickup.';
      if (diff > 48 * HOUR) return 'We hold bags for up to 48 hours. Choose an earlier drop-off.';
      return '';
    }

    cfg.pickup.addEventListener('change', () => {
      const p = fromLocalInput(cfg.pickup.value);
      if (!p) { state.pickup = null; request(); return; }
      const keep = state.pickup && state.drop ? state.drop - state.pickup : 4 * HOUR; // moving pickup keeps the hold length
      setTimes(p, new Date(p.getTime() + Math.min(Math.max(keep, HOUR), 48 * HOUR)));
      request();
    });
    cfg.drop.addEventListener('change', () => { state.drop = fromLocalInput(cfg.drop.value); request(); });

    function setPlace(which, name) {
      state[which] = name;
      cfg[which].value = name;
      request();
    }
    cfg.from.addEventListener('change', () => setPlace('from', cfg.from.value));
    cfg.to.addEventListener('change', () => setPlace('to', cfg.to.value));

    function fillPlaces(data) {
      state.places = (data && Array.isArray(data.places)) ? data.places : [];
      if (data && data.hub) state.hub = data.hub;
      if (data && data.radiusKm) {
        state.radiusKm = data.radiusKm;
        document.querySelectorAll('[data-radius]').forEach((n) => { n.textContent = data.radiusKm; });
      }
      if (!state.places.length) {
        cfg.from.innerHTML = cfg.to.innerHTML = '<option value="">Places unavailable</option>';
        summary("We couldn't load pickup places. Refresh the page or call +91 93619 85853.");
        return;
      }
      const opts = state.places.map((p) => `<option value="${HM.esc(p.name)}">${HM.esc(p.name)}</option>`).join('');
      cfg.from.innerHTML = (cfg.fromPlaceholder ? `<option value="">${cfg.fromPlaceholder}</option>` : '') + opts;
      cfg.to.innerHTML = `<option value="">${cfg.toPlaceholder || 'Choose a place'}</option>` + opts;
      state.from = state.places[0].name;
      cfg.from.value = state.from;
    }

    /* One quote per weight range, so every price on the page agrees */
    let seq = 0; let timer = null;
    function request() { clearTimeout(timer); timer = setTimeout(fetchQuotes, 180); }
    async function fetchQuotes() {
      const mine = ++seq;
      const problem = scheduleProblem();
      if (problem) { state.quotes = {}; view.prices(); summary(problem); return; }
      const from = placeByName(state.from); const to = placeByName(state.to);
      const base = { serviceType: 'standard', hours: holdHours(), pickupTime: state.pickup.toISOString(), dropTime: state.drop.toISOString() };
      if (from && to) { base.pickup = { lat: from.lat, lng: from.lng }; base.drop = { lat: to.lat, lng: to.lng }; } else base.distanceKm = FALLBACK_KM;
      const res = await Promise.all(RANGES.map((r) =>
        HM.api('/quote', { method: 'POST', body: { ...base, bags: r.bags, weightKg: r.weightKg }, silent: true }).then((d) => d.quote).catch(() => null)));
      if (mine !== seq) return; // a newer request is on its way
      state.quotes = {};
      RANGES.forEach((r, i) => { state.quotes[r.id] = res[i]; });
      view.prices();
      summary();
    }

    function summary(problem) {
      const q = state.quotes[state.range] || null;
      const zone = q && state.to && q.zone && q.zone.allInside === false
        ? `One of these places is outside our ${q.zone.radiusKm} km area. Call +91 93619 85853 and we'll see what we can do.` : '';
      view.summary({ problem: problem || '', quote: q, range: HM.rangeById(state.range), hasRoute: Boolean(state.from && state.to), zone, hold: durationLabel(q && q.hours ? q.hours : holdHours()) });
    }

    function selectRange(id) {
      state.range = id;
      view.range(id);
      summary();
    }

    /* Book this pickup: same hand-off as the main homepage */
    cfg.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.from || !state.to) { summary('Choose where your bags should go first.'); (state.from ? cfg.to : cfg.from).focus(); return; }
      const problem = scheduleProblem();
      if (problem) { summary(problem); (problem.startsWith('That pickup') ? cfg.pickup : cfg.drop).focus(); return; }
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

    // api.js only preloads places on some pages, so ask for them directly
    (HM.ensurePlaces ? HM.ensurePlaces() : HM.placesReady).then((data) => {
      fillPlaces(data);
      fetchQuotes();
      if (cfg.onReady) cfg.onReady();
    });

    return { selectRange, setPlace, request };
  }

  /* ---------- Track a bag ---------- */
  const STATUS = {
    booked: ['Booked', (t) => `A captain will come to ${t.pickup && t.pickup.name ? t.pickup.name : 'your pickup point'} at the pickup time.`],
    picked_up: ['Picked up', () => 'Your bags are sealed and with the captain.'],
    in_locker: ['Held safely', () => 'Your bags are locked in at the hub or on the vehicle.'],
    on_the_way: ['On the way', (t) => `Your bags are heading to ${t.drop && t.drop.name ? t.drop.name : 'the drop point'}.`],
    arrived: ['Captain has arrived', () => 'Share your 4-digit OTP or QR pass to get your bags.'],
    delivered: ['Delivered', () => 'Handed over with your OTP.'],
    cancelled: ['Cancelled', () => 'This booking was cancelled.']
  };
  const STEPS = [['booked', 'Booked'], ['picked_up', 'Picked up'], ['in_locker', 'Held'], ['on_the_way', 'On the way'], ['arrived', 'Arrived'], ['delivered', 'Delivered']];
  const WINDOW = { exact: 'within 10 min', '30min': 'within 30 min', '1hr': 'within 1 hour' };

  /** Plain-words summary of a tracking result for the views to lay out. */
  function describeTracking(t) {
    const [title, say] = STATUS[t.status] || [t.status, () => ''];
    const live = !['delivered', 'cancelled'].includes(t.status);
    const facts = [
      ['Booking', t.bookingId],
      t.sealNumber ? ['Seal', t.sealNumber] : null,
      t.locker ? ['Locker', t.locker] : null,
      t.pickup && t.pickup.name ? ['From', t.pickup.name] : null,
      t.drop && t.drop.name ? ['To', t.drop.name] : null,
      t.dropTime && live ? ['Drop-off', `${fmtWhen(t.dropTime)}, ${WINDOW[t.dropWindow] || WINDOW['30min']}`] : null,
      live && t.eta && t.eta.minutes > 0 ? ['Arrives in', `About ${t.eta.minutes} min`] : null,
      t.dropSla && t.dropSla.status === 'overdue' ? ['Running late', fmtLate(t.dropSla.overdueMinutes)] : null,
      t.dropSla && t.dropSla.status === 'completed_on_time' ? ['Handed back', 'On time'] : null
    ].filter(Boolean);
    return {
      title, say: say(t), live, facts,
      step: STEPS.findIndex(([k]) => k === t.status),
      steps: t.status === 'cancelled' ? [] : STEPS,
      mapUrl: live ? `/dashboard.html#gps?id=${encodeURIComponent(t.bookingId)}` : ''
    };
  }

  /** cfg: { form, input, err, out, btn, render(info) -> html } */
  function trackForm(cfg) {
    cfg.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      cfg.err.textContent = '';
      const ref = cfg.input.value.trim().toUpperCase().replace(/^#/, '').replace(/\s+/g, '');
      if (!ref) { cfg.err.textContent = 'Enter your booking ID or seal number.'; cfg.input.focus(); return; }
      if (!/^HM-(?:SEAL-)?[A-Z0-9]{3,10}$/.test(ref)) { cfg.err.textContent = 'Booking IDs and seal numbers start with HM-, like HM-4821.'; cfg.input.focus(); return; }
      const label = cfg.btn.textContent;
      cfg.btn.disabled = true; cfg.btn.textContent = 'Checking';
      try {
        const d = await HM.api('/track/' + encodeURIComponent(ref), { silent: true });
        cfg.out.innerHTML = cfg.render(describeTracking(d.tracking), d.tracking);
        cfg.out.hidden = false;
      } catch (err) {
        cfg.out.hidden = true;
        cfg.err.textContent = err.status === 404 ? "We couldn't find a booking or seal with that number. Check it and try again." : err.message;
      } finally {
        cfg.btn.disabled = false; cfg.btn.textContent = label;
      }
    });
  }

  /* ==================== Option 5C view ==================== */
  const weightsEl = $('#q-weights');
  const priceEl = $('#q-price');
  const msg = $('#q-msg');
  const zoneEl = $('#q-zone');
  const campusEl = $('#q-campus');
  if (campusNote()) { campusEl.hidden = false; campusEl.textContent = campusNote(); }

  weightsEl.innerHTML = RANGES.map((r) => `
    <div class="w">
      <input type="radio" name="q-weight" id="qw-${r.id}" value="${r.id}"${r.id === state.range ? ' checked' : ''} />
      <label for="qw-${r.id}">
        ${HM.vehicleSvg(r.vehicle)}
        <span><span class="w__name">${r.label}</span><span class="w__sub">${r.name}, ${lowerFirst(r.bagsNote)}</span></span>
        <span class="w__price" data-price-for="${r.id}"><small>from</small>₹ ...</span>
      </label>
    </div>`).join('');

  const form = quoteForm({
    form: $('#quote'), from: $('#q-from'), to: $('#q-to'), pickup: $('#q-pickup'), drop: $('#q-drop'),
    onPrices() {
      RANGES.forEach((r) => {
        const q = state.quotes[r.id];
        const slot = weightsEl.querySelector(`[data-price-for="${r.id}"]`);
        if (slot) slot.innerHTML = `<small>from</small>${q ? HM.rupees(q.price.total) : '₹ ...'}`;
      });
    },
    onSummary(ctx) {
      zoneEl.hidden = !ctx.zone;
      zoneEl.textContent = ctx.zone;
      priceEl.textContent = ctx.quote && !ctx.problem ? HM.rupees(ctx.quote.price.total) : '₹ ...';
      if (ctx.problem) msg.textContent = ctx.problem;
      else if (!ctx.quote) msg.textContent = 'Working out your price.';
      else if (state.to) msg.textContent = `${ctx.range.name}, ${ctx.quote.distanceKm} km, held for ${ctx.hold}.`;
      else msg.textContent = `For a ${FALLBACK_KM} km trip. Choose a drop-off for yours.`;
    }
  });
  weightsEl.addEventListener('change', (e) => { if (e.target.name === 'q-weight') form.selectRange(e.target.value); });

  /* ---------- The van drives the crossroads, pausing at each landmark ---------- */
  (function driveVan() {
    const svg = document.querySelector('.town');
    const van = document.getElementById('van');
    if (!svg || !van) return;
    const pts = (svg.dataset.route || '').split(';').map((p) => p.split(',').map(Number)).filter((p) => p.length === 2);
    const grid = (svg.dataset.routeGrid || '').split(';').map((p) => p.split(',').map(Number));
    if (pts.length < 2 || grid.length !== pts.length) return;
    // Keep the van behind buildings that stand in front of it (painter's order by depth = gx + gy)
    const layers = Array.from(van.parentNode.querySelectorAll('[data-d]'));
    let before = null;
    function restack(depth) {
      const next = layers.find((g) => Number(g.dataset.d) > depth) || null;
      if (next !== before) { van.parentNode.insertBefore(van, next); before = next; }
    }
    const place = (x, y, flip, depth) => {
      van.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})${flip ? ' scale(-1 1)' : ''}`);
      restack(depth);
    };
    const depthAt = (i, k) => { const a = grid[i]; const b = grid[(i + 1) % grid.length]; return a[0] + a[1] + ((b[0] + b[1]) - (a[0] + a[1])) * k; };
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (still.matches) { place(pts[0][0], pts[0][1], false, depthAt(0, 0)); return; }

    const SPEED = 70;   // svg units per second
    const PAUSE = 900;  // ms at each landmark (the even points)
    let seg = 0; let t0 = null; let waitUntil = 0;
    function frame(now) {
      if (still.matches) { place(pts[0][0], pts[0][1], false, depthAt(0, 0)); return; }
      const a = pts[seg]; const b = pts[(seg + 1) % pts.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // Moving along the screen's other diagonal means the van turned 90 degrees: mirror it
      const flip = (b[0] - a[0]) * (b[1] - a[1]) < 0;
      if (now < waitUntil) { place(a[0], a[1], flip, depthAt(seg, 0)); requestAnimationFrame(frame); return; }
      if (t0 === null) t0 = now;
      const k = Math.min(1, ((now - t0) / 1000) * SPEED / len);
      place(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, flip, depthAt(seg, k));
      if (k >= 1) {
        seg = (seg + 1) % pts.length;
        t0 = null;
        if (seg % 2 === 0) waitUntil = now + PAUSE;
      }
      requestAnimationFrame(frame);
    }
    place(pts[0][0], pts[0][1], false, depthAt(0, 0));
    requestAnimationFrame(frame);
  })();

  trackForm({
    form: $('#track-form'), input: $('#track-id'), err: $('#track-err'), out: $('#track-result'), btn: $('#track-btn'),
    render(info) {
      return `
        <p class="r-status">${HM.esc(info.title)}</p>
        <p class="r-say">${HM.esc(info.say)}</p>
        <dl class="r-facts">${info.facts.map(([k, v]) => `<div${k === 'Running late' ? ' class="is-late"' : ''}><dt>${k}</dt><dd>${HM.esc(v)}</dd></div>`).join('')}</dl>
        ${info.steps.length ? `<ol class="r-route" aria-label="Progress">${info.steps.map(([, label], i) => `<li class="${i < info.step ? 'done' : i === info.step ? 'now' : ''}"${i === info.step ? ' aria-current="step"' : ''}>${label}</li>`).join('')}</ol>` : ''}
        ${info.mapUrl ? `<a class="r-map" href="${info.mapUrl}">Open live map</a>` : ''}`;
    }
  });
})();
