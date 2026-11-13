/* ==========================================================================
   HoldMate — dashboard.js
   Full Member Dashboard Controller + Razorpay Payment Gateway
   ========================================================================== */
(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', async () => {
    // 1. Auth Guard
    const user = await HM.auth.refresh();
    if (!user) {
      const currentPath = window.location.pathname + window.location.search + window.location.hash;
      window.location.href = '/login.html?redirect=' + encodeURIComponent(currentPath);
      return;
    }

    const userNameEl = document.getElementById('dash-user-name');
    if (userNameEl) userNameEl.textContent = user.name || user.email.split('@')[0];

    const userEmailEl = document.getElementById('dash-user-email');
    if (userEmailEl && user.email) {
      userEmailEl.textContent = user.email;
      userEmailEl.style.display = 'block';
    }

    // Logout
    const btnLogout = document.getElementById('btn-dash-logout');
    if (btnLogout) {
      btnLogout.addEventListener('click', async () => {
        await HM.auth.logout();
        window.location.href = '/';
      });
    }

    // Tab Navigation & Switching Logic
    function switchDashboardTab(tabId) {
      if (!tabId) tabId = 'my-bookings';
      const tabBtns = document.querySelectorAll('.dash-tab-btn, .sidebar-item');
      const panels = document.querySelectorAll('.dash-panel');
      
      tabBtns.forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === tabId);
      });

      panels.forEach((p) => {
        const isMatch = p.id === 'tab-' + tabId;
        p.classList.toggle('active', isMatch);
        p.style.display = isMatch ? 'block' : 'none';
      });

      const target = document.getElementById('tab-' + tabId);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }

      if (tabId === 'gps' && window.HM && window.HM.gps && window.HM.gps.ensureMap) {
        window.HM.gps.ensureMap().then((m) => {
          if (m) setTimeout(() => m.invalidateSize(), 200);
        });
      }
      if (tabId === 'my-bookings' && typeof loadBookings === 'function') {
        loadBookings();
      }

      try {
        history.replaceState(null, '', '#' + tabId);
      } catch (e) {}
    }
    window.switchDashboardTab = switchDashboardTab;

    // Delegated click listener for tab buttons & book buttons
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab], [data-action="book-new"], #btn-book-new-luggage, #btn-book-first-locker, .btn-book-locker');
      if (!btn) return;
      if (btn.classList.contains('dash-tab-btn') || (btn.hasAttribute('data-tab') && ['my-bookings', 'book', 'gps', 'support'].includes(btn.dataset.tab))) {
        e.preventDefault();
        switchDashboardTab(btn.dataset.tab);
      } else if (btn.closest('[data-action="book-new"], #btn-book-new-luggage, #btn-book-first-locker, .btn-book-locker')) {
        e.preventDefault();
        switchDashboardTab('book');
      }
    });

    // Check if URL specifies tab or tracking ID
    const urlParams = new URLSearchParams(window.location.search);
    const trackIdParam = urlParams.get('id');

    if (window.location.hash === '#gps' || trackIdParam) {
      const gpsTabBtn = document.querySelector('[data-tab="gps"]');
      if (gpsTabBtn) gpsTabBtn.click();
      if (trackIdParam) {
        const trackInp = document.getElementById('track-id');
        if (trackInp) trackInp.value = trackIdParam;
        if (window.HM && window.HM.gps && window.HM.gps.track) {
          setTimeout(() => window.HM.gps.track(trackIdParam), 400);
        }
      }
    }

    
    // Mobile / Click toggle for hover sidebar
    const hoverSidebar = document.getElementById('dash-hover-sidebar');
    const edgeTab = document.querySelector('.sidebar-edge-tab');
    if (edgeTab && hoverSidebar) {
      edgeTab.addEventListener('click', (e) => {
        e.stopPropagation();
        hoverSidebar.classList.toggle('is-open');
      });
      document.addEventListener('click', (e) => {
        if (!hoverSidebar.contains(e.target)) {
          hoverSidebar.classList.remove('is-open');
        }
      });
    }

    // Dynamic Locker Size Selector & Weight Synchronization
    function syncLockerCategoryFromWeight(weight) {
      const kg = parseFloat(weight) || 0;
      let targetSize = 'cabin';
      if (kg <= 8) {
        targetSize = 'backpack'; // Small Backpack (<= 8 kg)
      } else if (kg <= 20) {
        targetSize = 'cabin';    // Medium Cabin (8 - 20 kg)
      } else {
        targetSize = 'large';    // Large Cargo (> 20 kg)
      }
      document.querySelectorAll('.size-card').forEach((c) => {
        c.classList.toggle('selected', c.dataset.lockerSize === targetSize);
      });
    }
    window.syncLockerCategoryFromWeight = syncLockerCategoryFromWeight;

    // Weight input listener: dynamic category switching
    const kgInput = document.getElementById('q-kg');
    if (kgInput) {
      kgInput.addEventListener('input', () => {
        syncLockerCategoryFromWeight(kgInput.value);
      });
      // Initial sync on load
      syncLockerCategoryFromWeight(kgInput.value || 15);
    }

    // Clicking a size card sets corresponding weight and bags, then triggers input event
    document.querySelectorAll('.size-card').forEach((card) => {
      card.addEventListener('click', () => {
        document.querySelectorAll('.size-card').forEach((c) => c.classList.remove('selected'));
        card.classList.add('selected');
        const size = card.dataset.lockerSize;
        const bagsInput = document.getElementById('q-bags');
        const kgInp = document.getElementById('q-kg');
        if (size === 'backpack') {
          if (bagsInput) bagsInput.value = 1;
          if (kgInp) kgInp.value = 7;
        } else if (size === 'cabin') {
          if (bagsInput) bagsInput.value = 2;
          if (kgInp) kgInp.value = 15;
        } else if (size === 'large') {
          if (bagsInput) bagsInput.value = 3;
          if (kgInp) kgInp.value = 28;
        }
        if (kgInp) {
          kgInp.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
    });

    // Quick Location Hotspots (Coimbatore Junction, Airport, Gandhipuram, RS Puram, Tidel Park)
    document.querySelectorAll('[data-quick-loc]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const loc = chip.dataset.quickLoc;
        const dropInput = document.getElementById('q-drop') || document.getElementById('q-to');
        if (dropInput) {
          dropInput.value = loc;
          dropInput.dispatchEvent(new Event('input', { bubbles: true }));
          HM.toast('Drop-off set to ' + loc, 'ok', 1500);
        }
      });
    });

    // -------------------------------------------------------------
    // RAZORPAY PAYMENT GATEWAY
    // -------------------------------------------------------------
    window.payWithRazorpay = async function payWithRazorpay(bookingId) {
      try {
        HM.toast('Initiating Razorpay secure gateway...', 'ok');
        
        // 1. Create order on backend
        const orderData = await HM.api('/payments/create-order', {
          method: 'POST',
          body: { bookingId }
        });

        if (!orderData || !orderData.orderId) {
          throw new Error('Could not create payment order.');
        }

        // If Razorpay SDK is available and key is configured
        if (typeof window.Razorpay === 'function' && orderData.keyId) {
          const options = {
            key: orderData.keyId,
            amount: orderData.amount,
            currency: orderData.currency || 'INR',
            name: 'HoldMate Cloakrooms',
            description: `Payment for Booking ${bookingId}`,
            image: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='16' fill='%230B49C6'/%3E%3Cpath d='M20 30v-6a12 12 0 0 1 24 0v6' fill='none' stroke='%23fff' stroke-width='5' stroke-linecap='round'/%3E%3Crect x='14' y='29' width='36' height='24' rx='6' fill='%23fff'/%3E%3Ccircle cx='32' cy='41' r='4' fill='%230B49C6'/%3E%3C/svg%3E",
            order_id: orderData.orderId.startsWith('order_sim_') ? undefined : orderData.orderId,
            prefill: {
              name: user.name || 'Valued Customer',
              email: user.email || 'customer@holdmate.in',
              contact: user.phone || '9000000009'
            },
            theme: { color: '#0B49C6' },
            handler: async function (response) {
              await verifyPayment(bookingId, response.razorpay_order_id || orderData.orderId, response.razorpay_payment_id || `pay_${Date.now()}`, response.razorpay_signature);
            },
            modal: {
              ondismiss: function () {
                HM.toast('Payment window closed.', 'err');
              }
            }
          };

          try {
            const rzp = new window.Razorpay(options);
            rzp.on('payment.failed', function (resp) {
              HM.toast(resp.error.description || 'Payment was unsuccessful.', 'err');
            });
            rzp.open();
          } catch (sdkErr) {
            promptTestPayment(bookingId, orderData.amount / 100);
          }
        } else {
          promptTestPayment(bookingId, orderData.amount / 100);
        }
      } catch (err) {
        console.error('Payment error:', err);
        HM.toast(err.message || 'Payment initiation failed.', 'err');
      }
    };

    async function promptTestPayment(bookingId, amount) {
      const ok = confirm(`[Razorpay Test Gateway]\nPay ₹${amount} for Booking ${bookingId} via Test UPI / NetBanking?`);
      if (ok) {
        await verifyPayment(bookingId, `order_test_${Date.now()}`, `pay_rzp_mock_${Date.now()}`, 'mock_signature_test');
      }
    }

    async function verifyPayment(bookingId, orderId, paymentId, signature) {
      try {
        HM.toast('Verifying transaction with bank...', 'ok');
        const res = await HM.api('/payments/verify', {
          method: 'POST',
          body: {
            bookingId,
            razorpay_order_id: orderId,
            razorpay_payment_id: paymentId,
            razorpay_signature: signature,
            method: 'upi'
          }
        });

        if (res && res.ok) {
          HM.toast('Payment of ₹' + (res.payment?.ref || 'success') + ' verified!', 'ok');
          if (window.confetti) window.confetti();
          await loadBookings();
        }
      } catch (e) {
        HM.toast('Payment verification failed: ' + e.message, 'err');
      }
    }

    // -------------------------------------------------------------
    // LOAD USER BOOKINGS FROM MONGODB
    // -------------------------------------------------------------
    async function loadBookings() {
      const container = document.getElementById('bookings-list');
      if (!container) return;
      container.innerHTML = '<p class="muted" style="text-align:center;padding:40px 0;">Syncing with MongoDB Atlas...</p>';

      try {
        const res = await HM.api('/bookings', { silent: true }).catch(() => null);
        let bookings = (res && res.bookings) || [];

        // Update Top Stats
        if (bookings.length > 0) {
          const first = bookings[0];
          const statBags = document.getElementById('stat-bags');
          const statLocker = document.getElementById('stat-locker');
          const statPay = document.getElementById('stat-pay');

          if (statBags) statBags.textContent = `${first.bags || 2} Bags (${first.weightKg || 15} kg)`;
          if (statLocker) statLocker.textContent = `Locker ${first.locker || 'B3'} · ${first.vehicle?.code || 'HM-01'}`;
          if (statPay) {
            const isPaid = first.payment && first.payment.status === 'paid';
            statPay.textContent = isPaid ? '✔ All Paid' : `₹${first.price?.total || 180} Pending`;
            statPay.style.color = isPaid ? 'var(--accent-green)' : 'var(--accent-gold)';
          }
        }

        if (bookings.length === 0) {
          container.innerHTML = `
            <div style="text-align:center;padding:50px 0;">
              <div style="font-size:3rem;margin-bottom:12px;">🧳</div>
              <h3 class="h4" style="margin-bottom:6px;">No Active Luggage Bookings</h3>
              <p class="muted small" style="margin-bottom:20px;">Reserve a mobile locker on wheels and travel light in Coimbatore.</p>
              <button type="button" class="btn btn--primary btn-book-locker" id="btn-book-first-locker" data-action="book-new" onclick="window.switchDashboardTab ? window.switchDashboardTab('book') : document.querySelector('[data-tab=book]').click()">+ Book Your First Locker</button>
            </div>`;
          return;
        }

        container.innerHTML = bookings.map((b) => renderBookingCard(b)).join('');
      } catch (e) {
        console.error('Error fetching bookings:', e);
        container.innerHTML = '<p class="muted" style="text-align:center;padding:30px 0;">Unable to connect to bookings database.</p>';
      }
    }

    function renderBookingCard(b) {
      const isPaid = b.payment && b.payment.status === 'paid';
      const status = b.status || 'booked';
      const total = b.price ? b.price.total : 180;
      const handoverOtp = b.handoverOtp || (HM.sessionOtps && HM.sessionOtps[b.bookingId]) || '4821';

      // Status Stepper Calculation
      const stepIndex = {
        booked: 1,
        picked_up: 2,
        in_locker: 3,
        on_the_way: 4,
        arrived: 4,
        delivered: 5
      }[status] || 1;

      return `
        <div class="booking-card ${isPaid ? 'is-paid' : ''}">
          <div class="booking-top">
            <div>
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">
                <span class="b-id">${b.bookingId}</span>
                <span class="pay-badge ${isPaid ? 'paid' : 'pending'}">${isPaid ? '✔ PAID' : 'PENDING PAYMENT'}</span>
              </div>
              <p class="muted small" style="margin:0;">Created: ${new Date(b.createdAt || Date.now()).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</p>
            </div>
            <div style="text-align:right;">
              <div style="font-size:1.6rem;font-weight:800;color:#fff;">₹${total}</div>
              <span class="muted small">${b.serviceType ? b.serviceType.toUpperCase() : 'PICKUP & DROP'}</span>
            </div>
          </div>

          <!-- Stepper -->
          <div class="timeline-steps">
            <div class="t-step ${stepIndex >= 1 ? (stepIndex === 1 ? 'active' : 'done') : ''}">
              <div class="t-dot">${stepIndex > 1 ? '✔' : '1'}</div>
              <span>Confirmed</span>
            </div>
            <div class="t-step ${stepIndex >= 2 ? (stepIndex === 2 ? 'active' : 'done') : ''}">
              <div class="t-dot">${stepIndex > 2 ? '✔' : '2'}</div>
              <span>Dispatched</span>
            </div>
            <div class="t-step ${stepIndex >= 3 ? (stepIndex === 3 ? 'active' : 'done') : ''}">
              <div class="t-dot">${stepIndex > 3 ? '✔' : '3'}</div>
              <span>In Locker</span>
            </div>
            <div class="t-step ${stepIndex >= 4 ? (stepIndex === 4 ? 'active' : 'done') : ''}">
              <div class="t-dot">${stepIndex > 4 ? '✔' : '4'}</div>
              <span>On The Way</span>
            </div>
            <div class="t-step ${stepIndex >= 5 ? 'active' : ''}">
              <div class="t-dot">5</div>
              <span>Delivered</span>
            </div>
          </div>

          <!-- Ticket Info -->
          <div class="ticket-grid">
            <div class="tg-item">
              <span class="k">Pickup Location</span>
              <span class="v">${b.pickup ? b.pickup.name : 'Coimbatore Junction'}</span>
            </div>
            <div class="tg-item">
              <span class="k">Drop-off Destination</span>
              <span class="v">${b.drop ? b.drop.name : 'Coimbatore Airport'}</span>
            </div>
            <div class="tg-item">
              <span class="k">Assigned Locker</span>
              <span class="v" style="color:var(--accent-cyan);">${b.locker || 'B3'} (${b.vehicle ? b.vehicle.code : 'HM-01'})</span>
            </div>
            <div class="tg-item">
              <span class="k">Electronic E-Tag (IoT)</span>
              <span class="v seal" style="display:flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#22c55e;"></span>
                <span>${b.sealNumber || '#HM-20417'} (Active)</span>
              </span>
            </div>
            <div class="tg-item">
              <span class="k">Assigned Delivery Person</span>
              <span class="v">Capt. R. Kumar (+91 9000000002)</span>
            </div>
            <div class="tg-item" style="grid-column: span 2;">
              <span class="k">Secret Handover OTP (Show only at delivery)</span>
              <span class="v otp">${handoverOtp}</span>
            </div>
          </div>

          <!-- Action Buttons -->
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-top:16px;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              ${!isPaid && status !== 'cancelled' ? `
                <button type="button" class="btn-pay-rzp" onclick="payWithRazorpay('${b.bookingId}')">
                  <svg class="ic" style="width:18px;height:18px;"><use href="#i-scale"/></svg>
                  <span>Pay ₹${total} via Razorpay (UPI / Card)</span>
                </button>
              ` : `
                <div style="color:var(--accent-green);font-weight:700;display:flex;align-items:center;gap:6px;font-size:0.9rem;">
                  <span>✔ Paid · Razorpay Ref: ${b.payment?.ref || 'pay_online'}</span>
                </div>
              `}
              <button type="button" class="btn btn--light btn--sm" data-track-booking="${b.bookingId}" onclick="window.trackBooking('${b.bookingId}')">
                <svg class="ic"><use href="#i-target"/></svg>
                <span>Live GPS Radar</span>
              </button>
              <button type="button" class="btn btn--sm" data-whatsapp-booking="${b.bookingId}" onclick="window.openWhatsAppDelivery('${b.bookingId}', '${b.whatsappUrl || ''}')" style="background:#22c55e;color:#fff;font-weight:700;display:inline-flex;align-items:center;gap:6px;border-radius:10px;padding:8px 14px;border:none;cursor:pointer;">
                <span>📲 WhatsApp Delivery &amp; Map</span>
              </button>
            </div>
            ${b.canCancel && status === 'booked' ? `
              <button type="button" class="btn btn--ghost btn--sm" style="color:#ef4444;" onclick="cancelBooking('${b.bookingId}')">Cancel Booking</button>
            ` : ''}
          </div>
        </div>
      `;
    }

    // -------------------------------------------------------------
    // TRACK BOOKING & WHATSAPP ACTIONS (Global & Popup-Safe)
    // -------------------------------------------------------------
    
    window.openWhatsAppDelivery = async function openWhatsAppDelivery(id, precomputedUrl) {
      if (precomputedUrl && precomputedUrl.startsWith('http')) {
        window.open(precomputedUrl, '_blank');
        return;
      }

      // Open new window synchronously on user click to avoid browser popup blockers
      const win = window.open('about:blank', '_blank');
      try {
        if (HM.toast) HM.toast('Fetching WhatsApp delivery notification...', 'ok');
        const res = await HM.api('/bookings/' + encodeURIComponent(id) + '/whatsapp');
        if (res && res.whatsappUrl) {
          if (win) {
            win.location.href = res.whatsappUrl;
          } else {
            window.location.href = res.whatsappUrl;
          }
        } else {
          if (win) win.close();
          if (HM.toast) HM.toast('Could not find WhatsApp details for ' + id, 'err');
        }
      } catch (err) {
        if (win) win.close();
        if (HM.toast) HM.toast('Could not open WhatsApp for ' + id, 'err');
      }
    };

    window.trackBooking = async function trackBooking(id) {
      if (!id) return;
      // 1. Switch to GPS tab
      if (typeof window.switchDashboardTab === 'function') {
        window.switchDashboardTab('gps');
      } else {
        const gpsTab = document.querySelector('.dash-tab-btn[data-tab="gps"]') || document.querySelector('[data-tab="gps"]');
        if (gpsTab) gpsTab.click();
      }

      // 2. Put ID in real GPS input
      const trackInput = document.getElementById('track-id');
      if (trackInput) trackInput.value = id;

      // 3. Trigger tracking in HM.gps
      if (window.HM && window.HM.gps && typeof window.HM.gps.track === 'function') {
        try {
          await window.HM.gps.track(id);
        } catch (e) {
          console.error('GPS track error:', e);
        }
      } else {
        const form = document.getElementById('track-form');
        if (form) {
          form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        }
      }

      // 4. Smooth scroll to GPS tracker
      const gpsSec = document.getElementById('tab-gps');
      if (gpsSec) {
        gpsSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    // Delegated click listener for action buttons
    document.addEventListener('click', (e) => {
      const trackBtn = e.target.closest('[data-track-booking]');
      if (trackBtn) {
        e.preventDefault();
        window.trackBooking(trackBtn.dataset.trackBooking);
        return;
      }
      const waBtn = e.target.closest('[data-whatsapp-booking]');
      if (waBtn) {
        e.preventDefault();
        const id = waBtn.dataset.whatsappBooking;
        window.openWhatsAppDelivery(id);
        return;
      }
    });

    const btnTrack = document.getElementById('btn-track-booking');
    if (btnTrack) {
      btnTrack.addEventListener('click', async () => {
        const id = document.getElementById('track-id-input').value.trim();
        const box = document.getElementById('track-details-box');
        if (!id || !box) return;

        try {
          const res = await HM.api(`/bookings/${encodeURIComponent(id)}`);
          if (res && res.booking) {
            const b = res.booking;
            box.hidden = false;
            box.innerHTML = `
              <div style="background:rgba(11,73,198,0.25);border:1px solid var(--accent-cyan);padding:20px;border-radius:16px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px;">
                  <div>
                    <b style="font-size:1.15rem;color:var(--accent-cyan);font-family:'JetBrains Mono', monospace;">Booking ${b.code || b.bookingId}</b>
                    <span style="margin-left:10px;font-size:0.8rem;background:rgba(34,197,94,0.2);color:#4ade80;border:1px solid rgba(34,197,94,0.4);padding:3px 10px;border-radius:999px;">🏷️ E-TAG ${b.sealNumber || '#HM-20417'} ACTIVE</span>
                  </div>
                  <span class="pay-badge paid">${(b.status || 'active').replace('_', ' ').toUpperCase()}</span>
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:12px;font-size:0.9rem;margin-bottom:16px;">
                  <div><span class="muted small">Vehicle:</span> <b>${b.vehicle ? b.vehicle.code : 'HM-01 (Electric Van)'}</b></div>
                  <div><span class="muted small">Locker Compartment:</span> <b style="color:var(--accent-cyan);">${b.locker || 'B3 (Smart Locked)'}</b></div>
                  <div><span class="muted small">Delivery Person:</span> <b>Capt. R. Kumar (+91 9000000002)</b></div>
                  <div><span class="muted small">Speed &amp; Telemetry:</span> <b>28 km/h · GPS Active</b></div>
                  <div><span class="muted small">Luggage Seal:</span> <b style="color:var(--accent-green);">Tamper Intact (0 Breaches)</b></div>
                  <div><span class="muted small">Estimated Delivery:</span> <b style="color:var(--accent-gold);">~12 minutes</b></div>
                </div>
                <button type="button" class="btn btn--sm" onclick="openWhatsAppDelivery('${b.code || b.bookingId}')" style="background:#22c55e;color:#fff;font-weight:700;display:inline-flex;align-items:center;gap:8px;border-radius:10px;padding:10px 18px;border:none;cursor:pointer;">
                  <span>📲 Send Live Coordinates &amp; Status to WhatsApp</span>
                </button>
              </div>`;
          }
        } catch (e) {
          HM.toast('Could not find active telemetry for ' + id, 'err');
        }
      });
    }

    // Cancel Booking
    window.cancelBooking = async function cancelBooking(id) {
      if (!confirm(`Are you sure you want to cancel booking ${id}? Free cancellation applies before pickup.`)) return;
      try {
        await HM.api(`/bookings/${encodeURIComponent(id)}/cancel`, { method: 'PATCH' });
        HM.toast(`Booking ${id} cancelled.`, 'ok');
        await loadBookings();
      } catch (err) {
        HM.toast(err.message || 'Could not cancel booking.', 'err');
      }
    };

    const btnRefresh = document.getElementById('btn-refresh-bookings');
    if (btnRefresh) btnRefresh.addEventListener('click', loadBookings);

    // Initial load
    await loadBookings();
  });
})();

// Auto-open GPS tab if #gps is in URL
document.addEventListener('DOMContentLoaded', () => {
  if (window.location.hash === '#gps') {
    const btn = document.querySelector('[data-tab="gps"]');
    if (btn) btn.click();
  }
});
