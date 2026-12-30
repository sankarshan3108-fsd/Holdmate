/* ==========================================================================
   HoldMate — quote.js
   Shared booking logic for the homepage quote and the dashboard booking:
   places (GET /api/places), pickup/drop-off times, one price per weight range
   (POST /api/quote, priced only on the server), the hand-off to the booking
   flow, and bag tracking (GET /api/track/:id). Pages supply the layout.
   Load after api.js and ranges.js.
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});
  const HOUR = 3600000;
  const FALLBACK_KM = 5; // "from" prices use a short trip until a drop-off is chosen

  /* ---------- Formatting ---------- */
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const durationLabel = (h) => (h < 24 ? plural(h, 'hour') : plural(Math.floor(h / 24), 'day') + (h % 24 ? ' ' + plural(h % 24, 'hour') : ''));
  const pad = (n) => String(n).padStart(2, '0');
  const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fromLocalInput = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
  const fmtWhen = (d) => { const t = new Date(d); return Number.isNaN(t.getTime()) ? '' : t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };
  /** Overdue minutes in plain words: 40 min, 3 hours 10 min, 24 days */
  const fmtLate = (min) => {
    if (min < 60) return `${min} min`;
    if (min < 1440) return plural(Math.floor(min / 60), 'hour') + (min % 60 ? ` ${min % 60} min` : '');
    return plural(Math.floor(min / 1440), 'day');
  };
  const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);

  /* Campus QR links: ?college=KARUNYA&coupon=KARUNYA10 carry through to the booking */
  function readCampus(search) {
    const qs = new URLSearchParams(search || window.location.search);
    const campus = {
      college: (qs.get('college') || '').trim().toUpperCase().slice(0, 24),
      coupon: (qs.get('coupon') || '').trim().toUpperCase().slice(0, 32)
    };
    campus.note = campus.coupon ? `Campus code ${campus.coupon} will be applied when you book.` : campus.college ? `Campus pickup for ${campus.college}.` : '';
    return campus;
  }

  /**
   * Wires a quote form.
   * cfg: { form, from, to, pickup, drop, fromPlaceholder?, toPlaceholder?, range?, campus?,
   *        service?(): 'standard' | 'scheduled' | 'express' | 'store' | 'events', eventBags?(): number,
   *        initial?: { from, to, pickup: Date, drop: Date, range },
   *        onPrices(q), onSummary(ctx, q), onRange(id, q), onReady(q), onSubmit?(draft, q) }
   * ctx: { problem, quote, range, hasRoute, zone, hold }
   * Without onSubmit, submitting hands the booking to the dashboard (via sign-in if needed).
   */
  function quoteForm(cfg) {
    const ranges = () => HM.WEIGHT_RANGES; // read live: an admin change can replace them
    const campus = cfg.campus || readCampus();
    const state = { from: '', to: '', pickup: null, drop: null, range: cfg.range || 'bike', places: [], hub: null, radiusKm: 15, quotes: {} };
    const placeByName = (n) => state.places.find((p) => p.name === n) || null;
    const holdHours = () => (state.pickup && state.drop ? Math.max(1, Math.ceil((state.drop - state.pickup) / HOUR)) : 4);
    const service = () => (cfg.service ? cfg.service() : 'standard');
    // Store-and-hold and events bring the bags back to the pickup place unless another one is chosen
    const backToPickup = () => ['store', 'events'].includes(service());
    const eventBags = () => Math.max(1, Math.min(100, Math.round(Number(cfg.eventBags ? cfg.eventBags() : 1) || 1)));
    const api = { state, campus, placeByName, holdHours, service, selectRange, setPlace, setTimes, request, scheduleProblem, draft };

    function setTimes(p, d) {
      state.pickup = p; state.drop = d;
      cfg.pickup.value = toLocalInput(p);
      cfg.drop.value = toLocalInput(d);
      cfg.pickup.min = toLocalInput(new Date());
      cfg.drop.min = toLocalInput(new Date(p.getTime() + HOUR));
      cfg.drop.max = toLocalInput(new Date(p.getTime() + 48 * HOUR));
    }
    const init = cfg.initial || {};
    if (init.pickup && init.drop && init.pickup.getTime() > Date.now() - 5 * 60000) {
      setTimes(init.pickup, init.drop);
    } else {
      // Next half hour, at least 30 minutes away; bags back 4 hours later
      const first = new Date(Date.now() + 30 * 60000);
      first.setSeconds(0, 0);
      first.setMinutes(first.getMinutes() <= 30 ? 30 : 60);
      setTimes(first, new Date(first.getTime() + 4 * HOUR));
    }
    if (init.range && ranges().some((r) => r.id === init.range)) state.range = init.range;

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
      state.from = placeByName(init.from) ? init.from : state.places[0].name;
      cfg.from.value = state.from;
      if (placeByName(init.to)) { state.to = init.to; cfg.to.value = init.to; }
    }

    /* One quote per weight range, so every price on the page agrees */
    let seq = 0; let timer = null;
    function request() { clearTimeout(timer); timer = setTimeout(fetchQuotes, 180); }
    async function fetchQuotes() {
      const mine = ++seq;
      const problem = scheduleProblem();
      if (problem) { state.quotes = {}; if (cfg.onPrices) cfg.onPrices(api); summary(problem); return; }
      const from = placeByName(state.from);
      const to = placeByName(state.to) || (backToPickup() ? from : null);
      const base = { serviceType: service(), hours: holdHours(), pickupTime: state.pickup.toISOString(), dropTime: state.drop.toISOString() };
      if (from && to) { base.pickup = { lat: from.lat, lng: from.lng }; base.drop = { lat: to.lat, lng: to.lng }; } else base.distanceKm = FALLBACK_KM;
      const RANGES = ranges();
      const isEvent = service() === 'events';
      const res = await Promise.all(RANGES.map((r) =>
        HM.api('/quote', { method: 'POST', body: { ...base, bags: isEvent ? eventBags() : r.bags, weightKg: r.weightKg }, silent: true }).then((d) => d.quote).catch(() => null)));
      if (mine !== seq) return; // a newer request is on its way
      state.quotes = {};
      RANGES.forEach((r, i) => { state.quotes[r.id] = res[i]; });
      if (cfg.onPrices) cfg.onPrices(api);
      summary();
    }

    function summary(problem) {
      if (!cfg.onSummary) return;
      const q = state.quotes[state.range] || null;
      const zone = q && state.to && q.zone && q.zone.allInside === false
        ? `One of these places is outside our ${q.zone.radiusKm} km area. Call +91 93619 85853 and we'll see what we can do.` : '';
      cfg.onSummary({ problem: problem || '', quote: q, range: HM.rangeById(state.range), hasRoute: Boolean(state.from && (state.to || backToPickup())), zone, hold: durationLabel(q && q.hours ? q.hours : holdHours()) }, api);
    }

    function selectRange(id) {
      state.range = id;
      if (cfg.onRange) cfg.onRange(id, api);
      summary();
    }

    /** The booking values both the dashboard and the hand-off use. */
    function draft() {
      const r = HM.rangeById(state.range);
      return {
        serviceType: service(),
        from: placeByName(state.from), to: placeByName(state.to) || null, // null: back to the pickup place
        pickupTime: state.pickup.toISOString(), dropTime: state.drop.toISOString(), hours: holdHours(),
        range: r.id, bags: service() === 'events' ? eventBags() : r.bags, weightKg: r.weightKg,
        collegeCode: campus.college || null, couponCode: campus.coupon || null
      };
    }

    cfg.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.from || (!state.to && !backToPickup())) { summary('Choose where your bags should go first.'); (state.from ? cfg.to : cfg.from).focus(); return; }
      const problem = scheduleProblem();
      if (problem) { summary(problem); (problem.startsWith('That pickup') ? cfg.pickup : cfg.drop).focus(); return; }
      const d = draft();
      if (cfg.onSubmit) { cfg.onSubmit(d, api); return; }
      try { sessionStorage.setItem('hm_booking_draft', JSON.stringify(d)); } catch (err) { /* private mode */ }
      const q = new URLSearchParams({ from: state.from, to: state.to, pickup: toLocalInput(state.pickup), drop: toLocalInput(state.drop), hours: String(holdHours()), range: d.range });
      if (campus.college) q.set('college', campus.college);
      if (campus.coupon) q.set('coupon', campus.coupon);
      const target = '/dashboard.html#book?' + q.toString();
      const user = await HM.auth.ready.then(() => HM.auth.user).catch(() => null);
      window.location.href = user ? target : '/login.html?redirect=' + encodeURIComponent(target);
    });

    // api.js only preloads places on some pages, so ask for them directly; wait for the admin's ranges too
    Promise.all([HM.ensurePlaces ? HM.ensurePlaces() : HM.placesReady, HM.rangesReady || Promise.resolve()]).then(([data]) => {
      fillPlaces(data);
      fetchQuotes();
      if (cfg.onReady) cfg.onReady(api);
    });

    return api;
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

  /** Plain-words summary of a tracking result for the pages to lay out. */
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

  /** Standard markup for a tracking result, using the shared .facts and .progress styles. */
  function trackingHtml(info) {
    const esc = HM.esc;
    return `
      <p class="track-result__status">${esc(info.title)}</p>
      <p class="track-result__say">${esc(info.say)}</p>
      <dl class="facts">${info.facts.map(([k, v]) => `<div${k === 'Running late' ? ' class="is-late"' : ''}><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      ${info.steps.length ? `<ol class="progress" aria-label="Progress">${info.steps.map(([, label], i) => `<li class="${i < info.step ? 'is-done' : i === info.step ? 'is-now' : ''}"${i === info.step ? ' aria-current="step"' : ''}>${label}</li>`).join('')}</ol>` : ''}
      ${info.mapUrl ? `<a class="btn btn--sun" href="${info.mapUrl}">Open live map</a>` : ''}`;
  }

  /** cfg: { form, input, err, out, btn, render?(info, raw) -> html } */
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
        const info = describeTracking(d.tracking);
        cfg.out.innerHTML = (cfg.render || trackingHtml)(info, d.tracking);
        cfg.out.hidden = false;
      } catch (err) {
        cfg.out.hidden = true;
        cfg.err.textContent = err.status === 404 ? "We couldn't find a booking or seal with that number. Check it and try again." : err.message;
      } finally {
        cfg.btn.disabled = false; cfg.btn.textContent = label;
      }
    });
  }

  HM.quote = {
    quoteForm, trackForm, describeTracking, trackingHtml, readCampus,
    fmt: { plural, durationLabel, toLocalInput, fromLocalInput, fmtWhen, fmtLate, lowerFirst },
    FALLBACK_KM
  };
})();
