/* ==========================================================================
   HoldMate — college.js
   Partner campuses: pickup spots, the campus booking link and QR code
   (homepage with ?college=&coupon=), and campus activity.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (s) => document.querySelector(s);
  const list = $('#campus-list');
  let colleges = [];

  const bookUrl = (c) => {
    const q = new URLSearchParams({ college: c.code });
    if (c.defaultCouponCode) q.set('coupon', c.defaultCouponCode);
    return `/?${q.toString()}#quote`;
  };

  function renderList(activeCode) {
    if (!colleges.length) {
      list.innerHTML = '<li class="muted">No partner campuses yet.</li>';
      return;
    }
    list.innerHTML = colleges.map((c) => `
      <li><button type="button" data-code="${HM.esc(c.code)}" aria-pressed="${c.code === activeCode}">
        <b>${HM.esc(c.shortName || c.name)}</b>
        <span>${HM.esc(c.name)}${c.bookingCount ? `, ${c.bookingCount} booking${c.bookingCount === 1 ? '' : 's'}` : ''}</span>
      </button></li>`).join('');
  }

  async function select(code) {
    const c = colleges.find((x) => x.code === code);
    if (!c) return;
    renderList(code);
    $('#campus-empty').hidden = true;
    $('#campus-card').hidden = false;
    $('#cc-code').textContent = c.code;
    $('#cc-name').textContent = c.name;
    $('#cc-address').textContent = c.address || '';
    const spots = Array.isArray(c.pickupSpots) ? c.pickupSpots : [];
    $('#cc-spots').innerHTML = spots.length ? spots.map((s) => `<li>${HM.esc(s.name)}</li>`).join('') : '<li>Main gate</li>';
    $('#cc-event').hidden = !c.eventPricingNote;
    $('#cc-event').textContent = c.eventPricingNote || '';
    $('#cc-coupon').textContent = c.defaultCouponCode ? `code ${c.defaultCouponCode}` : 'your campus';
    const url = new URL(bookUrl(c), window.location.origin).toString();
    $('#cc-book').href = bookUrl(c);
    $('#cc-qr').innerHTML = HM.qrSvg ? HM.qrSvg(url, 2) : '';
    $('#cc-copy').onclick = null;
    $('#cc-copy').dataset.url = url;
    history.replaceState(null, '', `?code=${encodeURIComponent(c.code)}`);

    // Campus activity (revenue is only shown to HoldMate admins in the admin console)
    const box = $('#campus-stats');
    try {
      const d = await HM.api(`/colleges/${encodeURIComponent(c.code)}/dashboard`, { silent: true });
      const s = d.stats || {};
      $('#cs-stats').innerHTML = [
        ['Students signed up', s.studentRegistrations],
        ['Bookings', s.totalBookings],
        ['Active or done', s.activeOrCompletedBookings],
        ['Codes used', s.couponUsage]
      ].map(([k, v]) => `<div class="stat"><b>${Number(v) || 0}</b><span>${k}</span></div>`).join('');
      const amb = (s.referralPerformance || []).filter((r) => r.ambassadorCode !== 'DIRECT');
      $('#cs-amb').innerHTML = amb.length ? `
        <div class="table-wrap" style="margin-top:14px"><table class="table">
          <thead><tr><th>Ambassador code</th><th class="num">Bookings</th></tr></thead>
          <tbody>${amb.map((r) => `<tr><td class="mono">${HM.esc(r.ambassadorCode)}</td><td class="num">${r.bookings}</td></tr>`).join('')}</tbody>
        </table></div>` : '';
      box.hidden = false;
    } catch (e) {
      box.hidden = true;
    }
  }

  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-code]');
    if (b) select(b.dataset.code);
  });
  $('#cc-copy').addEventListener('click', async (e) => {
    const url = e.currentTarget.dataset.url;
    try { await navigator.clipboard.writeText(url); HM.toast('Link copied.'); } catch (err) { HM.toast(url); }
  });

  HM.api('/colleges', { silent: true })
    .then((d) => {
      colleges = (d && d.colleges) || [];
      const want = (new URLSearchParams(window.location.search).get('code') || '').toUpperCase();
      renderList(want);
      if (want && colleges.some((c) => c.code === want)) select(want);
    })
    .catch(() => { list.innerHTML = '<li class="muted">We couldn\'t load campuses. Refresh to try again.</li>'; });
})();
