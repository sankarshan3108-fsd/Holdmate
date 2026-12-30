/* HoldMate — styleguide.js: live examples for the design system page. */
(function () {
  'use strict';
  const HM = window.HM;
  const box = document.getElementById('sg-choices');
  if (box) {
    box.innerHTML = HM.WEIGHT_RANGES.map((r, i) => `
      <div class="choice">
        <input type="radio" name="sg-w" id="sg-w-${r.id}"${i === 1 ? ' checked' : ''} />
        <label for="sg-w-${r.id}">${HM.vehicleSvg(r.vehicle)}<span class="choice__title">${r.label}</span><span class="choice__sub">${r.name}</span><span class="choice__price">from ₹—</span></label>
      </div>`).join('');
  }
  document.querySelectorAll('[data-toast]').forEach((b) => b.addEventListener('click', () => {
    HM.toast(b.dataset.toast === 'err' ? "That code didn't match. Try again." : 'Booking confirmed.', b.dataset.toast);
  }));
  // Example tabs switch selection only
  document.querySelectorAll('.tabs [role="tab"]').forEach((t) => t.addEventListener('click', () => {
    t.parentNode.querySelectorAll('[role="tab"]').forEach((o) => o.setAttribute('aria-selected', String(o === t)));
  }));
})();
