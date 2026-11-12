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
    // User requested dark mode as default standard
    return 'dark';
  }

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

    // Update all toggle buttons in DOM
    document.querySelectorAll('[data-theme-toggle], #theme-toggle, .theme-toggle-btn').forEach((btn) => {
      btn.setAttribute('aria-label', isLight ? 'Switch to Dark Mode' : 'Switch to White Mode');
      btn.title = isLight ? 'Switch to Dark Mode' : 'Switch to White Mode';
      
      const icon = btn.querySelector('.theme-toggle-icon, .toggle-icon');
      const text = btn.querySelector('.theme-toggle-text, .toggle-text');
      
      if (icon) icon.textContent = isLight ? '☀️' : '🌙';
      if (text) text.textContent = isLight ? 'White Mode' : 'Dark Mode';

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

  // Bind click listener to any theme toggle button
  document.addEventListener('DOMContentLoaded', function () {
    applyTheme(getPreferredTheme());

    document.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-theme-toggle], #theme-toggle, .theme-toggle-btn');
      if (!btn) return;
      e.preventDefault();
      const current = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = current === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch (err) {}
      applyTheme(next);
      if (window.HM && window.HM.toast) {
        window.HM.toast('Switched to ' + (next === 'light' ? 'White / Light Mode' : 'Dark Mode'), 'ok', 2000);
      }
    });
  });

  window.HM = window.HM || {};
  window.HM.theme = {
    get: function () { return document.documentElement.getAttribute('data-theme') || 'dark'; },
    set: function (t) {
      try {
        localStorage.setItem(STORAGE_KEY, t);
      } catch (e) {}
      applyTheme(t);
    }
  };
})();
