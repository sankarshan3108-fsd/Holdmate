/* ==========================================================================
   HoldMate — college.js
   Partnered Coimbatore college directory, Leaflet campus map, QR campaign
   kit, and live College Partner Dashboard.
   ========================================================================== */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  let colleges = [];
  let activeCode = '';
  let map = null;
  let markersLayer = null;

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg, isError = false) {
    const toasts = $('#toasts');
    if (!toasts) return;
    const el = document.createElement('div');
    el.className = 'toast toast--' + (isError ? 'err' : 'ok');
    el.textContent = msg;
    toasts.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function initMap() {
    if (typeof window.L === 'undefined' || map) return;
    const mapEl = $('#college-map');
    if (!mapEl) return;
    map = window.L.map(mapEl).setView([11.0168, 76.9558], 11);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);
    markersLayer = window.L.layerGroup().addTo(map);
  }

  function renderMarkers() {
    if (!markersLayer || typeof window.L === 'undefined') return;
    markersLayer.clearLayers();
    colleges.forEach((c) => {
      if (typeof c.lat !== 'number' || typeof c.lng !== 'number') return;
      const isSelected = c.code === activeCode;
      const marker = window.L.circleMarker([c.lat, c.lng], {
        radius: isSelected ? 10 : 7,
        color: isSelected ? '#059669' : '#12A58C',
        fillColor: isSelected ? '#24D3B5' : '#10B981',
        fillOpacity: 0.9,
        weight: 2
      });
      marker.bindPopup(`<b>${esc(c.shortName || c.name)}</b><br/>Coupon: ${esc(c.defaultCouponCode || 'COLLEGE20')}<br/>Capacity: ${c.storageCapacity || 60} bags`);
      marker.on('click', () => selectCollege(c.code));
      marker.addTo(markersLayer);
    });
  }

  function renderSelectedCollege(c) {
    if (!c) return;
    $('#sc-code').textContent = `${c.code} · Capacity ${c.storageCapacity || 60} bags`;
    $('#sc-name').textContent = c.name;
    $('#sc-address').textContent = c.address || 'Coimbatore Partner Campus';
    $('#sc-event-note').textContent = c.eventPricingNote || 'Special student & semester-break rates eligible on all advance bookings.';

    const spots = Array.isArray(c.pickupSpots) && c.pickupSpots.length ? c.pickupSpots : ['Main Campus Gate'];
    $('#sc-spots').innerHTML = spots.map((sp) => `<span class="spot-pill">📍 ${esc(typeof sp === 'object' && sp ? sp.name : sp)}</span>`).join('');

    const coupon = c.defaultCouponCode || 'COLLEGE20';
    const refParams = new URLSearchParams({ college: c.code, coupon });
    if (c.ambassadorCode) refParams.set('amb', c.ambassadorCode);
    const fullUrl = `${window.location.origin}/?${refParams.toString()}#booking`;
    const shortQrUrl = `${window.location.origin}/?college=${encodeURIComponent(c.code)}&coupon=${encodeURIComponent(coupon)}#booking`;

    $('#sc-coupon-label').textContent = `${coupon}${c.ambassadorCode ? ` · Ref: ${c.ambassadorCode}` : ''}`;
    $('#sc-book-link').href = `/?${refParams.toString()}#booking`;

    const copyBtn = $('#sc-copy-qr-link');
    copyBtn.dataset.url = fullUrl;

    const qrBox = $('#sc-qr-box');
    if (qrBox && window.HM && typeof window.HM.qrSvg === 'function') {
      try {
        qrBox.innerHTML = window.HM.qrSvg(shortQrUrl.length <= 100 ? shortQrUrl : `/?college=${c.code}&coupon=${coupon}`);
      } catch (e) {
        qrBox.innerHTML = '<div class="muted small" style="padding:24px;text-align:center;">QR Ready</div>';
      }
    }

    if (map && typeof c.lat === 'number' && typeof c.lng === 'number') {
      map.setView([c.lat, c.lng], 13, { animate: true });
    }
    renderMarkers();
  }

  async function loadPartnerDashboard(code) {
    if (!code) return;
    try {
      const data = await HM.api(`/colleges/${encodeURIComponent(code)}/dashboard`);
      const st = data.stats || {};
      $('#pd-subtitle').textContent = `Live statistics for ${data.college ? data.college.name : code}`;
      $('#pd-students').textContent = String(st.studentRegistrations || 0);
      $('#pd-bookings').textContent = String(st.totalBookings || 0);
      $('#pd-active').textContent = String(st.activeOrCompletedBookings || 0);
      $('#pd-coupons').textContent = String(st.couponUsage || 0);
      $('#pd-revenue').textContent = `₹${Number(st.revenueGenerated || 0).toLocaleString('en-IN')}`;

      const ambBody = $('#pd-amb-body');
      const perf = st.referralPerformance || [];
      ambBody.innerHTML = perf.length
        ? perf.map((r) => `<tr><td class="mono">${esc(r.ambassadorCode)}</td><td>${r.bookings}</td><td>₹${Number(r.revenue || 0).toLocaleString('en-IN')}</td></tr>`).join('')
        : '<tr><td colspan="3" class="muted">No campus referral bookings yet.</td></tr>';

      const cBody = $('#pd-coupon-body');
      const cps = data.coupons || [];
      cBody.innerHTML = cps.length
        ? cps.map((cp) => {
          const disc = cp.discountType === 'percent' ? `${cp.discountValue}%` : `₹${cp.discountValue}`;
          return `<tr><td class="mono"><b>${esc(cp.code)}</b></td><td>${esc(disc)}</td><td>${cp.usedCount || 0}${cp.maxUses ? '/' + cp.maxUses : ''}</td><td>${cp.active ? 'Active' : 'Paused'}</td></tr>`;
        }).join('')
        : '<tr><td colspan="4" class="muted">Universal student code COLLEGE20 applies automatically.</td></tr>';
    } catch (e) {
      showToast('Could not load partner dashboard: ' + e.message, true);
    }
  }

  function selectCollege(code) {
    activeCode = String(code || '').toUpperCase();
    document.querySelectorAll('.campus-chip').forEach((ch) => {
      ch.classList.toggle('active', ch.getAttribute('data-code') === activeCode);
    });
    const found = colleges.find((c) => c.code === activeCode) || colleges[0];
    if (found) {
      renderSelectedCollege(found);
      loadPartnerDashboard(found.code);
    }
  }

  async function init() {
    initMap();
    const copyBtn = $('#sc-copy-qr-link');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const url = copyBtn.dataset.url || window.location.href;
        try {
          await navigator.clipboard.writeText(url);
          showToast('Campus referral URL copied!');
        } catch (e) {
          showToast(url);
        }
      });
    }
    const refreshBtn = $('#btn-refresh-college-dash');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => loadPartnerDashboard(activeCode));
    }

    try {
      const res = await HM.api('/colleges');
      colleges = (res && res.colleges) || [];
      const chipsEl = $('#college-chips');
      if (!colleges.length) {
        chipsEl.innerHTML = '<span class="muted small">No partnered colleges configured yet.</span>';
        return;
      }
      chipsEl.innerHTML = colleges.map((c) => `
        <button type="button" class="campus-chip" data-code="${esc(c.code)}">
          🎓 ${esc(c.shortName || c.name)} (${c.bookingCount || 0})
        </button>
      `).join('');
      chipsEl.querySelectorAll('.campus-chip').forEach((btn) => {
        btn.addEventListener('click', () => selectCollege(btn.getAttribute('data-code')));
      });

      const params = new URLSearchParams(window.location.search);
      const qCode = (params.get('college') || '').toUpperCase();
      const initial = colleges.find((c) => c.code === qCode) ? qCode : colleges[0].code;
      selectCollege(initial);
    } catch (e) {
      $('#college-chips').innerHTML = `<span style="color:#ef4444;">Failed to load campuses: ${esc(e.message)}</span>`;
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
