/* ==========================================================================
   HoldMate — ui.js
   Shared page chrome for the redesigned pages: toasts, sticky header,
   mobile menu, signed-in links and the footer year. Load after api.js.
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});

  HM.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  HM.rupees = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');

  /* ---------- Toasts (api.js calls HM.toast for errors) ---------- */
  HM.toast = function toast(msg, type = 'ok', ms = 3500) {
    let box = document.getElementById('toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toasts';
      box.className = 'toasts';
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
    }
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'err' ? ' toast--err' : '');
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), ms);
  };

  /** Where a signed-in user's "account" link should go. */
  HM.portalFor = (user) => {
    if (!user) return '/login.html';
    if (user.role === 'admin') return '/admin.html';
    if (user.role === 'captain') return '/captain.html';
    return '/dashboard.html';
  };

  document.addEventListener('DOMContentLoaded', () => {
    /* Sticky header hairline once the page scrolls */
    const header = document.querySelector('.site-header');
    if (header) {
      const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
      onScroll();
      window.addEventListener('scroll', onScroll, { passive: true });
    }

    /* Mobile menu */
    const toggle = document.querySelector('[data-nav-toggle]');
    const menu = document.getElementById('mobile-nav');
    if (toggle && menu) {
      const setOpen = (open) => {
        menu.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      };
      toggle.addEventListener('click', () => setOpen(menu.hidden));
      menu.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); toggle.focus(); } });
      window.addEventListener('resize', () => { if (window.innerWidth > 900 && !menu.hidden) setOpen(false); });
    }

    /* "Sign in" becomes "My bookings" (or the staff console) once signed in */
    if (HM.auth) {
      HM.auth.onChange((user) => {
        document.querySelectorAll('[data-account-link]').forEach((a) => {
          a.href = HM.portalFor(user);
          if (!user) a.textContent = 'Sign in';
          else if (user.role === 'admin') a.textContent = 'Admin console';
          else if (user.role === 'captain') a.textContent = 'Captain console';
          else a.textContent = 'My bookings';
        });
      });
    }

    document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = new Date().getFullYear(); });
  });
})();
