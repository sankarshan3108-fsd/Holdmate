/**
 * HoldMate Theme Manager (Dark & White/Light Mode)
 * Inspired by modern tech portal aesthetics (Yugaantar)
 * Synchronizes with user preference and localStorage.
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'hm_theme';
  
  function getPreferredTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch (e) {}
    // Default theme is Light Mode (with Dark Mode toggle)
    return 'light';
  }

  const MOON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const SUN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    const isLight = !isDark;

    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.classList.remove('theme-dark', 'theme-light');
    document.documentElement.classList.add('theme-' + theme);

    if (document.body) {
      document.body.setAttribute('data-theme', theme);
      document.body.classList.remove('theme-dark', 'theme-light');
      document.body.classList.add('theme-' + theme);
    }

    // Update all toggle buttons in DOM (displays target mode when clicked)
    document.querySelectorAll('[data-theme-toggle], #theme-toggle, .theme-toggle-btn').forEach((btn) => {
      btn.setAttribute('aria-label', isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode');
      btn.title = isLight ? 'Switch to Dark Mode' : 'Switch to Light Mode';

      const icon = btn.querySelector('.theme-toggle-icon, .toggle-icon');
      const text = btn.querySelector('.theme-toggle-text, .toggle-text');

      if (icon) icon.innerHTML = isLight ? MOON_SVG : SUN_SVG;
      if (text) text.textContent = isLight ? 'Dark Mode' : 'Light Mode';

      btn.classList.toggle('is-light', isLight);
      btn.classList.toggle('is-dark', isDark);
    });

    // Notify any canvas/maps (e.g. Leaflet tile filters)
    window.dispatchEvent(new CustomEvent('hm:themechange', { detail: { theme: theme } }));
  }

  // Set theme immediately to avoid FOUC (flash of unstyled content)
  const initialTheme = getPreferredTheme();
  document.documentElement.setAttribute('data-theme', initialTheme);
  document.documentElement.classList.add('theme-' + initialTheme);

  // Promote async-preloaded stylesheets (Google Fonts, Leaflet CSS) without blocking initial paint
  function activateAsyncStyles() {
    document.querySelectorAll('link[data-async-style]').forEach((lnk) => {
      if (lnk.rel !== 'stylesheet') lnk.rel = 'stylesheet';
    });
  }
  activateAsyncStyles();

  // Bind click listener to any theme toggle button
  document.addEventListener('DOMContentLoaded', function () {
    activateAsyncStyles();
    applyTheme(getPreferredTheme());

    document.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-theme-toggle], #theme-toggle, .theme-toggle-btn');
      if (!btn) return;
      e.preventDefault();
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch (err) {}
      applyTheme(next);
      if (window.HM && window.HM.toast) {
        window.HM.toast('Switched to ' + (next === 'light' ? 'Light Mode' : 'Dark Mode'), 'ok', 2000);
      }
    });
  });

  window.HM = window.HM || {};
  window.HM.theme = {
    get: function () { return document.documentElement.getAttribute('data-theme') || 'light'; },
    set: function (t) {
      try {
        localStorage.setItem(STORAGE_KEY, t);
      } catch (e) {}
      applyTheme(t);
    }
  };
})();
