/* ==========================================================================
   HoldMate Admin Dashboard Logic
   ========================================================================== */
(function () {
  'use strict';

  let currentBookings = [];
  let currentVehicles = [];
  let currentCaptains = [];
  let activeReassignBookingId = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function showToast(msg, isError = false) {
    const toasts = $('#toasts');
    if (!toasts) return;
    const el = document.createElement('div');
    el.className = 'toast toast--' + (isError ? 'err' : 'ok');
    el.textContent = msg;
    toasts.appendChild(el);
    setTimeout(() => { el.remove(); }, 4000);
  }

  async function init() {
    setupAuthListeners();
    setupTabListeners();
    setupModalListeners();

    const user = await HM.auth.ready;
    if (user && user.role === 'admin') {
      onAdminAuthenticated(user);
    } else {
      showAuth();
    }
  }

  function showAuth() {
    $('#admin-auth').hidden = false;
    $('#admin-main').hidden = true;
    $('#admin-user-name').textContent = 'Guest';
  }

  function setupAuthListeners() {
    $('#btn-adm-send-otp').addEventListener('click', async () => {
      const phone = $('#adm-phone').value.trim();
      if (!phone) return showToast('Please enter mobile number', true);
      try {
        $('#btn-adm-send-otp').disabled = true;
        await HM.auth.requestOtp(phone);
        $('#admin-step-phone').hidden = true;
        $('#admin-step-otp').hidden = false;
        showToast('Verification code sent to ' + phone);
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-adm-send-otp').disabled = false;
      }
    });

    $('#btn-adm-verify-otp').addEventListener('click', async () => {
      const phone = $('#adm-phone').value.trim();
      const otp = $('#adm-otp').value.trim();
      if (!otp || otp.length !== 6) return showToast('Enter 6-digit OTP', true);
      try {
        $('#btn-adm-verify-otp').disabled = true;
        const user = await HM.auth.verifyOtp(phone, otp);
        if (user.role !== 'admin') {
          showToast('Access denied: account role is not admin.', true);
          await HM.auth.logout();
          return;
        }
        onAdminAuthenticated(user);
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-adm-verify-otp').disabled = false;
      }
    });

    $('#btn-admin-logout').addEventListener('click', async () => {
      await HM.auth.logout();
      location.reload();
    });
  }

  function onAdminAuthenticated(user) {
    $('#admin-auth').hidden = true;
    $('#admin-main').hidden = false;
    $('#admin-user-name').textContent = `${user.name} (Admin)`;
    loadStats();
    loadBookings();
    loadFleet();
    loadCaptains();
  }

  function setupTabListeners() {
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const tab = btn.getAttribute('data-tab');
        $$('.tab-pane').forEach((p) => (p.hidden = true));
        $(`#pane-${tab}`).hidden = false;
      });
    });

    $('#filter-status').addEventListener('change', loadBookings);
    $('#btn-refresh-admin-bookings').addEventListener('click', () => {
      loadStats();
      loadBookings();
    });
  }

  /* ---------- Stats Loader ---------- */
  async function loadStats() {
    try {
      const data = await HM.api('/admin/stats');
      $('#stat-total').textContent = data.bookings.total || 0;
      $('#stat-active').textContent = data.bookings.active || 0;
      $('#stat-delivered').textContent = data.bookings.delivered || 0;
      $('#stat-revenue').textContent = '₹' + (data.bookings.revenue || 0).toLocaleString('en-IN');
      $('#stat-fleet').textContent = `${data.vehicles.active || 0} / ${data.vehicles.total || 0}`;
    } catch (err) {
      console.warn('Failed to load stats:', err);
    }
  }

  /* ---------- Bookings Loader ---------- */
  async function loadBookings() {
    const status = $('#filter-status').value;
    const path = status ? `/admin/bookings?status=${status}&limit=50` : '/admin/bookings?limit=50';
    try {
      const data = await HM.api(path);
      currentBookings = data.bookings || [];
      renderBookings(currentBookings);
    } catch (err) {
      showToast('Error loading bookings: ' + err.message, true);
    }
  }

  function renderBookings(bookings) {
    const tbody = $('#admin-bookings-rows');
    if (!bookings.length) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#64748b;">No bookings found.</td></tr>';
      return;
    }

    tbody.innerHTML = bookings.map((b) => {
      const isPaid = b.payment && b.payment.status === 'paid';
      const paymentBadge = isPaid
        ? `<span class="badge" style="background:#DCFCE7;color:#166534;">PAID (${(b.payment.method || 'UPI').toUpperCase()})</span>`
        : `<span class="badge" style="background:#FEF3C7;color:#92400E;">PENDING</span>`;

      return `
        <tr>
          <td><b class="mono">${b.bookingId}</b></td>
          <td>
            <b>${b.customer ? b.customer.name : '—'}</b>
            <div class="muted small mono">+91 ${b.customer ? b.customer.phone : '—'}</div>
          </td>
          <td>
            <div style="font-size:0.85rem;"><b>From:</b> ${b.pickup.name}</div>
            <div style="font-size:0.85rem;color:#64748b;"><b>To:</b> ${b.drop.name}</div>
          </td>
          <td style="font-size:0.85rem;">${new Date(b.pickupTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
          <td>
            <b>${b.vehicle ? b.vehicle.code : 'Unassigned'}</b>
            <div class="muted small">Locker: ${b.locker || 'Auto'}</div>
          </td>
          <td><b>₹${b.price ? b.price.total : '—'}</b></td>
          <td>${paymentBadge}</td>
          <td><span class="badge badge-${b.status}">${b.status.replace('_', ' ')}</span></td>
          <td>
            <button type="button" class="btn-sm btn-light" data-action="reassign" data-id="${b.bookingId}">Reassign</button>
          </td>
        </tr>
      `;
    }).join('');

    $$('[data-action="reassign"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeReassignBookingId = btn.getAttribute('data-id');
        openReassignModal(activeReassignBookingId);
      });
    });
  }

  /* ---------- Fleet Loader ---------- */
  async function loadFleet() {
    try {
      const data = await HM.api('/admin/vehicles');
      currentVehicles = data.vehicles || [];
      renderFleet(currentVehicles);
    } catch (err) {
      console.warn('Failed to load fleet:', err);
    }
  }

  function renderFleet(vehicles) {
    const tbody = $('#admin-fleet-rows');
    if (!vehicles.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:24px;">No vehicles found.</td></tr>';
      return;
    }

    tbody.innerHTML = vehicles.map((v) => {
      const loc = v.currentLocation && v.currentLocation.coordinates
        ? `${v.currentLocation.coordinates[1].toFixed(4)}, ${v.currentLocation.coordinates[0].toFixed(4)} (${v.speed || 0} km/h)`
        : 'Stationary / Hub';

      return `
        <tr>
          <td><b class="mono" style="font-size:1.05rem;">${v.code}</b></td>
          <td><span class="badge" style="background:#E2E8F0;color:#334155;">${v.type.toUpperCase()}</span></td>
          <td><b>${v.lockerCount || 0}</b> Lockers</td>
          <td>${v.captain ? v.captain.name : '<span class="muted">Unassigned</span>'}</td>
          <td style="font-size:0.85rem;">${loc}</td>
          <td><span class="badge badge-${v.status}">${v.status}</span></td>
          <td>
            <button type="button" class="btn-sm btn-light" data-v-toggle="${v.code}" data-status="${v.status}">Toggle Status</button>
          </td>
        </tr>
      `;
    }).join('');

    $$('[data-v-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const code = btn.getAttribute('data-v-toggle');
        const curr = btn.getAttribute('data-status');
        const nextStatus = curr === 'active' ? 'idle' : curr === 'idle' ? 'offline' : 'active';
        btn.disabled = true;
        try {
          await HM.api(`/admin/vehicles/${code}`, {
            method: 'PATCH',
            body: { status: nextStatus }
          });
          showToast(`Vehicle ${code} status changed to ${nextStatus}`);
          loadFleet();
          loadStats();
        } catch (e) {
          showToast(e.message, true);
        }
      });
    });
  }

  /* ---------- Captains Loader ---------- */
  async function loadCaptains() {
    try {
      const data = await HM.api('/admin/captains');
      currentCaptains = data.captains || [];
      renderCaptains(currentCaptains);
    } catch (err) {
      console.warn('Failed to load captains:', err);
    }
  }

  function renderCaptains(captains) {
    const tbody = $('#admin-captains-rows');
    if (!captains.length) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:24px;">No captains registered.</td></tr>';
      return;
    }

    tbody.innerHTML = captains.map((c) => {
      const vCodes = (c.vehicles || []).map((v) => v.code).join(', ') || 'None';
      return `
        <tr>
          <td><b>${c.name}</b></td>
          <td class="mono">+91 ${c.phone}</td>
          <td><span class="badge" style="background:#DBEAFE;color:#1E40AF;">${vCodes}</span></td>
          <td style="font-size:0.85rem;">${new Date(c.createdAt).toLocaleDateString()}</td>
        </tr>
      `;
    }).join('');
  }

  /* ---------- Modals Logic ---------- */
  function setupModalListeners() {
    // Reassign modal
    $('#btn-cancel-reassign').addEventListener('click', () => { $('#modal-reassign').hidden = true; });
    $('#btn-confirm-reassign').addEventListener('click', async () => {
      const vehicleId = $('#reassign-select').value;
      if (!vehicleId || !activeReassignBookingId) return;
      $('#btn-confirm-reassign').disabled = true;
      try {
        await HM.api(`/admin/bookings/${activeReassignBookingId}/assign`, {
          method: 'PATCH',
          body: { vehicleId }
        });
        $('#modal-reassign').hidden = true;
        showToast(`Vehicle reassigned to ${activeReassignBookingId}`);
        loadBookings();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-confirm-reassign').disabled = false;
      }
    });

    // Add Vehicle modal
    $('#btn-open-add-vehicle').addEventListener('click', () => { $('#modal-add-vehicle').hidden = false; });
    $('#btn-cancel-add-v').addEventListener('click', () => { $('#modal-add-vehicle').hidden = true; });
    $('#btn-confirm-add-v').addEventListener('click', async () => {
      const code = $('#v-code').value.trim().toUpperCase();
      const type = $('#v-type').value;
      const lockerCount = parseInt($('#v-lockers').value, 10);
      if (!code) return showToast('Vehicle code is required', true);
      $('#btn-confirm-add-v').disabled = true;
      try {
        await HM.api('/admin/vehicles', {
          method: 'POST',
          body: { code, type, lockerCount, status: 'idle' }
        });
        $('#modal-add-vehicle').hidden = true;
        showToast(`Vehicle ${code} registered with ${lockerCount} lockers.`);
        loadFleet();
        loadStats();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-confirm-add-v').disabled = false;
      }
    });

    // Add Captain modal
    $('#btn-open-add-captain').addEventListener('click', () => { $('#modal-add-captain').hidden = false; });
    $('#btn-cancel-add-c').addEventListener('click', () => { $('#modal-add-captain').hidden = true; });
    $('#btn-confirm-add-c').addEventListener('click', async () => {
      const name = $('#cap-name').value.trim();
      const phone = $('#cap-phone').value.trim();
      if (!name || !phone) return showToast('Name and phone are required', true);
      $('#btn-confirm-add-c').disabled = true;
      try {
        await HM.api('/admin/captains', {
          method: 'POST',
          body: { name, phone }
        });
        $('#modal-add-captain').hidden = true;
        showToast(`Captain ${name} registered.`);
        loadCaptains();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-confirm-add-c').disabled = false;
      }
    });
  }

  function openReassignModal(bookingId) {
    $('#reassign-booking-id').textContent = bookingId;
    const select = $('#reassign-select');
    select.innerHTML = currentVehicles.map((v) => `<option value="${v.code}">${v.code} (${v.type.toUpperCase()}) - ${v.status}</option>`).join('');
    $('#modal-reassign').hidden = false;
  }

  document.addEventListener('DOMContentLoaded', init);
})();

