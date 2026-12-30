/* HoldMate — contact.js: partner enquiry form (POST /api/partners). */
(function () {
  'use strict';
  const HM = window.HM;
  const $ = (s) => document.querySelector(s);
  const form = $('#partner-form');
  if (!form) return;

  HM.ensurePlaces && HM.ensurePlaces().then((d) => {
    if (d && d.radiusKm) document.querySelectorAll('[data-radius]').forEach((n) => { n.textContent = d.radiusKm; });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#pf-err');
    const ok = $('#pf-ok');
    const name = $('#pf-name').value.trim();
    const organisation = $('#pf-org').value.trim();
    const email = $('#pf-email').value.trim();
    err.textContent = '';
    ok.hidden = true;
    if (name.length < 2) { err.textContent = 'Please enter your name.'; $('#pf-name').focus(); return; }
    if (organisation.length < 2) { err.textContent = 'Please enter your organisation.'; $('#pf-org').focus(); return; }
    if (!/^\S+@\S+\.\S+$/.test(email)) { err.textContent = 'Please enter a valid email address.'; $('#pf-email').focus(); return; }
    const btn = $('#pf-btn');
    btn.disabled = true;
    btn.textContent = 'Sending';
    try {
      await HM.api('/partners', { method: 'POST', body: { name, organisation, email }, silent: true });
      form.reset();
      ok.hidden = false;
    } catch (ex) {
      err.textContent = ex.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send enquiry';
    }
  });
})();
