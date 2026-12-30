/* ==========================================================================
   HoldMate — home.js
   Homepage: the luggage-tag quote, the weight-range scale and bag tracking.
   Prices always come from POST /api/quote; nothing is priced in the browser.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (sel) => document.querySelector(sel);
  const RANGES = HM.WEIGHT_RANGES;
  const FALLBACK_KM = 5; // used for "from" prices until a destination is chosen
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const HOUR = 3600000;
  const state = { from: '', to: '', pickup: null, drop: null, range: 'bike', places: [], quotes: {} };

  const el = {
    from: $('#q-from'),
    to: $('#q-to'),
    pickup: $('#q-pickup'),
    drop: $('#q-drop'),
    weights: $('#q-weights'),
    price: $('#q-price'),
    detail: $('#q-detail'),
    zone: $('#q-zone'),
    campus: $('#q-campus'),
    form: $('#quote'),
    scale: $('#scale'),
    caption: $('#scale-caption')
  };

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const durationLabel = (h) => {
    if (h < 24) return plural(h, 'hour');
    const rest = h % 24;
    return plural(Math.floor(h / 24), 'day') + (rest ? ' ' + plural(rest, 'hour') : '');
  };
  const pad = (n) => String(n).padStart(2, '0');
  /** Date -> value for <input type="datetime-local"> in the visitor's time zone */
  const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const fromLocalInput = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
  /* Hold time is worked out from pickup to drop-off, the same way the server does it */
  const holdHours = () => (state.pickup && state.drop ? Math.max(1, Math.ceil((state.drop - state.pickup) / HOUR)) : 4);
  const placeByName = (name) => state.places.find((p) => p.name === name) || null;

  /* Campus QR links: /?college=KARUNYA&coupon=KARUNYA10 carry through to the booking */
  const params = new URLSearchParams(window.location.search);
  const campus = {
    college: (params.get('college') || '').trim().toUpperCase().slice(0, 24),
    coupon: (params.get('coupon') || '').trim().toUpperCase().slice(0, 32)
  };
  if (campus.coupon || campus.college) {
    el.campus.hidden = false;
    el.campus.textContent = campus.coupon
      ? `Campus code ${campus.coupon} will be applied when you book.`
      : `Campus pickup for ${campus.college}.`;
  }

  /* ---------- Weight options (tag radios + scale buttons) ---------- */
  el.weights.innerHTML = RANGES.map((r) => `
    <div class="wopt">
      <input type="radio" name="q-weight" id="qw-${r.id}" value="${r.id}"${r.id === state.range ? ' checked' : ''} />
      <label for="qw-${r.id}">
        ${HM.vehicleSvg(r.vehicle)}
        <span class="wopt__text"><b>${r.label}</b><span>${r.name}</span></span>
      </label>
    </div>`).join('');

  el.scale.innerHTML = RANGES.map((r, i) => `
    <button type="button" class="scale__cell" data-range="${r.id}" aria-pressed="${r.id === state.range}">
      <span class="scale__tick">${i === 0 ? '0 kg' : RANGES[i - 1].scaleTo + ' kg'}</span>
      ${HM.vehicleSvg(r.vehicle)}
      <span class="scale__name">${r.name}</span>
      <span class="scale__range">${r.label}, ${r.bagsNote.charAt(0).toLowerCase() + r.bagsNote.slice(1)}</span>
      <span class="scale__fits">${r.fits}</span>
      <span class="scale__price" data-price-for="${r.id}">from <b>₹ ...</b></span>
      <span class="scale__chosen">On your tag</span>
    </button>`).join('');

  function selectRange(id) {
    state.range = id;
    const radio = document.getElementById('qw-' + id);
    if (radio) radio.checked = true;
    el.scale.querySelectorAll('.scale__cell').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === id)));
    renderTag();
  }

  el.weights.addEventListener('change', (e) => { if (e.target.name === 'q-weight') selectRange(e.target.value); });
  el.scale.addEventListener('click', (e) => {
    const cell = e.target.closest('[data-range]');
    if (cell) selectRange(cell.dataset.range);
  });

  /* ---------- Places ---------- */
  function fillPlaces(data) {
    const places = (data && Array.isArray(data.places)) ? data.places : [];
    state.places = places;
    if (data && data.radiusKm) document.querySelectorAll('[data-radius]').forEach((n) => { n.textContent = data.radiusKm; });

    if (!places.length) {
      el.from.innerHTML = el.to.innerHTML = '<option value="">Places unavailable</option>';
      el.detail.textContent = "We couldn't load pickup places. Refresh the page or call +91 93619 85853.";
      return;
    }
    const opts = places.map((p) => `<option value="${HM.esc(p.name)}">${HM.esc(p.name)}</option>`).join('');
    el.from.innerHTML = opts;
    el.to.innerHTML = '<option value="">Choose a place</option>' + opts;
    state.from = places[0].name;
    el.from.value = state.from;
  }

  el.from.addEventListener('change', () => { state.from = el.from.value; requestQuotes(); });
  el.to.addEventListener('change', () => { state.to = el.to.value; requestQuotes(); });

  /* ---------- Pickup and drop-off times ---------- */
  function setTimes(pickup, drop) {
    state.pickup = pickup;
    state.drop = drop;
    el.pickup.value = toLocalInput(pickup);
    el.drop.value = toLocalInput(drop);
    el.pickup.min = toLocalInput(new Date());
    el.drop.min = toLocalInput(new Date(pickup.getTime() + HOUR));
    el.drop.max = toLocalInput(new Date(pickup.getTime() + 48 * HOUR));
  }
  (function defaultTimes() {
    // Next half hour, at least 30 minutes from now; bags back 4 hours later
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
    // Moving the pickup keeps the same hold length
    const keep = state.pickup && state.drop ? state.drop - state.pickup : 4 * HOUR;
    setTimes(p, new Date(p.getTime() + Math.min(Math.max(keep, HOUR), 48 * HOUR)));
    requestQuotes();
  });
  el.drop.addEventListener('change', () => { state.drop = fromLocalInput(el.drop.value); requestQuotes(); });

  /* ---------- Quotes: one per range, so the scale and the tag agree ---------- */
  let quoteSeq = 0;
  let quoteTimer = null;
  function requestQuotes() {
    clearTimeout(quoteTimer);
    quoteTimer = setTimeout(fetchQuotes, 180);
  }

  async function fetchQuotes() {
    const seq = ++quoteSeq;
    const from = placeByName(state.from);
    const to = placeByName(state.to);
    const problem = scheduleProblem();
    if (problem) {
      quoteSeq++; // drop any reply still on its way
      state.quotes = {};
      el.price.textContent = '₹ ...';
      el.detail.textContent = problem;
      el.zone.hidden = true;
      return;
    }
    const base = { serviceType: 'standard', hours: holdHours(), pickupTime: state.pickup.toISOString(), dropTime: state.drop.toISOString() };
    if (from && to) {
      base.pickup = { lat: from.lat, lng: from.lng };
      base.drop = { lat: to.lat, lng: to.lng };
    } else {
      base.distanceKm = FALLBACK_KM;
    }
    el.form.setAttribute('aria-busy', 'true');
    const results = await Promise.all(RANGES.map((r) =>
      HM.api('/quote', { method: 'POST', body: { ...base, bags: r.bags, weightKg: r.weightKg }, silent: true })
        .then((d) => d.quote)
        .catch(() => null)
    ));
    if (seq !== quoteSeq) return; // a newer request is on its way
    el.form.removeAttribute('aria-busy');
    state.quotes = {};
    RANGES.forEach((r, i) => { state.quotes[r.id] = results[i]; });
    renderScale(Boolean(from && to));
    renderTag();
  }

  function renderScale(hasRoute) {
    RANGES.forEach((r) => {
      const q = state.quotes[r.id];
      const slot = el.scale.querySelector(`[data-price-for="${r.id}"]`);
      if (slot) slot.innerHTML = q ? `from <b>${HM.rupees(q.price.total)}</b>` : 'Price unavailable';
    });
    el.caption.textContent = hasRoute
      ? `Starting prices from ${state.from} to ${state.to}, holding bags for ${durationLabel(holdHours())}.`
      : `Starting prices for a ${FALLBACK_KM} km trip, holding bags for ${durationLabel(holdHours())}. Pick a destination on the tag for yours.`;
  }

  function renderTag() {
    const q = state.quotes[state.range];
    const r = HM.rangeById(state.range);
    el.zone.hidden = true;
    if (!q) {
      el.price.textContent = '₹ ...';
      if (state.places.length && Object.keys(state.quotes).length) el.detail.textContent = "We couldn't get a price right now. Try again in a moment.";
      return;
    }
    el.price.textContent = HM.rupees(q.price.total);
    if (state.to) {
      el.detail.textContent = `${r.name}, ${q.distanceKm} km, held for ${durationLabel(q.hours || holdHours())}`;
      if (q.zone && q.zone.allInside === false) {
        el.zone.hidden = false;
        el.zone.textContent = `One of these places is outside our ${q.zone.radiusKm} km area. Call +91 93619 85853 and we'll see what we can do.`;
      }
    } else {
      el.detail.textContent = `Starting price for a ${FALLBACK_KM} km trip. Choose where to for your exact price.`;
    }
  }

  /* ---------- Book this pickup: hand the tag over to the booking flow ---------- */
  el.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.from || !state.to) {
      el.detail.textContent = 'Choose where your bags should go first.';
      (state.from ? el.to : el.from).focus();
      return;
    }
    const problem = scheduleProblem();
    if (problem) {
      el.detail.textContent = problem;
      (problem.startsWith('That pickup') ? el.pickup : el.drop).focus();
      return;
    }
    const r = HM.rangeById(state.range);
    const draft = {
      from: placeByName(state.from),
      to: placeByName(state.to),
      pickupTime: state.pickup.toISOString(),
      dropTime: state.drop.toISOString(),
      hours: holdHours(),
      range: r.id,
      bags: r.bags,
      weightKg: r.weightKg,
      collegeCode: campus.college || null,
      couponCode: campus.coupon || null
    };
    try { sessionStorage.setItem('hm_booking_draft', JSON.stringify(draft)); } catch (err) { /* private mode */ }

    const q = new URLSearchParams({
      from: state.from,
      to: state.to,
      pickup: toLocalInput(state.pickup),
      drop: toLocalInput(state.drop),
      hours: String(holdHours()),
      range: r.id
    });
    if (campus.college) q.set('college', campus.college);
    if (campus.coupon) q.set('coupon', campus.coupon);
    const target = '/dashboard.html#book?' + q.toString();

    const user = await HM.auth.ready.then(() => HM.auth.user).catch(() => null);
    window.location.href = user ? target : '/login.html?redirect=' + encodeURIComponent(target);
  });

  /* "Book a pickup" buttons jump to the tag */
  document.querySelectorAll('[data-jump-quote]').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      el.form.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
      (state.to ? $('#q-book') : el.to).focus({ preventScroll: true });
    });
  });

  /* ---------- Track a bag ---------- */
  const STATUS = {
    booked:     { title: 'Booked', say: (t) => `A captain will come to ${t.pickup && t.pickup.name ? t.pickup.name : 'your pickup point'} at the pickup time.` },
    picked_up:  { title: 'Picked up', say: () => 'Your bags are sealed and with the captain.' },
    in_locker:  { title: 'In a locker', say: () => 'Your bags are locked in a compartment on the HoldMate vehicle.' },
    on_the_way: { title: 'On the way', say: (t) => `Your bags are heading to ${t.drop && t.drop.name ? t.drop.name : 'the drop point'}.` },
    arrived:    { title: 'Captain has arrived', say: () => 'Share your 4-digit handover OTP with the captain to get your bags.' },
    delivered:  { title: 'Delivered', say: () => 'Handed over with your OTP. Thanks for using HoldMate.' },
    cancelled:  { title: 'Cancelled', say: () => 'This booking was cancelled.' }
  };
  const DROP_WINDOW = { exact: 'within 10 min', '30min': 'within 30 min', '1hr': 'within 1 hour' };
  const STEPS = [
    ['booked', 'Booked'], ['picked_up', 'Picked up'], ['in_locker', 'In locker'],
    ['on_the_way', 'On the way'], ['arrived', 'Arrived'], ['delivered', 'Delivered']
  ];
  const fmtTime = (d) => {
    const t = new Date(d);
    if (Number.isNaN(t.getTime())) return '';
    return t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  };

  const trackForm = $('#track-form');
  const trackInput = $('#track-id');
  const trackErr = $('#track-err');
  const trackOut = $('#track-result');
  const trackBtn = $('#track-btn');

  function renderTracking(t) {
    const s = STATUS[t.status] || { title: t.status, say: () => '' };
    const idx = STEPS.findIndex(([k]) => k === t.status);
    const history = Array.isArray(t.statusHistory) ? t.statusHistory : [];
    const last = history.length ? history[history.length - 1] : null;

    const facts = [
      ['Booking', t.bookingId],
      t.sealNumber ? ['Seal', t.sealNumber] : null,
      t.locker ? ['Locker', t.locker] : null,
      t.pickup && t.pickup.name ? ['From', t.pickup.name] : null,
      t.drop && t.drop.name ? ['To', t.drop.name] : null,
      t.eta && t.eta.minutes > 0 ? ['Arrives in', `About ${t.eta.minutes} min`] : null,
      t.dropTime && !['delivered', 'cancelled'].includes(t.status)
        ? ['Drop-off', `${fmtTime(t.dropTime)} (${DROP_WINDOW[t.dropWindow] || DROP_WINDOW['30min']})`] : null,
      t.dropSla && t.dropSla.status === 'overdue' ? ['Running late', `${t.dropSla.overdueMinutes} min`] : null,
      t.dropSla && t.dropSla.status === 'completed_on_time' ? ['Handed back', 'On time'] : null
    ].filter(Boolean);

    const steps = t.status === 'cancelled' ? '' : `<ol class="tr-steps" aria-label="Progress">${STEPS.map(([k, label], i) => {
      const cls = i < idx ? 'is-done' : i === idx ? 'is-now' : '';
      return `<li class="${cls}"${i === idx ? ' aria-current="step"' : ''}>${label}</li>`;
    }).join('')}</ol>`;

    const live = !['delivered', 'cancelled'].includes(t.status);
    trackOut.innerHTML = `
      <div class="tr-head">
        <div>
          <p class="tr-status">${HM.esc(s.title)}</p>
          <p class="tr-sub">${HM.esc(s.say(t))}</p>
        </div>
        ${last && last.at ? `<span class="muted small">Updated ${HM.esc(fmtTime(last.at))}</span>` : ''}
      </div>
      <dl class="tr-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${HM.esc(v)}</dd></div>`).join('')}</dl>
      ${steps}
      ${live ? `<div class="tr-actions"><a class="btn btn--primary btn--sm" href="/dashboard.html#gps?id=${encodeURIComponent(t.bookingId)}">Open live map</a></div>` : ''}`;
    trackOut.hidden = false;
  }

  trackForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    trackErr.textContent = '';
    const ref = trackInput.value.trim().toUpperCase().replace(/^#/, '').replace(/\s+/g, '');
    if (!ref) { trackErr.textContent = 'Enter your booking ID or seal number.'; trackInput.focus(); return; }
    if (!/^HM-(?:SEAL-)?[A-Z0-9]{3,10}$/.test(ref)) {
      trackErr.textContent = 'Booking IDs and seal numbers start with HM-, like HM-4821.';
      trackInput.focus();
      return;
    }
    trackBtn.disabled = true;
    trackBtn.textContent = 'Checking';
    try {
      const d = await HM.api('/track/' + encodeURIComponent(ref), { silent: true });
      renderTracking(d.tracking);
    } catch (err) {
      trackOut.hidden = true;
      trackErr.textContent = err.status === 404
        ? "We couldn't find a booking or seal with that number. Check it and try again."
        : err.message;
    } finally {
      trackBtn.disabled = false;
      trackBtn.textContent = 'Track bag';
    }
  });

  /* ---------- Start ---------- */
  HM.placesReady.then((data) => {
    fillPlaces(data);
    fetchQuotes();
  });
})();
