/* ==========================================================================
   HoldMate — home.js
   Homepage: lays out the quote (weight choices, live price) and bag
   tracking. The booking logic itself lives in quote.js.
   ========================================================================== */
(function () {
  'use strict';

  const HM = window.HM;
  const $ = (sel) => document.querySelector(sel);
  const { FALLBACK_KM } = HM.quote;

  const weightsEl = $('#q-weights');
  const priceEl = $('#q-price');
  const msg = $('#q-msg');
  const zoneEl = $('#q-zone');
  const campusEl = $('#q-campus');

  const renderWeights = (selected) => { weightsEl.innerHTML = HM.WEIGHT_RANGES.map((r) => `
    <div class="choice">
      <input type="radio" name="q-weight" id="qw-${r.id}" value="${r.id}"${r.id === selected ? ' checked' : ''} />
      <label for="qw-${r.id}">
        ${HM.vehicleSvg(r.vehicle)}
        <span class="choice__title">${r.label}</span>
        <span class="choice__sub">${r.name}</span>
        <span class="choice__price" data-price-for="${r.id}">from ₹ ...</span>
      </label>
    </div>`).join(''); };
  renderWeights(HM.WEIGHT_RANGES[0].id);

  const form = HM.quote.quoteForm({
    form: $('#quote'), from: $('#q-from'), to: $('#q-to'), pickup: $('#q-pickup'), drop: $('#q-drop'),
    onReady(q) { renderWeights(q.state.range); },
    onPrices(q) {
      HM.WEIGHT_RANGES.forEach((r) => {
        const quote = q.state.quotes[r.id];
        const slot = weightsEl.querySelector(`[data-price-for="${r.id}"]`);
        if (slot) slot.textContent = quote ? `from ${HM.rupees(quote.price.total)}` : 'from ₹ ...';
      });
    },
    onSummary(ctx, q) {
      zoneEl.hidden = !ctx.zone;
      zoneEl.textContent = ctx.zone;
      priceEl.textContent = ctx.quote && !ctx.problem ? HM.rupees(ctx.quote.price.total) : '₹ ...';
      if (ctx.problem) msg.textContent = ctx.problem;
      else if (!ctx.quote) msg.textContent = 'Working out your price.';
      else if (q.state.to) msg.textContent = `${/^[aeiou]/i.test(ctx.range.name) ? 'An' : 'A'} ${ctx.range.name.toLowerCase()} comes for your bags. ${ctx.quote.distanceKm} km, held for ${ctx.hold}.`;
      else msg.textContent = `Starting price for a ${FALLBACK_KM} km trip. Tell us where to for yours.`;
    }
  });
  if (form.campus.note) { campusEl.hidden = false; campusEl.textContent = form.campus.note; }
  weightsEl.addEventListener('change', (e) => { if (e.target.name === 'q-weight') form.selectRange(e.target.value); });

  HM.quote.trackForm({ form: $('#track-form'), input: $('#track-id'), err: $('#track-err'), out: $('#track-result'), btn: $('#track-btn') });
})();
