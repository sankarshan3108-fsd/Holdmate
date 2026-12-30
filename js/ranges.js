/* ==========================================================================
   HoldMate — ranges.js
   Weight ranges and the vehicle each one gets. Must match suggestVehicle()
   in server/src/services/pricing.service.js:
     up to 15 kg (1-2 bags)  -> bike
     15-80 kg (up to 8 bags) -> auto
     80-250 kg               -> van
     over 250 kg             -> truck
   Each range sends the smallest weight/bags that lands in it, so "from ₹X"
   is the honest starting price. Pricing itself stays on the server.
   ========================================================================== */
(function () {
  'use strict';

  const HM = (window.HM = window.HM || {});

  HM.WEIGHT_RANGES = [
    { id: 'bike',  vehicle: 'bike',  label: 'Up to 15 kg',  scaleTo: 15,  bagsNote: '1 or 2 bags',   name: '2-wheeler', fits: 'A backpack and a cabin bag',       weightKg: 5,   bags: 1 },
    { id: 'auto',  vehicle: 'auto',  label: '15 to 80 kg',  scaleTo: 80,  bagsNote: 'Up to 8 bags',  name: 'Auto',      fits: 'A family trip, check-in suitcases', weightKg: 16,  bags: 3 },
    { id: 'van',   vehicle: 'van',   label: '80 to 250 kg', scaleTo: 250, bagsNote: '9 bags or more', name: 'Van',       fits: 'Group travel, a hostel room',      weightKg: 81,  bags: 9 },
    { id: 'truck', vehicle: 'truck', label: 'Over 250 kg',  scaleTo: null, bagsNote: 'Events and moves', name: 'Truck',   fits: 'Wedding guests, a house move',     weightKg: 251, bags: 21 }
  ];

  HM.rangeById = (id) => HM.WEIGHT_RANGES.find((r) => r.id === id) || HM.WEIGHT_RANGES[0];

  /** The range a given weight/bag count falls into (same rules as the server). */
  HM.rangeFor = ({ weightKg = 5, bags = 1, serviceType = 'standard' } = {}) => {
    if (serviceType === 'events' || bags > 20) return HM.rangeById('truck');
    if (bags <= 2 && weightKg <= 15) return HM.rangeById('bike');
    if (bags <= 8 && weightKg <= 80) return HM.rangeById('auto');
    if (weightKg <= 250) return HM.rangeById('van');
    return HM.rangeById('truck');
  };

  /* Simple side-view drawings, 96x56, stroke follows currentColor. */
  const W = (cx, cy, r) => `<circle class="veh-wheel" cx="${cx}" cy="${cy}" r="${r}"/><circle cx="${cx}" cy="${cy}" r="${(r / 3).toFixed(1)}"/>`;
  const DRAWINGS = {
    bike:
      '<rect class="veh-fill" x="12" y="15" width="22" height="17" rx="2"/>' +
      '<path d="M20 15v17"/>' +
      '<path d="M16 38c4-6 26-7 36-2h12"/>' +
      '<path d="M32 32h18"/>' +
      '<path d="M64 36l6-22"/><path d="M65 14h9"/>' +
      W(22, 44, 7) + W(73, 44, 7),
    auto:
      '<path class="veh-fill" d="M12 41V22c0-7 7-12 18-12h28c10 0 17 7 20 17l6 7v7z"/>' +
      '<path d="M38 15h19c6 0 10 4 12 11H38z"/>' +
      '<path d="M38 15v26"/>' +
      W(25, 44, 6.5) + W(78, 44, 6.5),
    van:
      '<path class="veh-fill" d="M5 41V15c0-2 2-4 4-4h52c3 0 5 1 7 4l10 11h7c3 0 5 2 5 5v10z"/>' +
      '<path d="M62 15l10 11H62z"/>' +
      '<path d="M44 11v30"/><path d="M5 30h83"/>' +
      W(24, 44, 7) + W(72, 44, 7),
    truck:
      '<rect class="veh-fill" x="3" y="7" width="58" height="34" rx="2"/>' +
      '<path d="M61 17h16l11 13v11H61z"/>' +
      '<path d="M66 21h10l7 9H66z"/>' +
      W(17, 45, 6) + W(32, 45, 6) + W(76, 45, 6)
  };

  HM.vehicleSvg = function vehicleSvg(type, cls) {
    const body = DRAWINGS[type] || DRAWINGS.bike;
    return `<svg class="veh ${cls || ''}" viewBox="0 0 96 56" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false">${body}</svg>`;
  };
})();
