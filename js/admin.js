/* ==========================================================================
   HoldMate — admin.js
   The admin console: overview and live alerts, bookings (assign, status,
   reschedule, cancel and refund, handover unlock, UPI checks, messages),
   fleet and lockers, people and roles, business settings, coupons and
   campuses, and the activity log. Every action is checked again by the
   server; this page only shows what the API allows.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = HM.esc;
  const money = HM.rupees;
  const F = HM.quote.fmt;
  const STATUS = { booked: 'Booked', picked_up: 'Picked up', in_locker: 'In locker', on_the_way: 'On the way', arrived: 'Arrived', delivered: 'Delivered', cancelled: 'Cancelled' };
  const PAY = { paid: 'Paid', pending: 'Not paid', pending_verification: 'UPI to check', refunded: 'Refunded', refund_pending: 'Refund pending', failed: 'Failed' };
  const VEH = { bike: '2-wheeler', auto: 'Auto', van: 'Van', truck: 'Truck' };
  const badge = (s) => `<span class="badge badge--${esc(s)}">${esc(STATUS[s] || s)}</span>`;
  const payBadge = (p) => {
    const s = (p && p.status) || 'pending';
    const cls = s === 'paid' ? 'ok' : s === 'pending_verification' ? 'warn' : s.startsWith('refund') ? 'neutral' : 'neutral';
    return `<span class="badge badge--${cls}">${esc(PAY[s] || s)}</span>`;
  };
  const when = (d) => (d ? F.fmtWhen(d) : '');
  async function call(path, opts) {
    try { return await HM.api(path, { silent: true, ...(opts || {}) }); } catch (err) { HM.toast(err.message, 'err', 5000); throw err; }
  }

  let me = null;
  let vehicles = [];
  let captains = [];

  /* ---------- Guard: admins only ---------- */
  HM.auth.ready.then((u) => {
    if (!u) { location.replace('/login.html?staff=1&redirect=' + encodeURIComponent('/admin.html')); return; }
    if (u.role !== 'admin') { location.replace(u.role === 'captain' ? '/captain.html' : '/dashboard.html'); return; }
    me = u;
    $('#who').textContent = `${u.name || 'Admin'}${u.phone ? `, +91 ${u.phone}` : ''}`;
    start();
  });
  $('#signout').addEventListener('click', async () => { await HM.auth.logout(); location.href = '/'; });

  /* ---------- Navigation ---------- */
  const VIEWS = ['overview', 'bookings', 'fleet', 'people', 'settings', 'growth', 'reports', 'activity'];
  const loaded = {};
  function show(view) {
    if (!VIEWS.includes(view)) view = 'overview';
    VIEWS.forEach((v) => { $(`#v-${v}`).hidden = v !== view; });
    $$('.con-nav__item').forEach((b) => (b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
    if (location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
    const load = { overview: loadOverview, bookings: loadBookings, fleet: loadFleet, people: loadPeople, settings: loadSettings, growth: loadGrowth, reports: loadReports, activity: loadLogs }[view];
    if (!loaded[view] || view === 'overview') { loaded[view] = true; load(); }
    if (view === 'overview' && fleetMap) fleetMap.then((m) => m && m.resize());
  }
  $$('.con-nav__item').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  document.addEventListener('click', (e) => { const j = e.target.closest('[data-jump]'); if (j) show(j.dataset.jump); });

  async function loadRefs() {
    const [v, c] = await Promise.all([call('/admin/vehicles').catch(() => ({ vehicles: [] })), call('/admin/captains').catch(() => ({ captains: [] }))]);
    vehicles = v.vehicles || [];
    captains = c.captains || [];
  }

  /* ==================== Overview ==================== */
  let fleetMap = null;
  async function loadOverview() {
    try {
      const [s, late, upi] = await Promise.all([
        call('/admin/stats'),
        call('/admin/bookings?sla=overdue&limit=20').catch(() => ({ bookings: [] })),
        call('/admin/bookings?search=&limit=100').catch(() => ({ bookings: [] }))
      ]);
      const by = (s.bookings && s.bookings.byStatus) || {};
      const active = ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived'].reduce((n, k) => n + (by[k] || 0), 0);
      const lk = s.lockers || {};
      const veh = s.vehicles || {};
      $('#ov-stats').innerHTML = [
        [s.bookings && s.bookings.today, 'Pickups today'],
        [active, 'Bookings in progress'],
        [by.delivered || 0, 'Delivered'],
        [money(s.revenue && s.revenue.bookedValue), 'Booked value'],
        [money(s.revenue && s.revenue.byPaymentStatus && s.revenue.byPaymentStatus.paid), 'Paid'],
        [s.customers, 'Customers'],
        [`${veh.active || 0} / ${(veh.active || 0) + (veh.idle || 0) + (veh.offline || 0)}`, 'Vehicles active'],
        [`${lk.free || 0}`, 'Lockers free']
      ].map(([v, k]) => `<div class="stat-card"><b>${esc(v == null ? 0 : v)}</b><span>${k}</span></div>`).join('');
      const items = [];
      (upi.bookings || []).filter((b) => b.payment && b.payment.status === 'pending_verification').forEach((b) => items.push(`<li><b class="mono">${esc(b.bookingId)}</b>: UPI reference ${esc(b.payment.ref || '')} to check <button type="button" class="btn btn--sm btn--secondary" data-open="${esc(b.bookingId)}">Open</button></li>`));
      (upi.bookings || []).filter((b) => b.handoverLocked).forEach((b) => items.push(`<li><b class="mono">${esc(b.bookingId)}</b>: handover locked after wrong OTPs <button type="button" class="btn btn--sm btn--secondary" data-open="${esc(b.bookingId)}">Open</button></li>`));
      (late.bookings || []).forEach((b) => items.push(`<li><b class="mono">${esc(b.bookingId)}</b>: drop-off running late (${esc(b.drop && b.drop.name)}) <button type="button" class="btn btn--sm btn--secondary" data-open="${esc(b.bookingId)}">Open</button></li>`));
      (upi.bookings || []).filter((b) => b.status === 'booked' && !b.vehicle).forEach((b) => items.push(`<li><b class="mono">${esc(b.bookingId)}</b>: no vehicle yet <button type="button" class="btn btn--sm btn--secondary" data-open="${esc(b.bookingId)}">Assign</button></li>`));
      $('#ov-attention').innerHTML = items.length ? items.slice(0, 12).join('') : '<li>Nothing needs you right now.</li>';
    } catch (e) { /* toast already shown */ }
    await loadRefs();
    if (!fleetMap) fleetMap = HM.trackMap($('#ov-map')).catch(() => { $('#ov-map-note').textContent = "The map couldn't load."; return null; });
    fleetMap.then((m) => {
      if (!m) return;
      const withPos = vehicles.filter((v) => v.location);
      m.fleet(withPos);
      $('#ov-map-note').textContent = withPos.length ? `${withPos.length} vehicle${withPos.length === 1 ? '' : 's'} sharing location.` : 'Vehicles appear here once captains share their location.';
    });
  }

  function addAlert(a) {
    const box = $('#ov-alerts');
    if (box.firstElementChild && box.firstElementChild.classList.contains('muted')) box.innerHTML = '';
    const li = document.createElement('li');
    li.className = a.severity === 'critical' ? 'is-critical' : a.severity === 'warn' ? 'is-warn' : '';
    li.innerHTML = `<time>${esc(new Date(a.at || Date.now()).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }))}</time><b>${esc(a.title || 'Update')}</b> ${esc(a.message || '')}`;
    box.prepend(li);
    while (box.children.length > 30) box.lastElementChild.remove();
    if (a.severity === 'warn' || a.severity === 'critical') HM.toast(`${a.title}: ${a.message}`, a.severity === 'critical' ? 'err' : 'ok', 6000);
  }

  /* ==================== Bookings ==================== */
  let bkPage = 1;
  async function loadBookings(page) {
    bkPage = page || bkPage;
    const q = new URLSearchParams({ page: String(bkPage), limit: '25' });
    const search = $('#f-search').value.trim(); if (search) q.set('search', search);
    const st = $('#f-status').value; if (st) q.set('status', st);
    const dt = $('#f-date').value; if (dt) q.set('date', dt);
    const sla = $('#f-sla').value; if (sla) q.set('sla', sla);
    try {
      const d = await call(`/admin/bookings?${q.toString()}`);
      const rows = d.bookings || [];
      $('#bk-rows').innerHTML = rows.length ? rows.map((b) => `<tr>
        <td data-label="Booking" class="mono">${esc(b.bookingId)}</td>
        <td data-label="Customer">${esc((b.customer && b.customer.name) || '')}<br><span class="muted small">${esc((b.customer && b.customer.phone) || '')}</span></td>
        <td data-label="Route">${esc(b.pickup && b.pickup.name)} to ${esc(b.drop && b.drop.name)}</td>
        <td data-label="Pickup">${esc(when(b.pickupTime))}</td>
        <td data-label="Status">${badge(b.status)}${b.handoverLocked ? ' <span class="badge badge--danger">Locked</span>' : ''}</td>
        <td data-label="Vehicle">${esc((b.vehicle && b.vehicle.code) || 'None')}</td>
        <td data-label="Payment">${payBadge(b.payment)}</td>
        <td data-label="Total" class="num">${money(b.price && b.price.total)}</td>
        <td><button type="button" class="btn btn--sm btn--secondary" data-open="${esc(b.bookingId)}">Open</button></td>
      </tr>`).join('') : '<tr><td colspan="9"><div class="empty"><p class="empty__title">No bookings match</p><p class="empty__text">Try clearing the filters.</p></div></td></tr>';
      $('#bk-pager').innerHTML = `<span>${d.total || 0} booking${d.total === 1 ? '' : 's'}, page ${d.page || 1} of ${d.pages || 1}</span><span class="row">${(d.page || 1) > 1 ? '<button type="button" class="btn btn--sm btn--secondary" data-bkpage="-1">Previous</button>' : ''}${(d.page || 1) < (d.pages || 1) ? '<button type="button" class="btn btn--sm btn--secondary" data-bkpage="1">Next</button>' : ''}</span>`;
    } catch (e) { $('#bk-rows').innerHTML = '<tr><td colspan="9" class="muted">Could not load bookings.</td></tr>'; }
  }
  $('#bk-filters').addEventListener('submit', (e) => { e.preventDefault(); loadBookings(1); });
  $('#bk-pager').addEventListener('click', (e) => { const b = e.target.closest('[data-bkpage]'); if (b) loadBookings(bkPage + Number(b.dataset.bkpage)); });
  document.addEventListener('click', (e) => { const o = e.target.closest('[data-open]'); if (o) openBooking(o.dataset.open); });

  /* ---------- Booking detail ---------- */
  const dlg = $('#dlg-booking');
  let open = null;
  async function openBooking(id) {
    $('#bd-title').textContent = id;
    $('#bd-body').innerHTML = '<p class="muted">Loading</p>';
    if (!dlg.open) dlg.showModal();
    try {
      if (!vehicles.length) await loadRefs();
      const d = await call(`/admin/bookings/${encodeURIComponent(id)}/full`);
      open = d.booking;
      renderBooking(d);
    } catch (e) { $('#bd-body').innerHTML = '<p class="notice notice--error">Could not load this booking.</p>'; }
  }

  function renderBooking(d) {
    const b = d.booking;
    const live = !['delivered', 'cancelled'].includes(b.status);
    const step = ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived', 'delivered'].indexOf(b.status);
    const cust = b.customer || {};
    const pay = b.payment || {};
    const facts = [
      ['Customer', cust.name], ['Phone', cust.phone ? `+91 ${cust.phone}` : ''], ['Email', cust.email],
      ['From', b.pickup && b.pickup.name], ['To', b.drop && b.drop.name],
      ['Pickup', when(b.pickupTime)], ['Drop-off', `${when(b.dropTime)}${b.dropWindow ? `, ${b.dropWindow === 'exact' ? 'within 10 min' : b.dropWindow === '1hr' ? 'within 1 hour' : 'within 30 min'}` : ''}`],
      ['Weight', `${b.weightKg} kg, ${b.bags} bag${b.bags === 1 ? '' : 's'}`], ['Seal', b.sealNumber], ['Locker', b.locker],
      ['Vehicle', b.vehicle ? `${b.vehicle.code}${b.vehicle.captain ? `, ${b.vehicle.captain.name}` : ''}` : 'Not assigned'],
      ['Total', money(b.price && b.price.total)], ['Payment', `${PAY[pay.status] || pay.status || 'Not paid'}${pay.ref ? ` (${pay.ref})` : ''}`],
      ['Handover OTP', b.handoverLocked ? 'Locked after 5 wrong tries' : `${b.handoverAttempts || 0} wrong tries so far`],
      ['Receiver', b.dropContact ? `${b.dropContact.name}, ${b.dropContact.phone}` : ''], ['Gate note', b.dropInstructions], ['Notes', b.notes]
    ].filter(([, v]) => v);
    const photos = (b.photos || []).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="Seal photo" loading="lazy" /></a>`).join('');
    const history = [...(b.statusHistory || []).map((h) => ({ at: h.at, text: `${STATUS[h.status] || h.status}${h.actorName ? ` by ${h.actorName}` : ''}${h.note ? `: ${h.note}` : ''}` })),
      ...(d.auditLogs || []).map((l) => ({ at: l.occurredAt, text: l.message }))]
      .sort((x, y) => new Date(y.at) - new Date(x.at)).slice(0, 40);
    const vehOpts = vehicles.filter((v) => v.status !== 'offline').map((v) => `<option value="${esc(v.code)}"${b.vehicle && b.vehicle.code === v.code ? ' selected' : ''}>${esc(v.code)} (${VEH[v.type] || v.type}${v.captain ? `, ${esc(v.captain.name)}` : ', no captain'}, ${(v.lockers && v.lockers.free) || 0} free)</option>`).join('');
    const statusOpts = Object.keys(STATUS).map((s) => `<option value="${s}"${s === b.status ? ' selected' : ''}>${STATUS[s]}</option>`).join('');

    $('#bd-title').textContent = `${b.bookingId}: ${STATUS[b.status] || b.status}`;
    $('#bd-body').innerHTML = `
      ${b.status === 'cancelled' ? '' : `<ol class="progress">${['Booked', 'Picked up', 'Held', 'On the way', 'Arrived', 'Delivered'].map((s, i) => `<li class="${i < step ? 'is-done' : i === step ? 'is-now' : ''}">${s}</li>`).join('')}</ol>`}
      <div class="bd-grid">
        <div>
          <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
          ${photos ? `<h3 style="margin-top:16px;font-size:1rem">Seal photos</h3><div class="photos">${photos}</div>` : '<p class="muted small" style="margin-top:14px">No seal photos yet.</p>'}
          <h3 style="margin-top:16px;font-size:1rem">History</h3>
          <ul class="history">${history.map((h) => `<li><time>${esc(when(h.at))}</time>${esc(h.text)}</li>`).join('')}</ul>
        </div>
        <div class="bd-actions">
          ${live ? `<form class="bd-action" data-act="assign"><h3>Vehicle and captain</h3><div class="fld"><label for="ba-veh">Vehicle</label><select id="ba-veh">${vehOpts}</select></div><button type="submit" class="btn btn--sm">Assign vehicle</button></form>` : ''}
          ${pay.status === 'pending_verification' ? `<form class="bd-action" data-act="upi"><h3>UPI payment to check</h3><p class="small">Reference <b class="mono">${esc(pay.ref || '')}</b>. Check it in your bank app, then confirm.</p><div class="row"><button type="submit" class="btn btn--sm" data-approve="1">Mark as paid</button><button type="submit" class="btn btn--sm btn--secondary" data-approve="0">Reject</button></div></form>` : ''}
          ${live ? `<form class="bd-action" data-act="schedule"><h3>Reschedule</h3><div class="fields">
              <div class="fld"><label for="bs-pick">Pickup</label><input id="bs-pick" type="datetime-local" value="${b.pickupTime ? F.toLocalInput(new Date(b.pickupTime)) : ''}" ${b.status === 'booked' ? '' : 'disabled'} /></div>
              <div class="fld"><label for="bs-drop">Drop-off</label><input id="bs-drop" type="datetime-local" value="${b.dropTime ? F.toLocalInput(new Date(b.dropTime)) : ''}" /></div>
              <div class="fld"><label for="bs-place">Drop-off place</label><select id="bs-place"><option value="">Keep ${esc(b.drop && b.drop.name)}</option></select></div>
              <div class="fld"><label for="bs-note">Note</label><input id="bs-note" maxlength="300" placeholder="Why it changed" /></div>
            </div><button type="submit" class="btn btn--sm">Save new times</button></form>` : ''}
          <form class="bd-action" data-act="status"><h3>Change status</h3><div class="fields">
              <div class="fld"><label for="bt-status">Status</label><select id="bt-status">${statusOpts}</select></div>
              <div class="fld"><label for="bt-note">Note</label><input id="bt-note" maxlength="300" /></div>
            </div>
            ${pay.status === 'paid' ? '<label class="check" style="margin-top:8px"><input type="checkbox" id="bt-refund" /> Refund the payment if cancelling</label>' : ''}
            <button type="submit" class="btn btn--sm">Update status</button></form>
          ${live ? `<form class="bd-action" data-act="unlock"><h3>Handover OTP</h3><p class="small">Reset the wrong-OTP counter if the customer was locked out.</p><label class="check"><input type="checkbox" id="bu-regen" /> Also make a new OTP and send it to the customer</label><button type="submit" class="btn btn--sm btn--secondary">Unlock handover</button><p class="otp-card__code mono" id="bu-otp" hidden></p></form>` : ''}
          <form class="bd-action" data-act="message"><h3>Message the customer</h3>${cust.phone ? `<p class="small"><button type="button" class="link-btn" data-whatsapp="${esc(b.bookingId)}">Send the booking details on WhatsApp</button></p>` : ''}<div class="fld"><label for="bm-text">Message</label><textarea id="bm-text" maxlength="500" placeholder="Your captain is 10 minutes away."></textarea></div><button type="submit" class="btn btn--sm btn--secondary">Send</button></form>
        </div>
      </div>`;
    if (live) {
      (HM.ensurePlaces ? HM.ensurePlaces() : HM.placesReady).then((p) => {
        const sel = $('#bs-place');
        if (!sel || !p) return;
        sel.insertAdjacentHTML('beforeend', (p.places || []).map((x) => `<option value="${esc(x.name)}">${esc(x.name)}</option>`).join(''));
        sel._places = p.places || [];
      });
    }
  }

  $('#bd-body').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.closest('[data-act]');
    if (!f || !open) return;
    const id = encodeURIComponent(open.bookingId);
    const btn = e.submitter || f.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      if (f.dataset.act === 'assign') {
        await call(`/admin/bookings/${id}/assign`, { method: 'PATCH', body: { vehicleId: $('#ba-veh').value } });
        HM.toast('Vehicle assigned. The captain sees it now.');
      } else if (f.dataset.act === 'upi') {
        const approve = btn && btn.dataset.approve === '1';
        await call(`/admin/bookings/${id}/verify-upi`, { method: 'POST', body: { approve } });
        HM.toast(approve ? 'Marked as paid.' : 'UPI reference rejected.');
      } else if (f.dataset.act === 'schedule') {
        const body = {};
        const p = F.fromLocalInput($('#bs-pick').value);
        const dr = F.fromLocalInput($('#bs-drop').value);
        if (p && open.status === 'booked' && Math.abs(p - new Date(open.pickupTime)) > 60000) body.pickupTime = p.toISOString();
        if (dr && Math.abs(dr - new Date(open.dropTime)) > 60000) body.dropTime = dr.toISOString();
        const pl = ($('#bs-place')._places || []).find((x) => x.name === $('#bs-place').value);
        if (pl) body.drop = { name: pl.name, lat: pl.lat, lng: pl.lng };
        const note = $('#bs-note').value.trim(); if (note) body.note = note;
        if (!body.pickupTime && !body.dropTime && !body.drop) { HM.toast('Change a time or the drop-off place first.'); return; }
        await call(`/admin/bookings/${id}/schedule`, { method: 'PATCH', body });
        HM.toast('Rescheduled. The captain and customer have been updated.');
      } else if (f.dataset.act === 'status') {
        const status = $('#bt-status').value;
        if (status === open.status) { HM.toast('Choose a different status.'); return; }
        if (status === 'cancelled') {
          const ok = await HM.confirm({ title: `Cancel ${open.bookingId}?`, message: 'The customer and captain will be told straight away.', confirmText: 'Cancel booking', cancelText: 'Keep it', danger: true });
          if (!ok) return;
        }
        const body = { status };
        const note = $('#bt-note').value.trim(); if (note) body.note = note;
        if ($('#bt-refund') && $('#bt-refund').checked) body.refund = true;
        await call(`/admin/bookings/${id}/status`, { method: 'PATCH', body });
        HM.toast(`Status changed to ${STATUS[status]}.`);
      } else if (f.dataset.act === 'unlock') {
        const d = await call(`/admin/bookings/${id}/unlock-handover`, { method: 'POST', body: { regenerateOtp: $('#bu-regen').checked } });
        HM.toast(d.message || 'Handover unlocked.');
        if (d.handoverOtp) { const o = $('#bu-otp'); o.hidden = false; o.textContent = d.handoverOtp; return; }
      } else if (f.dataset.act === 'message') {
        const message = $('#bm-text').value.trim();
        if (message.length < 2) { HM.toast('Write a message first.'); return; }
        await call('/admin/broadcast', { method: 'POST', body: { target: 'booking', bookingId: open.bookingId, title: `About your booking ${open.bookingId}`, message } });
        HM.toast('Message sent.');
        $('#bm-text').value = '';
        return;
      }
      await openBooking(open.bookingId);
      if (loaded.bookings) loadBookings();
    } catch (err) { /* toast shown */ } finally { if (btn) btn.disabled = false; }
  });

  $('#bd-body').addEventListener('click', async (e) => {
    const w = e.target.closest('[data-whatsapp]');
    if (!w) return;
    try {
      const d = await call(`/bookings/${encodeURIComponent(w.dataset.whatsapp)}/whatsapp`);
      if (d.whatsappUrl) window.open(d.whatsappUrl, '_blank', 'noopener');
    } catch (err) { /* toast */ }
  });

  /* ==================== Fleet ==================== */
  async function loadFleet() {
    await loadRefs();
    $('#fl-rows').innerHTML = vehicles.length ? vehicles.map((v) => `<tr>
      <td data-label="Vehicle" class="mono">${esc(v.code)}</td>
      <td data-label="Type">${esc(VEH[v.type] || v.type)}</td>
      <td data-label="Captain">${v.captain ? `${esc(v.captain.name)}<br><span class="muted small">${esc(v.captain.phone || '')}</span>` : '<span class="muted">No captain</span>'}</td>
      <td data-label="Status"><span class="badge badge--${v.status === 'active' ? 'ok' : v.status === 'offline' ? 'danger' : 'neutral'}">${v.status === 'offline' ? 'Off duty' : esc(v.status)}</span></td>
      <td data-label="Lockers">${(v.lockers && v.lockers.free) || 0} free of ${v.lockerCount}${v.lockers && v.lockers.disabled ? `, ${v.lockers.disabled} disabled` : ''}</td>
      <td data-label="Last seen">${v.lastSeenAt ? esc(when(v.lastSeenAt)) : '<span class="muted">Not yet</span>'}</td>
      <td><span class="row-actions"><button type="button" class="btn btn--sm btn--secondary" data-veh-edit="${esc(v.code)}">Edit</button><button type="button" class="btn btn--sm btn--secondary" data-veh-lockers="${esc(v.code)}">Lockers</button><button type="button" class="btn btn--sm btn--ghost" data-veh-del="${esc(v.code)}">Remove</button></span></td>
    </tr>`).join('') : '<tr><td colspan="7"><div class="empty"><p class="empty__title">No vehicles yet</p><p class="empty__text">Add your first vehicle to start taking bookings.</p></div></td></tr>';
  }

  const dlgVeh = $('#dlg-vehicle');
  let editingVeh = null;
  function openVehicle(v) {
    editingVeh = v || null;
    $('#vh-title').textContent = v ? `Edit ${v.code}` : 'Add a vehicle';
    $('#vh-code').value = v ? v.code : '';
    $('#vh-code').disabled = Boolean(v);
    $('#vh-type').value = v ? v.type : 'van';
    $('#vh-lockers').value = v ? v.lockerCount : '';
    $('#vh-status').value = v ? v.status : 'idle';
    $('#vh-captain').innerHTML = '<option value="">No captain</option>' + captains.map((c) => `<option value="${esc(c.id)}"${v && v.captain && String(v.captain.id) === String(c.id) ? ' selected' : ''}>${esc(c.name)} (${esc(c.phone || '')})</option>`).join('');
    $('#vh-err').textContent = '';
    dlgVeh.showModal();
  }
  $('#fl-add').addEventListener('click', async () => { if (!captains.length) await loadRefs(); openVehicle(null); });
  $('#vh-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { type: $('#vh-type').value, status: $('#vh-status').value, captainId: $('#vh-captain').value || null };
    const n = Number($('#vh-lockers').value);
    if (n) body.lockerCount = n;
    try {
      if (editingVeh) {
        if (body.lockerCount === editingVeh.lockerCount) delete body.lockerCount;
        await HM.api(`/admin/vehicles/${encodeURIComponent(editingVeh.code)}`, { method: 'PATCH', body, silent: true });
      } else {
        body.code = $('#vh-code').value.trim().toUpperCase();
        if (!/^HM-[A-Z0-9]{1,6}$/.test(body.code)) { $('#vh-err').textContent = 'Vehicle codes look like HM-05.'; return; }
        await HM.api('/admin/vehicles', { method: 'POST', body, silent: true });
      }
      dlgVeh.close();
      HM.toast('Vehicle saved.');
      loadFleet();
    } catch (err) { $('#vh-err').textContent = err.message; }
  });

  let lockersFor = null;
  async function showLockers(code) {
    lockersFor = code;
    const box = $('#fl-lockers');
    box.hidden = false;
    box.innerHTML = '<p class="muted">Loading lockers</p>';
    try {
      const d = await call(`/vehicles/${encodeURIComponent(code)}/lockers`);
      box.innerHTML = `<h2 class="panel__title">Lockers on ${esc(code)}</h2><p class="muted small">Select an empty locker to take it out of use (for repairs), or a disabled one to bring it back. Lockers with bags can't be changed.</p>
        <div class="locker-grid">${(d.lockers || []).map((l) => `<button type="button" class="locker" data-locker="${esc(l.label)}" data-status="${esc(l.status)}" ${l.status === 'holding' || l.status === 'out_for_delivery' ? 'disabled' : ''}>${esc(l.label)}<small>${l.status === 'free' ? 'Empty' : l.status === 'disabled' ? 'Disabled' : 'Has bags'}</small></button>`).join('')}</div>`;
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) { box.innerHTML = '<p class="notice notice--error">Could not load lockers.</p>'; }
  }
  $('#fl-lockers').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-locker]');
    if (!b || b.disabled || !lockersFor) return;
    const disable = b.dataset.status === 'free';
    try {
      await call(`/admin/vehicles/${encodeURIComponent(lockersFor)}/lockers/${b.dataset.locker}`, { method: 'PATCH', body: { disabled: disable } });
      showLockers(lockersFor);
      loadFleet();
    } catch (err) { /* toast shown */ }
  });
  $('#fl-rows').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-veh-edit]');
    const lk = e.target.closest('[data-veh-lockers]');
    const del = e.target.closest('[data-veh-del]');
    if (ed) openVehicle(vehicles.find((v) => v.code === ed.dataset.vehEdit));
    if (lk) showLockers(lk.dataset.vehLockers);
    if (del) {
      const ok = await HM.confirm({ title: `Remove ${del.dataset.vehDel}?`, message: 'Its lockers are removed too. Vehicles with active bookings cannot be removed.', confirmText: 'Remove vehicle', danger: true });
      if (!ok) return;
      try { await call(`/admin/vehicles/${encodeURIComponent(del.dataset.vehDel)}`, { method: 'DELETE' }); HM.toast('Vehicle removed.'); loadFleet(); } catch (err) { /* toast */ }
    }
  });

  /* ==================== People ==================== */
  let ptab = 'captain';
  async function loadPeople() {
    $$('[data-ptab]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.ptab === ptab)));
    $('#pp-search-form').hidden = ptab !== 'customer';
    const rows = $('#pp-rows');
    rows.innerHTML = '<tr><td class="muted">Loading</td></tr>';
    try {
      if (ptab === 'captain') {
        await loadRefs();
        $('#pp-head').innerHTML = '<tr><th>Captain</th><th>Mobile</th><th>Vehicles</th><th><span class="visually-hidden">Actions</span></th></tr>';
        rows.innerHTML = captains.length ? captains.map((c) => `<tr>
          <td data-label="Captain">${esc(c.name)}</td><td data-label="Mobile">${esc(c.phone || '')}</td>
          <td data-label="Vehicles">${(c.vehicles || []).length ? esc(c.vehicles.join(', ')) : '<span class="muted">None, assign one in Fleet</span>'}</td>
          <td><span class="row-actions"><button type="button" class="btn btn--sm btn--secondary" data-role="${esc(c.id)}" data-to="admin" data-name="${esc(c.name)}">Make admin</button><button type="button" class="btn btn--sm btn--ghost" data-role="${esc(c.id)}" data-to="customer" data-name="${esc(c.name)}">Remove captain role</button></span></td>
        </tr>`).join('') : '<tr><td colspan="4"><div class="empty"><p class="empty__title">No captains yet</p><p class="empty__text">Add a captain with their mobile number, then give them a vehicle in Fleet.</p></div></td></tr>';
      } else {
        const q = new URLSearchParams({ role: ptab });
        const search = $('#pp-search').value.trim();
        if (ptab === 'customer' && search) q.set('search', search);
        const d = await call(`/admin/customers?${q.toString()}`);
        const list = (d.customers || []).slice(0, 200);
        if (ptab === 'admin') {
          $('#pp-head').innerHTML = '<tr><th>Admin</th><th>Mobile</th><th>Email</th><th><span class="visually-hidden">Actions</span></th></tr>';
          rows.innerHTML = list.map((u) => `<tr><td data-label="Admin">${esc(u.name)}${String(u.id) === String(me._id || me.id) ? ' <span class="badge badge--neutral">You</span>' : ''}</td><td data-label="Mobile">${esc(u.phone || '')}</td><td data-label="Email">${esc(u.email || '')}</td>
            <td>${String(u.id) === String(me._id || me.id) ? '' : `<button type="button" class="btn btn--sm btn--ghost" data-role="${esc(u.id)}" data-to="customer" data-name="${esc(u.name)}">Remove admin role</button>`}</td></tr>`).join('');
        } else {
          $('#pp-head').innerHTML = '<tr><th>Customer</th><th>Mobile</th><th>Email</th><th class="num">Bookings</th><th class="num">Spent</th><th>Last sign-in</th><th><span class="visually-hidden">Actions</span></th></tr>';
          rows.innerHTML = list.length ? list.map((u) => `<tr><td data-label="Customer">${esc(u.name)}</td><td data-label="Mobile">${esc(u.phone || '')}</td><td data-label="Email">${esc(u.email || '')}</td>
            <td data-label="Bookings" class="num">${Number(u.totalBookings) || 0}</td><td data-label="Spent" class="num">${money(u.totalSpent)}</td><td data-label="Last sign-in">${u.lastLoginAt ? esc(when(u.lastLoginAt)) : ''}</td>
            <td><span class="row-actions"><button type="button" class="btn btn--sm btn--secondary" data-history="${esc(u.id)}">History</button><button type="button" class="btn btn--sm btn--ghost" data-role="${esc(u.id)}" data-to="captain" data-name="${esc(u.name)}">Make captain</button><button type="button" class="btn btn--sm btn--ghost" data-role="${esc(u.id)}" data-to="admin" data-name="${esc(u.name)}">Make admin</button></span></td></tr>`).join('') : '<tr><td colspan="7" class="muted">No customers found.</td></tr>';
        }
      }
    } catch (err) { rows.innerHTML = '<tr><td class="muted">Could not load people.</td></tr>'; }
  }
  $$('[data-ptab]').forEach((t) => t.addEventListener('click', () => { ptab = t.dataset.ptab; loadPeople(); }));
  $('#pp-search-form').addEventListener('submit', (e) => { e.preventDefault(); loadPeople(); });
  $('#pp-rows').addEventListener('click', async (e) => {
    const h = e.target.closest('[data-history]');
    if (h) { openCustomer(h.dataset.history); return; }
    const b = e.target.closest('[data-role]');
    if (!b) return;
    const to = b.dataset.to;
    const words = { admin: 'an admin (full control of HoldMate)', captain: 'a captain', customer: 'a customer (no staff access)' };
    const ok = await HM.confirm({ title: `Change ${b.dataset.name}'s role?`, message: `They will become ${words[to]}. This applies the next time they open a page.`, confirmText: 'Change role', danger: to !== 'captain' });
    if (!ok) return;
    try { await call(`/admin/users/${encodeURIComponent(b.dataset.role)}/role`, { method: 'PATCH', body: { role: to } }); HM.toast('Role changed.'); loadPeople(); } catch (err) { /* toast */ }
  });
  $('#pp-add').addEventListener('click', () => { $('#sf-err').textContent = ''; $('#sf-form').reset(); $('#dlg-staff').showModal(); });
  $('#sf-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = $('#sf-phone').value.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    const name = $('#sf-name').value.trim();
    if (name.length < 2) { $('#sf-err').textContent = 'Enter their name.'; return; }
    if (!/^[6-9]\d{9}$/.test(phone)) { $('#sf-err').textContent = 'Enter a 10-digit Indian mobile number.'; return; }
    try {
      const role = $('#sf-role').value;
      await HM.api('/admin/staff', { method: 'POST', body: { name, phone, role }, silent: true });
      $('#dlg-staff').close();
      HM.toast(`${name} can now sign in as ${role === 'admin' ? 'an admin' : 'a captain'}.`);
      ptab = role;
      loadPeople();
    } catch (err) { $('#sf-err').textContent = err.message; }
  });

  /* ==================== Settings ==================== */
  let settingsDirty = false;
  function rangeRows(ranges) {
    $('#st-ranges').innerHTML = ranges.map((r, i) => {
      const last = i === ranges.length - 1;
      return `<div class="range-row" data-i="${i}">
        ${HM.vehicleSvg(r.vehicle)}
        <div class="fld"><label for="sr-veh-${i}">Vehicle</label><select id="sr-veh-${i}" data-k="vehicle">${Object.keys(VEH).map((v) => `<option value="${v}"${v === r.vehicle ? ' selected' : ''}>${VEH[v]}</option>`).join('')}</select></div>
        <div class="fld"><label for="sr-kg-${i}">Up to (kg)</label><input id="sr-kg-${i}" data-k="maxKg" type="number" min="1" max="999" step="1" value="${last ? '' : r.maxKg}" ${last ? 'disabled placeholder="No limit"' : ''} /></div>
        <div class="fld"><label for="sr-bags-${i}">Up to (bags)</label><input id="sr-bags-${i}" data-k="maxBags" type="number" min="1" max="99" step="1" value="${last ? '' : r.maxBags}" ${last ? 'disabled placeholder="No limit"' : ''} /></div>
        <p class="range-row__label" data-label></p>
      </div>`;
    }).join('');
    labelRanges();
  }
  function readRanges() {
    return $$('.range-row').map((row, i, all) => {
      const last = i === all.length - 1;
      return { vehicle: $('[data-k="vehicle"]', row).value, maxKg: last ? null : Number($('[data-k="maxKg"]', row).value) || null, maxBags: last ? null : Number($('[data-k="maxBags"]', row).value) || null };
    });
  }
  function labelRanges() {
    const rs = readRanges();
    $$('.range-row').forEach((row, i) => {
      const prev = rs[i - 1];
      const r = rs[i];
      const lbl = r.maxKg == null ? `Over ${prev ? prev.maxKg : 0} kg` : prev ? `${prev.maxKg} to ${r.maxKg} kg` : `Up to ${r.maxKg} kg`;
      $('[data-label]', row).textContent = `${lbl}: ${VEH[r.vehicle]}`;
      const svg = row.querySelector('svg');
      if (svg) svg.outerHTML = HM.vehicleSvg(r.vehicle);
    });
  }
  $('#st-ranges').addEventListener('input', () => { settingsDirty = true; labelRanges(); });
  $('#st-form').addEventListener('input', () => { settingsDirty = true; });

  function fillSettings(s) {
    $$('[data-rate]').forEach((el) => { el.value = s.rates[el.dataset.rate]; });
    $$('[data-mult]').forEach((el) => { el.value = s.rates.multipliers[el.dataset.mult]; });
    $('#st-radius').value = s.serviceRadiusKm;
    $('#st-minH').value = s.limits.minHours;
    $('#st-maxH').value = s.limits.maxHours;
    $('#st-cancel').value = s.limits.cancelBeforeMinutes;
    rangeRows(s.weightRanges);
    $('#st-updated').textContent = s.updatedAt ? `Last changed ${when(s.updatedAt)}${s.updatedBy && s.updatedBy.name ? ` by ${s.updatedBy.name}` : ''}` : 'Using the default values';
    settingsDirty = false;
  }
  async function loadSettings() {
    try { const d = await call('/admin/settings'); fillSettings(d.settings); } catch (e) { /* toast */ }
  }
  $('#st-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#st-err').textContent = '';
    const rates = { multipliers: {} };
    $$('[data-rate]').forEach((el) => { rates[el.dataset.rate] = Number(el.value); });
    $$('[data-mult]').forEach((el) => { rates.multipliers[el.dataset.mult] = Number(el.value); });
    const body = {
      rates,
      weightRanges: readRanges(),
      serviceRadiusKm: Number($('#st-radius').value),
      limits: { minHours: Number($('#st-minH').value), maxHours: Number($('#st-maxH').value), cancelBeforeMinutes: Number($('#st-cancel').value) }
    };
    const btn = $('#st-save');
    btn.disabled = true;
    try {
      const d = await HM.api('/admin/settings', { method: 'PUT', body, silent: true });
      fillSettings(d.settings);
      HM.toast('Saved. The website, dashboards and pricing now use these values.');
    } catch (err) { $('#st-err').textContent = err.message; } finally { btn.disabled = false; }
  });
  $('#st-reset').addEventListener('click', async () => {
    const ok = await HM.confirm({ title: 'Reset all settings?', message: 'Prices, weight ranges, radius and limits go back to the original values.', confirmText: 'Reset', danger: true });
    if (!ok) return;
    try { const d = await call('/admin/settings/reset', { method: 'POST', body: {} }); fillSettings(d.settings); HM.toast('Settings reset.'); } catch (err) { /* toast */ }
  });

  /* ==================== Coupons, campuses, reviews, partners, messages ==================== */
  let gtab = 'coupons';
  async function loadGrowth() {
    $$('[data-gtab]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.gtab === gtab)));
    const box = $('#g-body');
    box.innerHTML = '<p class="muted">Loading</p>';
    try {
      if (gtab === 'coupons') {
        const d = await call('/admin/coupons');
        const list = d.coupons || [];
        box.innerHTML = `
          <form class="panel panel--soft g-form" id="cp-form" novalidate><h2 class="panel__title">New coupon</h2><div class="fields">
            <div class="fld"><label for="cp-code">Code</label><input id="cp-code" maxlength="32" placeholder="DIWALI15" /></div>
            <div class="fld"><label for="cp-title">Title</label><input id="cp-title" maxlength="120" placeholder="Diwali offer" /></div>
            <div class="fld"><label for="cp-type">Discount</label><select id="cp-type"><option value="percent">Percent off</option><option value="flat">Rupees off</option></select></div>
            <div class="fld"><label for="cp-value">Amount</label><input id="cp-value" type="number" min="1" max="5000" /></div>
            <div class="fld"><label for="cp-max">Maximum discount (₹)</label><input id="cp-max" type="number" min="1" /></div>
            <div class="fld"><label for="cp-min">Minimum order (₹)</label><input id="cp-min" type="number" min="0" /></div>
            <div class="fld"><label for="cp-college">Campus code</label><input id="cp-college" maxlength="24" placeholder="Optional" /></div>
            <div class="fld"><label for="cp-uses">Uses allowed</label><input id="cp-uses" type="number" min="1" placeholder="No limit" /></div>
            <div class="fld"><label for="cp-exp">Expires</label><input id="cp-exp" type="date" /></div>
          </div><label class="check"><input type="checkbox" id="cp-first" /> First booking only</label><p class="fld__error" id="cp-err"></p><button type="submit" class="btn btn--sm">Create coupon</button></form>
          <form class="panel panel--soft g-form" id="cb-form" novalidate><h2 class="panel__title">A batch of one-use codes</h2><p class="muted small">For student ambassadors or events: each code works once.</p><div class="fields">
            <div class="fld"><label for="cb-prefix">Code starts with</label><input id="cb-prefix" maxlength="10" placeholder="PSG" /></div>
            <div class="fld"><label for="cb-count">How many</label><input id="cb-count" type="number" min="1" max="100" value="20" /></div>
            <div class="fld"><label for="cb-type">Discount</label><select id="cb-type"><option value="percent">Percent off</option><option value="flat">Rupees off</option></select></div>
            <div class="fld"><label for="cb-value">Amount</label><input id="cb-value" type="number" min="1" max="5000" /></div>
            <div class="fld"><label for="cb-max">Maximum discount (₹)</label><input id="cb-max" type="number" min="1" /></div>
            <div class="fld"><label for="cb-college">Campus code</label><input id="cb-college" maxlength="24" placeholder="Optional" /></div>
            <div class="fld"><label for="cb-amb">Ambassador code</label><input id="cb-amb" maxlength="32" placeholder="Optional" /></div>
          </div><p class="fld__error" id="cb-err"></p><button type="submit" class="btn btn--sm">Make the codes</button><div id="cb-out"></div></form>
          <div class="table-wrap"><table class="table table--stack"><thead><tr><th>Code</th><th>Discount</th><th>Campus</th><th class="num">Used</th><th>Expires</th><th>Status</th><th></th></tr></thead><tbody>
          ${list.map((c) => `<tr><td data-label="Code" class="mono">${esc(c.code)}<br><span class="muted small">${esc(c.title || '')}</span></td>
            <td data-label="Discount">${c.discountType === 'percent' ? `${c.discountValue}%` : money(c.discountValue)}${c.maxDiscount ? `, max ${money(c.maxDiscount)}` : ''}</td>
            <td data-label="Campus">${esc(c.collegeCode || '')}</td><td data-label="Used" class="num">${Number(c.usedCount) || 0}${c.maxUses ? ` / ${c.maxUses}` : ''}</td>
            <td data-label="Expires">${c.expiresAt ? esc(when(c.expiresAt)) : ''}</td>
            <td data-label="Status"><span class="badge badge--${c.active ? 'ok' : 'neutral'}">${c.active ? 'Active' : 'Paused'}</span></td>
            <td><button type="button" class="btn btn--sm btn--secondary" data-coupon="${esc(c.code)}" data-active="${c.active}">${c.active ? 'Pause' : 'Turn on'}</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">No coupons yet.</td></tr>'}
          </tbody></table></div>`;
      } else if (gtab === 'colleges') {
        const d = await call('/colleges');
        const list = d.colleges || [];
        box.innerHTML = `
          <form class="panel panel--soft g-form" id="cl-form" novalidate><h2 class="panel__title">Add a campus</h2><div class="fields">
            <div class="fld"><label for="cl-code">Code</label><input id="cl-code" maxlength="24" placeholder="PSGTECH" /></div>
            <div class="fld"><label for="cl-name">Full name</label><input id="cl-name" maxlength="160" /></div>
            <div class="fld"><label for="cl-short">Short name</label><input id="cl-short" maxlength="60" /></div>
            <div class="fld"><label for="cl-addr">Address</label><input id="cl-addr" maxlength="240" /></div>
            <div class="fld"><label for="cl-lat">Latitude</label><input id="cl-lat" type="number" step="0.0001" placeholder="11.0247" /></div>
            <div class="fld"><label for="cl-lng">Longitude</label><input id="cl-lng" type="number" step="0.0001" placeholder="77.0028" /></div>
            <div class="fld"><label for="cl-coupon">Default coupon</label><input id="cl-coupon" maxlength="32" placeholder="Optional" /></div>
            <div class="fld"><label for="cl-note">Event pricing note</label><input id="cl-note" maxlength="240" placeholder="Optional" /></div>
          </div><p class="fld__error" id="cl-err"></p><button type="submit" class="btn btn--sm">Add campus</button></form>
          <div class="table-wrap"><table class="table table--stack"><thead><tr><th>Campus</th><th>Code</th><th>Default coupon</th><th class="num">Bookings</th><th></th></tr></thead><tbody>
          ${list.map((c) => `<tr><td data-label="Campus">${esc(c.name)}</td><td data-label="Code" class="mono">${esc(c.code)}</td><td data-label="Coupon" class="mono">${esc(c.defaultCouponCode || '')}</td><td data-label="Bookings" class="num">${Number(c.bookingCount) || 0}</td>
            <td><span class="row-actions"><a class="btn btn--sm btn--secondary" href="/college.html?code=${encodeURIComponent(c.code)}" target="_blank" rel="noopener">View page</a><button type="button" class="btn btn--sm btn--ghost" data-college-del="${esc(c.code)}">Remove</button></span></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No campuses yet.</td></tr>'}
          </tbody></table></div>`;
      } else if (gtab === 'reviews') {
        const d = await call('/admin/reviews');
        const list = d.reviews || [];
        box.innerHTML = list.length ? `<div class="table-wrap"><table class="table table--stack"><thead><tr><th>Booking</th><th>Rating</th><th>Review</th><th>Status</th><th></th></tr></thead><tbody>
          ${list.map((r) => `<tr><td data-label="Booking" class="mono">${esc(r.bookingId)}</td><td data-label="Rating">${Number(r.rating) || 0} of 5</td><td data-label="Review">${esc(r.comment || '')}</td>
            <td data-label="Status"><span class="badge badge--${r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'danger' : 'warn'}">${esc(r.status)}</span></td>
            <td><span class="row-actions"><button type="button" class="btn btn--sm btn--secondary" data-review="${esc(r._id || r.id)}" data-to="approved">Approve</button><button type="button" class="btn btn--sm btn--ghost" data-review="${esc(r._id || r.id)}" data-to="rejected">Hide</button></span></td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty"><p class="empty__title">No reviews yet</p><p class="empty__text">Customers can rate a trip after delivery.</p></div>';
      } else if (gtab === 'partners') {
        const d = await call('/admin/partners');
        const list = d.enquiries || [];
        box.innerHTML = list.length ? `<div class="table-wrap"><table class="table table--stack"><thead><tr><th>Name</th><th>Organisation</th><th>Email</th><th>Received</th><th>Status</th></tr></thead><tbody>
          ${list.map((p) => `<tr><td data-label="Name">${esc(p.name)}</td><td data-label="Organisation">${esc(p.organisation)}</td><td data-label="Email"><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></td><td data-label="Received">${esc(when(p.createdAt))}</td>
            <td data-label="Status"><select class="select" data-partner="${esc(p.id)}" aria-label="Status for ${esc(p.name)}">${['new', 'contacted', 'closed'].map((s) => `<option value="${s}"${s === p.status ? ' selected' : ''}>${s === 'new' ? 'New' : s === 'contacted' ? 'Contacted' : 'Closed'}</option>`).join('')}</select></td></tr>`).join('')}
          </tbody></table></div>` : '<div class="empty"><p class="empty__title">No enquiries yet</p><p class="empty__text">Enquiries from the contact page land here.</p></div>';
      } else if (gtab === 'broadcast') {
        box.innerHTML = `<form class="panel panel--soft g-form" id="bc-form" novalidate><h2 class="panel__title">Send a message</h2><p class="muted small">Shows up straight away for everyone in the group who has HoldMate open.</p><div class="fields">
          <div class="fld"><label for="bc-target">Send to</label><select id="bc-target"><option value="captains">All captains</option><option value="customers">All customers</option><option value="all">Everyone</option></select></div>
          <div class="fld"><label for="bc-sev">Type</label><select id="bc-sev"><option value="info">Information</option><option value="warn">Important</option><option value="critical">Urgent</option></select></div>
          <div class="fld"><label for="bc-title">Title</label><input id="bc-title" maxlength="120" /></div></div>
          <div class="fld"><label for="bc-msg">Message</label><textarea id="bc-msg" maxlength="500"></textarea></div><p class="fld__error" id="bc-err"></p><button type="submit" class="btn btn--sm">Send message</button></form>`;
      }
    } catch (err) { box.innerHTML = '<p class="notice notice--error">Could not load this section.</p>'; }
  }
  $$('[data-gtab]').forEach((t) => t.addEventListener('click', () => { gtab = t.dataset.gtab; loadGrowth(); }));
  const num = (id) => { const v = $(id).value; return v === '' ? undefined : Number(v); };
  $('#g-body').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      if (f.id === 'cp-form') {
        const body = { code: $('#cp-code').value.trim().toUpperCase(), discountType: $('#cp-type').value, discountValue: num('#cp-value'), firstBookingOnly: $('#cp-first').checked };
        const t = $('#cp-title').value.trim(); if (t) body.title = t;
        if (num('#cp-max')) body.maxDiscount = num('#cp-max');
        if (num('#cp-min') !== undefined) body.minOrderTotal = num('#cp-min');
        const cc = $('#cp-college').value.trim().toUpperCase(); if (cc) body.collegeCode = cc;
        if (num('#cp-uses')) body.maxUses = num('#cp-uses');
        if ($('#cp-exp').value) body.expiresAt = new Date($('#cp-exp').value + 'T23:59:59').toISOString();
        if (!/^[A-Z0-9_-]{3,32}$/.test(body.code) || !body.discountValue) { $('#cp-err').textContent = 'Add a code (3 to 32 letters or numbers) and an amount.'; return; }
        await HM.api('/admin/coupons', { method: 'POST', body, silent: true });
        HM.toast(`Coupon ${body.code} created.`);
      } else if (f.id === 'cb-form') {
        const body = { prefix: $('#cb-prefix').value.trim().toUpperCase(), count: num('#cb-count'), discountType: $('#cb-type').value, discountValue: num('#cb-value') };
        if (num('#cb-max')) body.maxDiscount = num('#cb-max');
        const cc = $('#cb-college').value.trim().toUpperCase(); if (cc) body.collegeCode = cc;
        const am = $('#cb-amb').value.trim().toUpperCase(); if (am) body.ambassadorCode = am;
        if (!/^[A-Z0-9]{2,10}$/.test(body.prefix) || !body.count || !body.discountValue) { $('#cb-err').textContent = 'Add a 2 to 10 letter start, how many, and an amount.'; return; }
        const d = await HM.api('/admin/coupons/bulk', { method: 'POST', body, silent: true });
        const codes = (d.coupons || []).map((c) => c.code || c);
        HM.toast(`${codes.length} codes made.`);
        const out = $('#cb-out');
        out.innerHTML = `<label class="fld" style="margin-top:12px"><span>Copy these codes (batch ${esc(d.batchTag || '')})</span><textarea readonly rows="5" class="mono">${esc(codes.join('\n'))}</textarea></label>`;
        return;
      } else if (f.id === 'cl-form') {
        const body = { code: $('#cl-code').value.trim().toUpperCase(), name: $('#cl-name').value.trim(), shortName: $('#cl-short').value.trim(), lat: num('#cl-lat'), lng: num('#cl-lng') };
        const a = $('#cl-addr').value.trim(); if (a) body.address = a;
        const c = $('#cl-coupon').value.trim().toUpperCase(); if (c) body.defaultCouponCode = c;
        const n = $('#cl-note').value.trim(); if (n) body.eventPricingNote = n;
        if (!body.code || body.name.length < 2 || body.shortName.length < 2 || body.lat == null || body.lng == null) { $('#cl-err').textContent = 'Fill in the code, names and location.'; return; }
        await HM.api('/admin/colleges', { method: 'POST', body, silent: true });
        HM.toast(`${body.shortName} added.`);
      } else if (f.id === 'bc-form') {
        const body = { target: $('#bc-target').value, severity: $('#bc-sev').value, title: $('#bc-title').value.trim(), message: $('#bc-msg').value.trim() };
        if (body.title.length < 2 || body.message.length < 2) { $('#bc-err').textContent = 'Add a title and a message.'; return; }
        await HM.api('/admin/broadcast', { method: 'POST', body, silent: true });
        HM.toast('Message sent.');
        f.reset();
        return;
      }
      loadGrowth();
    } catch (err) {
      const errEl = f.querySelector('.fld__error');
      if (errEl) errEl.textContent = err.message; else HM.toast(err.message, 'err');
    }
  });
  $('#g-body').addEventListener('click', async (e) => {
    const cp = e.target.closest('[data-coupon]');
    const rv = e.target.closest('[data-review]');
    const cd = e.target.closest('[data-college-del]');
    try {
      if (cp) { await call(`/admin/coupons/${encodeURIComponent(cp.dataset.coupon)}`, { method: 'PATCH', body: { active: cp.dataset.active !== 'true' } }); loadGrowth(); }
      if (rv) { await call(`/admin/reviews/${encodeURIComponent(rv.dataset.review)}`, { method: 'PATCH', body: { status: rv.dataset.to } }); loadGrowth(); }
      if (cd) {
        const ok = await HM.confirm({ title: `Remove ${cd.dataset.collegeDel}?`, message: 'Its campus page and link stop working.', confirmText: 'Remove campus', danger: true });
        if (ok) { await call(`/admin/colleges/${encodeURIComponent(cd.dataset.collegeDel)}`, { method: 'DELETE' }); loadGrowth(); }
      }
    } catch (err) { /* toast */ }
  });
  $('#g-body').addEventListener('change', async (e) => {
    const s = e.target.closest('[data-partner]');
    if (!s) return;
    try { await call(`/admin/partners/${encodeURIComponent(s.dataset.partner)}`, { method: 'PATCH', body: { status: s.value } }); HM.toast('Updated.'); } catch (err) { /* toast */ }
  });


  /* ==================== Reports ==================== */
  async function loadReports() {
    const box = $('#rp-body');
    box.innerHTML = '<p class="muted">Loading</p>';
    try {
      const { analytics: a } = await call('/admin/analytics');
      const stat = (label, value, note) => `<div class="stat-card"><b>${esc(value)}</b><span>${esc(label)}${note ? `<br>${esc(note)}` : ''}</span></div>`;
      const pct = (n) => `${Number(n) || 0}%`;
      const f = a.financials || {}; const c = a.customers || {}; const s = a.sla || {}; const r = a.ratings || {};
      const bars = (list, key, label) => {
        const max = Math.max(1, ...list.map((x) => x.count));
        return `<ul class="bars">${list.map((x) => `<li><span class="bars__label">${esc(label(x))}</span><span class="bars__track"><span class="bars__fill" style="width:${Math.round((x.count / max) * 100)}%"></span></span><span class="bars__n">${x.count}</span></li>`).join('')}</ul>`;
      };
      box.innerHTML = `
        <h2 class="rp-h">Bookings</h2>
        <div class="stat-grid">${stat('Last 24 hours', a.windows.daily)}${stat('Last 7 days', a.windows.weekly)}${stat('Last 30 days', a.windows.monthly)}${stat('All time', a.windows.total)}</div>
        <h2 class="rp-h">Money</h2>
        <div class="stat-grid">${stat('Booked value', money(f.grossRevenue))}${stat('Paid', money(f.paidRevenue))}${stat('Average order', money(f.avgOrderValue))}${stat('Gateway fees', money(f.gatewayFeesInr), 'Estimated')}${stat('Net settlement', money(f.netSettlementInr), 'After fees')}${stat('Cancelled', pct(f.cancellationPct), `${f.cancelledCount || 0} bookings`)}</div>
        <h2 class="rp-h">Customers and service</h2>
        <div class="stat-grid">${stat('Active customers', c.distinctActive)}${stat('Came back', c.returningCustomers, `${pct(c.repeatBookingPct)} of customers booked again`)}${s.evaluatedCompleted ? stat('On time', pct(s.onTimePct), `${s.onTimeDelivered || 0} of ${s.evaluatedCompleted} deliveries`) : stat('On time', 'No deliveries yet')}${stat('Running late now', s.activeOverdue || 0)}${stat('Average rating', r.average ? `${r.average} of 5` : 'None yet', `${r.approvedCount || 0} published, ${r.pendingModerationCount || 0} waiting`)}</div>
        <div class="rp-grid">
          <div class="panel panel--soft"><h2 class="panel__title">Bookings per day, last 14 days</h2>${(a.dailySeries || []).length ? bars(a.dailySeries, 'count', (x) => x.date.slice(5)) : '<p class="muted">No bookings yet.</p>'}</div>
          <div class="panel panel--soft"><h2 class="panel__title">Busiest pickup places</h2>${(a.topPickups || []).length ? bars(a.topPickups.map((p) => ({ name: p.name || p.place || p._id, count: p.count })), 'count', (x) => x.name) : '<p class="muted">No bookings yet.</p>'}</div>
          <div class="panel panel--soft"><h2 class="panel__title">Pickups by hour</h2>${bars((a.demandByHour || []).filter((x) => x.count > 0), 'count', (x) => `${String(x.hour).padStart(2, '0')}:00`) || '<p class="muted">No bookings yet.</p>'}</div>
          <div class="panel panel--soft"><h2 class="panel__title">Pickups by day</h2>${bars(a.demandByDay || [], 'count', (x) => x.day)}</div>
        </div>
        <div class="table-wrap" style="margin-top:16px"><table class="table table--stack"><thead><tr><th>Campus</th><th class="num">Bookings</th><th class="num">Value</th></tr></thead><tbody>
          ${(a.colleges || []).map((x) => `<tr><td data-label="Campus">${esc(x.name)} <span class="muted mono small">${esc(x.code)}</span></td><td data-label="Bookings" class="num">${x.bookings}</td><td data-label="Value" class="num">${money(x.revenue)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No campuses yet.</td></tr>'}
        </tbody></table></div>
        <div class="table-wrap" style="margin-top:16px"><table class="table table--stack"><thead><tr><th>Coupon</th><th>Campus</th><th class="num">Used</th><th>Status</th></tr></thead><tbody>
          ${(a.coupons || []).map((x) => `<tr><td data-label="Coupon" class="mono">${esc(x.code)}</td><td data-label="Campus">${esc(x.collegeCode || '')}</td><td data-label="Used" class="num">${x.usedCount}</td><td data-label="Status"><span class="badge badge--${x.active ? 'ok' : 'neutral'}">${x.active ? 'Active' : 'Paused'}</span></td></tr>`).join('') || '<tr><td colspan="4" class="muted">No coupons yet.</td></tr>'}
        </tbody></table></div>`;
    } catch (err) { box.innerHTML = '<p class="muted">Could not load reports.</p>'; }
  }

  /* ==================== Customer history ==================== */
  async function openCustomer(id) {
    const dlg = $('#dlg-customer');
    $('#cu-title').textContent = 'Customer';
    $('#cu-body').innerHTML = '<p class="muted">Loading</p>';
    if (!dlg.open) dlg.showModal();
    try {
      const d = await call(`/admin/customers/${encodeURIComponent(id)}/logs?limit=150`);
      const u = d.customer || {};
      $('#cu-title').textContent = u.name || 'Customer';
      const facts = [['Mobile', u.phone], ['Email', u.email], ['Role', u.role], ['Joined', u.createdAt ? when(u.createdAt) : ''], ['Last sign-in', u.lastLoginAt ? when(u.lastLoginAt) : ''], ['Sign-ins', u.loginCount]]
        .filter(([, v]) => v !== '' && v != null && v !== '—');
      $('#cu-body').innerHTML = `
        <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        <h3 style="margin-top:16px;font-size:1rem">Bookings (${(d.bookings || []).length})</h3>
        <div class="table-wrap"><table class="table table--stack"><thead><tr><th>Booking</th><th>Pickup</th><th>Status</th><th class="num">Total</th></tr></thead><tbody>
          ${(d.bookings || []).map((b) => `<tr><td data-label="Booking" class="mono"><button type="button" class="link-btn" data-open="${esc(b.bookingId)}">${esc(b.bookingId)}</button></td><td data-label="Pickup">${esc(when(b.pickupTime))}</td><td data-label="Status">${badge(b.status)}</td><td data-label="Total" class="num">${money(b.price && b.price.total)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No bookings yet.</td></tr>'}
        </tbody></table></div>
        <h3 style="margin-top:16px;font-size:1rem">Activity (${d.totalLogs || 0})</h3>
        <ul class="history">${(d.logs || []).map((l) => `<li><time>${esc(when(l.occurredAt))}</time>${esc(l.message || l.action)}${l.bookingId ? ` <span class="mono small">${esc(l.bookingId)}</span>` : ''}</li>`).join('') || '<li class="muted">Nothing logged yet.</li>'}</ul>`;
    } catch (err) { $('#cu-body').innerHTML = '<p class="muted">Could not load this customer.</p>'; }
  }
  $('#cu-body').addEventListener('click', (e) => { const o = e.target.closest('[data-open]'); if (o) { $('#dlg-customer').close(); openBooking(o.dataset.open); } });

  /* ==================== Activity log ==================== */
  let lgPage = 1;
  async function loadLogs(page) {
    lgPage = page || lgPage;
    const q = new URLSearchParams({ page: String(lgPage), limit: '40' });
    const s = $('#lg-search').value.trim(); if (s) q.set('search', s);
    const c = $('#lg-cat').value; if (c) q.set('category', c);
    const v = $('#lg-sev').value; if (v) q.set('severity', v);
    $('#lg-export').href = `/api/admin/logs/export?${new URLSearchParams([...q].filter(([k]) => !['page', 'limit'].includes(k))).toString()}&format=csv`;
    try {
      const d = await call(`/admin/logs?${q.toString()}`);
      const logs = d.logs || [];
      $('#lg-rows').innerHTML = logs.length ? logs.map((l) => `<tr>
        <td data-label="When">${esc(when(l.occurredAt))}</td>
        <td data-label="Who">${esc((l.actor && l.actor.name) || (l.actor && l.actor.role) || 'System')}${l.actor && l.actor.role && l.actor.name ? `<br><span class="muted small">${esc(l.actor.role)}</span>` : ''}</td>
        <td data-label="What">${l.severity === 'warn' || l.severity === 'error' || l.severity === 'critical' ? `<span class="badge badge--${l.severity === 'warn' ? 'warn' : 'danger'}">${esc(l.severity)}</span> ` : ''}${esc(l.message || l.action)}</td>
        <td data-label="Booking" class="mono">${l.bookingId ? `<button type="button" class="link-btn" data-open="${esc(l.bookingId)}">${esc(l.bookingId)}</button>` : ''}</td>
      </tr>`).join('') : '<tr><td colspan="4" class="muted">Nothing logged for these filters.</td></tr>';
      $('#lg-pager').innerHTML = `<span>${d.total || 0} entries, page ${d.page || 1} of ${d.pages || 1}</span><span class="row">${(d.page || 1) > 1 ? '<button type="button" class="btn btn--sm btn--secondary" data-lgpage="-1">Newer</button>' : ''}${(d.page || 1) < (d.pages || 1) ? '<button type="button" class="btn btn--sm btn--secondary" data-lgpage="1">Older</button>' : ''}</span>`;
    } catch (err) { $('#lg-rows').innerHTML = '<tr><td colspan="4" class="muted">Could not load the log.</td></tr>'; }
  }
  $('#lg-filters').addEventListener('submit', (e) => { e.preventDefault(); loadLogs(1); });
  $('#lg-pager').addEventListener('click', (e) => { const b = e.target.closest('[data-lgpage]'); if (b) loadLogs(lgPage + Number(b.dataset.lgpage)); });

  /* ==================== Live updates ==================== */
  let refreshTimer = null;
  function refreshVisible() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (!$('#v-bookings').hidden) loadBookings();
      if (!$('#v-overview').hidden) loadOverview();
      if (!$('#v-fleet').hidden) loadFleet();
      if (dlg.open && open) openBooking(open.bookingId);
    }, 400);
  }
  function startLive() {
    HM.live.on('sync:update', refreshVisible);
    HM.live.on('admin:alert', addAlert);
    HM.live.on('sync:vehicle_location', (p) => {
      const v = vehicles.find((x) => x.code === p.vehicle);
      if (v) { v.location = { lat: p.lat, lng: p.lng }; v.lastSeenAt = p.at; }
      if (fleetMap && !$('#v-overview').hidden) fleetMap.then((m) => m && m.fleet(vehicles.filter((x) => x.location)));
    });
    HM.live.on('settings:updated', () => { if (!$('#v-settings').hidden && !settingsDirty) loadSettings(); });
    HM.live.onStatus((on) => { $('#live-dot').hidden = !on; });
    HM.live.start();
  }

  function start() {
    show((location.hash || '#overview').slice(1));
    startLive();
  }
})();
