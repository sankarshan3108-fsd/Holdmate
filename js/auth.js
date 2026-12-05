/**
 * HoldMate — auth.js
 * Sign In & Sign Up Controller (supports both Modal and Standalone Page)
 * Directly coordinates redirect to Member Portal & Live Radar GPS.
 */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});

  let explicitRedirectUrl = '';
  let currentRedirectUrl = '/dashboard.html';

  function safeRedirectPath(url) {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    return '';
  }

  function portalForUser(user) {
    if (explicitRedirectUrl) return explicitRedirectUrl;
    if (user && user.role === 'admin') return '/admin.html';
    if (user && user.role === 'captain') return '/captain.html';
    return '/dashboard.html';
  }

  function getQueryParam(key) {
    try {
      const p = new URLSearchParams(window.location.search);
      return p.get(key);
    } catch (e) {
      return null;
    }
  }

  // Auth Modal Controls
  const authModal = {
    open(tab = 'login', redirectUrl = '/dashboard.html') {
      const cleaned = safeRedirectPath(redirectUrl);
      if (cleaned) explicitRedirectUrl = cleaned;
      currentRedirectUrl = cleaned || '/dashboard.html';
      const modal = document.getElementById('auth-modal');
      if (!modal) {
        window.location.href = '/login.html?redirect=' + encodeURIComponent(currentRedirectUrl) + '&tab=' + tab;
        return;
      }
      authModal.setTab(tab);
      modal.removeAttribute('aria-hidden');
      modal.removeAttribute('inert');
      modal.classList.add('is-open');
      if (HM.lockScroll) HM.lockScroll(true);
      if (HM.track) {
        HM.track('client.auth_modal_opened', {
          category: 'auth',
          message: `Auth modal opened (${tab} tab)`,
          metadata: { tab, redirectUrl: currentRedirectUrl }
        });
      }

      // Focus first input
      setTimeout(() => {
        const input = tab === 'login' ? document.getElementById('l-identifier') : document.getElementById('s-name');
        if (input) input.focus();
      }, 50);
    },

    close() {
      const modal = document.getElementById('auth-modal');
      if (!modal) return;
      modal.setAttribute('aria-hidden', 'true');
      modal.setAttribute('inert', '');
      modal.classList.remove('is-open');
      if (HM.lockScroll) HM.lockScroll(false);
    },

    setTab(tab) {
      const tabLogin = document.getElementById('tab-btn-login');
      const tabSignup = document.getElementById('tab-btn-signup');
      const formLogin = document.getElementById('auth-form-login');
      const formSignup = document.getElementById('auth-form-signup');
      const errLogin = document.getElementById('auth-err-login');
      const errSignup = document.getElementById('auth-err-signup');

      if (errLogin) errLogin.hidden = true;
      if (errSignup) errSignup.hidden = true;

      if (tab === 'login') {
        if (tabLogin) {
          tabLogin.classList.add('is-active');
          tabLogin.setAttribute('aria-selected', 'true');
        }
        if (tabSignup) {
          tabSignup.classList.remove('is-active');
          tabSignup.setAttribute('aria-selected', 'false');
        }
        if (formLogin) formLogin.hidden = false;
        if (formSignup) formSignup.hidden = true;
      } else {
        if (tabSignup) {
          tabSignup.classList.add('is-active');
          tabSignup.setAttribute('aria-selected', 'true');
        }
        if (tabLogin) {
          tabLogin.classList.remove('is-active');
          tabLogin.setAttribute('aria-selected', 'false');
        }
        if (formSignup) formSignup.hidden = false;
        if (formLogin) formLogin.hidden = true;
      }
    }
  };

  HM.authModal = authModal;

  document.addEventListener('DOMContentLoaded', async () => {
    // 1. Initial redirect URL check from query string
    const queryRedirect = safeRedirectPath(getQueryParam('redirect'));
    if (queryRedirect) {
      explicitRedirectUrl = queryRedirect;
      currentRedirectUrl = queryRedirect;
    }

    const queryTab = getQueryParam('tab');
    if (queryTab === 'signup' || queryTab === 'login') {
      authModal.setTab(queryTab);
    }

    // 2. Check current session status
    let currentUser = null;
    if (HM.auth && HM.auth.refresh) {
      currentUser = await HM.auth.refresh();
      updateAuthUI(currentUser);
    }

    // If on standalone login page and already logged in, redirect directly inside
    if (window.location.pathname.includes('login') && currentUser) {
      window.location.href = portalForUser(currentUser);
      return;
    }

    // If on home page and query has ?auth=login or ?auth=signup
    const authAction = getQueryParam('auth');
    if (authAction === 'login' || authAction === 'signup') {
      authModal.open(authAction, currentRedirectUrl);
    }

    // 3. Tab switching listeners
    document.addEventListener('click', (e) => {
      const tabTrigger = e.target.closest('[data-auth-tab]');
      if (tabTrigger) {
        e.preventDefault();
        authModal.setTab(tabTrigger.dataset.authTab);
      }
    });

    // 4. Modal close listeners
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-close-auth]')) {
        e.preventDefault();
        authModal.close();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') authModal.close();
    });

    // 5. Account button click listener (Navbar and Mobile Menu)
    document.addEventListener('click', async (e) => {
      const acctBtn = e.target.closest('[data-account]');
      if (!acctBtn) return;
      e.preventDefault();

      const user = HM.auth.user || (await HM.auth.refresh());
      if (user) {
        // User already logged in -> Go straight to their portal
        window.location.href = portalForUser(user);
      } else {
        // Not logged in -> Open Sign In / Sign Up modal
        authModal.open('login', '');
      }
    });

    // 6. Live Radar Map button click listener ("Open Live Radar Map in Member Portal")
    document.addEventListener('click', async (e) => {
      const mapBtn = e.target.closest('[data-member-map], #btn-open-live-map');
      if (!mapBtn) return;

      const target = mapBtn.getAttribute('href') || '/dashboard.html#gps';
      const user = HM.auth.user || (await HM.auth.refresh());
      if (user) {
        // Already logged in -> Allow immediate redirect
        window.location.href = target;
      } else {
        // Not logged in yet -> Open Sign In / Sign Up modal with target redirect
        e.preventDefault();
        authModal.open('login', target);
      }
    });

    // 7. Generic links targeting /dashboard.html
    document.addEventListener('click', async (e) => {
      const dashLink = e.target.closest('a[href*="dashboard.html"]:not([data-member-map]):not(#btn-open-live-map)');
      if (!dashLink) return;

      const target = dashLink.getAttribute('href');
      const user = HM.auth.user || (await HM.auth.refresh());
      if (!user) {
        e.preventDefault();
        authModal.open('login', target);
      }
    });

    // 8. Sign In Form Submission
    const formLogin = document.getElementById('auth-form-login');
    if (formLogin) {
      formLogin.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = document.getElementById('auth-err-login');
        if (errEl) errEl.hidden = true;

        const identifierInput = document.getElementById('l-identifier');
        const passwordInput = document.getElementById('l-password');
        const submitBtn = document.getElementById('btn-submit-login');

        const identifier = identifierInput ? identifierInput.value.trim() : '';
        const password = passwordInput ? passwordInput.value : '';

        if (!identifier || !password) {
          if (errEl) {
            errEl.textContent = 'Please enter your email/phone and password.';
            errEl.hidden = false;
          }
          return;
        }

        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Signing in...';
        }

        try {
          const user = await HM.auth.login(identifier, password);
          const target = portalForUser(user);
          if (HM.toast) HM.toast('Welcome back, ' + (user.name || 'traveler') + '! Opening portal...', 'ok', 2000);
          setTimeout(() => {
            window.location.href = target;
          }, 400);
        } catch (err) {
          if (errEl) {
            errEl.textContent = err.message || 'Invalid credentials. Please check your password.';
            errEl.hidden = false;
          }
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Sign In to Member Portal →';
          }
        }
      });
    }

    // 9. Sign Up Form Submission
    const formSignup = document.getElementById('auth-form-signup');
    if (formSignup) {
      formSignup.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = document.getElementById('auth-err-signup');
        if (errEl) errEl.hidden = true;

        const nameInput = document.getElementById('s-name');
        const emailInput = document.getElementById('s-email');
        const genderInput = document.getElementById('s-gender');
        const phoneInput = document.getElementById('s-phone');
        const passwordInput = document.getElementById('s-password');
        const submitBtn = document.getElementById('btn-submit-signup');

        const name = nameInput ? nameInput.value.trim() : '';
        const email = emailInput ? emailInput.value.trim() : '';
        const gender = genderInput ? genderInput.value : '';
        const phone = phoneInput ? phoneInput.value.trim() : '';
        const password = passwordInput ? passwordInput.value : '';

        if (!name || !email || !password) {
          if (errEl) {
            errEl.textContent = 'Please complete all required fields.';
            errEl.hidden = false;
          }
          return;
        }

        if (password.length < 6) {
          if (errEl) {
            errEl.textContent = 'Password must be at least 6 characters.';
            errEl.hidden = false;
          }
          return;
        }

        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Creating account...';
        }

        try {
          const user = await HM.auth.signup(name, email, password, phone, gender);
          const target = portalForUser(user);
          if (HM.toast) HM.toast('Account created! Opening portal...', 'ok', 2000);
          setTimeout(() => {
            window.location.href = target;
          }, 400);
        } catch (err) {
          if (errEl) {
            errEl.textContent = err.message || 'Sign up failed. Please try again.';
            errEl.hidden = false;
          }
        } finally {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Create Account & Open Portal →';
          }
        }
      });
    }
  });

  function updateAuthUI(user) {
    const acctBtns = document.querySelectorAll('[data-account]');
    acctBtns.forEach((btn) => {
      const dot = btn.querySelector('.nav-account__dot');
      if (user) {
        btn.setAttribute('title', 'Member: ' + (user.name || user.email) + ' (Click for Portal)');
        btn.classList.add('is-logged-in');
        if (dot) dot.style.background = '#10B981';
      } else {
        btn.setAttribute('title', 'Sign In / Register');
        btn.classList.remove('is-logged-in');
        if (dot) dot.style.background = '#94A3B8';
      }
    });
  }
})();
