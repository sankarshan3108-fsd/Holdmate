/* ==========================================================================
   HoldMate — dashboard.js
   The customer dashboard: book a pickup (pre-filled from the homepage),
   my bookings (pay, change drop-off, cancel, receipt, review), live
   tracking, rewards and profile. Updates arrive live over Socket.IO.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = HM.esc;
  const money = HM.rupees;
  const F = HM.quote.fmt;
  const STATUS_LABEL = { booked: 'Booked', picked_up: 'Picked up', in_locker: 'In locker', on_the_way: 'On the way', arrived: 'Arrived', delivered: 'Delivered', cancelled: 'Cancelled' };
  const PAY_LABEL = { paid: 'Paid', pending: 'Not paid yet', pending_verification: 'UPI being checked', refunded: 'Refunded', refund_pending: 'Refund on its way', failed: 'Payment failed' };
  let user = null;
  let bookings = [];
  let reviewed = new Set();
  let openId = null;

  /* ---------- Sign-in guard ---------- */
  HM.auth.ready.then((u) => {
    if (!u) {
      window.location.replace('/login.html?redirect=' + encodeURIComponent(location.pathname + location.search + location.hash));
      return;
    }
    if (u.role === 'admin' || u.role === 'captain') {
      window.location.replace(u.role === 'admin' ? '/admin.html' : '/captain.html');
      return;
    }
    user = u;
    start();
  });

  /* ---------- Tabs (hash routed; old hashes still work) ---------- */
  const TABS = ['book', 'bookings', 'track', 'rewards', 'profile'];
  const ALIAS = { 'my-bookings': 'bookings', gps: 'track', support: 'profile' };
  function parseHash() {
    const raw = location.hash.replace(/^#/, '');
    const [name, query] = raw.split('?');
    const tab = TABS.includes(ALIAS[name] || name) ? (ALIAS[name] || name) : 'bookings';
    return { tab, params: new URLSearchParams(query || '') };
  }
  function showTab(tab, { push = true } = {}) {
    TABS.forEach((t) => {
      const btn = $(`#t-${t}`);
      btn.setAttribute('aria-selected', String(t === tab));
      btn.tabIndex = t === tab ? 0 : -1;
      $(`#p-${t}`).hidden = t !== tab;
    });
    if (push && parseHash().tab !== tab) history.replaceState(null, '', `#${tab}`);
    if (tab === 'track') ensureMap().then((m) => m && m.resize());
    if (tab === 'rewards') loadRewards();
  }
  $$('.tabs [data-tab]').forEach((btn, i, all) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const n = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
      n.focus(); n.click();
    });
  });
  document.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (go) { e.preventDefault(); showTab(go.dataset.go); }
  });
  window.addEventListener('hashchange', () => showTab(parseHash().tab, { push: false }));

  async function signOut() { await HM.auth.logout(); window.location.href = '/'; }
  $('#dash-signout').addEventListener('click', signOut);
  $('#pf-signout').addEventListener('click', signOut);

  /* ==================== Book ==================== */
  let quote = null;
  let coupon = null; // last validated discount

  function initialFromHash(params) {
    const fromLocal = (v) => (v ? F.fromLocalInput(v) : null);
    let draft = null;
    try { draft = JSON.parse(sessionStorage.getItem('hm_booking_draft') || 'null'); } catch (e) { /* ignore */ }
    const init = {
      from: params.get('from') || (draft && draft.from && draft.from.name) || '',
      to: params.get('to') || (draft && draft.to && draft.to.name) || '',
      pickup: fromLocal(params.get('pickup')) || (draft && draft.pickupTime ? new Date(draft.pickupTime) : null),
      drop: fromLocal(params.get('drop')) || (draft && draft.dropTime ? new Date(draft.dropTime) : null),
      range: params.get('range') || (draft && draft.range) || '',
      service: params.get('service') || (draft && draft.serviceType) || ''
    };
    const campus = HM.quote.readCampus('?' + params.toString());
    if (!campus.college && draft && draft.collegeCode) campus.college = draft.collegeCode;
    if (!campus.coupon && draft && draft.couponCode) campus.coupon = draft.couponCode;
    campus.note = campus.coupon ? `Campus code ${campus.coupon} will be applied.` : campus.college ? `Campus pickup for ${campus.college}.` : '';
    return { init, campus, prefilled: Boolean(init.from && init.to) };
  }

  function renderWeights(selected) {
    $('#b-weights').innerHTML = HM.WEIGHT_RANGES.map((r) => `
      <div class="choice">
        <input type="radio" name="b-weight" id="bw-${r.id}" value="${r.id}"${r.id === selected ? ' checked' : ''} />
        <label for="bw-${r.id}">${HM.vehicleSvg(r.vehicle)}<span class="choice__title">${esc(r.label)}</span><span class="choice__sub">${esc(r.name)}</span><span class="choice__price" data-price-for="${r.id}">from ₹ ...</span></label>
      </div>`).join('');
  }

  function priceLines(q) {
    if (!q) return '';
    const p = q.price;
    const lines = [['Base', p.base], ['Distance', p.distance], ['Holding', p.time], ['Extra weight', p.weight]].filter(([, v]) => v);
    let total = p.total;
    let html = lines.map(([k, v]) => `<dt>${k}</dt><dd>${money(v)}</dd>`).join('');
    if (p.multiplier && p.multiplier !== 1) html += `<dt>Speed</dt><dd>x${p.multiplier}</dd>`;
    if (coupon && coupon.discountTotal > 0) {
      html += `<dt class="is-off">Discount${coupon.couponCode ? ` (${esc(coupon.couponCode)})` : ''}</dt><dd class="is-off">-${money(coupon.discountTotal)}</dd>`;
      total = Math.max(0, p.total - coupon.discountTotal);
    }
    return html + `<dt class="is-total">Total</dt><dd class="is-total">${money(total)}</dd>`;
  }

  function setupBooking(params) {
    const { init, campus, prefilled } = initialFromHash(params);
    renderWeights(init.range && HM.WEIGHT_RANGES.some((r) => r.id === init.range) ? init.range : 'bike');
    $('#book-prefill').hidden = !prefilled;
    if (user.email) $('#b-email').value = user.email;
    if (campus.coupon) $('#b-coupon').value = campus.coupon;
    if (campus.note) { $('#b-campus').hidden = false; $('#b-campus').textContent = campus.note; }

    if (init.service && $(`#b-service option[value="${init.service}"]`)) $('#b-service').value = init.service;
    quote = HM.quote.quoteForm({
      form: $('#book-form'), from: $('#b-from'), to: $('#b-to'), pickup: $('#b-pickup'), drop: $('#b-drop'),
      initial: init, campus, range: init.range || 'bike',
      service: () => $('#b-service').value,
      eventBags: () => $('#b-eventbags').value,
      onPrices(q) {
        HM.WEIGHT_RANGES.forEach((r) => {
          const x = q.state.quotes[r.id];
          const slot = $(`[data-price-for="${r.id}"]`, $('#b-weights'));
          if (slot) slot.textContent = x ? `from ${money(x.price.total)}` : 'from ₹ ...';
        });
      },
      onSummary(ctx, q) {
        $('#b-zone').textContent = ctx.zone;
        const qq = ctx.problem ? null : ctx.quote;
        const total = qq ? Math.max(0, qq.price.total - (coupon ? coupon.discountTotal : 0)) : null;
        $('#b-price').textContent = total != null ? money(total) : '₹ ...';
        $('#b-lines').innerHTML = priceLines(qq);
        if (ctx.problem) $('#b-msg').textContent = ctx.problem;
        else if (!qq) $('#b-msg').textContent = 'Working out your price.';
        else if ($('#b-service').value === 'events') {
          const n = Number($('#b-eventbags').value) || 1;
          $('#b-msg').textContent = `Event pricing for ${F.plural(n, 'bag')}, ${q.state.to ? `to ${q.state.to}` : `back to ${q.state.from}`}, held for ${ctx.hold}.`;
        } else if (q.state.to) $('#b-msg').textContent = `${ctx.range.name} for ${F.lowerFirst(ctx.range.label)}, ${qq.distanceKm} km, held for ${ctx.hold}.`;
        else if (backToPickup() && q.state.from) $('#b-msg').textContent = `${ctx.range.name} for ${F.lowerFirst(ctx.range.label)}, back to ${q.state.from}, held for ${ctx.hold}.`;
        else $('#b-msg').textContent = 'Choose where your bags should go.';
        if (coupon && qq && coupon.subtotal !== qq.price.total) applyCoupon(true);
      },
      onSubmit: createBooking
    });
    $('#b-weights').addEventListener('change', (e) => { if (e.target.name === 'b-weight') quote.selectRange(e.target.value); });
    $('#b-coupon-apply').addEventListener('click', () => applyCoupon(false));
    $('#b-group').addEventListener('change', () => { syncGroup(); if (coupon) applyCoupon(true); });
    $('#b-group').addEventListener('input', syncGroup);
    $('#b-service').addEventListener('change', () => { syncService(); quote.request(); });
    $('#b-eventbags').addEventListener('change', () => quote.request());
    $('#b-points').addEventListener('change', () => applyCoupon(true));
    $('#gd-view').addEventListener('click', () => { showTab('bookings'); renderBookings(); });
    $('#gd-again').addEventListener('click', () => { $('#group-done').hidden = true; $('#book-form').hidden = false; });
    syncService();
    syncGroup();
    loadPoints();
  }

  async function loadPoints() {
    try {
      const i = await HM.api('/bookings/me/insights', { silent: true });
      const pts = Number(i.loyaltyPoints) || 0;
      $('#b-points-n').textContent = pts;
      $('#b-points-row').hidden = pts <= 0;
    } catch (e) { /* points are optional */ }
  }

  const SERVICE_HINTS = {
    standard: 'We pick up, keep your bags sealed in a locker on the vehicle and deliver them.',
    scheduled: 'Book at least a few hours ahead and pay 15% less.',
    express: 'Priority pickup and delivery for 50% more.',
    store: 'We hold your bags, then bring them back to where we picked them up, or anywhere else you choose.',
    events: 'For weddings, concerts and groups. Priced per bag; we bring the bags back to the venue unless you choose another place.'
  };
  const backToPickup = () => ['store', 'events'].includes($('#b-service').value);
  function syncService() {
    const v = $('#b-service').value;
    $('#b-service-hint').textContent = SERVICE_HINTS[v] || '';
    $('#b-eventbags-fld').hidden = v !== 'events';
    const first = $('#b-to').querySelector('option[value=""]');
    if (first) first.textContent = backToPickup() ? 'Same as pickup' : 'Choose a place';
  }
  function syncGroup() {
    const n = Number($('#b-group').value) || 1;
    $('#b-separate-row').hidden = n < 2;
    if (n < 2) $('#b-separate').checked = false;
  }


  async function applyCoupon(quiet) {
    const code = $('#b-coupon').value.trim().toUpperCase();
    const msg = $('#b-coupon-msg');
    const q = quote && quote.state.quotes[quote.state.range];
    const points = $('#b-points').checked ? Number($('#b-points-n').textContent) || 0 : 0;
    if (!code && !points) { coupon = null; msg.textContent = ''; if (q) { $('#b-lines').innerHTML = priceLines(q); $('#b-price').textContent = money(q.price.total); } return; }
    if (!q) { msg.textContent = 'Choose places and times first.'; return; }
    try {
      const d = await HM.api('/coupons/validate', {
        method: 'POST', silent: true,
        body: { ...(code ? { code } : {}), subtotal: q.price.total, collegeCode: quote.campus.college || null, groupSize: Number($('#b-group').value) || 1, ...(points ? { redeemPoints: points } : {}) }
      });
      coupon = { ...d.discount, subtotal: q.price.total };
      const label = code || 'Your points';
      msg.textContent = coupon.discountTotal > 0 ? `${label} saves you ${money(coupon.discountTotal)}.` : `${label} doesn't change this price.`;
    } catch (err) {
      coupon = null;
      if (!quiet) msg.textContent = err.message;
    }
    $('#b-lines').innerHTML = priceLines(q);
    $('#b-price').textContent = money(Math.max(0, q.price.total - (coupon ? coupon.discountTotal : 0)));
  }

  async function createBooking(draft) {
    const err = $('#b-err');
    err.textContent = '';
    const rname = $('#b-rname').value.trim();
    const rphone = $('#b-rphone').value.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    if (rname && !/^[6-9]\d{9}$/.test(rphone)) { err.textContent = "Add the receiver's 10-digit mobile number, or leave both fields empty."; $('#b-rphone').focus(); return; }
    const email = $('#b-email').value.trim();
    const body = {
      serviceType: draft.serviceType || 'standard',
      pickup: { name: draft.from.name, lat: draft.from.lat, lng: draft.from.lng },
      ...(draft.to ? { drop: { name: draft.to.name, lat: draft.to.lat, lng: draft.to.lng } } : {}),
      pickupTime: draft.pickupTime,
      dropTime: draft.dropTime,
      bags: draft.bags,
      weightKg: draft.weightKg,
      dropWindow: $('#b-window').value,
      reminderRequested: $('#b-remind').checked
    };
    const instr = $('#b-instr').value.trim(); if (instr) body.dropInstructions = instr;
    if (rname) body.dropContact = { name: rname, phone: rphone };
    const notes = $('#b-notes').value.trim(); if (notes) body.notes = notes;
    const code = $('#b-coupon').value.trim().toUpperCase(); if (code) body.couponCode = code;
    if (draft.collegeCode) body.collegeCode = draft.collegeCode;
    const group = Number($('#b-group').value) || 1; if (group > 1) body.groupSize = Math.min(50, group);
    if ($('#b-points').checked) body.redeemPoints = Number($('#b-points-n').textContent) || 0;
    if (/^\S+@\S+\.\S+$/.test(email)) body.contactEmail = email;
    if ($('#b-separate').checked && group >= 2) { createGroup(body, Math.min(20, group)); return; }

    const btn = $('#b-submit');
    btn.disabled = true; btn.textContent = 'Booking';
    try {
      const d = await HM.api('/bookings', { method: 'POST', body, silent: true });
      try { sessionStorage.removeItem('hm_booking_draft'); } catch (e) { /* ignore */ }
      if (d.handoverOtp) HM.saveSessionOtp(d.booking.bookingId, d.handoverOtp);
      showBooked(d);
      loadBookings();
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Confirm booking';
    }
  }

  // One locker and one handover code per person (POST /bookings/group)
  async function createGroup(single, count) {
    const err = $('#b-err');
    const perBags = Math.max(1, Math.round(single.bags / count));
    const perKg = Math.max(1, Math.round(single.weightKg / count));
    const body = {
      serviceType: single.serviceType, pickup: single.pickup, pickupTime: single.pickupTime, dropTime: single.dropTime,
      dropWindow: single.dropWindow,
      members: Array.from({ length: count }, (_, i) => ({ label: `Person ${i + 1}`, bags: perBags, weightKg: perKg }))
    };
    if (single.drop) body.drop = single.drop;
    ['dropInstructions', 'collegeCode', 'couponCode'].forEach((k) => { if (single[k]) body[k] = single[k]; });
    const btn = $('#b-submit');
    btn.disabled = true; btn.textContent = 'Booking';
    try {
      const d = await HM.api('/bookings/group', { method: 'POST', body, silent: true });
      try { sessionStorage.removeItem('hm_booking_draft'); } catch (e) { /* ignore */ }
      d.reservations.forEach((r) => { if (r.handoverOtp) HM.saveSessionOtp(r.booking.bookingId, r.handoverOtp); });
      $('#book-form').hidden = true;
      $('#group-done').hidden = false;
      $('#gd-title').textContent = `Group ${d.groupBookingId} is booked`;
      $('#gd-list').innerHTML = d.reservations.map((r, i) =>
        `<div><dt>Person ${i + 1}: ${esc(r.booking.bookingId)}</dt><dd>Code ${esc(r.handoverOtp || '----')}${r.booking.locker ? `, locker ${esc(r.booking.locker)}${r.booking.vehicle && r.booking.vehicle.code ? ` on ${esc(r.booking.vehicle.code)}` : ''}` : ''}</dd></div>`).join('');
      $('#group-done').scrollIntoView({ behavior: 'smooth', block: 'start' });
      loadBookings();
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false; btn.textContent = 'Confirm booking';
    }
  }

  function qrPayload(b, otp) { return `HOLDMATE|${b.bookingId}|${b.locker || ''}|${otp}`; }

  function showBooked(d) {
    const b = d.booking;
    $('#book-form').hidden = true;
    $('#book-done').hidden = false;
    $('#bd-title').textContent = `${b.bookingId} is booked`;
    $('#bd-facts').innerHTML = [
      ['From', b.pickup && b.pickup.name], ['To', b.drop && b.drop.name],
      ['Pickup', F.fmtWhen(b.pickupTime)], ['Drop-off', F.fmtWhen(b.dropTime)],
      ['Seal number', b.sealNumber], ['Total', money(b.price && b.price.total)]
    ].filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
    $('#bd-otp').textContent = d.handoverOtp || '----';
    $('#bd-qr').innerHTML = d.handoverOtp && HM.qrSvg ? HM.qrSvg(qrPayload(b, d.handoverOtp), 2) : '';
    const wa = $('#bd-whatsapp');
    wa.hidden = !d.whatsappUrl;
    if (d.whatsappUrl) wa.href = d.whatsappUrl;
    $('#bd-pay').onclick = () => openPay(b);
    $('#bd-view').onclick = () => { openId = b.bookingId; showTab('bookings'); renderBookings(); };
    $('#book-done').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ==================== My bookings ==================== */
  async function loadBookings() {
    try {
      const [d, r] = await Promise.all([
        HM.api('/bookings', { silent: true }),
        HM.api('/reviews/mine', { silent: true }).catch(() => ({ bookingIds: [] }))
      ]);
      bookings = d.bookings || [];
      reviewed = new Set(r.bookingIds || []);
      renderBookings();
    } catch (err) {
      $('#bk-list').innerHTML = `<p class="notice notice--error">${esc(err.message)}</p>`;
    }
  }

  function bookingBody(b) {
    const otp = HM.sessionOtps && HM.sessionOtps[b.bookingId];
    const step = ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived', 'delivered'].indexOf(b.status);
    const steps = ['Booked', 'Picked up', 'Held', 'On the way', 'Arrived', 'Delivered'];
    const pay = b.payment || {};
    const live = !['delivered', 'cancelled'].includes(b.status);
    const canPay = live && !['paid', 'pending_verification', 'refunded'].includes(pay.status);
    const facts = [
      ['Pickup', F.fmtWhen(b.pickupTime)], ['Drop-off', F.fmtWhen(b.dropTime)],
      ['Seal', b.sealNumber], ['Locker', b.locker],
      ['Vehicle', b.vehicle && b.vehicle.code],
      ['Captain', b.vehicle && b.vehicle.captain && b.vehicle.captain.name],
      ['Weight', b.weightKg ? `${b.weightKg} kg, ${b.bags} bag${b.bags === 1 ? '' : 's'}` : ''],
      ['Payment', PAY_LABEL[pay.status] || 'Not paid yet']
    ].filter(([, v]) => v);
    const photos = (b.photos || []).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Seal photo for ${esc(b.bookingId)}" loading="lazy" /></a>`).join('');
    return `
      ${b.status === 'cancelled' ? '<p class="notice notice--warn" style="margin-top:14px">This booking was cancelled.</p>' : `<ol class="progress">${steps.map((s, i) => `<li class="${i < step ? 'is-done' : i === step ? 'is-now' : ''}">${s}</li>`).join('')}</ol>`}
      <div class="bk__grid">
        <div>
          <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
          ${b.dropSla && b.dropSla.status === 'overdue' ? `<p class="notice notice--warn" style="margin-top:12px">Running ${esc(F.fmtLate(b.dropSla.overdueMinutes))} late. We're on it; call us if you need an update.</p>` : ''}
          ${live ? `<div class="otp-card bk__otp"><p class="otp-card__label">Handover OTP</p>${otp ? `<p class="otp-card__code mono">${esc(otp)}</p>` : '<p class="small">Your 4-digit OTP was shown when you booked and sent to you by SMS and WhatsApp.</p>'}<p class="small muted">Share it only with your captain, after checking the seal.</p></div>` : ''}
          ${photos ? `<h3 style="margin-top:16px;font-size:1rem">Seal photos</h3><div class="photos">${photos}</div>` : ''}
        </div>
        ${live && otp && HM.qrSvg ? `<div class="otp-qr" aria-label="QR pass">${HM.qrSvg(qrPayload(b, otp), 2)}</div>` : ''}
      </div>
      <div class="row bk__actions">
        ${live ? `<button type="button" class="btn btn--sm" data-act="track" data-id="${b.bookingId}">Track live</button>` : ''}
        ${canPay ? `<button type="button" class="btn btn--sun btn--sm" data-act="pay" data-id="${b.bookingId}">Pay ${money(b.price && b.price.total)}</button>` : ''}
        ${b.status === 'booked' && b.canCancel ? `<button type="button" class="btn btn--secondary btn--sm" data-act="edit" data-id="${b.bookingId}">Change drop-off</button>` : ''}
        <button type="button" class="btn btn--secondary btn--sm" data-act="receipt" data-id="${b.bookingId}">Receipt</button>
        ${b.whatsappUrl && live ? `<a class="btn btn--ghost btn--sm" href="${esc(b.whatsappUrl)}" target="_blank" rel="noopener">WhatsApp details</a>` : ''}
        ${b.status === 'delivered' && !reviewed.has(b.bookingId) ? `<button type="button" class="btn btn--secondary btn--sm" data-act="review" data-id="${b.bookingId}">Rate this trip</button>` : ''}
        ${b.status === 'booked' && b.canCancel ? `<button type="button" class="btn btn--danger btn--sm" data-act="cancel" data-id="${b.bookingId}">Cancel booking</button>` : ''}
      </div>
      ${b.status === 'booked' && !b.canCancel ? '<p class="small muted" style="margin-top:10px">Pickup is close, so changes and cancellation need a call: +91 93619 85853.</p>' : ''}`;
  }

  function renderBookings() {
    const box = $('#bk-list');
    if (!bookings.length) {
      box.innerHTML = `<div class="empty"><img class="empty__art" src="/assets/empty-bags.svg" alt="" width="132" height="88" /><p class="empty__title">No bookings yet</p><p class="empty__text">When you book a pickup it shows up here with your OTP, seal photos and live tracking.</p><button type="button" class="btn" data-go="book">Book a pickup</button></div>`;
      return;
    }
    box.innerHTML = bookings.map((b) => {
      const open = b.bookingId === openId;
      return `<article class="bk" data-open="${open}">
        <button type="button" class="bk__head" aria-expanded="${open}" aria-controls="bkb-${b.bookingId}" data-toggle="${b.bookingId}">
          <span class="bk__route">${esc(b.pickup && b.pickup.name)} to ${esc(b.drop && b.drop.name)}</span>
          <span class="bk__meta"><span class="mono">${esc(b.bookingId)}</span>, pickup ${esc(F.fmtWhen(b.pickupTime))}</span>
          <span class="bk__right"><span class="badge badge--${b.status}">${STATUS_LABEL[b.status] || esc(b.status)}</span><span class="bk__price">${money(b.price && b.price.total)}</span></span>
        </button>
        <div class="bk__body" id="bkb-${b.bookingId}" ${open ? '' : 'hidden'}>${open ? bookingBody(b) : ''}</div>
      </article>`;
    }).join('');
  }

  $('#bk-list').addEventListener('click', async (e) => {
    const tog = e.target.closest('[data-toggle]');
    if (tog) { openId = openId === tog.dataset.toggle ? null : tog.dataset.toggle; renderBookings(); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const b = bookings.find((x) => x.bookingId === act.dataset.id);
    if (!b) return;
    if (act.dataset.act === 'track') { showTab('track'); track(b.bookingId); }
    else if (act.dataset.act === 'pay') openPay(b);
    else if (act.dataset.act === 'edit') openEdit(b);
    else if (act.dataset.act === 'receipt') openReceipt(b);
    else if (act.dataset.act === 'review') openReview(b);
    else if (act.dataset.act === 'cancel') {
      const ok = await HM.confirm({ title: `Cancel ${b.bookingId}?`, message: 'Free cancellation applies, and anything you paid goes back to how you paid.', confirmText: 'Cancel booking', cancelText: 'Keep it', danger: true });
      if (!ok) return;
      try {
        const d = await HM.api(`/bookings/${encodeURIComponent(b.bookingId)}/cancel`, { method: 'PATCH', body: {}, silent: true });
        HM.toast(d.message || 'Booking cancelled.');
        loadBookings();
      } catch (err) { HM.toast(err.message, 'err'); }
    }
  });

  /* ---------- Change drop-off ---------- */
  const dlgEdit = $('#dlg-edit');
  let editing = null;
  function openEdit(b) {
    editing = b;
    const places = (quote && quote.state.places) || [];
    $('#ed-to').innerHTML = places.map((p) => `<option value="${esc(p.name)}"${b.drop && p.name === b.drop.name ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
    if (b.drop && !places.some((p) => p.name === b.drop.name)) $('#ed-to').insertAdjacentHTML('afterbegin', `<option value="" selected>${esc(b.drop.name)} (current)</option>`);
    $('#ed-time').value = b.dropTime ? F.toLocalInput(new Date(b.dropTime)) : '';
    $('#ed-notes').value = b.notes || '';
    $('#ed-err').textContent = '';
    dlgEdit.showModal();
  }
  $('#edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editing) return;
    const body = {};
    const name = $('#ed-to').value;
    const place = quote && quote.state.places.find((p) => p.name === name);
    if (place && (!editing.drop || place.name !== editing.drop.name)) body.drop = { name: place.name, lat: place.lat, lng: place.lng };
    const t = F.fromLocalInput($('#ed-time').value);
    if (t && (!editing.dropTime || Math.abs(t - new Date(editing.dropTime)) > 60000)) body.dropTime = t.toISOString();
    const notes = $('#ed-notes').value.trim();
    if (notes !== (editing.notes || '')) body.notes = notes;
    if (!Object.keys(body).length) { dlgEdit.close(); return; }
    const btn = $('#ed-btn');
    btn.disabled = true;
    try {
      const d = await HM.api(`/bookings/${encodeURIComponent(editing.bookingId)}`, { method: 'PATCH', body, silent: true });
      dlgEdit.close();
      HM.toast(d.message || 'Booking updated.');
      loadBookings();
    } catch (err) {
      $('#ed-err').textContent = err.message;
    } finally { btn.disabled = false; }
  });

  /* ---------- Receipt ---------- */
  async function openReceipt(b) {
    const dlg = $('#dlg-receipt');
    $('#rc-body').innerHTML = '<p class="muted">Loading</p>';
    dlg.showModal();
    try {
      const { receipt: r } = await HM.api(`/bookings/${encodeURIComponent(b.bookingId)}/receipt`, { silent: true });
      const p = r.priceBreakdown || {};
      const rows = [
        ['Receipt', r.receiptNumber], ['Booking', r.bookingId], ['Date', F.fmtWhen(r.issuedAt)], ['Route', r.route],
        ['Pickup', F.fmtWhen(r.pickupTime)], ['Drop-off', F.fmtWhen(r.dropTime)],
        ['Base', money(p.base)], ['Distance', money(p.distance)], ['Holding', money(p.time)], ['Extra weight', money(p.weight)],
        p.couponDiscount ? ['Coupon', '-' + money(p.couponDiscount)] : null,
        p.groupDiscount ? ['Group discount', '-' + money(p.groupDiscount)] : null,
        p.loyaltyDiscount ? ['Points', '-' + money(p.loyaltyDiscount)] : null,
        ['Total', money(p.total)], ['Payment', PAY_LABEL[(r.payment || {}).status] || '']
      ].filter(Boolean);
      $('#rc-body').innerHTML = `<dl class="receipt">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl><p class="small muted" style="margin-top:12px">HoldMate, Station Road, Coimbatore 641001. support@holdmate.in</p>`;
    } catch (err) { $('#rc-body').innerHTML = `<p class="notice notice--error">${esc(err.message)}</p>`; }
  }
  $('#rc-print').addEventListener('click', () => window.print());

  /* ---------- Review ---------- */
  let reviewing = null;
  function openReview(b) { reviewing = b; $('#rv-err').textContent = ''; $('#rv-text').value = ''; $('#dlg-review').showModal(); }
  $('#rv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!reviewing) return;
    const rating = Number(($('input[name="rv-rate"]:checked') || {}).value || 5);
    const comment = $('#rv-text').value.trim();
    try {
      await HM.api('/reviews', { method: 'POST', silent: true, body: { bookingId: reviewing.bookingId, rating, ...(comment ? { comment } : {}), consentToPublish: $('#rv-consent').checked } });
      $('#dlg-review').close();
      HM.toast('Thank you for the review.');
      reviewed.add(reviewing.bookingId);
      renderBookings();
    } catch (err) { $('#rv-err').textContent = err.message; }
  });

  /* ---------- Payments ---------- */
  const dlgPay = $('#dlg-pay');
  let paying = null;
  let payConfig = null;
  async function openPay(b) {
    paying = b;
    $('#pay-id').textContent = b.bookingId;
    $('#pay-amount').textContent = money(b.price && b.price.total);
    $('#pay-err').textContent = '';
    $('#pay-choose').hidden = false;
    $('#pay-upi-box').hidden = true;
    if (!payConfig) payConfig = await HM.api('/payments/config', { silent: true }).catch(() => ({ enabled: false }));
    $('#pay-test').hidden = Boolean(payConfig.enabled);
    dlgPay.showModal();
  }
  async function verify(body) {
    const d = await HM.api('/payments/verify', { method: 'POST', body: { bookingId: paying.bookingId, ...body }, silent: true });
    dlgPay.close();
    HM.toast(d.message || 'Payment received.');
    loadBookings();
  }
  $('#pay-online').addEventListener('click', async () => {
    $('#pay-err').textContent = '';
    try {
      const o = await HM.api('/payments/create-order', { method: 'POST', body: { bookingId: paying.bookingId }, silent: true });
      if (o.keyId) {
        const Razorpay = await HM.loadRazorpay();
        if (!Razorpay) throw new Error("The payment window couldn't open. Try UPI instead.");
        dlgPay.close();
        new Razorpay({
          key: o.keyId, amount: o.amount, currency: o.currency, order_id: o.orderId, name: 'HoldMate',
          description: `Booking ${paying.bookingId}`, prefill: o.prefill, theme: { color: '#017869' },
          handler: (resp) => verify(resp).catch((err) => HM.toast(err.message, 'err'))
        }).open();
      } else {
        const ok = await HM.confirm({ title: 'Test payment', message: 'Online payments are in test mode on this server. Mark this booking as paid?', confirmText: 'Mark as paid' });
        if (ok) await verify({ method: 'upi' });
      }
    } catch (err) { $('#pay-err').textContent = err.message; }
  });
  $('#pay-upi').addEventListener('click', async () => {
    $('#pay-err').textContent = '';
    try {
      const o = await HM.api('/payments/create-order', { method: 'POST', body: { bookingId: paying.bookingId, provider: 'upi_direct' }, silent: true });
      $('#pay-choose').hidden = true;
      $('#pay-upi-box').hidden = false;
      $('#pay-upi-link').href = o.upiUri || '#';
      $('#pay-upi-qr').innerHTML = o.upiUri && HM.qrSvg ? HM.qrSvg(o.upiUri, 2) : '';
      $('#pay-utr').focus();
    } catch (err) { $('#pay-err').textContent = err.message; }
  });
  $('#pay-utr-btn').addEventListener('click', async () => {
    const utr = $('#pay-utr').value.trim();
    if (utr.length < 6) { $('#pay-err').textContent = 'Enter the transaction reference from your UPI app.'; return; }
    try { await verify({ razorpay_payment_id: utr, method: 'upi' }); } catch (err) { $('#pay-err').textContent = err.message; }
  });

  /* ==================== Live tracking ==================== */
  let mapPromise = null;
  let current = null;
  function ensureMap() {
    if (!mapPromise) mapPromise = HM.trackMap($('#tr-map')).catch(() => { $('#tr-map-note').textContent = "The map couldn't load. Tracking details still update below."; return null; });
    return mapPromise;
  }

  async function track(id) {
    const ref = String(id || '').trim().toUpperCase().replace(/^#/, '');
    $('#tr-err').textContent = '';
    if (!/^HM-(?:SEAL-)?[A-Z0-9]{3,10}$/.test(ref)) { $('#tr-err').textContent = 'Booking IDs start with HM-, like HM-4821.'; return; }
    $('#tr-id').value = ref;
    history.replaceState(null, '', `#track?id=${encodeURIComponent(ref)}`);
    try {
      const { tracking: t } = await HM.api('/track/' + encodeURIComponent(ref), { silent: true });
      current = t;
      $('#tr-out').innerHTML = HM.quote.trackingHtml({ ...HM.quote.describeTracking(t), mapUrl: '' });
      const m = await ensureMap();
      if (m) m.show({ pickup: t.pickup, drop: t.drop, vehicle: t.vehicle && t.vehicle.location });
      HM.live.track(t.bookingId);
    } catch (err) {
      $('#tr-err').textContent = err.status === 404 ? "We couldn't find that booking." : err.message;
    }
  }
  $('#tr-form').addEventListener('submit', (e) => { e.preventDefault(); track($('#tr-id').value); });

  /* ==================== Rewards and profile ==================== */
  let rewardsLoaded = false;
  async function loadRewards() {
    if (rewardsLoaded) return;
    rewardsLoaded = true;
    try {
      const i = await HM.api('/bookings/me/insights', { silent: true });
      const tier = i.tier || {};
      $('#rw-card').innerHTML = `
        <p class="hand">${esc(tier.name || 'Traveller')}</p>
        <p class="rw-points">${Number(i.loyaltyPoints) || 0}</p>
        <p class="muted">points${tier.perk ? `, ${esc(F.lowerFirst(tier.perk))}` : ''}</p>
        <dl class="facts">
          <div><dt>Trips completed</dt><dd>${Number(i.completedBookingsCount) || 0}</dd></div>
          <div><dt>Your referral code</dt><dd class="mono">${esc(i.referralCode || '')}</dd></div>
          ${i.recommendedCoupon ? `<div><dt>Try this code</dt><dd class="mono">${esc(i.recommendedCoupon)}</dd></div>` : ''}
        </dl>`;
    } catch (err) { $('#rw-card').innerHTML = `<p class="notice notice--error">${esc(err.message)}</p>`; }
    loadCommunities();
  }
  async function loadCommunities() {
    const box = $('#rw-comm');
    try {
      const d = await HM.api('/communities', { silent: true });
      const list = d.communities || [];
      box.innerHTML = list.length ? list.map((c) => `<li><b>${esc(c.name)}</b><p>${esc(c.description || '')}${c.groupDiscountPercent ? ` ${c.groupDiscountPercent}% off group trips.` : ''}</p><button type="button" class="btn ${c.joined ? 'btn--secondary' : ''} btn--sm" data-comm="${esc(c.slug)}" data-joined="${c.joined}">${c.joined ? 'Leave' : 'Join'}</button></li>`).join('') : '<li><p>No communities yet.</p></li>';
    } catch (err) { box.innerHTML = `<li><p>${esc(err.message)}</p></li>`; }
  }
  $('#rw-comm').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-comm]');
    if (!b) return;
    b.disabled = true;
    try {
      await HM.api(`/communities/${encodeURIComponent(b.dataset.comm)}/join`, { method: 'POST', body: { action: b.dataset.joined === 'true' ? 'leave' : 'join' }, silent: true });
      loadCommunities();
    } catch (err) { HM.toast(err.message, 'err'); b.disabled = false; }
  });

  function renderProfile() {
    $('#pf-facts').innerHTML = [['Name', user.name], ['Mobile', user.phone ? `+91 ${user.phone}` : ''], ['Email', user.email]]
      .filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('');
  }

  /* ==================== Live updates ==================== */
  let reloadTimer = null;
  function onBookingEvent(p) {
    const id = p && p.bookingId;
    if (!id) return;
    const mine = bookings.find((b) => b.bookingId === id);
    if (mine && p.status && p.status !== mine.status) HM.toast(`${id}: ${STATUS_LABEL[p.status] || p.status}`);
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(loadBookings, 300);
    if (current && current.bookingId === id) track(id);
  }
  function startLive() {
    HM.live.on('booking:status', onBookingEvent);
    HM.live.on('sync:update', onBookingEvent);
    HM.live.on('booking:payment', onBookingEvent);
    HM.live.on('vehicle:location', (p) => {
      if (!current || p.bookingId !== current.bookingId) return;
      mapPromise && mapPromise.then((m) => m && m.moveVehicle(p.lat, p.lng));
    });
    HM.live.on('settings:updated', () => { if (quote) quote.request(); });
    HM.live.on('admin:notice', (n) => {
      if (n && n.handoverOtp && n.bookingId) { HM.saveSessionOtp(n.bookingId, n.handoverOtp); loadBookings(); }
      if (n) HM.toast(`${n.title}: ${n.message}`, n.severity === 'critical' ? 'err' : 'ok', 8000);
    });
    HM.live.onStatus((on) => { $('#live-dot').hidden = !on; });
    HM.live.start();
  }

  /* ==================== Start ==================== */
  function start() {
    const first = (user.name || '').split(' ')[0];
    $('#dash-hello').textContent = first && first !== 'HoldMate' ? `Hello, ${first}` : 'Hello';
    renderProfile();
    const { tab, params } = parseHash();
    (HM.rangesReady || Promise.resolve()).then(() => setupBooking(tab === 'book' ? params : new URLSearchParams()));
    showTab(tab, { push: false });
    loadBookings();
    startLive();
    const trackId = params.get('id');
    if (tab === 'track' && trackId) track(trackId);
  }
})();
