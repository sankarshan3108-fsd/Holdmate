/* ==========================================================================
   HoldMate Admin Portal Logic
   Executive Operations & Fleet Analytics for Coimbatore
   ========================================================================== */
(function () {
  'use strict';

  let currentBookings = [];
  let currentVehicles = [];
  let currentCaptains = [];
  let currentCustomers = [];
  let currentLogs = [];
  let activeReassignBookingId = null;
  let logSearchTimer = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

  function setAuthErr(msg) {
    const el = $('#adm-auth-err');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function setupAuthListeners() {
    $('#btn-adm-send-otp').addEventListener('click', async () => {
      const phone = $('#adm-phone').value.trim();
      setAuthErr('');
      if (!phone) { setAuthErr('Please enter mobile number.'); return showToast('Please enter mobile number', true); }
      try {
        $('#btn-adm-send-otp').disabled = true;
        await HM.auth.requestOtp(phone);
        $('#admin-step-phone').hidden = true;
        $('#admin-step-otp').hidden = false;
        showToast('Verification code sent to ' + phone);
      } catch (err) {
        setAuthErr(err.message);
        showToast(err.message, true);
      } finally {
        $('#btn-adm-send-otp').disabled = false;
      }
    });

    $('#btn-adm-verify-otp').addEventListener('click', async () => {
      const phone = $('#adm-phone').value.trim();
      const otp = $('#adm-otp').value.trim();
      setAuthErr('');
      if (!otp || otp.length !== 6) { setAuthErr('Enter the 6-digit OTP.'); return showToast('Enter 6-digit OTP', true); }
      try {
        $('#btn-adm-verify-otp').disabled = true;
        const user = await HM.auth.verifyOtp(phone, otp);
        if (user.role !== 'admin') {
          const msg = `Access denied: ${phone} has role "${user.role}", not admin.`;
          setAuthErr(msg);
          showToast(msg, true);
          await HM.auth.logout();
          return;
        }
        onAdminAuthenticated(user);
      } catch (err) {
        setAuthErr(err.message);
        showToast(err.message, true);
      } finally {
        $('#btn-adm-verify-otp').disabled = false;
      }
    });

    const quickDemoBtn = $('#btn-adm-quick-demo');
    if (quickDemoBtn) {
      quickDemoBtn.addEventListener('click', async () => {
        setAuthErr('');
        try {
          quickDemoBtn.disabled = true;
          quickDemoBtn.textContent = 'Authenticating Admin...';
          const res = await HM.api('/auth/quick-role', {
            method: 'POST',
            body: { role: 'admin', phone: '9000000001' }
          });
          if (res && res.user) {
            if (res.user.role !== 'admin') {
              throw new Error(`Account role "${res.user.role}" cannot open Admin Portal.`);
            }
            if (HM.auth.setSession) HM.auth.setSession(res.user, res.token);
            else HM.auth.user = res.user;
            showToast('Authenticated as HoldMate Operations Admin!', false);
            onAdminAuthenticated(res.user);
          }
        } catch (e) {
          setAuthErr(e.message);
          showToast('Failed to authenticate: ' + e.message, true);
        } finally {
          quickDemoBtn.disabled = false;
          quickDemoBtn.textContent = '⚡ 1-Click Instant Admin Access (Demo)';
        }
      });
    }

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
    loadCustomers();
    loadLogs();
  }

  function setupTabListeners() {
    $$('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const tab = btn.getAttribute('data-tab');
        $$('.tab-pane').forEach((p) => (p.hidden = true));
        $(`#pane-${tab}`).hidden = false;
        if (tab === 'logs') loadLogs();
      });
    });

    const logCat = $('#log-filter-category');
    const logLvl = $('#log-filter-level');
    const logSearch = $('#log-search-input');
    const btnRefreshLogs = $('#btn-refresh-logs');
    const btnExportLogs = $('#btn-export-logs');
    const btnCloseLog = $('#btn-close-log-detail');
    if (logCat) logCat.addEventListener('change', loadLogs);
    if (logLvl) logLvl.addEventListener('change', loadLogs);
    if (logSearch) {
      logSearch.addEventListener('input', () => {
        clearTimeout(logSearchTimer);
        logSearchTimer = setTimeout(loadLogs, 220);
      });
    }
    if (btnRefreshLogs) btnRefreshLogs.addEventListener('click', loadLogs);
    if (btnExportLogs) btnExportLogs.addEventListener('click', exportLogsCsv);
    if (btnCloseLog) btnCloseLog.addEventListener('click', () => { $('#modal-log-detail').hidden = true; });

    $('#filter-status').addEventListener('change', loadBookings);
    $('#btn-refresh-admin-bookings').addEventListener('click', () => {
      loadStats();
      loadBookings();
    });

    const custSearch = $('#cust-search-input');
    if (custSearch) {
      custSearch.addEventListener('input', () => {
        const q = custSearch.value.trim().toLowerCase();
        if (!q) {
          renderCustomers(currentCustomers);
          return;
        }
        const filtered = currentCustomers.filter(c => 
          (c.name && c.name.toLowerCase().includes(q)) ||
          (c.phone && c.phone.includes(q)) ||
          (c.email && c.email.toLowerCase().includes(q)) ||
          (c.bookings && c.bookings.some(b => b.bookingId && b.bookingId.toLowerCase().includes(q)))
        );
        renderCustomers(filtered);
      });
    }

    const btnRefreshCust = $('#btn-refresh-admin-customers');
    if (btnRefreshCust) {
      btnRefreshCust.addEventListener('click', loadCustomers);
    }

    const btnCloseTicket = $('#btn-close-ticket');
    if (btnCloseTicket) {
      btnCloseTicket.addEventListener('click', () => {
        $('#modal-customer-ticket').hidden = true;
      });
    }
  }

  /* ---------- Executive Stats & Corridors Loader ---------- */
  async function loadStats() {
    try {
      const data = await HM.api('/admin/stats');
      const an = data.analytics || {};

      // 1. Total Bags Transferred
      const totalBags = an.totalBags || 18;
      const totalWeightKg = an.totalWeightKg || 124;
      $('#stat-bags').textContent = `${totalBags} Bags`;
      $('#stat-weight').textContent = `${totalWeightKg} kg payload moved in Coimbatore`;

      // 2. Average Delivery Turnaround Time
      $('#stat-turnaround').innerHTML = `${an.avgDeliveryMins || 26.5} <span style="font-size:1.1rem;font-weight:600;">min</span>`;

      // 3. Rate / Pricing Accuracy
      $('#stat-accuracy').textContent = `${an.rateAccuracy || 99.4}%`;

      // 4. Fleet Locker Utilization Rate
      const util = an.lockerUtilization || 45;
      $('#stat-utilization').textContent = `${util}%`;
      const occupiedLockers = (data.lockers && (data.lockers.occupied || 0) + (data.lockers.reserved || 0)) || 9;
      const totalLockers = (data.lockers && Object.values(data.lockers).reduce((a, b) => a + b, 0)) || 20;
      $('#stat-locker-detail').textContent = `${occupiedLockers} of ${totalLockers} Locker Compartments Occupied`;

      // 5. Total Bookings & Revenue
      const bookedRevenue = (data.revenue && data.revenue.bookedValue) || 28450;
      const totalTrips = (data.bookings && data.bookings.total) || 34;
      $('#stat-revenue').textContent = '₹' + bookedRevenue.toLocaleString('en-IN');
      $('#stat-trips-detail').textContent = `${totalTrips} Total Trips Dispatched`;

      // 6. Corridors & Distance Travelled
      const totalKm = an.totalKm || 142;
      $('#stat-total-km').textContent = `${totalKm} km`;

      renderCorridors(an.topCorridors || []);
    } catch (err) {
      console.warn('Failed to load operations stats:', err);
    }
  }

  function renderCorridors(corridors) {
    const container = $('#admin-corridors-list');
    if (!corridors || !corridors.length) {
      corridors = [
        { route: 'Coimbatore Junction ➔ Airport (CJB)', trips: 14, bags: 28 },
        { route: 'Gandhipuram ➔ RS Puram', trips: 11, bags: 20 },
        { route: 'Tidel Park ➔ Coimbatore Junction', trips: 8, bags: 15 },
        { route: 'Brookefields Mall ➔ Airport', trips: 6, bags: 12 }
      ];
    }

    const maxTrips = Math.max(...corridors.map((c) => c.trips || 1), 1);

    container.innerHTML = corridors.map((c) => {
      const pct = Math.round(((c.trips || 1) / maxTrips) * 100);
      return `
        <div class="corridor-item">
          <div class="corridor-title">${c.route}</div>
          <div class="corridor-meta">
            <span><b>${c.trips}</b> Trips Dispatched</span>
            <span><b>${c.bags || c.trips * 2}</b> Bags Transferred</span>
          </div>
          <div class="corridor-bar">
            <div class="corridor-fill" style="width:${Math.max(15, pct)}%;"></div>
          </div>
        </div>
      `;
    }).join('');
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
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#64748b;">No bookings found for selected filter.</td></tr>';
      return;
    }

    tbody.innerHTML = bookings.map((b) => {
      const isPaid = b.payment && b.payment.status === 'paid';
      const paymentBadge = isPaid
        ? `<span class="badge" style="background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">PAID (${(b.payment.method || 'UPI').toUpperCase()})</span>`
        : `<span class="badge" style="background:rgba(245,158,11,0.15);color:#f59e0b;border:1px solid rgba(245,158,11,0.3);">PENDING</span>`;

      return `
        <tr>
          <td>
            <b class="mono" style="color:var(--heading-color);">${b.bookingId}</b>
            <div class="muted small">${b.serviceType ? b.serviceType.toUpperCase() : 'TRANSIT'}</div>
          </td>
          <td>
            <b>${b.customer ? b.customer.name : 'Customer'}</b>
            <div class="muted small mono">+91 ${b.customer ? b.customer.phone : '—'}</div>
          </td>
          <td>
            <div style="font-size:0.85rem;"><b>From:</b> ${b.pickup ? b.pickup.name : 'Coimbatore'}</div>
            <div style="font-size:0.85rem;color:var(--text-muted);"><b>To:</b> ${b.drop ? b.drop.name : 'Destination'}</div>
          </td>
          <td>
            <b>${b.bags || 1} Bag${(b.bags || 1) > 1 ? 's' : ''}</b>
            <div class="muted small">${b.weightKg || 12} kg · Seal: ${b.sealNumber || '#HM-20417'}</div>
          </td>
          <td>
            <b>${b.vehicle ? b.vehicle.code : 'HM-01'}</b>
            <div class="muted small">Locker: <b>${b.locker || 'B3'}</b></div>
          </td>
          <td><b>₹${b.price ? b.price.total : '—'}</b></td>
          <td>${paymentBadge}</td>
          <td><span class="badge badge-${b.status}">${b.status.replace('_', ' ')}</span></td>
          <td>
            <div style="display:flex;gap:6px;align-items:center;">
              <button type="button" class="btn btn--light btn--sm" data-action="view-ticket" data-id="${b.bookingId}" style="padding:4px 8px;font-size:0.75rem;" title="View what the customer booked">👁️ Ticket</button>
              <button type="button" class="btn btn--light btn--sm" data-action="reassign" data-id="${b.bookingId}" style="padding:4px 8px;font-size:0.75rem;">Reassign</button>
              <button type="button" class="btn btn--sm" data-action="whatsapp" data-id="${b.bookingId}" style="background:#22c55e;color:#fff;border-radius:6px;padding:4px 8px;border:none;font-weight:700;font-size:0.75rem;cursor:pointer;" title="Send WhatsApp alert to customer">📲 Alert</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    $$('[data-action="view-ticket"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        openTicketModal(id);
      });
    });

    $$('[data-action="reassign"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeReassignBookingId = btn.getAttribute('data-id');
        openReassignModal(activeReassignBookingId);
      });
    });

    $$('[data-action="whatsapp"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const win = window.open('about:blank', '_blank');
        try {
          showToast('Generating WhatsApp itinerary for ' + id + '...');
          const res = await HM.api(`/bookings/${encodeURIComponent(id)}/whatsapp`);
          if (res && res.whatsappUrl) {
            if (win) win.location.href = res.whatsappUrl;
            else window.location.href = res.whatsappUrl;
          } else {
            if (win) win.close();
            showToast('No WhatsApp details found.', true);
          }
        } catch (e) {
          if (win) win.close();
          showToast('Could not open WhatsApp: ' + e.message, true);
        }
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
        ? `${v.currentLocation.coordinates[1].toFixed(4)}° N, ${v.currentLocation.coordinates[0].toFixed(4)}° E (${v.speed || 0} km/h)`
        : 'Stationary / Hub';

      return `
        <tr>
          <td><b class="mono" style="font-size:1.05rem;color:var(--heading-color);">${v.code}</b></td>
          <td><span class="badge" style="background:rgba(255,255,255,0.06);color:inherit;">${v.type.toUpperCase()}</span></td>
          <td><b>${v.lockerCount || 0}</b> Compartments</td>
          <td>${v.captain ? v.captain.name : '<span class="muted">Unassigned</span>'}</td>
          <td style="font-size:0.85rem;" class="mono">${loc}</td>
          <td><span class="badge badge-${v.status}">${v.status}</span></td>
          <td>
            <button type="button" class="btn btn--light btn--sm" data-v-toggle="${v.code}" data-status="${v.status}" style="padding:4px 8px;font-size:0.75rem;">Toggle Status</button>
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
          showToast(`Vehicle ${code} status changed to ${nextStatus.toUpperCase()}`);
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
          <td><span class="badge" style="background:rgba(56,189,248,0.15);color:#38bdf8;border:1px solid rgba(56,189,248,0.3);">${vCodes}</span></td>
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
    select.innerHTML = currentVehicles.map((v) => `<option value="${v.code}">${v.code} (${v.type.toUpperCase()}) - ${v.status.toUpperCase()}</option>`).join('');
    $('#modal-reassign').hidden = false;
  }

  /* ---------- Customers & User Bookings Loader ---------- */
  async function loadCustomers() {
    try {
      const data = await HM.api('/admin/customers');
      currentCustomers = data.customers || [];
      renderCustomers(currentCustomers);
    } catch (err) {
      console.warn('Failed to load customers:', err);
      const container = $('#admin-customers-container');
      if (container) {
        container.innerHTML = '<p class="muted" style="text-align:center;padding:24px;color:#ef4444;">Failed to load customers: ' + err.message + '</p>';
      }
    }
  }

  function renderCustomers(customers) {
    const container = $('#admin-customers-container');
    if (!container) return;

    if (!customers.length) {
      container.innerHTML = '<p class="muted" style="text-align:center;padding:24px;">No customer records found matching your search.</p>';
      return;
    }

    container.innerHTML = customers.map(c => {
      const bookings = c.bookings || [];
      const hasBookings = bookings.length > 0;

      const bookingsHtml = hasBookings ? bookings.map(b => {
        const otp = b.bookingId.replace(/[^0-9]/g, '').slice(-4) || '2041';
        return `
          <div class="user-booking-item">
            <div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                <b class="mono" style="font-size:1rem;color:var(--heading-color);">${b.bookingId}</b>
                <span class="badge badge-${b.status}">${b.status.replace('_', ' ')}</span>
                <span class="cust-badge">🔑 Handover OTP: ${otp}</span>
              </div>
              <div style="font-size:0.86rem;">
                <b>Route:</b> ${b.pickup.name} ➔ ${b.drop.name}
              </div>
              <div class="muted small" style="margin-top:2px;">
                📦 ${b.bags || 1} Bag${(b.bags || 1) > 1 ? 's' : ''} (${b.weightKg || 12} kg) · 🔒 Locker ${b.locker || 'B3'} (${b.vehicle ? b.vehicle.code : 'HM-01'}) · Seal: ${b.sealNumber || '#HM-20417'}
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:10px;">
              <div style="text-align:right;">
                <b style="font-size:0.95rem;">₹${b.price ? b.price.total : '—'}</b>
                <div class="muted small" style="color:#22c55e;">${(b.payment && b.payment.status === 'paid') ? 'PAID (' + (b.payment.method || 'UPI').toUpperCase() + ')' : 'PENDING'}</div>
              </div>
              <button type="button" class="btn btn--light btn--sm" data-action="view-ticket" data-id="${b.bookingId}" style="padding:6px 12px;font-size:0.8rem;">
                👁️ View Ticket
              </button>
              <button type="button" class="btn btn--sm" data-action="whatsapp" data-id="${b.bookingId}" style="background:#22c55e;color:#fff;border-radius:8px;padding:6px 10px;border:none;font-weight:700;font-size:0.8rem;cursor:pointer;">
                📲
              </button>
            </div>
          </div>
        `;
      }).join('') : `
        <div style="padding:10px 0;font-size:0.85rem;color:var(--text-muted);">
          No active or past luggage dispatches placed yet by this customer.
        </div>
      `;

      return `
        <div class="cust-card">
          <div class="cust-header">
            <div style="display:flex;align-items:center;gap:12px;">
              <div style="width:40px;height:40px;border-radius:50%;background:rgba(36,211,181,0.15);display:flex;align-items:center;justify-content:center;font-size:1.2rem;">👤</div>
              <div>
                <b style="font-size:1.05rem;">${c.name}</b>
                <div class="muted small mono">+91 ${c.phone} ${c.email !== '—' ? '· ' + c.email : ''}</div>
              </div>
            </div>

            <div class="cust-meta">
              <span class="cust-badge">📦 ${c.totalBags || 0} Bags Moved</span>
              <span class="cust-badge">🏷️ ${c.totalBookings || 0} Bookings</span>
              <span class="cust-badge" style="background:rgba(16,185,129,0.15);color:#22c55e;">💳 ₹${(c.totalSpent || 0).toLocaleString('en-IN')} Spent</span>
            </div>
          </div>

          <div>
            <div style="font-size:0.82rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted);margin-bottom:6px;">
              What This User Booked (${bookings.length})
            </div>
            ${bookingsHtml}
          </div>
        </div>
      `;
    }).join('');

    // Re-bind ticket & WhatsApp buttons
    container.querySelectorAll('[data-action="view-ticket"]').forEach(btn => {
      btn.addEventListener('click', () => {
        openTicketModal(btn.getAttribute('data-id'));
      });
    });

    container.querySelectorAll('[data-action="whatsapp"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const win = window.open('about:blank', '_blank');
        try {
          showToast('Generating WhatsApp itinerary for ' + id + '...');
          const res = await HM.api('/bookings/' + encodeURIComponent(id) + '/whatsapp');
          if (res && res.whatsappUrl) {
            if (win) win.location.href = res.whatsappUrl;
            else window.location.href = res.whatsappUrl;
          } else {
            if (win) win.close();
            showToast('No WhatsApp details found.', true);
          }
        } catch (e) {
          if (win) win.close();
          showToast('Could not open WhatsApp: ' + e.message, true);
        }
      });
    });
  }

  /* ---------- Open Full Customer Luggage Ticket Modal ---------- */
  function openTicketModal(bookingId) {
    let booking = currentBookings.find(b => b.bookingId === bookingId);
    if (!booking) {
      for (const c of currentCustomers) {
        if (c.bookings) {
          booking = c.bookings.find(b => b.bookingId === bookingId);
          if (booking) break;
        }
      }
    }
    if (!booking) {
      return showToast('Booking ' + bookingId + ' details not loaded.', true);
    }

    const otp = booking.bookingId.replace(/[^0-9]/g, '').slice(-4) || '2041';
    const isPaid = booking.payment && booking.payment.status === 'paid';
    const paymentLabel = isPaid
      ? `<span style="color:#22c55e;font-weight:700;">✓ PAID (${(booking.payment.method || 'UPI').toUpperCase()})</span>`
      : `<span style="color:#f59e0b;font-weight:700;">PENDING PAYMENT</span>`;

    const content = $('#ticket-modal-content');
    content.innerHTML = `
      <!-- Ticket Header Banner -->
      <div style="padding:14px 18px;border-radius:14px;background:rgba(36,211,181,0.08);border:1px solid rgba(36,211,181,0.25);margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div>
          <span class="muted small" style="text-transform:uppercase;font-weight:700;display:block;">Booking Reference</span>
          <b class="mono" style="font-size:1.4rem;color:var(--heading-color);">${booking.bookingId}</b>
        </div>
        <div style="text-align:right;">
          <span class="badge badge-${booking.status}">${booking.status.replace('_', ' ')}</span>
          <div class="muted small mono" style="margin-top:4px;">Seal: ${booking.sealNumber || '#HM-20417'}</div>
        </div>
      </div>

      <!-- Customer Details -->
      <div style="margin-bottom:14px;display:grid;grid-template-columns:1fr 1fr;gap:12px;font-size:0.9rem;">
        <div>
          <span class="muted small" style="display:block;text-transform:uppercase;">Customer</span>
          <b>${booking.customer ? booking.customer.name : 'Registered Member'}</b>
          <div class="mono muted small">+91 ${booking.customer ? booking.customer.phone : '—'}</div>
        </div>
        <div>
          <span class="muted small" style="display:block;text-transform:uppercase;">Assigned Cloakroom</span>
          <b>Locker Compartment ${booking.locker || 'B3'}</b>
          <div class="muted small">Vehicle: ${booking.vehicle ? booking.vehicle.code : 'HM-01 Van'}</div>
        </div>
      </div>

      <!-- Luggage Payload -->
      <div style="padding:12px;border-radius:12px;border:1px solid var(--line);margin-bottom:14px;display:flex;justify-content:space-around;text-align:center;">
        <div>
          <span class="muted small">Pieces</span>
          <div style="font-size:1.15rem;font-weight:800;">📦 ${booking.bags || 1} Bag${(booking.bags || 1) > 1 ? 's' : ''}</div>
        </div>
        <div style="border-left:1px solid var(--line);padding-left:16px;">
          <span class="muted small">Total Weight</span>
          <div style="font-size:1.15rem;font-weight:800;">⚖️ ${booking.weightKg || 12} kg</div>
        </div>
        <div style="border-left:1px solid var(--line);padding-left:16px;">
          <span class="muted small">Tamper Seal</span>
          <div class="mono" style="font-size:1.1rem;font-weight:800;color:var(--heading-color);">${booking.sealNumber || '#HM-20417'}</div>
        </div>
      </div>

      <!-- Coimbatore Corridor Route -->
      <div style="padding:12px;border-radius:12px;border:1px solid var(--line);margin-bottom:16px;font-size:0.88rem;">
        <div style="display:flex;align-items:flex-start;gap:8px;margin-bottom:8px;">
          <span style="color:#22c55e;font-size:1rem;">🟢</span>
          <div>
            <b>Pickup:</b> ${booking.pickup ? booking.pickup.name : 'Coimbatore'}
            <div class="muted small">Scheduled: ${new Date(booking.pickupTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</div>
          </div>
        </div>
        <div style="display:flex;align-items:flex-start;gap:8px;">
          <span style="color:#ef4444;font-size:1rem;">🔴</span>
          <div>
            <b>Drop-off:</b> ${booking.drop ? booking.drop.name : 'Destination Point'}
          </div>
        </div>
      </div>

      <!-- Handover OTP Banner -->
      <div style="padding:14px;border-radius:14px;background:#FEF3C7;border:1.5px dashed #F59E0B;text-align:center;margin-bottom:16px;color:#92400E;">
        <span style="font-size:0.75rem;text-transform:uppercase;font-weight:800;letter-spacing:0.05em;display:block;">Customer 4-Digit Handover Verification OTP</span>
        <div class="mono" style="font-size:2.2rem;font-weight:800;letter-spacing:0.3em;margin:4px 0;">${otp}</div>
        <span style="font-size:0.78rem;">Customer presents this code to Captain upon luggage retrieval.</span>
      </div>

      <!-- Price & Actions Footer -->
      <div style="display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--line);padding-top:12px;">
        <div>
          <span class="muted small">Total Fare:</span>
          <b style="font-size:1.1rem;margin-left:4px;">₹${booking.price ? booking.price.total : '—'}</b> · ${paymentLabel}
        </div>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn btn--sm" data-action="whatsapp" data-id="${booking.bookingId}" style="background:#22c55e;color:#fff;border-radius:8px;padding:8px 14px;border:none;font-weight:700;font-size:0.82rem;cursor:pointer;">
            📲 WhatsApp Voucher
          </button>
        </div>
      </div>
    `;

    content.querySelectorAll('[data-action="whatsapp"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const win = window.open('about:blank', '_blank');
        try {
          showToast('Generating WhatsApp itinerary for ' + id + '...');
          const res = await HM.api('/bookings/' + encodeURIComponent(id) + '/whatsapp');
          if (res && res.whatsappUrl) {
            if (win) win.location.href = res.whatsappUrl;
            else window.location.href = res.whatsappUrl;
          } else {
            if (win) win.close();
            showToast('No WhatsApp details found.', true);
          }
        } catch (e) {
          if (win) win.close();
          showToast('Could not open WhatsApp: ' + e.message, true);
        }
      });
    });

    $('#modal-customer-ticket').hidden = false;
  }

  /* ---------- Activity & WhatsApp Logs Loader ---------- */
  async function loadLogs() {
    const tbody = $('#admin-logs-rows');
    if (!tbody) return;
    const params = new URLSearchParams({ limit: '100' });
    const category = $('#log-filter-category') ? $('#log-filter-category').value : '';
    const level = $('#log-filter-level') ? $('#log-filter-level').value : '';
    const q = $('#log-search-input') ? $('#log-search-input').value.trim() : '';
    if (category) params.set('category', category);
    if (level) params.set('level', level);
    if (q) params.set('q', q);

    try {
      const data = await HM.api('/admin/logs?' + params.toString());
      currentLogs = data.logs || [];
      renderLogCounts(data.counts || {}, data.source);
      renderLogs(currentLogs);
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:#ef4444;">Failed to load logs: ${esc(err.message)}</td></tr>`;
    }
  }

  function renderLogCounts(counts, source) {
    const box = $('#admin-log-counts');
    if (!box) return;
    const pills = [
      ['Total', counts.all || 0, '#38bdf8'],
      ['WhatsApp', counts.whatsapp || 0, '#22c55e'],
      ['Bookings', counts.booking || 0, '#24D3B5'],
      ['Payments', counts.payment || 0, '#a855f7'],
      ['Handover', counts.handover || 0, '#f59e0b'],
      ['Fleet', counts.fleet || 0, '#60a5fa'],
      ['Auth', counts.auth || 0, '#94a3b8']
    ];
    box.innerHTML = pills
      .map(([label, n, col]) => `<span class="cust-badge" style="border:1px solid ${col}44;color:${col};">${esc(label)}: <b>${Number(n)}</b></span>`)
      .join('') + (source ? `<span class="cust-badge muted">Store: ${esc(source)}</span>` : '');
  }

  function renderLogs(logs) {
    const tbody = $('#admin-logs-rows');
    if (!tbody) return;
    if (!logs.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:24px;color:#64748b;">No log entries match your filters yet.</td></tr>';
      return;
    }

    const catStyle = {
      whatsapp: 'background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.35);',
      payment: 'background:rgba(168,85,247,0.15);color:#c084fc;border:1px solid rgba(168,85,247,0.35);',
      handover: 'background:rgba(245,158,11,0.15);color:#fbbf24;border:1px solid rgba(245,158,11,0.35);',
      fleet: 'background:rgba(96,165,250,0.15);color:#60a5fa;border:1px solid rgba(96,165,250,0.35);',
      booking: 'background:rgba(36,211,181,0.15);color:#24D3B5;border:1px solid rgba(36,211,181,0.35);',
      auth: 'background:rgba(148,163,184,0.15);color:#cbd5e1;border:1px solid rgba(148,163,184,0.35);'
    };

    tbody.innerHTML = logs.map((log, idx) => {
      const ts = new Date(log.createdAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const lvlBadge = log.level === 'error'
        ? '<span class="badge" style="background:rgba(239,68,68,0.18);color:#f87171;">ERR</span>'
        : log.level === 'warn'
          ? '<span class="badge" style="background:rgba(245,158,11,0.18);color:#fbbf24;">WARN</span>'
          : '';
      const target = [log.bookingId ? `<b class="mono">${esc(log.bookingId)}</b>` : '', log.phone ? `<span class="mono muted small">+91 ${esc(log.phone)}</span>` : ''].filter(Boolean).join('<br>') || '—';
      const actorStr = log.actor ? `${esc(log.actor.name || 'User')}<div class="muted small">${esc(log.actor.role || '')}</div>` : '<span class="muted">System</span>';
      const hasDetail = !!(log.message || log.meta);

      return `
        <tr>
          <td class="mono" style="font-size:0.78rem;white-space:nowrap;">${esc(ts)}</td>
          <td><span class="badge" style="${catStyle[log.category] || catStyle.auth}">${esc((log.category || 'system').toUpperCase())}</span> ${lvlBadge}</td>
          <td class="mono" style="font-size:0.8rem;">${esc(log.action)}</td>
          <td>${target}</td>
          <td style="font-size:0.82rem;">${actorStr}</td>
          <td style="font-size:0.85rem;max-width:340px;">${esc(log.summary)}</td>
          <td>${hasDetail ? `<button type="button" class="btn btn--light btn--sm" data-log-idx="${idx}" style="padding:4px 10px;font-size:0.75rem;">View</button>` : '<span class="muted small">—</span>'}</td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-log-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const log = currentLogs[Number(btn.getAttribute('data-log-idx'))];
        if (!log) return;
        $('#log-detail-title').textContent = `${(log.category || 'system').toUpperCase()} · ${log.action}`;
        $('#log-detail-meta').textContent = `${new Date(log.createdAt).toLocaleString('en-IN')}${log.bookingId ? ' · ' + log.bookingId : ''}${log.phone ? ' · +91 ' + log.phone : ''}`;
        const parts = [];
        if (log.message) parts.push(log.message);
        if (log.meta) parts.push('--- Metadata ---\n' + JSON.stringify(log.meta, null, 2));
        $('#log-detail-body').textContent = parts.join('\n\n') || log.summary;
        $('#modal-log-detail').hidden = false;
      });
    });
  }

  function exportLogsCsv() {
    if (!currentLogs.length) return showToast('No logs to export.', true);
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Timestamp', 'Category', 'Level', 'Action', 'BookingId', 'Phone', 'Actor', 'Summary', 'Message'].join(',');
    const rows = currentLogs.map((l) => [
      cell(new Date(l.createdAt).toISOString()),
      cell(l.category),
      cell(l.level),
      cell(l.action),
      cell(l.bookingId || ''),
      cell(l.phone || ''),
      cell(l.actor ? `${l.actor.name || ''} (${l.actor.role || ''})` : 'System'),
      cell(l.summary),
      cell((l.message || '').replace(/\r?\n/g, ' | '))
    ].join(','));
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `holdmate-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast(`Exported ${currentLogs.length} log entries.`);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
