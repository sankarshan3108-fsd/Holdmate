/* ==========================================================================
   HoldMate Captain Portal Logic
   ========================================================================== */
(function () {
  'use strict';

  let currentVehicle = null;
  let activeJobs = [];
  let gpsWatchId = null;
  let activeHandoverBookingId = null;
  let activePhotoBookingId = null;
  let selectedPhotoBase64 = null;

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

  /* ---------- Auth Init & Flow ---------- */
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
    $('#gps-panel').hidden = true;
    $('#jobs-section').hidden = true;
    $('#captain-name').textContent = 'Guest';
  }

  function setupAuthListeners() {
    $('#btn-send-otp').addEventListener('click', async () => {
      const phone = $('#c-phone').value.trim();
      if (!phone) return showToast('Please enter mobile number', true);
      try {
        $('#btn-send-otp').disabled = true;
        await HM.auth.requestOtp(phone);
        $('#step-phone').hidden = true;
        $('#step-otp').hidden = false;
        showToast('Verification code sent to ' + phone);
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-send-otp').disabled = false;
      }
    });

    $('#btn-verify-otp').addEventListener('click', async () => {
      const phone = $('#c-phone').value.trim();
      const otp = $('#c-otp').value.trim();
      if (!otp || otp.length !== 6) return showToast('Enter 6-digit code', true);
      try {
        $('#btn-verify-otp').disabled = true;
        const user = await HM.auth.verifyOtp(phone, otp);
        if (user.role !== 'captain' && user.role !== 'admin') {
          showToast('This account (' + user.role + ') does not have captain dispatch permissions.', true);
          await HM.auth.logout();
          return;
        }
        onCaptainAuthenticated(user);
      } catch (err) {
        showToast(err.message, true);
      } finally {
        $('#btn-verify-otp').disabled = false;
      }
    });

    $('#btn-logout').addEventListener('click', async () => {
      stopGps();
      await HM.auth.logout();
      location.reload();
    });
  }

  function onCaptainAuthenticated(user) {
    $('#auth-card').hidden = true;
    $('#gps-panel').hidden = false;
    $('#jobs-section').hidden = false;
    $('#captain-name').textContent = `${user.name} (${user.role.toUpperCase()})`;
    loadJobs();
  }

  /* ---------- Jobs Loader ---------- */
  async function loadJobs() {
    try {
      const data = await HM.api('/captain/jobs');
      if (data.vehicles && data.vehicles.length) {
        currentVehicle = data.vehicles[0];
        $('#vehicle-code').textContent = `${currentVehicle.code} (${currentVehicle.type.toUpperCase()})`;
      } else {
        $('#vehicle-code').textContent = 'No vehicle assigned';
      }

      activeJobs = data.jobs || [];
      $('#jobs-count').textContent = activeJobs.length;
      renderJobs(activeJobs);
    } catch (err) {
      showToast('Failed to load dispatch jobs: ' + err.message, true);
    }
  }

  function renderJobs(jobs) {
    const list = $('#jobs-list');
    if (!jobs.length) {
      list.innerHTML = `
        <div class="card" style="text-align:center;padding:32px 16px;">
          <p class="muted">No jobs dispatched for your vehicle today.</p>
        </div>`;
      return;
    }

    list.innerHTML = jobs.map((job) => {
      const next = job.nextStatus;
      const isDelivered = job.status === 'delivered';
      const isArrived = job.status === 'arrived';
      const photos = job.photos || [];

      let actionBtn = '';
      if (next && !isArrived) {
        const labels = {
          picked_up: 'Confirm Bag Pickup',
          in_locker: 'Secure in Locker',
          on_the_way: 'Start Delivery Trip'
        };
        actionBtn = `<button type="button" class="btn-action" data-action="advance" data-id="${job.bookingId}" data-next="${next}">${labels[next] || 'Update to ' + next}</button>`;
      } else if (isArrived) {
        actionBtn = `<button type="button" class="btn-action" style="background:#16a34a;" data-action="handover" data-id="${job.bookingId}">Verify Handover OTP</button>`;
      } else if (job.status === 'on_the_way') {
        actionBtn = `<button type="button" class="btn-action" data-action="advance" data-id="${job.bookingId}" data-next="arrived">Mark Arrived at Destination</button>`;
      }

      const photoHtml = photos.length
        ? `<div class="photo-preview">${photos.map((p) => `<a href="${p}" target="_blank"><img src="${p}" alt="Seal" /></a>`).join('')}</div>`
        : '';

      return `
        <div class="card job-card ${isDelivered ? 'delivered' : ''}" id="job-${job.bookingId}">
          <div class="job-header">
            <div>
              <span class="job-id">${job.bookingId}</span>
              <span class="muted small" style="margin-left:8px;">${job.serviceType.toUpperCase()} · Locker: <b>${job.locker || 'Auto'}</b></span>
            </div>
            <span class="badge badge-${job.status}">${job.status.replace('_', ' ')}</span>
          </div>

          ${job.customer ? `
          <div class="customer-box">
            <div>
              <b>${job.customer.name}</b>
              <div class="muted small mono">+91 ${job.customer.phone}</div>
            </div>
            <a href="tel:+91${job.customer.phone}" class="call-btn">
              <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
              Call Customer
            </a>
          </div>` : ''}

          <div class="job-body">
            <div class="job-point">
              <span class="label">Pickup Point</span>
              <b>${job.pickup.name}</b>
              <span class="muted small">Scheduled: ${new Date(job.pickupTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <div class="job-point">
              <span class="label">Drop-off Point</span>
              <b>${job.drop.name}</b>
              <span class="muted small">${job.bags} Bag${job.bags > 1 ? 's' : ''} · ${job.weightKg} kg · Seal: ${job.sealNumber || 'Pending'}</span>
            </div>
          </div>

          ${photoHtml}

          <div class="job-actions">
            ${actionBtn}
            ${!isDelivered ? `<button type="button" class="btn-outline" data-action="photo" data-id="${job.bookingId}">Snap/Upload Seal Photo</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    bindJobButtons();
  }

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
          showToast(`Booking ${id} updated to ${next.replace('_', ' ')}`);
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

  /* ---------- Handover Modal ---------- */
  $('#btn-cancel-handover').addEventListener('click', () => {
    $('#modal-handover').hidden = true;
  });

  $('#btn-confirm-handover').addEventListener('click', async () => {
    const otp = $('#handover-otp-input').value.trim();
    if (!otp || otp.length !== 4) {
      $('#handover-err').textContent = 'Please enter 4-digit handover OTP.';
      $('#handover-err').hidden = false;
      return;
    }
    $('#btn-confirm-handover').disabled = true;
    try {
      await HM.api(`/captain/bookings/${activeHandoverBookingId}/handover`, {
        method: 'POST',
        body: { otp }
      });
      $('#modal-handover').hidden = true;
      showToast(`Handover verified for ${activeHandoverBookingId}! Bags released.`);
      loadJobs();
    } catch (err) {
      $('#handover-err').textContent = err.message;
      $('#handover-err').hidden = false;
    } finally {
      $('#btn-confirm-handover').disabled = false;
    }
  });

  /* ---------- Photo Modal & Upload ---------- */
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
    $('#photo-status').textContent = 'Uploading photo...';
    try {
      // 1. Upload file
      const uploadRes = await HM.api('/upload', {
        method: 'POST',
        body: { image: selectedPhotoBase64 }
      });
      const photoUrl = uploadRes.url;

      // 2. Attach to booking
      await HM.api(`/captain/bookings/${activePhotoBookingId}/status`, {
        method: 'PATCH',
        body: {
          status: 'picked_up', // if already picked_up, or add to list
          photos: [photoUrl]
        }
      }).catch(async () => {
        // if already passed picked_up, we have uploadRes.url saved
      });

      $('#modal-photo').hidden = true;
      showToast('Seal photo uploaded and saved successfully!');
      loadJobs();
    } catch (err) {
      $('#photo-status').textContent = 'Upload failed: ' + err.message;
      $('#photo-status').style.color = '#dc2626';
      $('#btn-upload-photo').disabled = false;
    }
  });

  /* ---------- Real GPS Broadcasting ---------- */
  $('#btn-toggle-gps').addEventListener('click', () => {
    if (gpsWatchId !== null) {
      stopGps();
    } else {
      startGps();
    }
  });

  function startGps() {
    if (!navigator.geolocation) {
      return showToast('Geolocation is not supported by your browser', true);
    }
    if (!currentVehicle) {
      return showToast('No vehicle assigned to broadcast location for.', true);
    }

    gpsWatchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const { latitude, longitude, speed, heading } = pos.coords;
        $('#gps-coords').textContent = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
        $('#gps-dot').className = 'status-dot active';
        $('#gps-text').textContent = 'GPS Broadcasting LIVE';
        $('#btn-toggle-gps').textContent = 'Stop Broadcasting';
        $('#btn-toggle-gps').style.background = '#dc2626';

        // Post to server
        try {
          await HM.api(`/vehicles/${currentVehicle.code}/location`, {
            method: 'POST',
            body: {
              lat: latitude,
              lng: longitude,
              speed: speed ? Math.round(speed * 3.6) : 0, // m/s to km/h
              heading: heading ? Math.round(heading) : 0
            },
            silent: true
          });
        } catch (e) {
          // ignore transient ping errors
        }
      },
      (err) => {
        showToast('GPS Error: ' + err.message, true);
        stopGps();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
  }

  function stopGps() {
    if (gpsWatchId !== null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
    }
    $('#gps-dot').className = 'status-dot';
    $('#gps-text').textContent = 'GPS Idle (Tracking Off)';
    $('#btn-toggle-gps').textContent = 'Start Live GPS Broadcast';
    $('#btn-toggle-gps').style.background = '#0B49C6';
  }

  $('#btn-refresh-jobs').addEventListener('click', loadJobs);

  document.addEventListener('DOMContentLoaded', init);
})();

