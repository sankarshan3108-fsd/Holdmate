/* ==========================================================================
   HoldMate — login.js
   Mobile OTP sign-in, email/password sign-in and sign-up. After signing in,
   admins go to admin.html, captains to captain.html and customers back to
   where they came from (the redirect parameter) or their dashboard.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(window.location.search);

  /** Only same-site paths are accepted as a redirect target. */
  function safeRedirect(url) {
    if (!url || typeof url !== 'string') return '';
    const t = url.trim();
    return t.startsWith('/') && !t.startsWith('//') && !t.startsWith('/\\') ? t : '';
  }
  const redirect = safeRedirect(params.get('redirect'));

  function portalFor(user) {
    if (user && user.role === 'admin') return '/admin.html';
    if (user && user.role === 'captain') return '/captain.html';
    return redirect || '/dashboard.html';
  }
  const go = (user) => { window.location.replace(portalFor(user)); };

  if (params.get('staff')) $('#staff-note').hidden = false;

  // Already signed in: go straight on
  HM.auth.ready.then((user) => { if (user) go(user); });

  /* ---------- Tabs ---------- */
  const tabs = [['#tab-otp', '#pane-otp'], ['#tab-pw', '#pane-pw']];
  function showTab(i) {
    tabs.forEach(([t, p], j) => {
      $(t).setAttribute('aria-selected', String(i === j));
      $(t).tabIndex = i === j ? 0 : -1;
      $(p).hidden = i !== j;
    });
  }
  tabs.forEach(([t], i) => {
    $(t).addEventListener('click', () => showTab(i));
    $(t).addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const n = (i + 1) % 2; showTab(n); $(tabs[n][0]).focus(); }
    });
  });
  showTab(params.get('method') === 'email' ? 1 : 0);

  const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = label; };
  const normPhone = (v) => String(v || '').replace(/[\s\-()]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '');

  /* ---------- Mobile OTP ---------- */
  let phone = '';
  let resendAt = 0;
  let resendTimer = null;
  const sendForm = $('#otp-send');
  const verifyForm = $('#otp-verify');
  const resendBtn = $('#otp-resend');

  function tickResend() {
    clearInterval(resendTimer);
    const update = () => {
      const left = Math.ceil((resendAt - Date.now()) / 1000);
      resendBtn.disabled = left > 0;
      resendBtn.textContent = left > 0 ? `Resend code in ${left}s` : 'Resend code';
      if (left <= 0) clearInterval(resendTimer);
    };
    update();
    resendTimer = setInterval(update, 1000);
  }

  async function sendCode() {
    const btn = $('#otp-send-btn');
    $('#otp-send-err').textContent = '';
    busy(btn, true, 'Sending');
    try {
      const d = await HM.auth.requestOtp(phone);
      resendAt = Date.now() + (d.resendAfterSeconds || 30) * 1000;
      $('#otp-sent-to').textContent = `We sent a code to +91 ${phone.slice(0, 5)} ${phone.slice(5)}.`;
      $('#otp-dev').hidden = d.channel === 'sms';
      sendForm.hidden = true;
      verifyForm.hidden = false;
      $('#otp-code').value = '';
      $('#otp-code').focus();
      tickResend();
      return true;
    } catch (err) {
      $('#otp-send-err').textContent = err.message;
      return false;
    } finally {
      busy(btn, false, 'Send code');
    }
  }

  sendForm.addEventListener('submit', (e) => {
    e.preventDefault();
    phone = normPhone($('#otp-phone').value);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      $('#otp-send-err').textContent = 'Enter a 10-digit Indian mobile number.';
      $('#otp-phone').setAttribute('aria-invalid', 'true');
      $('#otp-phone').focus();
      return;
    }
    $('#otp-phone').removeAttribute('aria-invalid');
    sendCode();
  });

  verifyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#otp-code').value.replace(/\D/g, '');
    const err = $('#otp-verify-err');
    err.textContent = '';
    if (code.length !== 6) { err.textContent = 'Enter the 6-digit code.'; $('#otp-code').focus(); return; }
    const name = $('#otp-name').value.trim();
    const btn = $('#otp-verify-btn');
    busy(btn, true, 'Checking');
    try {
      const user = await HM.auth.verifyOtp(phone, code, name.length >= 2 ? name : undefined);
      go(user);
    } catch (ex) {
      err.textContent = ex.message || "That code didn't match. Try again.";
      busy(btn, false, 'Verify and sign in');
    }
  });

  resendBtn.addEventListener('click', () => { if (Date.now() >= resendAt) sendCode(); });
  $('#otp-change').addEventListener('click', () => {
    verifyForm.hidden = true;
    sendForm.hidden = false;
    $('#otp-phone').focus();
  });

  /* ---------- Email and password ---------- */
  const loginForm = $('#pw-login');
  const signupForm = $('#signup');
  $('#show-signup').addEventListener('click', () => { loginForm.hidden = true; signupForm.hidden = false; $('#su-name').focus(); });
  $('#show-login').addEventListener('click', () => { signupForm.hidden = true; loginForm.hidden = false; $('#pw-id').focus(); });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('#pw-id').value.trim();
    const pass = $('#pw-pass').value;
    const err = $('#pw-err');
    err.textContent = '';
    if (!id || !pass) { err.textContent = 'Enter your email or mobile number and your password.'; return; }
    const btn = $('#pw-btn');
    busy(btn, true, 'Signing in');
    try {
      go(await HM.auth.login(id.includes('@') ? id : normPhone(id), pass));
    } catch (ex) {
      err.textContent = ex.message;
      busy(btn, false, 'Sign in');
    }
  });

  signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#su-name').value.trim();
    const email = $('#su-email').value.trim();
    const ph = normPhone($('#su-phone').value);
    const pass = $('#su-pass').value;
    const err = $('#su-err');
    err.textContent = '';
    if (name.length < 2) { err.textContent = 'Enter your full name.'; $('#su-name').focus(); return; }
    if (!/^\S+@\S+\.\S+$/.test(email)) { err.textContent = 'Enter a valid email address.'; $('#su-email').focus(); return; }
    if (ph && !/^[6-9]\d{9}$/.test(ph)) { err.textContent = 'Enter a 10-digit Indian mobile number, or leave it empty.'; $('#su-phone').focus(); return; }
    if (pass.length < 6) { err.textContent = 'Your password needs at least 6 characters.'; $('#su-pass').focus(); return; }
    const btn = $('#su-btn');
    busy(btn, true, 'Creating account');
    try {
      go(await HM.auth.signup(name, email, pass, ph || undefined));
    } catch (ex) {
      err.textContent = ex.message;
      busy(btn, false, 'Create account');
    }
  });
})();
