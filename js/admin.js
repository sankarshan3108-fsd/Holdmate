/* ==========================================================================
   HoldMate — admin.js
   Admin Dashboard: KPIs, bookings table + vehicle reassignment,
   fleet & locker management, and captain roster management.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const { $, $$, esc, inr, fmtTime, fmtPhone, busy, toast, STATUS_LABEL, SERVICE_NAMES } = HM.ops;

  const state = {
    tab: 'bookings',
    stats: null,
    vehicles: [],
    captains: [],
    partners: [],
    bookings: [],
    totalBookings: 0,
    page: 1,
    limit: 15,
    filterStatus: '',
    filterDate: ''
  };

  /* ---------- KPIs ---------- */
  function renderStats() {
    const s = state.stats;
    if (!s) return;
    const byS = s.bookings.byStatus || {};
    const activeCount = ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived'].reduce((acc, k) => acc + (byS[k] || 0), 0);
    const byP = s.revenue.byPaymentStatus || {};
    const l = s.lockers || {};
    const totalLockers = (l.free || 0) + (l.holding || 0) + (l.out_for_delivery || 0);
    const v = s.vehicles || {};

    $('#adm-kpis').innerHTML = `
      <div class="kpi">
        <div class="kpi__label">Bookings</div>
        <div class="kpi__val">${s.bookings.total || 0}</div>
        <div class="kpi__sub">${s.bookings.today || 0} today · ${activeCount} active · ${byS.delivered || 0} delivered</div>
      </div>
      <div class="kpi">
        <div class="kpi__label">Booked Value</div>
        <div class="kpi__val">${inr(s.revenue.bookedValue)}</div>
        <div class="kpi__sub">Paid ${inr(byP.paid)} · Pending ${inr(byP.pending)}</div>
      </div>
      <div class="kpi">
        <div class="kpi__label">Smart Lockers</div>
        <div class="kpi__val">${l.free || 0} <span class="muted small" style="font-size:.95rem;font-weight:600">/ ${totalLockers} free</span></div>
        <div class="kpi__sub">${l.holding || 0} holding · ${l.out_for_delivery || 0} out for delivery</div>
      </div>
      <div class="kpi">
        <div class="kpi__label">Fleet &amp; Customers</div>
        <div class="kpi__val">${(v.active || 0) + (v.idle || 0)} <span class="muted small" style="font-size:.95rem;font-weight:600">online</span></div>
        <div class="kpi__sub">${v.active || 0} active · ${v.idle || 0} idle · ${s.customers || 0} customers</div>
      </div>`;
  }

  /* ---------- Bookings ---------- */
  function renderBookings() {
    const totalPages = Math.max(1, Math.ceil(state.totalBookings / state.limit));
    $('#adm-bookings-count').textContent = `${state.totalBookings} booking(s)`;
    $('#adm-page-info').textContent = `Page ${state.page} of ${totalPages}`;
    $('#adm-prev').disabled = state.page <= 1;
    $('#adm-next').disabled = state.page >= totalPages;

    const tbody = $('#adm-bookings-body');
    if (!state.bookings.length) {
      tbody.innerHTML = '<tr><td colspan="6"><div class="ops-empty">No bookings match the selected filters.</div></td></tr>';
      return;
    }

    const activeVehicles = state.vehicles.filter((v) => v.status !== 'offline');
    const activeStatuses = new Set(['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived']);

    tbody.innerHTML = state.bookings.map((b) => {
      const pillCls = b.status === 'delivered' ? ' is-done' : b.status === 'cancelled' ? ' is-cancelled' : b.status === 'arrived' ? ' is-warn' : '';
      const currentCode = b.vehicle ? b.vehicle.code : '';
      const payTxt = b.payment && b.payment.status ? b.payment.status : 'pending';
      const canReassign = activeStatuses.has(b.status);
      const vehOpts = activeVehicles.map((v) => {
        const free = (v.lockers && v.lockers.free) || 0;
        return `<option value="${esc(v.code)}"${v.code === currentCode ? ' selected' : ''}>${esc(v.code)} (${esc(v.type)} · ${free} free)</option>`;
      }).join('');

      return `
        <tr>
          <td>
            <b class="mono" style="color:var(--brand)">${esc(b.bookingId)}</b>
            <span class="ops-table__sub">${esc(SERVICE_NAMES[b.serviceType] || b.serviceType)}</span>
            <span class="ops-table__sub">${b.vehicle ? `${esc(b.vehicle.code)}${b.locker ? ' · ' + esc(b.locker) : ''}` : 'Unassigned'}</span>
          </td>
          <td>
            <b>${esc(b.customer ? b.customer.name : '—')}</b>
            <span class="ops-table__sub">${b.customer && b.customer.phone ? esc(fmtPhone(b.customer.phone)) : ''}</span>
          </td>
          <td>
            <span>${esc(b.pickup.name)} → ${esc(b.drop.name)}</span>
            <span class="ops-table__sub">${esc(fmtTime(b.pickupTime))} · ${b.holdHours}h</span>
          </td>
          <td>
            <b>${inr(b.price && b.price.total)}</b>
            <span class="ops-table__sub">${b.bags} bag(s) · ${b.weightKg} kg · ${esc(payTxt)}</span>
          </td>
          <td><span class="status-pill${pillCls}">${esc(STATUS_LABEL[b.status] || b.status)}</span>${b.handoverLocked ? '<span class="ops-table__sub" style="color:var(--err);font-weight:600">OTP locked (5 fails)</span>' : ''}</td>
          <td>
            ${canReassign
              ? `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                  <select class="ops-inline-select" data-assign-select="${esc(b.bookingId)}">${vehOpts}</select>
                  <button type="button" class="btn btn--ghost-dark btn--sm" data-assign-btn="${esc(b.bookingId)}" style="height:36px;padding:0 12px"><span>Move</span></button>
                  ${b.handoverLocked ? `<button type="button" class="btn btn--primary btn--sm" data-unlock-btn="${esc(b.bookingId)}" style="height:36px;padding:0 12px"><span>Unlock OTP</span></button>` : ''}
                </div>`
              : '<span class="muted small">—</span>'}
          </td>
        </tr>`;
    }).join('');
  }

  /* ---------- Fleet & Lockers ---------- */
  function captainOptions(selectedId) {
    const opts = ['<option value="">Unassigned</option>'];
    state.captains.forEach((c) => {
      opts.push(`<option value="${esc(c.id)}"${String(c.id) === String(selectedId || '') ? ' selected' : ''}>${esc(c.name)} (${esc(c.phone)})</option>`);
    });
    return opts.join('');
  }

  function renderVehicles() {
    $('#av-captain').innerHTML = captainOptions('');
    const tbody = $('#adm-vehicles-body');
    if (!state.vehicles.length) {
      tbody.innerHTML = '<tr><td colspan="6"><div class="ops-empty">No vehicles in the fleet yet.</div></td></tr>';
      return;
    }

    tbody.innerHTML = state.vehicles.map((v) => {
      const l = v.lockers || {};
      const capId = v.captain ? v.captain.id : '';
      return `
        <tr data-veh-row="${esc(v.code)}">
          <td>
            <b class="mono" style="color:var(--brand)">${esc(v.code)}</b>
            <span class="ops-table__sub">${v.lastSeenAt ? 'Seen ' + esc(fmtTime(v.lastSeenAt)) : 'No GPS yet'}</span>
          </td>
          <td>
            <select class="ops-inline-select" data-v-type>
              ${['bike', 'auto', 'van', 'truck'].map((t) => `<option value="${t}"${v.type === t ? ' selected' : ''}>${t}</option>`).join('')}
            </select>
          </td>
          <td>
            <select class="ops-inline-select" data-v-status>
              ${['active', 'idle', 'offline'].map((st) => `<option value="${st}"${v.status === st ? ' selected' : ''}>${st}</option>`).join('')}
            </select>
          </td>
          <td>
            <select class="ops-inline-select" data-v-captain>${captainOptions(capId)}</select>
          </td>
          <td>
            <b>${l.free || 0}</b> free / ${v.lockerCount}
            <span class="ops-table__sub">${l.holding || 0} hold · ${l.out_for_delivery || 0} out</span>
          </td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn btn--primary btn--sm" data-v-save="${esc(v.code)}" style="height:36px;padding:0 12px"><span>Save</span></button>
              <button type="button" class="btn btn--ghost-dark btn--sm" data-v-lockers="${esc(v.code)}" style="height:36px;padding:0 12px"><span>Lockers</span></button>
              <button type="button" class="btn btn--ghost-dark btn--sm" data-v-del="${esc(v.code)}" style="height:36px;padding:0 12px"><span>Delete</span></button>
            </div>
          </td>
        </tr>`;
    }).join('');
  }

  /* ---------- Captains ---------- */
  function renderCaptains() {
    const tbody = $('#adm-captains-body');
    if (!state.captains.length) {
      tbody.innerHTML = '<tr><td colspan="4"><div class="ops-empty">No captains yet. Add one above.</div></td></tr>';
      return;
    }
    tbody.innerHTML = state.captains.map((c) => `
      <tr data-cap-row="${esc(c.id)}">
        <td><input class="ops-inline-select" data-c-name value="${esc(c.name)}" style="min-width:170px;padding-right:10px" /></td>
        <td><input class="ops-inline-select" data-c-phone value="${esc(c.phone)}" style="min-width:130px;padding-right:10px" /></td>
        <td>${c.vehicles && c.vehicles.length ? esc(c.vehicles.join(', ')) : '<span class="muted small">None</span>'}</td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="btn btn--primary btn--sm" data-c-save="${esc(c.id)}" style="height:36px;padding:0 12px"><span>Save</span></button>
            <button type="button" class="btn btn--ghost-dark btn--sm" data-c-del="${esc(c.id)}" style="height:36px;padding:0 12px"><span>Delete</span></button>
          </div>
        </td>
      </tr>`).join('');
  }

  function renderPartners() {
    $('#adm-partners-count').textContent = `${state.partners.length} enquiry(s)`;
    const tbody = $('#adm-partners-body');
    if (!state.partners.length) {
      tbody.innerHTML = '<tr><td colspan="6"><div class="ops-empty">No partner enquiries yet.</div></td></tr>';
      return;
    }
    tbody.innerHTML = state.partners.map((p) => `
      <tr>
        <td><b>${esc(p.name)}</b><span class="ops-table__sub"><a href="mailto:${esc(p.email)}" class="link-btn">${esc(p.email)}</a></span></td>
        <td>${esc(p.organisation)}</td>
        <td>${esc(fmtTime(p.createdAt))}</td>
        <td>
          <select class="ops-inline-select" data-p-status>
            ${['new', 'contacted', 'closed'].map((st) => `<option value="${st}"${p.status === st ? ' selected' : ''}>${st}</option>`).join('')}
          </select>
        </td>
        <td><input class="ops-inline-select" data-p-notes value="${esc(p.notes || '')}" placeholder="Add follow-up note…" style="min-width:180px;padding-right:10px" /></td>
        <td><button type="button" class="btn btn--primary btn--sm" data-p-save="${esc(p.id)}" style="height:36px;padding:0 12px"><span>Save</span></button></td>
      </tr>`).join('');
  }

  /* ---------- Data Fetching ---------- */
  async function loadStats() {
    state.stats = await HM.api('/admin/stats');
    renderStats();
  }

  async function loadVehiclesAndCaptains() {
    const [vRes, cRes] = await Promise.all([HM.api('/admin/vehicles'), HM.api('/admin/captains')]);
    state.vehicles = vRes.vehicles || [];
    state.captains = cRes.captains || [];
    renderCaptains();
    renderVehicles();
    renderBookings();
  }

  async function loadPartners() {
    const d = await HM.api('/admin/partners');
    state.partners = d.enquiries || [];
    renderPartners();
  }

  async function loadBookings() {
    const params = new URLSearchParams({ page: String(state.page), limit: String(state.limit) });
    if (state.filterStatus) params.set('status', state.filterStatus);
    if (state.filterDate) params.set('date', state.filterDate);
    const d = await HM.api(`/admin/bookings?${params.toString()}`);
    state.bookings = d.bookings || [];
    state.totalBookings = d.total || 0;
    renderBookings();
  }

  async function refreshAll() {
    await Promise.all([loadStats(), loadVehiclesAndCaptains(), loadBookings(), loadPartners()]);
  }

  /* ---------- Events ---------- */
  $('#adm-refresh').addEventListener('click', () => refreshAll().then(() => toast('Dashboard refreshed.', 'ok')));

  $$('[data-adm-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.admTab;
      $$('[data-adm-tab]').forEach((b) => b.classList.toggle('is-active', b === btn));
      ['bookings', 'fleet', 'captains', 'partners'].forEach((t) => {
        $(`#adm-panel-${t}`).hidden = t !== state.tab;
      });
    });
  });

  $('#adm-bookings-filter').addEventListener('submit', (e) => {
    e.preventDefault();
    state.filterStatus = $('#adm-f-status').value;
    state.filterDate = $('#adm-f-date').value;
    state.page = 1;
    loadBookings();
  });
  $('#adm-f-clear').addEventListener('click', () => {
    $('#adm-f-status').value = '';
    $('#adm-f-date').value = '';
    state.filterStatus = '';
    state.filterDate = '';
    state.page = 1;
    loadBookings();
  });
  $('#adm-prev').addEventListener('click', () => { if (state.page > 1) { state.page--; loadBookings(); } });
  $('#adm-next').addEventListener('click', () => { state.page++; loadBookings(); });

  // Reassign booking vehicle / unlock handover OTP
  $('#adm-bookings-body').addEventListener('click', async (e) => {
    const unlockBtn = e.target.closest('[data-unlock-btn]');
    if (unlockBtn) {
      const id = unlockBtn.dataset.unlockBtn;
      busy(unlockBtn, true, 'Unlocking…');
      try {
        const res = await HM.api(`/admin/bookings/${encodeURIComponent(id)}/unlock-handover`, {
          method: 'POST',
          body: { regenerateOtp: true }
        });
        toast(res.message || `Handover unlocked for ${id}.`, 'ok', 6000);
        await refreshAll();
      } catch (ex) { /* toast shown */ }
      finally { busy(unlockBtn, false); }
      return;
    }

    const btn = e.target.closest('[data-assign-btn]');
    if (!btn) return;
    const id = btn.dataset.assignBtn;
    const sel = $(`[data-assign-select="${id}"]`);
    const vehicleId = sel ? sel.value : '';
    if (!vehicleId) return;
    busy(btn, true, 'Moving…');
    try {
      await HM.api(`/admin/bookings/${encodeURIComponent(id)}/assign`, { method: 'PATCH', body: { vehicleId } });
      toast(`${id} assigned to ${vehicleId}.`, 'ok');
      await refreshAll();
    } catch (ex) { /* toast shown by HM.api */ }
    finally { busy(btn, false); }
  });

  // Add vehicle
  $('#adm-add-vehicle').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#av-submit');
    const code = $('#av-code').value.trim().toUpperCase();
    const type = $('#av-type').value;
    const lockerVal = $('#av-lockers').value.trim();
    const captainId = $('#av-captain').value || null;
    const status = $('#av-status').value;
    const body = { code, type, captainId, status };
    if (lockerVal) body.lockerCount = Number(lockerVal);
    busy(btn, true, 'Creating…');
    try {
      await HM.api('/admin/vehicles', { method: 'POST', body });
      toast(`Vehicle ${code} created.`, 'ok');
      e.target.reset();
      await refreshAll();
    } catch (ex) { /* toast shown */ }
    finally { busy(btn, false); }
  });

  // Update / inspect / delete vehicle
  $('#adm-vehicles-body').addEventListener('click', async (e) => {
    const saveBtn = e.target.closest('[data-v-save]');
    if (saveBtn) {
      const code = saveBtn.dataset.vSave;
      const row = saveBtn.closest('tr');
      const body = {
        type: $('[data-v-type]', row).value,
        status: $('[data-v-status]', row).value,
        captainId: $('[data-v-captain]', row).value || null
      };
      busy(saveBtn, true, 'Saving…');
      try {
        await HM.api(`/admin/vehicles/${encodeURIComponent(code)}`, { method: 'PATCH', body });
        toast(`${code} updated.`, 'ok');
        await refreshAll();
      } catch (ex) { /* toast shown */ }
      finally { busy(saveBtn, false); }
      return;
    }

    const lockBtn = e.target.closest('[data-v-lockers]');
    if (lockBtn) {
      const code = lockBtn.dataset.vLockers;
      try {
        const d = await HM.api(`/vehicles/${encodeURIComponent(code)}/lockers`);
        const labels = { free: 'Free', holding: 'Holding', out_for_delivery: 'Out' };
        $('#adm-locker-title').textContent = `Lockers on ${code}`;
        $('#adm-locker-grid').innerHTML = d.lockers.map((l) => `
          <div class="locker-mini ${l.status === 'holding' ? 'is-holding' : l.status === 'out_for_delivery' ? 'is-out' : ''}">
            <b>${esc(l.label)}</b>
            <span>${labels[l.status] || esc(l.status)}</span>
          </div>`).join('');
        $('#adm-locker-inspector').hidden = false;
      } catch (ex) { /* toast shown */ }
      return;
    }

    const delBtn = e.target.closest('[data-v-del]');
    if (delBtn) {
      if (!delBtn.dataset.armed) {
        delBtn.dataset.armed = '1';
        $('span', delBtn).textContent = 'Confirm?';
        setTimeout(() => { if (delBtn.isConnected) { delete delBtn.dataset.armed; $('span', delBtn).textContent = 'Delete'; } }, 3500);
        return;
      }
      const code = delBtn.dataset.vDel;
      busy(delBtn, true, 'Deleting…');
      try {
        await HM.api(`/admin/vehicles/${encodeURIComponent(code)}`, { method: 'DELETE' });
        toast(`Vehicle ${code} deleted.`, 'ok');
        await refreshAll();
      } catch (ex) { busy(delBtn, false); }
    }
  });
  $('#adm-locker-close').addEventListener('click', () => { $('#adm-locker-inspector').hidden = true; });

  // Add captain
  $('#adm-add-captain').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#ac-submit');
    const name = $('#ac-name').value.trim();
    const phone = $('#ac-phone').value.trim();
    busy(btn, true, 'Saving…');
    try {
      await HM.api('/admin/captains', { method: 'POST', body: { name, phone } });
      toast(`Captain ${name} added.`, 'ok');
      e.target.reset();
      await refreshAll();
    } catch (ex) { /* toast shown */ }
    finally { busy(btn, false); }
  });

  // Update / delete captain
  $('#adm-captains-body').addEventListener('click', async (e) => {
    const saveBtn = e.target.closest('[data-c-save]');
    if (saveBtn) {
      const id = saveBtn.dataset.cSave;
      const row = saveBtn.closest('tr');
      const body = {
        name: $('[data-c-name]', row).value.trim(),
        phone: $('[data-c-phone]', row).value.trim()
      };
      busy(saveBtn, true, 'Saving…');
      try {
        await HM.api(`/admin/captains/${encodeURIComponent(id)}`, { method: 'PATCH', body });
        toast('Captain updated.', 'ok');
        await refreshAll();
      } catch (ex) { /* toast shown */ }
      finally { busy(saveBtn, false); }
      return;
    }

    const delBtn = e.target.closest('[data-c-del]');
    if (delBtn) {
      if (!delBtn.dataset.armed) {
        delBtn.dataset.armed = '1';
        $('span', delBtn).textContent = 'Confirm?';
        setTimeout(() => { if (delBtn.isConnected) { delete delBtn.dataset.armed; $('span', delBtn).textContent = 'Delete'; } }, 3500);
        return;
      }
      const id = delBtn.dataset.cDel;
      busy(delBtn, true, 'Deleting…');
      try {
        await HM.api(`/admin/captains/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Captain deleted.', 'ok');
        await refreshAll();
      } catch (ex) { busy(delBtn, false); }
    }
  });

  // Update partner enquiry
  $('#adm-partners-body').addEventListener('click', async (e) => {
    const saveBtn = e.target.closest('[data-p-save]');
    if (!saveBtn) return;
    const id = saveBtn.dataset.pSave;
    const row = saveBtn.closest('tr');
    const body = {
      status: $('[data-p-status]', row).value,
      notes: $('[data-p-notes]', row).value.trim()
    };
    busy(saveBtn, true, 'Saving…');
    try {
      await HM.api(`/admin/partners/${encodeURIComponent(id)}`, { method: 'PATCH', body });
      toast('Partner enquiry updated.', 'ok');
      await loadPartners();
    } catch (ex) { /* toast shown */ }
    finally { busy(saveBtn, false); }
  });

  HM.ops.mountAuthGate({
    authEl: $('#ops-auth'),
    appEl: $('#ops-app'),
    userEl: $('#ops-user'),
    logoutBtn: $('#ops-logout'),
    roles: ['admin'],
    title: 'Admin sign in',
    subtitle: 'Sign in with an administrator mobile number to manage bookings, fleet, and captains.',
    hintHtml: '<b>Demo Admin (with <code>SMS_PROVIDER=console</code>):</b> <code>9000000001</code>',
    onReady: () => {
      refreshAll();
    }
  });
})();
