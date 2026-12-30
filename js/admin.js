/* ==========================================================================
   HoldMate Admin Portal Logic
   Executive Operations, Fleet Analytics & Immutable Audit Ledger
   ========================================================================== */
(function () {
  'use strict';

  let currentBookings = [];
  let bookingsPage = 1;
  let bookingsLimit = 50;
  let bookingsPages = 1;

  let currentVehicles = [];
  let currentCaptains = [];
  let currentCustomers = [];

  let currentLogs = [];
  let logsPage = 1;
  let logsLimit = 50;
  let logsPages = 1;
  let logsTotal = 0;

  let activeReassignBookingId = null;
  let activeOverrideBookingId = null;
  let activeInspectedBookingId = null;
  let activeAssignCaptainVehicleCode = null;
  let liveAlerts = [];
  let syncRefreshTimer = null;
  let adminSocket = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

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
          quickDemoBtn.textContent = '1-Click Instant Admin Access (Demo)';
        }
      });
    }

    $('#btn-admin-logout').addEventListener('click', async () => {
      if (adminSocket) {
        try { adminSocket.disconnect(); } catch (e) {}
      }
      await HM.auth.logout();
      location.reload();
    });
  }

  function connectLiveAuditStream() {
    if (typeof window.io !== 'function') return;
    try {
      const token = sessionStorage.getItem('hm_bearer') || '';
      adminSocket = window.io({ auth: token ? { token } : undefined, withCredentials: true });
      const pill = $('#admin-live-pill');

      adminSocket.on('connect', () => {
        adminSocket.emit('admin:join', token, (ack) => {
          if (pill && ack && ack.ok) {
            pill.textContent = '● Live Audit Stream';
            pill.style.background = 'rgba(16,185,129,0.16)';
            pill.style.color = '#34d399';
            pill.style.borderColor = 'rgba(16,185,129,0.35)';
          }
        });
      });

      adminSocket.on('disconnect', () => {
        if (pill) {
          pill.textContent = '● Stream Reconnecting';
          pill.style.background = 'rgba(245,158,11,0.16)';
          pill.style.color = '#f59e0b';
          pill.style.borderColor = 'rgba(245,158,11,0.35)';
        }
      });

      adminSocket.on('audit:event', (ev) => {
        if (!ev) return;
        const totalEl = $('#stat-audit-total');
        if (totalEl) {
          const cur = parseInt((totalEl.textContent || '0').replace(/,/g, ''), 10) || 0;
          totalEl.textContent = (cur + 1).toLocaleString('en-IN');
        }
        const liveToggle = $('#log-live-toggle');
        const logsPane = $('#pane-logs');
        if (liveToggle && liveToggle.checked && logsPane && !logsPane.hidden && logsPage === 1 && !hasActiveLogFilters()) {
          currentLogs.unshift(ev);
          if (currentLogs.length > logsLimit) currentLogs.length = logsLimit;
          logsTotal += 1;
          renderLogs(currentLogs);
        }
      });

      adminSocket.on('admin:alert', (alert) => {
        if (!alert) return;
        liveAlerts.unshift(alert);
        if (liveAlerts.length > 50) liveAlerts.length = 50;
        renderLiveAlerts();
        showToast(`${alert.title}: ${alert.message}`, alert.severity === 'critical' || alert.severity === 'warn');
      });

      adminSocket.on('sync:vehicle_location', (loc) => {
        if (!loc || !loc.vehicleCode) return;
        const cell = document.querySelector(`[data-veh-loc="${loc.vehicleCode}"]`);
        if (cell) {
          cell.textContent = `${Number(loc.lat).toFixed(4)}° N, ${Number(loc.lng).toFixed(4)}° E (${loc.speed || 0} km/h · LIVE)`;
        }
      });

      adminSocket.on('sync:update', (data) => {
        clearTimeout(syncRefreshTimer);
        syncRefreshTimer = setTimeout(() => {
          loadStats();
          loadBookings();
          loadFleet();
          loadCustomers();
          if ($('#pane-partners') && !$('#pane-partners').hidden) loadPartners();
          if ($('#pane-growth') && !$('#pane-growth').hidden) loadAdminReviews();
          if ($('#pane-bi') && !$('#pane-bi').hidden) loadBIAnalytics();
          if (activeInspectedBookingId && $('#modal-customer-ticket') && !$('#modal-customer-ticket').hidden && data && data.bookingId === activeInspectedBookingId) {
            openTicketModal(activeInspectedBookingId);
          }
        }, 300);
      });
    } catch (e) {
      console.warn('Live audit socket unavailable:', e);
    }
  }

  function renderLiveAlerts() {
    const badge = $('#admin-alerts-badge');
    if (badge) badge.textContent = String(liveAlerts.length);
    const list = $('#admin-alerts-list');
    if (!list) return;
    if (!liveAlerts.length) {
      list.innerHTML = '<p class="muted small">No live alerts yet. Updates from Captain &amp; Customer pages appear here instantly.</p>';
      return;
    }
    list.innerHTML = liveAlerts.map((a) => `
      <div class="timeline-row">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
          <span class="badge sev-${esc(a.severity || 'info')}">${esc((a.severity || 'info').toUpperCase())}</span>
          <span class="muted small mono">${esc(fmtDateTime(a.at))}</span>
        </div>
        <div style="font-weight:700;margin-top:4px;">${esc(a.title || 'Update')}</div>
        <div class="small">${esc(a.message || '')}</div>
        ${a.bookingId ? `<button type="button" class="btn btn--light btn--sm" data-alert-booking="${esc(a.bookingId)}" style="margin-top:6px;padding:3px 8px;font-size:0.72rem;">Inspect ${esc(a.bookingId)}</button>` : ''}
      </div>
    `).join('');
    list.querySelectorAll('[data-alert-booking]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('#admin-alerts-panel').hidden = true;
        openTicketModal(btn.getAttribute('data-alert-booking'));
      });
    });
  }

  function onAdminAuthenticated(user) {
    $('#admin-auth').hidden = true;
    $('#admin-main').hidden = false;
    $('#admin-user-name').textContent = `${user.name} (Admin)`;
    connectLiveAuditStream();
    // Prioritize visible Overview tab requests first, then warm secondary tabs without choking browser connection pool
    Promise.all([loadStats(), loadBookings(), loadFleet(), loadCaptains()]).finally(() => {
      setTimeout(() => {
        loadCustomers();
        loadLogs();
        loadPartners();
      }, 100);
    });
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
        if (tab === 'customers') loadCustomers();
        if (tab === 'partners') loadPartners();
        if (tab === 'bi') loadBIAnalytics();
        if (tab === 'growth') loadGrowthManagement();
      });
    });

    const btnAlerts = $('#btn-admin-alerts');
    if (btnAlerts) btnAlerts.addEventListener('click', () => { $('#admin-alerts-panel').hidden = !$('#admin-alerts-panel').hidden; });
    const btnCloseAlerts = $('#btn-close-alerts');
    if (btnCloseAlerts) btnCloseAlerts.addEventListener('click', () => { $('#admin-alerts-panel').hidden = true; });
    const btnClearAlerts = $('#btn-clear-alerts');
    if (btnClearAlerts) btnClearAlerts.addEventListener('click', () => { liveAlerts = []; renderLiveAlerts(); });
    const btnRefreshPartners = $('#btn-refresh-partners');
    if (btnRefreshPartners) btnRefreshPartners.addEventListener('click', loadPartners);

    const btnRefreshBi = $('#btn-refresh-bi');
    if (btnRefreshBi) btnRefreshBi.addEventListener('click', loadBIAnalytics);
    const btnExportBi = $('#btn-export-bi-csv');
    if (btnExportBi) btnExportBi.addEventListener('click', exportBIReport);

    const revFilter = $('#admin-reviews-filter');
    if (revFilter) revFilter.addEventListener('change', loadAdminReviews);
    const btnRefreshReviews = $('#btn-refresh-reviews');
    if (btnRefreshReviews) btnRefreshReviews.addEventListener('click', loadAdminReviews);

    const formCollege = $('#form-add-college');
    if (formCollege) formCollege.addEventListener('submit', submitAdminCollege);
    const formCoupon = $('#form-create-coupon');
    if (formCoupon) formCoupon.addEventListener('submit', submitAdminCoupon);
    const formBulk = $('#form-bulk-coupons');
    if (formBulk) formBulk.addEventListener('submit', submitBulkCoupons);

    // Bookings filters & pagination
    let bkSearchTimer = null;
    const bkSearch = $('#bk-search-input');
    if (bkSearch) {
      bkSearch.addEventListener('input', () => {
        clearTimeout(bkSearchTimer);
        bkSearchTimer = setTimeout(() => { bookingsPage = 1; loadBookings(); }, 250);
      });
    }
    const filterDate = $('#filter-date');
    if (filterDate) filterDate.addEventListener('change', () => { bookingsPage = 1; loadBookings(); });
    const filterDropDate = $('#filter-drop-date');
    if (filterDropDate) filterDropDate.addEventListener('change', () => { bookingsPage = 1; loadBookings(); });
    const filterSla = $('#filter-sla');
    if (filterSla) filterSla.addEventListener('change', () => { bookingsPage = 1; loadBookings(); });
    const filterSort = $('#filter-sort');
    if (filterSort) filterSort.addEventListener('change', () => { bookingsPage = 1; loadBookings(); });
    $('#filter-status').addEventListener('change', () => { bookingsPage = 1; loadBookings(); });
    $('#btn-refresh-admin-bookings').addEventListener('click', () => {
      loadStats();
      loadBookings();
    });
    const bkLimitSel = $('#bk-limit-select');
    if (bkLimitSel) {
      bkLimitSel.addEventListener('change', () => {
        bookingsLimit = parseInt(bkLimitSel.value, 10) || 50;
        bookingsPage = 1;
        loadBookings();
      });
    }
    const bkPrev = $('#bk-prev-btn');
    const bkNext = $('#bk-next-btn');
    if (bkPrev) bkPrev.addEventListener('click', () => { if (bookingsPage > 1) { bookingsPage--; loadBookings(); } });
    if (bkNext) bkNext.addEventListener('click', () => { if (bookingsPage < bookingsPages) { bookingsPage++; loadBookings(); } });

    // Customers search & role filter
    const applyCustFilter = () => {
      const q = ($('#cust-search-input')?.value || '').trim().toLowerCase();
      const role = $('#cust-role-filter')?.value || '';
      const filtered = currentCustomers.filter((c) => {
        if (role && c.role !== role) return false;
        if (!q) return true;
        return (
          (c.name && c.name.toLowerCase().includes(q)) ||
          (c.phone && c.phone.includes(q)) ||
          (c.email && c.email.toLowerCase().includes(q)) ||
          (c.id && String(c.id).toLowerCase().includes(q)) ||
          (c.bookings && c.bookings.some((b) => b.bookingId && b.bookingId.toLowerCase().includes(q)))
        );
      });
      renderCustomers(filtered);
    };

    const custSearch = $('#cust-search-input');
    if (custSearch) custSearch.addEventListener('input', applyCustFilter);
    const custRole = $('#cust-role-filter');
    if (custRole) custRole.addEventListener('change', applyCustFilter);

    const btnRefreshCust = $('#btn-refresh-admin-customers');
    if (btnRefreshCust) btnRefreshCust.addEventListener('click', loadCustomers);

    // Logs filters & pagination
    let logSearchTimer = null;
    const logSearch = $('#log-search-input');
    if (logSearch) {
      logSearch.addEventListener('input', () => {
        clearTimeout(logSearchTimer);
        logSearchTimer = setTimeout(() => { logsPage = 1; loadLogs(); }, 250);
      });
    }
    ['#log-source-filter', '#log-category-filter', '#log-severity-filter', '#log-from-date', '#log-to-date'].forEach((sel) => {
      const el = $(sel);
      if (el) el.addEventListener('change', () => { logsPage = 1; loadLogs(); });
    });

    $$('[data-log-preset]').forEach((chip) => {
      chip.addEventListener('click', () => {
        $$('[data-log-preset]').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        const p = chip.getAttribute('data-log-preset');
        $('#log-source-filter').value = '';
        $('#log-category-filter').value = '';
        $('#log-severity-filter').value = '';
        if (p === 'client') $('#log-source-filter').value = 'client';
        else if (p === 'bookings') $('#log-category-filter').value = 'booking';
        else if (p === 'auth') $('#log-category-filter').value = 'auth';
        else if (p === 'captain') $('#log-category-filter').value = 'captain';
        else if (p === 'errors') $('#log-severity-filter').value = 'error';
        logsPage = 1;
        loadLogs();
      });
    });

    const btnRefreshLogs = $('#btn-refresh-logs');
    if (btnRefreshLogs) btnRefreshLogs.addEventListener('click', () => { loadStats(); loadLogs(); });

    const logsLimitSel = $('#logs-limit-select');
    if (logsLimitSel) {
      logsLimitSel.addEventListener('change', () => {
        logsLimit = parseInt(logsLimitSel.value, 10) || 50;
        logsPage = 1;
        loadLogs();
      });
    }
    const logsPrev = $('#logs-prev-btn');
    const logsNext = $('#logs-next-btn');
    if (logsPrev) logsPrev.addEventListener('click', () => { if (logsPage > 1) { logsPage--; loadLogs(); } });
    if (logsNext) logsNext.addEventListener('click', () => { if (logsPage < logsPages) { logsPage++; loadLogs(); } });

    const btnCsv = $('#btn-export-logs-csv');
    const btnJson = $('#btn-export-logs-json');
    if (btnCsv) btnCsv.addEventListener('click', () => exportLogs('csv'));
    if (btnJson) btnJson.addEventListener('click', () => exportLogs('json'));

    // Modal close buttons
    const btnCloseTicket = $('#btn-close-ticket');
    if (btnCloseTicket) btnCloseTicket.addEventListener('click', () => { $('#modal-customer-ticket').hidden = true; });
    const btnCloseUserLogs = $('#btn-close-user-logs');
    if (btnCloseUserLogs) btnCloseUserLogs.addEventListener('click', () => { $('#modal-user-logs').hidden = true; });
    const btnClosePayload = $('#btn-close-log-payload');
    if (btnClosePayload) btnClosePayload.addEventListener('click', () => { $('#modal-log-payload').hidden = true; });
  }

  /* ---------- Executive Stats & Corridors Loader ---------- */
  async function loadStats() {
    try {
      const data = await HM.api('/admin/stats');
      const an = data.analytics || {};

      const totalBags = an.totalBags || 0;
      const totalWeightKg = an.totalWeightKg || 0;
      $('#stat-bags').textContent = `${totalBags} Bags`;
      $('#stat-weight').textContent = `${totalWeightKg} kg payload moved in Coimbatore`;

      $('#stat-turnaround').innerHTML = `${an.avgDeliveryMins || 26.5} <span style="font-size:1.1rem;font-weight:600;">min</span>`;
      $('#stat-accuracy').textContent = `${an.rateAccuracy || 99.4}%`;

      const util = an.lockerUtilization || 0;
      $('#stat-utilization').textContent = `${util}%`;
      const occupiedLockers = (data.lockers && ((data.lockers.occupied || 0) + (data.lockers.reserved || 0) + (data.lockers.holding || 0) + (data.lockers.out_for_delivery || 0))) || 0;
      const totalLockers = (data.lockers && Object.values(data.lockers).reduce((a, b) => a + b, 0)) || 0;
      $('#stat-locker-detail').textContent = `${occupiedLockers} of ${totalLockers} Locker Compartments Occupied`;

      const bookedRevenue = (data.revenue && data.revenue.bookedValue) || 0;
      const totalTrips = (data.bookings && data.bookings.total) || 0;
      $('#stat-revenue').textContent = '₹' + bookedRevenue.toLocaleString('en-IN');
      $('#stat-trips-detail').textContent = `${totalTrips} Total Trips Dispatched`;

      const au = data.audit || {};
      if ($('#stat-audit-total')) {
        $('#stat-audit-total').textContent = (au.totalEvents || 0).toLocaleString('en-IN');
      }
      if ($('#stat-audit-detail')) {
        $('#stat-audit-detail').textContent = `${au.clientEvents || 0} Client · ${au.errors24h || 0} Errors (24h)`;
      }

      const totalKm = an.totalKm || 0;
      $('#stat-total-km').textContent = `${totalKm} km`;

      renderCorridors(an.topCorridors || []);
    } catch (err) {
      console.warn('Failed to load operations stats:', err);
    }
  }

  function renderCorridors(corridors) {
    const container = $('#admin-corridors-list');
    if (!corridors || !corridors.length) {
      container.innerHTML = '<p class="muted small">No corridors recorded yet.</p>';
      return;
    }

    const maxTrips = Math.max(...corridors.map((c) => c.trips || 1), 1);

    container.innerHTML = corridors.map((c) => {
      const pct = Math.round(((c.trips || 1) / maxTrips) * 100);
      return `
        <div class="corridor-item">
          <div class="corridor-title">${esc(c.route)}</div>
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
    const params = new URLSearchParams();
    params.set('page', String(bookingsPage));
    params.set('limit', String(bookingsLimit));
    const status = $('#filter-status')?.value;
    const date = $('#filter-date')?.value;
    const dropDate = $('#filter-drop-date')?.value;
    const sla = $('#filter-sla')?.value;
    const sortBy = $('#filter-sort')?.value;
    const search = ($('#bk-search-input')?.value || '').trim();
    if (status) params.set('status', status);
    if (date) params.set('date', date);
    if (dropDate) params.set('dropDate', dropDate);
    if (sla) params.set('sla', sla);
    if (sortBy && sortBy !== 'createdAt') params.set('sortBy', sortBy);
    if (search) params.set('search', search);

    try {
      const data = await HM.api(`/admin/bookings?${params.toString()}`);
      currentBookings = data.bookings || [];
      bookingsPages = data.pages || Math.max(1, Math.ceil((data.total || 0) / bookingsLimit));
      renderBookings(currentBookings, data.total || currentBookings.length);
    } catch (err) {
      showToast('Error loading bookings: ' + err.message, true);
    }
  }

  function paymentBadgeHtml(p) {
    const st = p && p.status ? p.status : 'pending';
    if (st === 'paid') {
      return `<span class="badge" style="background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);">PAID (${esc((p.method || 'UPI').toUpperCase())})</span>` +
        (p.ref ? `<div class="muted small mono" style="font-size:0.72rem;margin-top:2px;">${esc(p.ref)}</div>` : '');
    }
    if (st === 'pending_verification') {
      return `<span class="badge" style="background:rgba(245,158,11,0.2);color:#f59e0b;border:1px solid rgba(245,158,11,0.45);">VERIFY UTR</span>` +
        (p.ref ? `<div class="muted small mono" style="font-size:0.72rem;margin-top:2px;">${esc(p.ref)}</div>` : '');
    }
    if (st === 'refunded' || st === 'refund_pending') {
      return `<span class="badge" style="background:rgba(56,189,248,0.15);color:#38bdf8;border:1px solid rgba(56,189,248,0.3);">${esc(st.toUpperCase())}</span>`;
    }
    if (st === 'failed') {
      return `<span class="badge sev-error">FAILED</span>`;
    }
    return `<span class="badge" style="background:rgba(245,158,11,0.15);color:#f59e0b;border:1px solid rgba(245,158,11,0.3);">PENDING</span>`;
  }

  function renderBookings(bookings, totalCount) {
    const tbody = $('#admin-bookings-rows');
    const pageInfo = $('#bk-page-info');
    if (pageInfo) {
      pageInfo.textContent = `Page ${bookingsPage} of ${bookingsPages} · Showing ${bookings.length} of ${totalCount} total bookings`;
    }
    if ($('#bk-prev-btn')) $('#bk-prev-btn').disabled = bookingsPage <= 1;
    if ($('#bk-next-btn')) $('#bk-next-btn').disabled = bookingsPage >= bookingsPages;

    if (!bookings.length) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#64748b;">No bookings found for selected filter.</td></tr>';
      return;
    }

    tbody.innerHTML = bookings.map((b) => {
      const photosCount = (b.photos && b.photos.length) || 0;
      const lockedBadge = b.handoverLocked
        ? '<span class="badge sev-error" style="margin-top:3px;">OTP LOCKED</span>'
        : (b.handoverAttempts ? `<div class="muted small">OTP fails: ${b.handoverAttempts}/5</div>` : '');

      const slaPill = (() => {
        if (!b.dropSla || b.status === 'cancelled') return '';
        if (b.dropSla.status === 'overdue') return '<div style="margin-top:3px;"><span class="badge sev-error">DROP OVERDUE</span></div>';
        if (b.dropSla.status === 'due_soon') return `<div style="margin-top:3px;"><span class="badge" style="background:rgba(245,158,11,0.18);color:#f59e0b;border:1px solid rgba(245,158,11,0.35);">DUE IN ${b.dropSla.minutesRemaining || 0}m</span></div>`;
        if (b.dropSla.status === 'completed_on_time') return '<div style="margin-top:3px;"><span class="badge" style="background:rgba(16,185,129,0.14);color:#10b981;border:1px solid rgba(16,185,129,0.3);">ON TIME</span></div>';
        if (b.dropSla.status === 'completed_late') return `<div style="margin-top:3px;"><span class="badge" style="background:rgba(245,158,11,0.14);color:#f59e0b;border:1px solid rgba(245,158,11,0.3);">+${b.dropSla.delayMinutes || 0}m LATE</span></div>`;
        return '';
      })();

      return `
        <tr>
          <td>
            <b class="mono" style="color:var(--heading-color);">${esc(b.bookingId)}</b>
            <div class="muted small">${esc((b.serviceType || 'TRANSIT').toUpperCase())}</div>
            <div class="muted small" style="font-size:0.72rem;">${esc(fmtDateTime(b.createdAt))}</div>
          </td>
          <td>
            <b>${esc(b.customer ? b.customer.name : 'Customer')}</b>
            <div class="muted small mono">+91 ${esc(b.customer ? b.customer.phone : '—')}</div>
            ${b.customer && b.customer.email ? `<div class="muted small" style="font-size:0.72rem;">${esc(b.customer.email)}</div>` : ''}
          </td>
          <td>
            <div style="font-size:0.85rem;"><b>From:</b> ${esc(b.pickup ? b.pickup.name : 'Coimbatore')}</div>
            <div style="font-size:0.85rem;color:var(--text-muted);"><b>To:</b> ${esc(b.drop ? b.drop.name : 'Destination')}</div>
            <div class="muted small" style="font-size:0.72rem;">Pickup: ${esc(fmtDateTime(b.pickupTime))}</div>
            <div class="muted small" style="font-size:0.72rem;">Drop: ${esc(fmtDateTime(b.dropTime || b.holdUntil))} (${esc(b.dropWindow || '30min')})</div>
          </td>
          <td>
            <b>${b.bags || 1} Bag${(b.bags || 1) > 1 ? 's' : ''}</b>
            <div class="muted small">${b.weightKg || 0} kg · ${esc(b.sealNumber || '—')}</div>
            ${photosCount ? `<div class="muted small" style="color:#34d399;">${photosCount} seal photo${photosCount > 1 ? 's' : ''}</div>` : ''}
          </td>
          <td>
            <b>${esc(b.vehicle ? b.vehicle.code : 'Unassigned')}</b>
            <div class="muted small">Locker: <b>${esc(b.locker || '—')}</b></div>
          </td>
          <td><b>₹${b.price ? b.price.total : '—'}</b></td>
          <td>${paymentBadgeHtml(b.payment)}</td>
          <td>
            <span class="badge badge-${esc(b.status)}">${esc(b.status.replace(/_/g, ' '))}</span>
            ${slaPill}
            ${lockedBadge}
          </td>
          <td>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <button type="button" class="btn btn--light btn--sm" data-action="view-ticket" data-id="${esc(b.bookingId)}" style="padding:4px 8px;font-size:0.75rem;" title="Full Ticket & Audit Timeline">Audit</button>
              <button type="button" class="btn btn--light btn--sm" data-action="override" data-id="${esc(b.bookingId)}" data-status="${esc(b.status)}" style="padding:4px 8px;font-size:0.75rem;" title="Override Booking Status">Status</button>
              ${b.status !== 'delivered' && b.status !== 'cancelled' ? `<button type="button" class="btn btn--light btn--sm" data-action="reschedule" data-id="${esc(b.bookingId)}" style="padding:4px 8px;font-size:0.75rem;" title="Reschedule Pickup / Drop-off">Schedule</button>` : ''}
              ${b.payment && b.payment.status === 'pending_verification' ? `<button type="button" class="btn btn--primary btn--sm" data-action="verify-upi" data-id="${esc(b.bookingId)}" style="padding:4px 8px;font-size:0.75rem;" title="Confirm bank UTR receipt">✓ Verify UPI</button>` : ''}
              <button type="button" class="btn btn--light btn--sm" data-action="reassign" data-id="${esc(b.bookingId)}" style="padding:4px 8px;font-size:0.75rem;">Reassign</button>
              <button type="button" class="btn btn--sm" data-action="whatsapp" data-id="${esc(b.bookingId)}" style="background:#22c55e;color:#fff;border-radius:6px;padding:4px 8px;border:none;font-weight:700;font-size:0.75rem;cursor:pointer;" title="Send WhatsApp alert to customer">WA</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-action="reschedule"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = bookings.find((x) => x.bookingId === btn.getAttribute('data-id'));
        if (b) openRescheduleModal(b);
      });
    });

    tbody.querySelectorAll('[data-action="view-ticket"]').forEach((btn) => {
      btn.addEventListener('click', () => openTicketModal(btn.getAttribute('data-id')));
    });

    tbody.querySelectorAll('[data-action="override"]').forEach((btn) => {
      btn.addEventListener('click', () => openOverrideModal(btn.getAttribute('data-id'), btn.getAttribute('data-status')));
    });

    tbody.querySelectorAll('[data-action="reassign"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeReassignBookingId = btn.getAttribute('data-id');
        openReassignModal(activeReassignBookingId);
      });
    });

    tbody.querySelectorAll('[data-action="whatsapp"]').forEach((btn) => {
      btn.addEventListener('click', () => triggerWhatsApp(btn.getAttribute('data-id')));
    });

    tbody.querySelectorAll('[data-action="verify-upi"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        try {
          await HM.api(`/admin/bookings/${encodeURIComponent(id)}/verify-upi`, {
            method: 'POST',
            body: { approve: true, note: 'Verified by Admin' }
          });
          showToast(`UPI UTR approved and marked Paid for ${id}`);
          loadBookings();
          loadStats();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  async function triggerWhatsApp(id) {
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
        : (v.lastSeenAt ? `Last ping: ${fmtDateTime(v.lastSeenAt)}` : 'Stationary / Hub');

      return `
        <tr>
          <td><b class="mono" style="font-size:1.05rem;color:var(--heading-color);">${esc(v.code)}</b></td>
          <td><span class="badge" style="background:rgba(255,255,255,0.06);color:inherit;">${esc(v.type.toUpperCase())}</span></td>
          <td><b>${v.lockerCount || 0}</b> Compartments</td>
          <td>${v.captain ? esc(v.captain.name) : '<span class="muted">Unassigned</span>'}</td>
          <td style="font-size:0.85rem;" class="mono" data-veh-loc="${esc(v.code)}">${esc(loc)}</td>
          <td><span class="badge badge-${esc(v.status)}">${esc(v.status)}</span></td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn--light btn--sm" data-v-toggle="${esc(v.code)}" data-status="${esc(v.status)}" style="padding:4px 8px;font-size:0.75rem;">Toggle Status</button>
              <button type="button" class="btn btn--light btn--sm" data-v-captain="${esc(v.code)}" data-captain-id="${esc(v.captain ? v.captain.id || '' : '')}" style="padding:4px 8px;font-size:0.75rem;">Assign Captain</button>
              <button type="button" class="btn btn--sm" data-v-delete="${esc(v.code)}" style="background:rgba(239,68,68,0.16);color:#f87171;border:1px solid rgba(239,68,68,0.35);border-radius:6px;padding:4px 8px;font-size:0.75rem;cursor:pointer;">Delete</button>
            </div>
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
          await HM.api(`/admin/vehicles/${encodeURIComponent(code)}`, {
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

    $$('[data-v-captain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openAssignCaptainVehicleModal(btn.getAttribute('data-v-captain'), btn.getAttribute('data-captain-id'));
      });
    });

    $$('[data-v-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const code = btn.getAttribute('data-v-delete');
        if (!(await HM.confirm({
          title: 'Remove Vehicle',
          message: `Remove vehicle ${code} from active fleet? Full snapshot will remain preserved in Audit Logs.`,
          confirmText: 'Remove Vehicle',
          danger: true,
        }))) return;
        try {
          await HM.api(`/admin/vehicles/${encodeURIComponent(code)}`, { method: 'DELETE' });
          showToast(`Vehicle ${code} deleted (snapshot preserved in audit log).`);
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
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:24px;">No captains registered.</td></tr>';
      return;
    }

    tbody.innerHTML = captains.map((c) => {
      const vCodes = (c.vehicles || []).map((v) => (typeof v === 'string' ? v : v.code)).join(', ') || 'None';
      return `
        <tr>
          <td><b>${esc(c.name)}</b></td>
          <td class="mono">+91 ${esc(c.phone)}</td>
          <td><span class="badge" style="background:rgba(56,189,248,0.15);color:#38bdf8;border:1px solid rgba(56,189,248,0.3);">${esc(vCodes)}</span></td>
          <td style="font-size:0.85rem;">${c.createdAt ? new Date(c.createdAt).toLocaleDateString() : '—'}</td>
          <td>
            <button type="button" class="btn btn--sm" data-cap-delete="${esc(c.id)}" data-cap-name="${esc(c.name)}" style="background:rgba(239,68,68,0.16);color:#f87171;border:1px solid rgba(239,68,68,0.35);border-radius:6px;padding:4px 8px;font-size:0.75rem;cursor:pointer;">Remove</button>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-cap-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-cap-delete');
        const name = btn.getAttribute('data-cap-name');
        if (!(await HM.confirm({
          title: 'Remove Captain',
          message: `Remove captain ${name}? Assigned vehicles will be unassigned and the snapshot remains in Audit Logs.`,
          confirmText: 'Remove Captain',
          danger: true,
        }))) return;
        try {
          await HM.api(`/admin/captains/${encodeURIComponent(id)}`, { method: 'DELETE' });
          showToast(`Captain ${name} removed.`);
          loadCaptains();
          loadFleet();
        } catch (e) {
          showToast(e.message, true);
        }
      });
    });
  }

  /* ---------- Partner Enquiries Loader ---------- */
  async function loadPartners() {
    const tbody = $('#admin-partners-rows');
    if (!tbody) return;
    try {
      const data = await HM.api('/admin/partners', { silent: true });
      const items = (data && data.enquiries) || [];
      if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px;color:#64748b;">No partner enquiries received yet.</td></tr>';
        return;
      }
      tbody.innerHTML = items.map((p) => `
        <tr>
          <td class="mono small">${esc(fmtDateTime(p.createdAt))}</td>
          <td><b>${esc(p.name)}</b></td>
          <td>${esc(p.organisation)}</td>
          <td class="mono small">${esc(p.email)}</td>
          <td><span class="badge sev-${p.status === 'new' ? 'warn' : p.status === 'contacted' ? 'info' : 'info'}">${esc(p.status.toUpperCase())}</span></td>
          <td>
            <div style="display:flex;gap:6px;align-items:center;">
              <select data-partner-status="${esc(p.id)}" style="padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg-canvas);color:inherit;font-size:0.78rem;">
                <option value="new" ${p.status === 'new' ? 'selected' : ''}>New</option>
                <option value="contacted" ${p.status === 'contacted' ? 'selected' : ''}>Contacted</option>
                <option value="closed" ${p.status === 'closed' ? 'selected' : ''}>Closed</option>
              </select>
            </div>
          </td>
        </tr>
      `).join('');
      tbody.querySelectorAll('[data-partner-status]').forEach((sel) => {
        sel.addEventListener('change', async () => {
          const id = sel.getAttribute('data-partner-status');
          try {
            await HM.api(`/admin/partners/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status: sel.value } });
            showToast('Partner enquiry status updated.');
            loadPartners();
          } catch (e) {
            showToast(e.message, true);
          }
        });
      });
    } catch (e) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px;color:#64748b;">Partner enquiries unavailable while offline.</td></tr>';
    }
  }

  /* ---------- Modals Logic ---------- */
  function setupModalListeners() {
    $('#btn-cancel-reassign').addEventListener('click', () => { $('#modal-reassign').hidden = true; });
    $('#btn-confirm-reassign').addEventListener('click', async () => {
      const vehicleId = $('#reassign-select').value;
      if (!vehicleId || !activeReassignBookingId) return;
      $('#btn-confirm-reassign').disabled = true;
      try {
        await HM.api(`/admin/bookings/${encodeURIComponent(activeReassignBookingId)}/assign`, {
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

    // Superior Admin: Override Status modal
    $('#btn-cancel-override').addEventListener('click', () => { $('#modal-status-override').hidden = true; });
    $('#btn-confirm-override').addEventListener('click', async () => {
      if (!activeOverrideBookingId) return;
      const status = $('#override-status-select').value;
      const note = $('#override-note').value.trim();
      const refund = $('#override-refund').checked;
      $('#btn-confirm-override').disabled = true;
      try {
        await HM.api(`/admin/bookings/${encodeURIComponent(activeOverrideBookingId)}/status`, {
          method: 'PATCH',
          body: { status, ...(note ? { note } : {}), refund }
        });
        $('#modal-status-override').hidden = true;
        showToast(`Status updated to ${status.toUpperCase()} & synced to Customer + Captain!`);
        loadBookings();
        loadStats();
        loadFleet();
        if (activeInspectedBookingId === activeOverrideBookingId && !$('#modal-customer-ticket').hidden) {
          openTicketModal(activeOverrideBookingId);
        }
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-confirm-override').disabled = false;
      }
    });

    // Admin Reschedule Pickup / Drop-Off Modal
    const rPickup = $('#resched-pickup');
    const rDrop = $('#resched-drop-time');
    const rHrs = $('#resched-hours');
    if (rHrs) {
      rHrs.addEventListener('change', () => {
        const p = new Date(rPickup.value);
        if (!Number.isNaN(p.getTime())) rDrop.value = toLocalInput(new Date(p.getTime() + Math.max(1, Math.min(48, Number(rHrs.value) || 4)) * 3600000));
      });
    }
    if (rDrop) {
      rDrop.addEventListener('change', () => {
        const p = new Date(rPickup.value), d = new Date(rDrop.value);
        if (!Number.isNaN(p.getTime()) && !Number.isNaN(d.getTime()) && d > p) rHrs.value = String(Math.max(1, Math.min(48, Math.ceil((d - p) / 3600000))));
      });
    }
    if ($('#btn-cancel-resched')) $('#btn-cancel-resched').addEventListener('click', () => { $('#modal-reschedule').hidden = true; });
    if ($('#btn-confirm-resched')) {
      $('#btn-confirm-resched').addEventListener('click', async () => {
        if (!activeReschedId) return;
        const btn = $('#btn-confirm-resched');
        btn.disabled = true;
        try {
          await HM.api(`/admin/bookings/${encodeURIComponent(activeReschedId)}/schedule`, {
            method: 'PATCH',
            body: {
              pickupTime: new Date(rPickup.value).toISOString(),
              dropTime: new Date(rDrop.value).toISOString(),
              holdHours: Number(rHrs.value) || 4,
              dropWindow: $('#resched-drop-win').value,
              dropInstructions: $('#resched-drop-instr').value.trim()
            }
          });
          $('#modal-reschedule').hidden = true;
          showToast(`Updated pickup/drop-off schedule for ${activeReschedId}.`);
          loadBookings();
          if (activeInspectedBookingId === activeReschedId && !$('#modal-customer-ticket').hidden) {
            openTicketModal(activeReschedId);
          }
        } catch (err) {
          showToast(err.message, true);
        } finally {
          btn.disabled = false;
        }
      });
    }

    // Superior Admin: Broadcast modal
    $('#btn-open-broadcast').addEventListener('click', () => { $('#modal-broadcast').hidden = false; });
    $('#btn-cancel-bc').addEventListener('click', () => { $('#modal-broadcast').hidden = true; });
    $('#bc-target').addEventListener('change', () => {
      $('#bc-booking-wrap').hidden = $('#bc-target').value !== 'booking';
    });
    $('#btn-confirm-bc').addEventListener('click', async () => {
      const target = $('#bc-target').value;
      const bookingId = $('#bc-booking-id').value.trim().toUpperCase();
      const severity = $('#bc-severity').value;
      const title = $('#bc-title').value.trim();
      const message = $('#bc-message').value.trim();
      if (!title || !message) return showToast('Title and message are required.', true);
      $('#btn-confirm-bc').disabled = true;
      try {
        await HM.api('/admin/broadcast', {
          method: 'POST',
          body: {
            target,
            ...(target === 'booking' && bookingId ? { bookingId } : {}),
            severity,
            title,
            message
          }
        });
        $('#modal-broadcast').hidden = true;
        $('#bc-title').value = '';
        $('#bc-message').value = '';
        showToast(`Live alert broadcasted to ${target.toUpperCase()}!`);
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-confirm-bc').disabled = false;
      }
    });

    // Superior Admin: Assign Captain to Vehicle modal
    $('#btn-cancel-vc').addEventListener('click', () => { $('#modal-veh-captain').hidden = true; });
    $('#btn-confirm-vc').addEventListener('click', async () => {
      if (!activeAssignCaptainVehicleCode) return;
      const captainId = $('#vc-captain-select').value || null;
      $('#btn-confirm-vc').disabled = true;
      try {
        await HM.api(`/admin/vehicles/${encodeURIComponent(activeAssignCaptainVehicleCode)}`, {
          method: 'PATCH',
          body: { captainId }
        });
        $('#modal-veh-captain').hidden = true;
        showToast(`Captain assignment saved for ${activeAssignCaptainVehicleCode}`);
        loadFleet();
        loadCaptains();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-confirm-vc').disabled = false;
      }
    });
  }

  let activeReschedId = null;
  function toLocalInput(dt) {
    const d = dt ? new Date(dt) : new Date(Date.now() + 3600000);
    if (Number.isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function openRescheduleModal(booking) {
    if (!booking) return;
    activeReschedId = booking.bookingId;
    $('#resched-booking-id').textContent = booking.bookingId;
    $('#resched-pickup').value = toLocalInput(booking.pickupTime);
    $('#resched-drop-time').value = toLocalInput(booking.dropTime || booking.holdUntil || (booking.pickupTime ? new Date(new Date(booking.pickupTime).getTime() + (booking.holdHours || 4) * 3600000) : Date.now() + 5 * 3600000));
    $('#resched-hours').value = String(booking.holdHours || 4);
    $('#resched-drop-win').value = booking.dropWindow || '30min';
    $('#resched-drop-instr').value = booking.dropInstructions || '';
    $('#modal-reschedule').hidden = false;
  }

  function openOverrideModal(bookingId, currentStatus) {
    activeOverrideBookingId = bookingId;
    $('#override-booking-id').textContent = bookingId;
    if (currentStatus) $('#override-status-select').value = currentStatus;
    $('#override-note').value = '';
    $('#override-refund').checked = false;
    $('#modal-status-override').hidden = false;
  }

  function openAssignCaptainVehicleModal(vehicleCode, currentCaptainId) {
    activeAssignCaptainVehicleCode = vehicleCode;
    $('#vc-vehicle-code').textContent = vehicleCode;
    const sel = $('#vc-captain-select');
    sel.innerHTML = '<option value="">— Unassigned —</option>' +
      currentCaptains.map((c) => `<option value="${esc(c.id)}" ${String(c.id) === String(currentCaptainId) ? 'selected' : ''}>${esc(c.name)} (+91 ${esc(c.phone)})</option>`).join('');
    $('#modal-veh-captain').hidden = false;
  }

  function openReassignModal(bookingId) {
    $('#reassign-booking-id').textContent = bookingId;
    const select = $('#reassign-select');
    select.innerHTML = currentVehicles.map((v) => `<option value="${esc(v.code)}">${esc(v.code)} (${esc(v.type.toUpperCase())}) - ${esc(v.status.toUpperCase())}</option>`).join('');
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
        container.innerHTML = `<p class="muted" style="text-align:center;padding:24px;color:#ef4444;">Failed to load customers: ${esc(err.message)}</p>`;
      }
    }
  }

  function renderCustomers(customers) {
    const container = $('#admin-customers-container');
    if (!container) return;

    if (!customers.length) {
      container.innerHTML = '<p class="muted" style="text-align:center;padding:24px;">No user records found matching your search.</p>';
      return;
    }

    container.innerHTML = customers.map((c) => {
      const bookings = c.bookings || [];
      const bookingsHtml = bookings.length ? bookings.map((b) => {
        return `
          <div class="user-booking-item">
            <div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;flex-wrap:wrap;">
                <b class="mono" style="font-size:1rem;color:var(--heading-color);">${esc(b.bookingId)}</b>
                <span class="badge badge-${esc(b.status)}">${esc(b.status.replace(/_/g, ' '))}</span>
                <span class="muted small">${esc(fmtDateTime(b.createdAt))}</span>
              </div>
              <div style="font-size:0.86rem;">
                <b>Route:</b> ${esc(b.pickup ? b.pickup.name : '—')} ➔ ${esc(b.drop ? b.drop.name : '—')}
              </div>
              <div class="muted small" style="margin-top:2px;">
                ${b.bags || 1} Bag${(b.bags || 1) > 1 ? 's' : ''} (${b.weightKg || 0} kg) · Locker ${esc(b.locker || '—')} (${esc(b.vehicle ? b.vehicle.code : '—')}) · Seal: ${esc(b.sealNumber || '—')}
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:10px;">
              <div style="text-align:right;">
                <b style="font-size:0.95rem;">₹${b.price ? b.price.total : '—'}</b>
                <div class="muted small" style="color:${b.payment && b.payment.status === 'paid' ? '#22c55e' : '#f59e0b'};">${esc((b.payment && b.payment.status ? b.payment.status : 'pending').toUpperCase())}</div>
              </div>
              <button type="button" class="btn btn--light btn--sm" data-action="view-ticket" data-id="${esc(b.bookingId)}" style="padding:6px 12px;font-size:0.8rem;">
                Full Audit
              </button>
              <button type="button" class="btn btn--sm" data-action="whatsapp" data-id="${esc(b.bookingId)}" style="background:#22c55e;color:#fff;border-radius:8px;padding:6px 10px;border:none;font-weight:700;font-size:0.8rem;cursor:pointer;">
                
              </button>
            </div>
          </div>
        `;
      }).join('') : `
        <div style="padding:10px 0;font-size:0.85rem;color:var(--text-muted);">
          No luggage dispatches placed yet by this user.
        </div>
      `;

      return `
        <div class="cust-card">
          <div class="cust-header">
            <div style="display:flex;align-items:center;gap:12px;">
              <div style="width:40px;height:40px;border-radius:50%;background:rgba(36,211,181,0.15);display:flex;align-items:center;justify-content:center;font-size:1.2rem;"></div>
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <b style="font-size:1.05rem;">${esc(c.name)}</b>
                  <span class="badge sev-info">${esc((c.role || 'customer').toUpperCase())}</span>
                </div>
                <div class="muted small mono">+91 ${esc(c.phone || '—')} ${c.email && c.email !== '—' ? '· ' + esc(c.email) : ''} ${c.gender ? '· ' + esc(c.gender) : ''}</div>
                <div class="muted small" style="font-size:0.74rem;">Joined: ${esc(fmtDateTime(c.createdAt))} · Last Login: ${esc(fmtDateTime(c.lastLoginAt))} (${c.loginCount || 0} logins)</div>
              </div>
            </div>

            <div class="cust-meta">
              <span class="cust-badge">${c.totalBags || 0} Bags</span>
              <span class="cust-badge">${c.totalBookings || 0} Bookings</span>
              <span class="cust-badge" style="background:rgba(16,185,129,0.15);color:#22c55e;">₹${(c.totalSpent || 0).toLocaleString('en-IN')}</span>
              <span class="cust-badge" style="background:rgba(139,92,246,0.15);color:#a78bfa;border-color:rgba(139,92,246,0.35);">${c.logCount || 0} Events</span>
              <button type="button" class="btn btn--light btn--sm" data-action="user-logs" data-user-id="${esc(c.id)}" style="padding:6px 12px;font-size:0.8rem;">
                Full Activity Log
              </button>
            </div>
          </div>

          <div>
            <div style="font-size:0.82rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted);margin-bottom:6px;">
              Bookings (${bookings.length})
            </div>
            ${bookingsHtml}
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-action="view-ticket"]').forEach((btn) => {
      btn.addEventListener('click', () => openTicketModal(btn.getAttribute('data-id')));
    });

    container.querySelectorAll('[data-action="whatsapp"]').forEach((btn) => {
      btn.addEventListener('click', () => triggerWhatsApp(btn.getAttribute('data-id')));
    });

    container.querySelectorAll('[data-action="user-logs"]').forEach((btn) => {
      btn.addEventListener('click', () => openUserLogsModal(btn.getAttribute('data-user-id')));
    });
  }

  /* ---------- Full User Activity & Bookings Modal ---------- */
  async function openUserLogsModal(userId) {
    const modal = $('#modal-user-logs');
    const content = $('#user-logs-content');
    $('#user-logs-title').textContent = 'User Full Activity & Bookings';
    $('#user-logs-sub').textContent = `Loading permanent audit records for user ${userId}...`;
    content.innerHTML = '<p class="muted" style="padding:20px;text-align:center;">Fetching complete activity timeline...</p>';
    modal.hidden = false;

    try {
      const data = await HM.api(`/admin/customers/${encodeURIComponent(userId)}/logs?limit=150`);
      const u = data.customer;
      const logs = data.logs || [];
      $('#user-logs-title').textContent = `${u.name} (${u.role.toUpperCase()})`;
      $('#user-logs-sub').textContent = `+91 ${u.phone} · ${u.email} · ${data.bookings.length} Bookings · ${data.totalLogs} Retained Events`;

      content.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:16px;padding:12px;border:1px solid var(--line);border-radius:12px;">
          <div><span class="muted small">User ID</span><div class="mono small"><b>${esc(u.id)}</b></div></div>
          <div><span class="muted small">Joined</span><div class="small"><b>${esc(fmtDateTime(u.createdAt))}</b></div></div>
          <div><span class="muted small">Last Login</span><div class="small"><b>${esc(fmtDateTime(u.lastLoginAt))}</b></div></div>
          <div><span class="muted small">Total Logins</span><div class="small"><b>${u.loginCount || 0}</b></div></div>
        </div>
        <h4 style="margin:0 0 10px;font-size:0.95rem;">Chronological Activity &amp; Webpage Telemetry (${logs.length} of ${data.totalLogs})</h4>
        <div style="max-height:52vh;overflow-y:auto;">
          ${logs.length ? logs.map((l) => `
            <div class="timeline-row">
              <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                <div>
                  <span class="badge src-${esc(l.source)}">${esc(l.source)}</span>
                  <span class="badge sev-${esc(l.severity)}">${esc(l.severity)}</span>
                  <b class="mono" style="margin-left:6px;">${esc(l.action)}</b>
                  ${l.bookingId ? `<span class="cust-badge" style="margin-left:6px;">${esc(l.bookingId)}</span>` : ''}
                </div>
                <span class="muted small mono">${esc(fmtDateTime(l.occurredAt))}</span>
              </div>
              <div>${esc(l.message || '—')}</div>
              ${l.page && l.page.path ? `<div class="muted small mono" style="margin-top:3px;">Page: ${esc(l.page.path)}</div>` : ''}
              ${l.request && l.request.path ? `<div class="muted small mono" style="margin-top:2px;">API: ${esc(l.request.method || '')} ${esc(l.request.path)} (${esc(l.request.statusCode || '')}) · IP: ${esc(l.request.ip || '—')}</div>` : ''}
            </div>
          `).join('') : '<p class="muted small">No events recorded for this user yet.</p>'}
        </div>
      `;
    } catch (err) {
      content.innerHTML = `<p style="color:#ef4444;padding:16px;">Failed to load user logs: ${esc(err.message)}</p>`;
    }
  }

  /* ---------- Full Booking Ticket & Audit Inspector Modal ---------- */
  async function openTicketModal(bookingId) {
    activeInspectedBookingId = bookingId;
    const content = $('#ticket-modal-content');
    content.innerHTML = '<p class="muted" style="text-align:center;padding:24px;">Loading complete booking voucher, status history, and audit trail...</p>';
    $('#modal-customer-ticket').hidden = false;

    try {
      const data = await HM.api(`/admin/bookings/${encodeURIComponent(bookingId)}/full`);
      const booking = data.booking;
      const auditLogs = data.auditLogs || [];
      const pings = data.locationPings || [];

      const p = booking.payment || {};
      const st = p.status || 'pending';
      const paymentLabel = st === 'paid'
        ? `<span style="color:#22c55e;font-weight:700;">✓ PAID (${esc((p.method || 'UPI').toUpperCase())} · ${esc(p.provider || 'razorpay')})</span>`
        : `<span style="color:#f59e0b;font-weight:700;">${esc(st.toUpperCase())}</span>`;

      const photosHtml = (booking.photos && booking.photos.length)
        ? `<div style="margin-bottom:14px;">
            <span class="muted small" style="text-transform:uppercase;font-weight:700;display:block;margin-bottom:6px;">Uploaded Seal &amp; Luggage Photos (${booking.photos.length})</span>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${booking.photos.map((url) => `<a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="Seal photo" style="width:72px;height:72px;object-fit:cover;border-radius:10px;border:1px solid var(--line);" /></a>`).join('')}
            </div>
          </div>`
        : '';

      const historyHtml = (booking.statusHistory || []).map((h) => `
        <div class="timeline-row" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div>
            <span class="badge badge-${esc(h.status)}">${esc(h.status.replace(/_/g, ' '))}</span>
            ${h.actorName ? `<span class="small" style="margin-left:8px;">by <b>${esc(h.actorName)}</b> (${esc(h.actorRole || 'user')})</span>` : ''}
            ${h.note ? `<div class="muted small">${esc(h.note)}</div>` : ''}
          </div>
          <span class="muted small mono">${esc(fmtDateTime(h.at))}</span>
        </div>
      `).join('');

      const auditHtml = auditLogs.length ? auditLogs.map((l) => `
        <div class="timeline-row">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <span class="badge src-${esc(l.source)}">${esc(l.source)}</span>
              <b class="mono" style="margin-left:6px;">${esc(l.action)}</b>
              ${l.actor && l.actor.name ? `<span class="muted small"> · ${esc(l.actor.name)} (${esc(l.actor.role || '')})</span>` : ''}
            </div>
            <span class="muted small mono">${esc(fmtDateTime(l.occurredAt))}</span>
          </div>
          <div style="margin-top:3px;">${esc(l.message || '')}</div>
        </div>
      `).join('') : '<p class="muted small">No audit events recorded for this booking yet.</p>';

      content.innerHTML = `
        <div style="padding:14px 18px;border-radius:14px;background:rgba(36,211,181,0.08);border:1px solid rgba(36,211,181,0.25);margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
          <div>
            <span class="muted small" style="text-transform:uppercase;font-weight:700;display:block;">Booking Reference</span>
            <b class="mono" style="font-size:1.4rem;color:var(--heading-color);">${esc(booking.bookingId)}</b>
            <div class="muted small">Created: ${esc(fmtDateTime(booking.createdAt))}</div>
          </div>
          <div style="text-align:right;">
            <span class="badge badge-${esc(booking.status)}">${esc(booking.status.replace(/_/g, ' '))}</span>
            <div class="muted small mono" style="margin-top:4px;">Seal: ${esc(booking.sealNumber || '—')}</div>
          </div>
        </div>

        <div style="margin-bottom:14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;font-size:0.9rem;">
          <div>
            <span class="muted small" style="display:block;text-transform:uppercase;">Customer</span>
            <b>${esc(booking.customer ? booking.customer.name : 'Registered Member')}</b>
            <div class="mono muted small">+91 ${esc(booking.customer ? booking.customer.phone : '—')}</div>
            ${booking.customer && booking.customer.email ? `<div class="muted small">${esc(booking.customer.email)}</div>` : ''}
          </div>
          <div>
            <span class="muted small" style="display:block;text-transform:uppercase;">Assigned Cloakroom</span>
            <b>Locker ${esc(booking.locker || '—')} · ${esc(booking.vehicle ? booking.vehicle.code : 'Unassigned')}</b>
            <div class="muted small">${booking.bags || 1} Bags · ${booking.weightKg || 0} kg · ${booking.distanceKm || 0} km</div>
          </div>
          <div>
            <span class="muted small" style="display:block;text-transform:uppercase;">Payment Audit</span>
            <div>${paymentLabel}</div>
            <div class="muted small mono">Order: ${esc(p.orderId || '—')}</div>
            <div class="muted small mono">Ref: ${esc(p.ref || '—')}${p.refundId ? ' · Refund: ' + esc(p.refundId) : ''}</div>
          </div>
        </div>

        <div style="padding:12px;border-radius:12px;border:1px solid var(--line);margin-bottom:14px;font-size:0.86rem;">
          <div><span style="color:#22c55e;">●</span> <b>Pickup:</b> ${esc(booking.pickup ? booking.pickup.name : '—')} · Scheduled: ${esc(fmtDateTime(booking.pickupTime))}${booking.actualPickedUpAt ? ` · Actual: ${esc(fmtDateTime(booking.actualPickedUpAt))}` : ''}</div>
          <div style="margin-top:4px;"><span style="color:#ef4444;">●</span> <b>Drop-off:</b> ${esc(booking.drop ? booking.drop.name : '—')} · Target: ${esc(fmtDateTime(booking.dropTime || booking.holdUntil))} (${booking.holdHours || 4}h · Window: ${esc(booking.dropWindow || '30min')})${booking.actualDeliveredAt ? ` · Delivered: ${esc(fmtDateTime(booking.actualDeliveredAt))}` : ''}</div>
          ${booking.dropInstructions ? `<div class="muted small" style="margin-top:4px;">Drop Note: <b>${esc(booking.dropInstructions)}</b></div>` : ''}
          ${booking.dropContact && booking.dropContact.name ? `<div class="muted small" style="margin-top:4px;">Authorized Drop Receiver: <b>${esc(booking.dropContact.name)}</b> (+91 ${esc(booking.dropContact.phone || '—')})</div>` : ''}
          <div class="muted small" style="margin-top:6px;">Drop SLA: <b>${esc(booking.dropSla ? booking.dropSla.status.replace(/_/g, ' ').toUpperCase() : 'SCHEDULED')}</b> · Handover OTP Failures: <b>${booking.handoverAttempts || 0}/5</b> ${booking.handoverLocked ? '· LOCKED' : ''} · GPS Pings Retained: <b>${pings.length}</b></div>
        </div>

        ${photosHtml}

        <div style="margin-bottom:14px;">
          <span class="muted small" style="text-transform:uppercase;font-weight:700;display:block;margin-bottom:6px;">Status Lifecycle (${(booking.statusHistory || []).length})</span>
          ${historyHtml}
        </div>

        <div style="margin-bottom:14px;">
          <span class="muted small" style="text-transform:uppercase;font-weight:700;display:block;margin-bottom:6px;">Full Audit &amp; Client Telemetry Events (${auditLogs.length})</span>
          <div style="max-height:240px;overflow-y:auto;">${auditHtml}</div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--line);padding-top:12px;flex-wrap:wrap;gap:10px;">
          <div>
            <span class="muted small">Total Fare:</span>
            <b style="font-size:1.1rem;margin-left:4px;">₹${booking.price ? booking.price.total : '—'}</b>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn--light btn--sm" id="btn-ticket-override" data-id="${esc(booking.bookingId)}" data-status="${esc(booking.status)}">Override Status</button>
            ${(booking.status !== 'delivered' && booking.status !== 'cancelled') ? `
              <button type="button" class="btn btn--light btn--sm" id="btn-ticket-resched" data-id="${esc(booking.bookingId)}">Reschedule</button>
              <button type="button" class="btn btn--light btn--sm" id="btn-ticket-unlock" data-id="${esc(booking.bookingId)}">Reset OTP Lock &amp; New OTP</button>
            ` : ''}
            <button type="button" class="btn btn--sm" data-action="whatsapp" data-id="${esc(booking.bookingId)}" style="background:#22c55e;color:#fff;border-radius:8px;padding:8px 14px;border:none;font-weight:700;font-size:0.82rem;cursor:pointer;">
              WhatsApp Voucher
            </button>
          </div>
        </div>
      `;

      content.querySelectorAll('[data-action="whatsapp"]').forEach((btn) => {
        btn.addEventListener('click', () => triggerWhatsApp(btn.getAttribute('data-id')));
      });
      const overrideBtn = content.querySelector('#btn-ticket-override');
      if (overrideBtn) {
        overrideBtn.addEventListener('click', () => openOverrideModal(booking.bookingId, booking.status));
      }
      const reschedBtn = content.querySelector('#btn-ticket-resched');
      if (reschedBtn) {
        reschedBtn.addEventListener('click', () => openRescheduleModal(booking));
      }
      const unlockBtn = content.querySelector('#btn-ticket-unlock');
      if (unlockBtn) {
        unlockBtn.addEventListener('click', async () => {
          unlockBtn.disabled = true;
          try {
            const res = await HM.api(`/admin/bookings/${encodeURIComponent(booking.bookingId)}/unlock-handover`, {
              method: 'POST',
              body: { regenerateOtp: true }
            });
            showToast(res.message || 'Handover unlocked.');
            openTicketModal(booking.bookingId);
            loadBookings();
          } catch (e) {
            showToast(e.message, true);
            unlockBtn.disabled = false;
          }
        });
      }
    } catch (err) {
      content.innerHTML = `<p style="color:#ef4444;padding:16px;">Could not load booking audit trail: ${esc(err.message)}</p>`;
    }
  }

  /* ---------- Full Immutable Audit Logs Explorer ---------- */
  function buildLogQueryParams(forExport = false) {
    const p = new URLSearchParams();
    const search = ($('#log-search-input')?.value || '').trim();
    const source = $('#log-source-filter')?.value || '';
    const category = $('#log-category-filter')?.value || '';
    const severity = $('#log-severity-filter')?.value || '';
    const from = $('#log-from-date')?.value || '';
    const to = $('#log-to-date')?.value || '';
    if (search) p.set('search', search);
    if (source) p.set('source', source);
    if (category) p.set('category', category);
    if (severity) p.set('severity', severity);
    if (from) p.set('from', new Date(from).toISOString());
    if (to) p.set('to', new Date(to).toISOString());
    if (!forExport) {
      p.set('page', String(logsPage));
      p.set('limit', String(logsLimit));
    }
    return p;
  }

  function hasActiveLogFilters() {
    return Boolean(
      ($('#log-search-input')?.value || '').trim() ||
      $('#log-source-filter')?.value ||
      $('#log-category-filter')?.value ||
      $('#log-severity-filter')?.value ||
      $('#log-from-date')?.value ||
      $('#log-to-date')?.value
    );
  }

  async function loadLogs() {
    try {
      const p = buildLogQueryParams(false);
      const data = await HM.api(`/admin/logs?${p.toString()}`);
      currentLogs = data.logs || [];
      logsTotal = data.total || 0;
      logsPages = data.pages || 1;
      renderLogSummary(data.facets || {}, logsTotal);
      renderLogs(currentLogs);
    } catch (err) {
      const tbody = $('#admin-logs-rows');
      if (tbody) tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:#ef4444;">Failed to load logs: ${esc(err.message)}</td></tr>`;
    }
  }

  function renderLogSummary(facets, total) {
    const el = $('#logs-summary-strip');
    if (!el) return;
    const bySrc = facets.bySource || {};
    const bySev = facets.bySeverity || {};
    const errCount = (bySev.error || 0) + (bySev.critical || 0);
    el.innerHTML = `
      <span>Total Matched: <b>${total.toLocaleString('en-IN')}</b></span>
      <span>· Server: <b>${bySrc.server || 0}</b></span>
      <span>· Client Webpage: <b>${bySrc.client || 0}</b></span>
      <span>· Webhook/Socket: <b>${(bySrc.webhook || 0) + (bySrc.socket || 0)}</b></span>
      <span>· Warnings: <b style="color:#f59e0b;">${bySev.warn || 0}</b></span>
      <span>· Errors: <b style="color:#f87171;">${errCount}</b></span>
    `;
  }

  function renderLogs(logs) {
    const tbody = $('#admin-logs-rows');
    const pageInfo = $('#logs-page-info');
    if (pageInfo) {
      pageInfo.textContent = `Page ${logsPage} of ${logsPages} · Showing ${logs.length} of ${logsTotal.toLocaleString('en-IN')} immutable events`;
    }
    if ($('#logs-prev-btn')) $('#logs-prev-btn').disabled = logsPage <= 1;
    if ($('#logs-next-btn')) $('#logs-next-btn').disabled = logsPage >= logsPages;

    if (!logs.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:24px;color:#64748b;">No audit events match the current filters.</td></tr>';
      return;
    }

    tbody.innerHTML = logs.map((l, idx) => {
      const actor = l.actor || {};
      const actorLabel = actor.name || actor.email || actor.phone || (actor.role === 'anonymous' ? 'Anonymous Visitor' : 'System');
      const actorSub = [actor.role, actor.phone, actor.email].filter(Boolean).join(' · ');
      const targetBtn = l.bookingId
        ? `<button type="button" class="btn btn--light btn--sm" data-log-booking="${esc(l.bookingId)}" style="padding:3px 8px;font-size:0.74rem;">${esc(l.bookingId)}</button>`
        : (l.target && l.target.id ? `<span class="mono small">${esc(l.target.type || '')}: ${esc(l.target.id)}</span>` : '<span class="muted">—</span>');

      const routeInfo = l.page && l.page.path
        ? `Page: ${l.page.path}`
        : (l.request && l.request.path ? `${l.request.method || ''} ${l.request.path} (${l.request.statusCode || '—'}${l.request.durationMs != null ? ', ' + l.request.durationMs + 'ms' : ''})` : '');

      return `
        <tr>
          <td class="mono small" style="white-space:nowrap;">${esc(fmtDateTime(l.occurredAt))}</td>
          <td>
            <span class="badge src-${esc(l.source)}">${esc(l.source)}</span>
            <span class="badge sev-${esc(l.severity)}" style="margin-left:4px;">${esc(l.severity)}</span>
          </td>
          <td>
            <div class="small" style="font-weight:700;text-transform:uppercase;">${esc(l.category)}</div>
            <div class="mono small" style="color:var(--heading-color);">${esc(l.action)}</div>
          </td>
          <td>
            <b style="font-size:0.85rem;">${esc(actorLabel)}</b>
            ${actorSub ? `<div class="muted small" style="font-size:0.74rem;">${esc(actorSub)}</div>` : ''}
            ${l.sessionId ? `<div class="muted small mono" style="font-size:0.7rem;">${esc(l.sessionId.slice(0, 22))}</div>` : ''}
          </td>
          <td>${targetBtn}</td>
          <td style="max-width:340px;">
            <div style="font-size:0.84rem;">${esc(l.message || '—')}</div>
            ${routeInfo ? `<div class="muted small mono" style="font-size:0.72rem;margin-top:2px;">${esc(routeInfo)}</div>` : ''}
          </td>
          <td>
            <button type="button" class="btn btn--light btn--sm" data-log-idx="${idx}" style="padding:4px 8px;font-size:0.74rem;">JSON</button>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-log-booking]').forEach((btn) => {
      btn.addEventListener('click', () => openTicketModal(btn.getAttribute('data-log-booking')));
    });

    tbody.querySelectorAll('[data-log-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ev = currentLogs[parseInt(btn.getAttribute('data-log-idx'), 10)];
        if (!ev) return;
        $('#log-payload-title').textContent = `${ev.action} (${ev.source})`;
        $('#log-payload-sub').textContent = `${ev.eventId || ''} · ${fmtDateTime(ev.occurredAt)}`;
        $('#log-payload-json').textContent = JSON.stringify(ev, null, 2);
        $('#modal-log-payload').hidden = false;
      });
    });
  }

  async function exportLogs(format) {
    try {
      const p = buildLogQueryParams(true);
      p.set('format', format);
      const headers = {};
      const bearer = sessionStorage.getItem('hm_bearer') || '';
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      const base = typeof HM.API_BASE === 'string' ? HM.API_BASE : '';
      const res = await fetch(`${base}/api/admin/logs/export?${p.toString()}`, {
        credentials: 'include',
        headers
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `holdmate-audit-logs.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`Exported audit logs as ${format.toUpperCase()}`);
    } catch (e) {
      showToast('Failed to export logs: ' + e.message, true);
    }
  }

  /* ==================== BI ANALYTICS & GROWTH MANAGEMENT ==================== */
  async function loadBIAnalytics() {
    const kpiEl = $('#bi-kpi-grid');
    if (!kpiEl) return;
    try {
      const res = await HM.api('/admin/analytics');
      const bi = (res && res.analytics) || {};
      const w = bi.windows || {};
      const cust = bi.customers || {};
      const fin = bi.financials || {};
      const rat = bi.ratings || {};
      const sla = bi.sla || {};

      const cards = [
        { k: 'Daily / Weekly / 30d', v: `${w.daily || 0} / ${w.weekly || 0} / ${w.monthly || 0}`, sub: `Total all-time: ${w.total || 0}` },
        { k: 'Repeat Customer Rate', v: `${cust.repeatBookingPct || 0}%`, sub: `${cust.returningCustomers || 0} returning · ${cust.newCustomers || 0} new` },
        { k: 'Avg Order Value', v: `₹${fin.avgOrderValue || 0}`, sub: `Gross: ₹${Number(fin.grossRevenue || 0).toLocaleString('en-IN')}` },
        { k: 'Paid Settlement (Net)', v: `₹${Number(fin.netSettlementInr || 0).toLocaleString('en-IN')}`, sub: `Paid ₹${Number(fin.paidRevenue || 0).toLocaleString('en-IN')} − ₹${fin.gatewayFeesInr || 0} fees` },
        { k: 'Cancellation Rate', v: `${fin.cancellationPct || 0}%`, sub: `${fin.cancelledCount || 0} cancelled bookings` },
        { k: 'On-Time Drop SLA', v: `${sla.onTimePct ?? 100}%`, sub: `${sla.onTimeDelivered || 0} on-time · ${sla.delayedDelivered || 0} delayed · ${sla.activeOverdue || 0} overdue` },
        { k: 'Customer Rating', v: rat.average ? `${rat.average} ★` : 'No reviews', sub: `${rat.approvedCount || 0} approved · ${rat.pendingModerationCount || 0} pending` }
      ];
      kpiEl.innerHTML = cards.map((c) => `
        <div style="background:var(--bg-surface-elevated);border:1px solid var(--line);border-radius:12px;padding:14px;">
          <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.06em;color:var(--text-muted);font-weight:700;">${esc(c.k)}</div>
          <div style="font-size:1.3rem;font-weight:800;color:var(--sky);margin:4px 0;">${esc(c.v)}</div>
          <div class="muted small" style="font-size:0.76rem;">${esc(c.sub)}</div>
        </div>
      `).join('');

      const hrEl = $('#bi-hour-chart');
      const hours = bi.demandByHour || [];
      const maxH = Math.max(1, ...hours.map((h) => h.count || 0));
      if (hrEl) {
        hrEl.innerHTML = hours.map((h) => {
          const pct = Math.max(6, Math.round(((h.count || 0) / maxH) * 100));
          return `<div title="${String(h.hour).padStart(2, '0')}:00 — ${h.count} bookings" style="flex:1;display:flex;flex-direction:column;align-items:center;height:100%;justify-content:flex-end;">
            <div style="width:100%;min-width:5px;height:${h.count ? pct : 4}%;background:${h.count ? 'var(--sky)' : 'var(--line)'};border-radius:4px 4px 0 0;"></div>
            ${h.hour % 4 === 0 ? `<span class="muted" style="font-size:0.62rem;margin-top:4px;">${h.hour}h</span>` : '<span style="font-size:0.62rem;margin-top:4px;">&nbsp;</span>'}
          </div>`;
        }).join('');
      }

      const dayEl = $('#bi-day-chart');
      const days = bi.demandByDay || [];
      const maxD = Math.max(1, ...days.map((d) => d.count || 0));
      if (dayEl) {
        dayEl.innerHTML = days.map((d) => {
          const pct = Math.max(6, Math.round(((d.count || 0) / maxD) * 100));
          return `<div style="flex:1;display:flex;flex-direction:column;align-items:center;height:100%;justify-content:flex-end;">
            <span class="small mono" style="font-size:0.7rem;margin-bottom:3px;">${d.count || 0}</span>
            <div style="width:100%;max-width:34px;height:${d.count ? pct : 6}%;background:${d.count ? '#10B981' : 'var(--line)'};border-radius:6px 6px 0 0;"></div>
            <span class="muted" style="font-size:0.72rem;margin-top:4px;">${esc(d.day)}</span>
          </div>`;
        }).join('');
      }

      const pkEl = $('#bi-pickup-list');
      const picks = bi.topPickups || [];
      if (pkEl) {
        pkEl.innerHTML = picks.length
          ? picks.map((p) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line);"><span>${esc(p.name)}</span><b class="mono">${p.count}</b></div>`).join('')
          : '<p class="muted">No booking locations recorded yet.</p>';
      }

      const colEl = $('#bi-college-chart');
      const cols = bi.colleges || [];
      if (colEl) {
        colEl.innerHTML = cols.length
          ? cols.map((c) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line);"><span>${esc(c.name)} <small class="muted">(${esc(c.code)})</small></span><span class="mono"><b>${c.bookings}</b> · ₹${Number(c.revenue || 0).toLocaleString('en-IN')}</span></div>`).join('')
          : '<p class="muted">No partner college traffic yet.</p>';
      }
    } catch (e) {
      showToast('Failed to load BI analytics: ' + e.message, true);
    }
  }

  async function exportBIReport() {
    try {
      const headers = {};
      const bearer = sessionStorage.getItem('hm_bearer') || '';
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      const base = typeof HM.API_BASE === 'string' ? HM.API_BASE : '';
      const res = await fetch(`${base}/api/admin/analytics/export?format=csv`, { credentials: 'include', headers });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `holdmate-bi-report-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('BI Report exported as CSV!');
    } catch (e) {
      showToast('Export failed: ' + e.message, true);
    }
  }

  async function loadGrowthManagement() {
    await Promise.all([loadAdminReviews(), loadAdminColleges(), loadAdminCoupons()]);
  }

  async function loadAdminReviews() {
    const tbody = $('#admin-reviews-tbody');
    if (!tbody) return;
    try {
      const status = $('#admin-reviews-filter')?.value || '';
      const qs = status ? `?status=${encodeURIComponent(status)}` : '';
      const res = await HM.api('/admin/reviews' + qs);
      const rows = (res && res.reviews) || [];
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="muted">No customer reviews match this filter.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map((r) => {
        const isAnon = Boolean(r.isAnonymous) || r.consentToPublish === false;
        return `
        <tr>
          <td class="mono">${esc(r.bookingId)}<div class="muted small" style="font-size:0.7rem;">${esc(fmtDateTime(r.createdAt))}</div></td>
          <td><b>${esc(r.reviewerName || 'Verified Traveller')}</b><div class="small muted">${isAnon ? 'Anonymous Requested' : 'Show Profile Name'}</div></td>
          <td style="max-width:280px;"><b>${'★'.repeat(r.rating || 5)}</b><div class="small muted">${esc(r.comment || 'No written comment')}</div></td>
          <td>${r.photoUrl ? `<a href="${esc(r.photoUrl)}" target="_blank" rel="noopener">View Photo</a>` : '<span class="muted">None</span>'}</td>
          <td><span class="badge">${esc(r.status)}</span></td>
          <td style="white-space:nowrap;">
            ${r.status !== 'approved' ? `<button type="button" class="btn btn--primary btn--sm" data-rev-id="${esc(r._id || r.bookingId)}" data-rev-status="approved" style="padding:4px 8px;font-size:0.74rem;">✓ Post to Homepage</button>` : ''}
            ${r.status !== 'rejected' ? `<button type="button" class="btn btn--ghost btn--sm" data-rev-id="${esc(r._id || r.bookingId)}" data-rev-status="rejected" style="padding:4px 8px;font-size:0.74rem;margin-left:4px;">✕ Hide / Reject</button>` : ''}
          </td>
        </tr>
      `;
      }).join('');
      tbody.querySelectorAll('[data-rev-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-rev-id');
          const st = btn.getAttribute('data-rev-status');
          try {
            await HM.api(`/admin/reviews/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status: st } });
            showToast(`Review ${id} marked ${st}.`);
            loadAdminReviews();
          } catch (e) {
            showToast(e.message, true);
          }
        });
      });
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="6" style="color:#ef4444;">${esc(e.message)}</td></tr>`;
    }
  }

  async function loadAdminColleges() {
    const tbody = $('#admin-colleges-tbody');
    if (!tbody) return;
    try {
      const res = await HM.api('/colleges');
      const cols = (res && res.colleges) || [];
      tbody.innerHTML = cols.length ? cols.map((c) => `
        <tr>
          <td class="mono"><b>${esc(c.code)}</b></td>
          <td>${esc(c.shortName || c.name)}<div class="muted small">Coupon: ${esc(c.defaultCouponCode || '—')}</div></td>
          <td>${c.bookingCount || 0}</td>
          <td>
            <a href="/college.html?college=${encodeURIComponent(c.code)}" target="_blank" rel="noopener" class="btn btn--light btn--sm" style="padding:3px 7px;font-size:0.72rem;">QR Hub</a>
            <button type="button" class="btn btn--ghost btn--sm" data-del-college="${esc(c.code)}" style="padding:3px 7px;font-size:0.72rem;margin-left:4px;">Remove</button>
          </td>
        </tr>
      `).join('') : '<tr><td colspan="4" class="muted">No partner colleges configured.</td></tr>';
      tbody.querySelectorAll('[data-del-college]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const code = btn.getAttribute('data-del-college');
          try {
            await HM.api(`/admin/colleges/${encodeURIComponent(code)}`, { method: 'DELETE' });
            showToast(`Removed college ${code}`);
            loadAdminColleges();
          } catch (e) {
            showToast(e.message, true);
          }
        });
      });
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="4" style="color:#ef4444;">${esc(e.message)}</td></tr>`;
    }
  }

  async function submitAdminCollege(e) {
    e.preventDefault();
    const code = ($('#adm-col-code').value || '').trim().toUpperCase();
    const name = ($('#adm-col-name').value || '').trim();
    const shortName = ($('#adm-col-short').value || '').trim() || name.slice(0, 24);
    const lat = parseFloat($('#adm-col-lat').value);
    const lng = parseFloat($('#adm-col-lng').value);
    const defaultCouponCode = ($('#adm-col-coupon').value || '').trim().toUpperCase() || null;
    const eventPricingNote = ($('#adm-col-note').value || '').trim() || undefined;
    try {
      await HM.api('/admin/colleges', {
        method: 'POST',
        body: { code, name, shortName, lat, lng, defaultCouponCode, eventPricingNote }
      });
      showToast(`Partner college ${code} added!`);
      e.target.reset();
      loadAdminColleges();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function loadAdminCoupons() {
    const tbody = $('#admin-coupons-tbody');
    if (!tbody) return;
    try {
      const res = await HM.api('/admin/coupons');
      const cps = (res && res.coupons) || [];
      tbody.innerHTML = cps.length ? cps.map((c) => {
        const offer = c.discountType === 'percent' ? `${c.discountValue}%` : `₹${c.discountValue}`;
        return `
          <tr>
            <td class="mono"><b>${esc(c.code)}</b>${c.collegeCode ? `<div class="muted small">${esc(c.collegeCode)}</div>` : ''}</td>
            <td>${esc(offer)}</td>
            <td>${c.usedCount || 0}${c.maxUses ? '/' + c.maxUses : ''}</td>
            <td>${c.active ? '<span class="badge" style="color:#10b981;">Active</span>' : '<span class="badge">Paused</span>'}</td>
            <td>
              <button type="button" class="btn btn--light btn--sm" data-toggle-coupon="${esc(c.code)}" data-next-active="${!c.active}" style="padding:3px 8px;font-size:0.72rem;">${c.active ? 'Pause' : 'Activate'}</button>
            </td>
          </tr>
        `;
      }).join('') : '<tr><td colspan="5" class="muted">No coupons created yet.</td></tr>';
      tbody.querySelectorAll('[data-toggle-coupon]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const code = btn.getAttribute('data-toggle-coupon');
          const active = btn.getAttribute('data-next-active') === 'true';
          try {
            await HM.api(`/admin/coupons/${encodeURIComponent(code)}`, { method: 'PATCH', body: { active } });
            showToast(`Coupon ${code} ${active ? 'activated' : 'paused'}.`);
            loadAdminCoupons();
          } catch (err) {
            showToast(err.message, true);
          }
        });
      });
    } catch (e) {
      tbody.innerHTML = `<tr><td colspan="5" style="color:#ef4444;">${esc(e.message)}</td></tr>`;
    }
  }

  async function submitAdminCoupon(e) {
    e.preventDefault();
    const code = ($('#adm-cp-code').value || '').trim().toUpperCase();
    const collegeCode = ($('#adm-cp-college').value || '').trim().toUpperCase() || null;
    const discountType = $('#adm-cp-type').value;
    const discountValue = parseFloat($('#adm-cp-val').value);
    const maxUsesRaw = parseInt($('#adm-cp-max').value, 10);
    const body = { code, collegeCode, discountType, discountValue, active: true };
    if (!Number.isNaN(maxUsesRaw) && maxUsesRaw > 0) body.maxUses = maxUsesRaw;
    try {
      await HM.api('/admin/coupons', { method: 'POST', body });
      showToast(`Coupon ${code} created!`);
      e.target.reset();
      loadAdminCoupons();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function submitBulkCoupons(e) {
    e.preventDefault();
    const prefix = ($('#bulk-prefix').value || '').trim().toUpperCase();
    const count = parseInt($('#bulk-count').value, 10) || 5;
    const discountValue = parseFloat($('#bulk-val').value) || 15;
    const collegeCode = ($('#bulk-college').value || '').trim().toUpperCase() || null;
    const ambassadorCode = ($('#bulk-amb').value || '').trim().toUpperCase() || null;
    try {
      const res = await HM.api('/admin/coupons/bulk', {
        method: 'POST',
        body: { prefix, count, discountType: 'percent', discountValue, collegeCode, ambassadorCode }
      });
      const codes = (res && res.coupons ? res.coupons : []).map((c) => c.code);
      const out = $('#bulk-coupons-out');
      if (out) {
        out.style.display = 'block';
        out.textContent = `Generated (${res.batchTag || ''}): ${codes.join(', ')}`;
      }
      showToast(`Generated ${codes.length} unique student codes!`);
      loadAdminCoupons();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
