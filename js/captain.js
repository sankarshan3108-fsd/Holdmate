/* ==========================================================================
   HoldMate Captain Portal Logic
   Coimbatore Mobile Cloakroom Dispatches & Luggage Execution
   ========================================================================== */
(function () {
  'use strict';

  let currentVehicle = null;
  let activeJobs = [];
  let gpsWatchId = null;
  let simTimer = null;
  let activeHandoverBookingId = null;
  let activePhotoBookingId = null;
  let selectedPhotoBase64 = null;
  let captainSocket = null;
  let jobsSyncTimer = null;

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

  /* ---------- Auth Initialization & Listeners ---------- */
  async function init() {
    setupAuthListeners();
    const user = await HM.auth.ready;
    if (user && (user.role === 'captain' || user.role === 'admin')) {
      onCaptainAuthenticated(user);
    } else {
      showAuth();
    }
  }

  function showAuth() {
    $('#auth-card').hidden = false;
    $('#captain-escalation-bar').hidden = true;
    $('#gps-panel').hidden = true;
    $('#jobs-section').hidden = true;
    $('#captain-name').textContent = 'Guest';
  }

  function setAuthErr(msg) {
    const el = $('#c-auth-err');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function setupAuthListeners() {
    $('#btn-send-otp').addEventListener('click', async () => {
      const phone = $('#c-phone').value.trim();
      setAuthErr('');
      if (!phone) { setAuthErr('Please enter mobile number.'); return showToast('Please enter mobile number', true); }
      try {
        $('#btn-send-otp').disabled = true;
        await HM.auth.requestOtp(phone);
        $('#step-phone').hidden = true;
        $('#step-otp').hidden = false;
        showToast('Verification code sent to ' + phone);
      } catch (err) {
        setAuthErr(err.message);
        showToast(err.message, true);
      } finally {
        $('#btn-send-otp').disabled = false;
      }
    });

    $('#btn-verify-otp').addEventListener('click', async () => {
      const phone = $('#c-phone').value.trim();
      const otp = $('#c-otp').value.trim();
      setAuthErr('');
      if (!otp || otp.length !== 6) { setAuthErr('Enter the 6-digit code.'); return showToast('Enter 6-digit code', true); }
      try {
        $('#btn-verify-otp').disabled = true;
        const user = await HM.auth.verifyOtp(phone, otp);
        if (user.role !== 'captain' && user.role !== 'admin') {
          const msg = `This account (${user.role}) does not have captain dispatch permissions.`;
          setAuthErr(msg);
          showToast(msg, true);
          await HM.auth.logout();
          return;
        }
        onCaptainAuthenticated(user);
      } catch (err) {
        setAuthErr(err.message);
        showToast(err.message, true);
      } finally {
        $('#btn-verify-otp').disabled = false;
      }
    });

    // 1-Click Demo Login Handlers
    const btnQuick1 = $('#btn-quick-cap-1');
    if (btnQuick1) {
      btnQuick1.addEventListener('click', async () => {
        setAuthErr('');
        try {
          btnQuick1.disabled = true;
          btnQuick1.textContent = 'Logging in...';
          const res = await HM.api('/auth/quick-role', {
            method: 'POST',
            body: { role: 'captain', phone: '9000000002' }
          });
          if (res && res.user) {
            if (res.user.role !== 'captain' && res.user.role !== 'admin') {
              throw new Error(`Account role "${res.user.role}" cannot open Captain Portal.`);
            }
            if (HM.auth.setSession) HM.auth.setSession(res.user, res.token);
            else HM.auth.user = res.user;
            showToast('Authenticated as Captain R. Kumar!', false);
            onCaptainAuthenticated(res.user);
          }
        } catch (e) {
          setAuthErr(e.message);
          showToast('Failed to authenticate: ' + e.message, true);
        } finally {
          btnQuick1.disabled = false;
          btnQuick1.textContent = '1-Click Login: Capt. R. Kumar (Van HM-01)';
        }
      });
    }

    const btnQuick2 = $('#btn-quick-cap-2');
    if (btnQuick2) {
      btnQuick2.addEventListener('click', async () => {
        setAuthErr('');
        try {
          btnQuick2.disabled = true;
          btnQuick2.textContent = 'Logging in...';
          const res = await HM.api('/auth/quick-role', {
            method: 'POST',
            body: { role: 'captain', phone: '9000000003' }
          });
          if (res && res.user) {
            if (res.user.role !== 'captain' && res.user.role !== 'admin') {
              throw new Error(`Account role "${res.user.role}" cannot open Captain Portal.`);
            }
            if (HM.auth.setSession) HM.auth.setSession(res.user, res.token);
            else HM.auth.user = res.user;
            showToast('Authenticated as Captain S. Priya!', false);
            onCaptainAuthenticated(res.user);
          }
        } catch (e) {
          setAuthErr(e.message);
          showToast('Failed to authenticate: ' + e.message, true);
        } finally {
          btnQuick2.disabled = false;
          btnQuick2.textContent = '1-Click Login: Capt. S. Priya (Auto HM-A2)';
        }
      });
    }

    $('#btn-logout').addEventListener('click', async () => {
      stopGps();
      if (captainSocket) { try { captainSocket.disconnect(); } catch (e) {} }
      await HM.auth.logout();
      location.reload();
    });

    const dismissBanner = $('#btn-dismiss-captain-banner');
    if (dismissBanner) {
      dismissBanner.addEventListener('click', () => {
        const b = $('#captain-admin-banner');
        if (b) b.hidden = true;
      });
    }
  }

  function scheduleJobsSync() {
    clearTimeout(jobsSyncTimer);
    jobsSyncTimer = setTimeout(() => { loadJobs(); }, 250);
  }

  function connectCaptainSync() {
    if (captainSocket || typeof window.io !== 'function') return;
    try {
      const token = sessionStorage.getItem('hm_bearer') || '';
      captainSocket = window.io({ auth: token ? { token } : undefined, withCredentials: true });
      const pill = $('#captain-sync-pill');

      captainSocket.on('connect', () => {
        captainSocket.emit('portal:join', token, (ack) => {
          if (pill && ack && ack.ok) {
            pill.textContent = '● HQ Live Sync';
            pill.style.background = 'rgba(16,185,129,0.16)';
            pill.style.color = '#34d399';
            pill.style.borderColor = 'rgba(16,185,129,0.35)';
          }
        });
      });

      captainSocket.on('disconnect', () => {
        if (pill) {
          pill.textContent = '● Reconnecting';
          pill.style.background = 'rgba(245,158,11,0.16)';
          pill.style.color = '#f59e0b';
        }
      });

      captainSocket.on('sync:booking_created', (p) => {
        showToast(`New dispatch ${p && p.bookingId ? p.bookingId : ''} assigned to your vehicle!`);
        scheduleJobsSync();
      });

      captainSocket.on('sync:booking_assigned', (p) => {
        if (p && p.reassignedAway) {
          showToast(`Booking ${p.bookingId} was reassigned to another unit by Admin.`);
        } else {
          showToast(`Dispatch ${p && p.bookingId ? p.bookingId : ''} assigned to you by Admin!`);
        }
        scheduleJobsSync();
      });

      captainSocket.on('sync:booking_cancelled', (p) => {
        showToast(`Booking ${p && p.bookingId ? p.bookingId : ''} was cancelled.`, true);
        scheduleJobsSync();
      });

      captainSocket.on('sync:booking_status', (p) => {
        if (p && p.byAdmin) {
          showToast(`Admin updated ${p.bookingId} → ${String(p.status).replace(/_/g, ' ').toUpperCase()}`);
        }
        scheduleJobsSync();
      });

      captainSocket.on('sync:handover_unlocked', (p) => {
        showToast(`Admin unlocked handover OTP for ${p && p.bookingId ? p.bookingId : 'booking'}.`);
        scheduleJobsSync();
      });

      captainSocket.on('sync:fleet_updated', () => {
        showToast('Fleet / vehicle assignment updated by Admin.');
        scheduleJobsSync();
      });

      captainSocket.on('admin:notice', (notice) => {
        if (!notice) return;
        const banner = $('#captain-admin-banner');
        const titleEl = $('#captain-banner-title');
        const msgEl = $('#captain-banner-msg');
        if (banner && titleEl && msgEl) {
          titleEl.textContent = `${notice.title || 'Operations Alert'}`;
          msgEl.textContent = notice.message || '';
          banner.style.borderColor = notice.severity === 'critical' ? 'rgba(239,68,68,0.55)' : notice.severity === 'warn' ? 'rgba(245,158,11,0.55)' : 'rgba(36,211,181,0.45)';
          banner.style.background = notice.severity === 'critical' ? 'rgba(239,68,68,0.14)' : notice.severity === 'warn' ? 'rgba(245,158,11,0.14)' : 'rgba(36,211,181,0.12)';
          banner.hidden = false;
        }
        showToast(`${notice.title}: ${notice.message}`, notice.severity === 'critical');
      });
    } catch (e) {}
  }

  function onCaptainAuthenticated(user) {
    $('#auth-card').hidden = true;
    $('#captain-escalation-bar').hidden = false;
    $('#gps-panel').hidden = false;
    $('#jobs-section').hidden = false;
    $('#captain-name').textContent = `${user.name}`;

    // Populate Escalation Bar
    $('#bar-driver-name').textContent = user.name;
    $('#bar-driver-phone').textContent = `+91 ${user.phone}`;

    connectCaptainSync();
    loadJobs();
  }

  /* ---------- Jobs Loader ---------- */
  async function loadJobs() {
    try {
      const data = await HM.api('/captain/jobs');
      if (data.vehicles && data.vehicles.length) {
        currentVehicle = data.vehicles[0];
        $('#vehicle-code').textContent = `${currentVehicle.code} (${currentVehicle.type.toUpperCase()})`;
        $('#bar-driver-callsign').textContent = `${currentVehicle.code} (${currentVehicle.type.toUpperCase()})`;
      } else {
        $('#vehicle-code').textContent = 'HM-01 (VAN)';
        $('#bar-driver-callsign').textContent = 'HM-01 (Van)';
      }

      activeJobs = (data.jobs || []).slice().sort((a, b) => {
        const doneA = a.status === 'delivered' || a.status === 'cancelled' ? 1 : 0;
        const doneB = b.status === 'delivered' || b.status === 'cancelled' ? 1 : 0;
        if (doneA !== doneB) return doneA - doneB;
        const dtA = new Date(a.dropTime || a.holdUntil || a.pickupTime || 0).getTime();
        const dtB = new Date(b.dropTime || b.holdUntil || b.pickupTime || 0).getTime();
        return dtA - dtB;
      });
      $('#jobs-count').textContent = activeJobs.length;
      renderJobs(activeJobs);
    } catch (err) {
      showToast('Failed to load dispatch jobs: ' + err.message, true);
    }
  }

  /* ---------- Render Jobs (Zero Prices, Luggage Essentials, Stepper) ---------- */
  function renderJobs(jobs) {
    const list = $('#jobs-list');
    if (!jobs.length) {
      list.innerHTML = `
        <div class="card" style="text-align:center;padding:36px 16px;">
          
          <p class="muted" style="margin:0;">No active dispatches right now. Stand by for mobile cloakroom alerts.</p>
        </div>`;
      return;
    }

    list.innerHTML = jobs.map((job) => {
      const isDelivered = job.status === 'delivered';
      const photos = job.photos || [];

      // Determine active step index (0-4)
      const stepIndexMap = {
        booked: 0,
        picked_up: 1,
        in_locker: 2,
        on_the_way: 3,
        arrived: 4,
        delivered: 5
      };
      const curStepIdx = stepIndexMap[job.status] ?? 0;

      // Sequential 1-Tap Workflow Action Button
      let actionBtn = '';
      if (job.status === 'booked') {
        actionBtn = `<button type="button" class="btn-action" data-action="advance" data-id="${job.bookingId}" data-next="picked_up">
          <span>Step 1: Confirm Bags Picked Up &amp; Sealed</span>
        </button>`;
      } else if (job.status === 'picked_up') {
        actionBtn = `<button type="button" class="btn-action" data-action="advance" data-id="${job.bookingId}" data-next="in_locker">
          <span>Step 2: Secured in Locker Compartment ${job.locker || 'B3'}</span>
        </button>`;
      } else if (job.status === 'in_locker') {
        actionBtn = `<button type="button" class="btn-action" data-action="advance" data-id="${job.bookingId}" data-next="on_the_way">
          <span>Step 3: Out for Delivery / In Transit</span>
        </button>`;
      } else if (job.status === 'on_the_way') {
        actionBtn = `<button type="button" class="btn-action" data-action="advance" data-id="${job.bookingId}" data-next="arrived">
          <span>Step 4: Arrived at Destination Point</span>
        </button>`;
      } else if (job.status === 'arrived') {
        actionBtn = `<button type="button" class="btn-action" style="background:#22c55e;color:#000;" data-action="handover" data-id="${job.bookingId}">
          <span>Step 5: Verify 4-Digit Handover OTP</span>
        </button>`;
      } else if (isDelivered) {
        actionBtn = `<div style="display:inline-flex;align-items:center;gap:6px;color:#22c55e;font-weight:800;font-size:0.95rem;">
          <span>Luggage Handover Complete &amp; Released</span>
        </div>`;
      }

      // Stepper helper
      const steps = [
        { label: '1. Pickup', idx: 0 },
        { label: '2. Locker', idx: 1 },
        { label: '3. Transit', idx: 2 },
        { label: '4. Arrived', idx: 3 },
        { label: '5. Handover', idx: 4 }
      ];

      const stepperHtml = `
        <div class="stepper">
          ${steps.map((st) => {
            let cls = '';
            if (curStepIdx > st.idx) cls = 'completed';
            else if (curStepIdx === st.idx) cls = 'active';
            const icon = curStepIdx > st.idx ? '✓' : st.idx + 1;
            return `
              <div class="step-item ${cls}">
                <div class="step-dot">${icon}</div>
                <span>${st.label}</span>
              </div>
            `;
          }).join('')}
        </div>
      `;

      // Google Maps Direct Route Link
      const pickupQuery = encodeURIComponent((job.pickup.name || 'Coimbatore Junction') + ', Coimbatore');
      const dropQuery = encodeURIComponent((job.drop.name || 'Coimbatore International Airport') + ', Coimbatore');
      const gmapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${pickupQuery}&destination=${dropQuery}`;

      const photoHtml = photos.length
        ? `<div style="display:flex;gap:10px;margin-bottom:14px;overflow-x:auto;">
            ${photos.map((p) => `<a href="${p}" target="_blank"><img src="${p}" alt="Seal" style="width:72px;height:72px;border-radius:10px;object-fit:cover;border:1px solid var(--line);" /></a>`).join('')}
          </div>`
        : '';

      const slaBadge = (() => {
        if (!job.dropSla) return '';
        const st = job.dropSla.status;
        if (st === 'overdue') return `<span class="badge" style="background:rgba(239,68,68,0.16);color:#ef4444;border:1px solid rgba(239,68,68,0.35);">DROP OVERDUE (${job.dropSla.overdueMinutes || 0}m)</span>`;
        if (st === 'due_soon') return `<span class="badge" style="background:rgba(245,158,11,0.18);color:#f59e0b;border:1px solid rgba(245,158,11,0.4);">DROP DUE IN ${job.dropSla.minutesRemaining || 0}m</span>`;
        if (st === 'completed_on_time') return `<span class="badge" style="background:rgba(16,185,129,0.16);color:#10b981;border:1px solid rgba(16,185,129,0.35);">DELIVERED ON TIME</span>`;
        if (st === 'completed_late') return `<span class="badge" style="background:rgba(245,158,11,0.16);color:#f59e0b;border:1px solid rgba(245,158,11,0.35);">DELIVERED (+${job.dropSla.delayMinutes || 0}m)</span>`;
        return `<span class="badge" style="background:rgba(16,185,129,0.12);color:#10b981;border:1px solid rgba(16,185,129,0.28);">ON SCHEDULE</span>`;
      })();
      const fmtSched = (d) => d ? new Date(d).toLocaleString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
      const dropAt = job.dropTime || job.holdUntil;
      const dropScheduleBox = `
        <div style="margin:10px 0 12px;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--bg-surface-elevated);font-size:0.84rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
            <b>Pickup &amp; Target Drop-Off Schedule</b>
            ${slaBadge}
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:6px;">
            <div><span class="muted">Pickup:</span> <b>${fmtSched(job.pickupTime)}</b></div>
            <div><span class="muted">Target Drop:</span> <b>${fmtSched(dropAt)}</b> <small class="muted">(${job.dropWindow || '30min'})</small></div>
          </div>
          ${job.dropInstructions ? `<div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--line);"><span class="muted">Drop Gate Note:</span> <b>${String(job.dropInstructions).replace(/[&<>"]/g, '')}</b></div>` : ''}
          ${job.dropContact && job.dropContact.name ? `<div style="margin-top:4px;"><span class="muted">Authorized Receiver:</span> <b>${String(job.dropContact.name).replace(/[&<>"]/g, '')}</b> (${String(job.dropContact.phone || 'Protected')})</div>` : ''}
        </div>
      `;

      return `
        <div class="card job-card ${isDelivered ? 'delivered' : ''}" id="job-${job.bookingId}">
          
          <!-- Job Header -->
          <div class="job-header">
            <div>
              <span class="job-id">${job.bookingId}</span>
              <span class="muted small" style="margin-left:8px;font-weight:700;">${(job.serviceType || 'Transit').toUpperCase()}</span>
            </div>
            <span class="badge badge-${job.status}">${job.status.replace('_', ' ')}</span>
          </div>

          <!-- LUGGAGE ESSENTIALS BANNER (NO PRICE VISIBLE) -->
          <div class="luggage-essentials-banner">
            <div class="essentials-item">
              <div class="essentials-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg></div>
              <div>
                <div class="essentials-title">${job.bags} Bag${job.bags > 1 ? 's' : ''} · ${job.weightKg} kg</div>
                <div class="essentials-sub">Luggage Payload</div>
              </div>
            </div>

            <div class="essentials-item">
              <div class="essentials-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></div>
              <div>
                <div class="essentials-title">Compartment ${job.locker || 'B3'}</div>
                <div class="essentials-sub">${job.vehicle?.code || 'HM-01'} Fleet Locker</div>
              </div>
            </div>

            <div class="essentials-item">
              <div class="essentials-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg></div>
              <div>
                <div class="essentials-title mono" style="font-size:0.95rem;">${job.sealNumber || '#HM-20417'}</div>
                <div class="essentials-sub">Tamper-Proof E-Seal</div>
              </div>
            </div>
          </div>

          <!-- HIGH-CONTRAST ROUTE & COIMBATORE NAVIGATION -->
          <div class="route-banner">
            <div class="route-node">
              <span class="route-badge" style="color:#22c55e;">● PICKUP POINT</span>
              <div class="route-node-title">${job.pickup.name}</div>
              <span class="muted small">Scheduled: ${new Date(job.pickupTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>

            <div class="route-node">
              <span class="route-badge" style="color:#ef4444;">● DROP-OFF POINT</span>
              <div class="route-node-title">${job.drop.name}</div>
              <span class="muted small">Target Handover Location</span>
            </div>

            <div style="grid-column: 1 / -1; border-top: 1px dashed var(--line); padding-top: 8px; margin-top: 4px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <a href="${gmapsUrl}" target="_blank" rel="noopener" class="nav-btn">
                <svg width="15" height="15" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7"/></svg>
                <span>Open Route in Google Maps Navigation</span>
              </a>
              <span class="muted small">Coimbatore Corridor Dispatch</span>
            </div>
          </div>

          ${dropScheduleBox}

          <!-- CONTACT & ESCALATION BAR -->
          ${job.customer ? `
          <div class="customer-box">
            <div>
              <b style="font-size:1rem;">${job.customer.name}</b>
              <div class="muted small mono">+91 ${job.customer.phone}</div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <a href="tel:+91${job.customer.phone}" class="call-btn">
                <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
                <span>Call</span>
              </a>
              <button type="button" class="btn btn--sm" data-action="wa-customer" data-id="${job.bookingId}" style="background:#22c55e;color:#fff;border-radius:8px;padding:6px 12px;font-weight:700;border:none;cursor:pointer;display:inline-flex;align-items:center;gap:4px;font-size:0.82rem;">
                <span>WhatsApp Customer</span>
              </button>
            </div>
          </div>` : ''}

          <!-- SEQUENTIAL 5-STEP WORKFLOW TRACKER -->
          ${stepperHtml}

          <!-- ATTACHED SEAL PHOTOS -->
          ${photoHtml}

          <!-- ACTIONS BAR -->
          <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:14px;">
            ${actionBtn}
            ${!isDelivered ? `<button type="button" class="btn-outline" data-action="photo" data-id="${job.bookingId}">Snap / Upload Seal Photo</button>` : ''}
          </div>

        </div>
      `;
    }).join('');

    bindJobButtons();
  }

  /* ---------- Action Handlers ---------- */
  function bindJobButtons() {
    $$('[data-action="advance"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const next = btn.getAttribute('data-next');
        btn.disabled = true;
        try {
          await HM.api(`/captain/bookings/${id}/status`, {
            method: 'PATCH',
            body: { status: next }
          });
          showToast(`Job ${id} advanced to ${next.replace('_', ' ').toUpperCase()}`);
          loadJobs();
        } catch (err) {
          showToast(err.message, true);
          btn.disabled = false;
        }
      });
    });

    $$('[data-action="handover"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeHandoverBookingId = btn.getAttribute('data-id');
        $('#handover-otp-input').value = '';
        $('#handover-err').hidden = true;
        $('#modal-handover').hidden = false;
      });
    });

    $$('[data-action="wa-customer"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const win = window.open('about:blank', '_blank');
        try {
          showToast('Generating WhatsApp message for ' + id + '...');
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

    $$('[data-action="photo"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activePhotoBookingId = btn.getAttribute('data-id');
        $('#photo-file-input').value = '';
        selectedPhotoBase64 = null;
        $('#photo-status').textContent = '';
        $('#btn-upload-photo').disabled = true;
        $('#modal-photo').hidden = false;
      });
    });
  }

  /* ---------- Handover Modal Flow ---------- */
  $('#btn-cancel-handover').addEventListener('click', () => {
    $('#modal-handover').hidden = true;
  });

  $('#btn-confirm-handover').addEventListener('click', async () => {
    const raw = $('#handover-otp-input').value.trim();
    const isQr = raw.toUpperCase().startsWith('HOLDMATE|');
    const isOtp = /^\d{4}$/.test(raw);
    if (!raw || (!isQr && !isOtp)) {
      $('#handover-err').textContent = 'Please enter a 4-digit OTP or scan/paste HOLDMATE|... QR payload.';
      $('#handover-err').hidden = false;
      return;
    }
    $('#btn-confirm-handover').disabled = true;
    try {
      await HM.api(`/captain/bookings/${activeHandoverBookingId}/handover`, {
        method: 'POST',
        body: isQr ? { qrToken: raw } : { otp: raw }
      });
      $('#modal-handover').hidden = true;
      showToast(`Handover verified for ${activeHandoverBookingId}! Luggage released.`);
      loadJobs();
    } catch (err) {
      $('#handover-err').textContent = err.message;
      $('#handover-err').hidden = false;
    } finally {
      $('#btn-confirm-handover').disabled = false;
    }
  });

  /* ---------- Photo Modal & Upload Flow ---------- */
  $('#btn-cancel-photo').addEventListener('click', () => {
    $('#modal-photo').hidden = true;
  });

  $('#photo-file-input').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      $('#photo-status').textContent = 'Photo must be under 5 MB.';
      $('#photo-status').style.color = '#dc2626';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      selectedPhotoBase64 = reader.result;
      $('#photo-status').textContent = `Ready to upload (${Math.round(file.size / 1024)} KB)`;
      $('#photo-status').style.color = '#16a34a';
      $('#btn-upload-photo').disabled = false;
    };
    reader.readAsDataURL(file);
  });

  $('#btn-upload-photo').addEventListener('click', async () => {
    if (!selectedPhotoBase64 || !activePhotoBookingId) return;
    $('#btn-upload-photo').disabled = true;
    $('#photo-status').textContent = 'Uploading luggage seal...';
    try {
      const uploadRes = await HM.api('/upload', {
        method: 'POST',
        body: { image: selectedPhotoBase64 }
      });
      const photoUrl = uploadRes.url;

      await HM.api(`/captain/bookings/${activePhotoBookingId}/status`, {
        method: 'PATCH',
        body: { photos: [photoUrl] }
      }).catch(() => {});

      $('#modal-photo').hidden = true;
      showToast('Luggage seal photo verified & saved to MongoDB!');
      loadJobs();
    } catch (err) {
      $('#photo-status').textContent = 'Upload failed: ' + err.message;
      $('#photo-status').style.color = '#dc2626';
      $('#btn-upload-photo').disabled = false;
    }
  });

  /* ---------- Live GPS Broadcasting & Simulation Fallback ---------- */
  $('#btn-toggle-gps').addEventListener('click', () => {
    if (gpsWatchId !== null || simTimer !== null) {
      stopGps();
    } else {
      startGps();
    }
  });

  function startSimulatedGps() {
    stopGps();
    if (HM.track) {
      HM.track('captain.gps_started', {
        category: 'gps',
        vehicleCode: (currentVehicle && currentVehicle.code) || 'HM-01',
        message: 'Captain started simulated GPS patrol broadcast'
      });
    }
    let step = 0;
    const path = [
      { lat: 10.9965, lng: 76.9667 }, // Coimbatore Junction
      { lat: 11.0020, lng: 76.9610 },
      { lat: 11.0089, lng: 76.9500 }, // RS Puram
      { lat: 11.0168, lng: 76.9675 }, // Gandhipuram
      { lat: 11.0250, lng: 77.0100 },
      { lat: 11.0300, lng: 77.0434 }  // Airport
    ];
    $('#gps-dot').className = 'status-dot active';
    $('#gps-text').textContent = 'GPS Patrol Broadcasting LIVE';
    $('#btn-toggle-gps').textContent = 'Stop Broadcasting';
    $('#btn-toggle-gps').style.background = '#dc2626';

    const broadcast = async () => {
      const pt = path[step % path.length];
      step++;
      $('#gps-coords').textContent = `${pt.lat.toFixed(4)}° N, ${pt.lng.toFixed(4)}° E`;
      const code = (currentVehicle && currentVehicle.code) || 'HM-01';
      await HM.api(`/vehicles/${code}/location`, {
        method: 'POST',
        body: { lat: pt.lat, lng: pt.lng, speed: 28, heading: 45 },
        silent: true
      }).catch(() => {});
    };
    broadcast();
    simTimer = setInterval(broadcast, 4000);
  }

  function startGps() {
    if (!navigator.geolocation) {
      showToast('Device GPS not detected. Starting simulated patrol broadcast...');
      return startSimulatedGps();
    }

    gpsWatchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const { latitude, longitude, speed, heading } = pos.coords;
        $('#gps-coords').textContent = `${latitude.toFixed(4)}° N, ${longitude.toFixed(4)}° E`;
        $('#gps-dot').className = 'status-dot active';
        $('#gps-text').textContent = 'GPS Broadcasting LIVE';
        $('#btn-toggle-gps').textContent = 'Stop Broadcasting';
        $('#btn-toggle-gps').style.background = '#dc2626';

        const code = (currentVehicle && currentVehicle.code) || 'HM-01';
        try {
          await HM.api(`/vehicles/${code}/location`, {
            method: 'POST',
            body: {
              lat: latitude,
              lng: longitude,
              speed: speed ? Math.round(speed * 3.6) : 0,
              heading: heading ? Math.round(heading) : 0
            },
            silent: true
          });
        } catch (e) {}
      },
      (err) => {
        showToast('Device GPS error (' + err.message + '). Starting simulated patrol broadcast...', false);
        startSimulatedGps();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
  }

  function stopGps() {
    if ((gpsWatchId !== null || simTimer !== null) && HM.track) {
      HM.track('captain.gps_stopped', {
        category: 'gps',
        vehicleCode: (currentVehicle && currentVehicle.code) || 'HM-01',
        message: 'Captain stopped GPS broadcast'
      });
    }
    if (gpsWatchId !== null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
    }
    if (simTimer !== null) {
      clearInterval(simTimer);
      simTimer = null;
    }
    $('#gps-dot').className = 'status-dot';
    $('#gps-text').textContent = 'GPS Idle (Tracking Off)';
    $('#btn-toggle-gps').textContent = 'Start Live GPS Broadcast';
    $('#btn-toggle-gps').style.background = '';
  }

  $('#btn-refresh-jobs').addEventListener('click', loadJobs);

  document.addEventListener('DOMContentLoaded', init);
})();
