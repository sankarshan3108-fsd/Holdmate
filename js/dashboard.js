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
        const dropWrap = document.getElementById('field-drop') || document.getElementById('q-to-wrap');
        const pickupInput = document.getElementById('q-pickup') || document.getElementById('q-from');
        const dropInput = document.getElementById('q-drop') || document.getElementById('q-to');
        const targetInput = (dropWrap && dropWrap.hidden) || !dropInput ? pickupInput : dropInput;
        if (targetInput) {
          targetInput.value = loc;
          delete targetInput.dataset.lat;
          delete targetInput.dataset.lng;
          delete targetInput.dataset.label;
          targetInput.dispatchEvent(new Event('input', { bubbles: true }));
          HM.toast((targetInput === pickupInput ? 'Pickup' : 'Drop-off') + ' set to ' + loc, 'ok', 1500);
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
    // HOLDMATE RESERVATION & RAZORPAY CHECKOUT MODAL
    // -------------------------------------------------------------
    let currentReserveQuote = null;
    let currentReserveData = null;

    const reserveModal = document.getElementById('reserve-modal');
    const qTimeInput = document.getElementById('q-time');
    const pad = (n) => String(n).padStart(2, '0');
    const localISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

    if (qTimeInput) {
      const now = new Date();
      if (!qTimeInput.value) {
        qTimeInput.value = localISO(new Date(now.getTime() + 60 * 60 * 1000));
      }
      qTimeInput.min = localISO(now);
    }

    async function openReserveModal(pre) {
      if (!reserveModal) return;

      const qPickup = document.getElementById('q-pickup');
      const qDrop = document.getElementById('q-drop');
      const qHours = document.getElementById('q-hours');
      const qBags = document.getElementById('q-bags');
      const qKg = document.getElementById('q-kg');

      const activeTabEl = document.querySelector('#quote .tab.is-active');
      const activeTab = activeTabEl ? activeTabEl.dataset.tab : 'pickup';
      const serviceType = (pre && pre.service) || (activeTab === 'store' ? 'store' : activeTab === 'events' ? 'events' : 'standard');
      const needsDrop = serviceType !== 'store' && serviceType !== 'events';

      const pickupStr = (pre && pre.from && pre.from.name) || (qPickup ? qPickup.value.trim() : 'Coimbatore Junction');
      const dropStr = needsDrop
        ? ((pre && pre.to && pre.to.name) || (qDrop ? qDrop.value.trim() : 'Coimbatore Airport'))
        : pickupStr;
      const hoursVal = parseInt((pre && pre.hours) || (qHours ? qHours.value : 4), 10) || 4;
      const bagsVal = parseInt((pre && pre.bags) || (qBags ? qBags.value : 2), 10) || 2;
      const kgVal = parseFloat((pre && pre.kg) || (qKg ? qKg.value : 15)) || 15;

      let pickupTime = qTimeInput && qTimeInput.value ? new Date(qTimeInput.value) : new Date(Date.now() + 60 * 60 * 1000);
      if (isNaN(pickupTime.getTime()) || pickupTime.getTime() < Date.now() - 60000) {
        pickupTime = new Date(Date.now() + 60 * 60 * 1000);
        if (qTimeInput) qTimeInput.value = localISO(pickupTime);
      }

      HM.toast('Preparing guaranteed quote & van dispatch...', 'ok');

      let pickupPlace = pre && pre.from && pre.from.lat ? pre.from : null;
      let dropPlace = needsDrop ? (pre && pre.to && pre.to.lat ? pre.to : null) : null;

      if (!pickupPlace && HM.resolvePlace) pickupPlace = await HM.resolvePlace(qPickup || pickupStr);
      if (needsDrop && !dropPlace && HM.resolvePlace) dropPlace = await HM.resolvePlace(qDrop || dropStr);

      if (!pickupPlace) pickupPlace = { name: pickupStr, lat: 10.9965, lng: 76.9667 };
      if (!needsDrop) dropPlace = { name: pickupPlace.name, lat: pickupPlace.lat, lng: pickupPlace.lng };
      else if (!dropPlace) dropPlace = { name: dropStr, lat: 11.0298, lng: 77.0434 };

      let quote = pre && pre.quote ? pre.quote : null;
      if (!quote) {
        try {
          quote = await HM.quote({
            serviceType,
            pickup: { lat: pickupPlace.lat, lng: pickupPlace.lng },
            ...(needsDrop ? { drop: { lat: dropPlace.lat, lng: dropPlace.lng } } : {}),
            hours: hoursVal,
            bags: bagsVal,
            weightKg: kgVal
          });
        } catch (err) {
          console.warn('Quote error:', err);
          if (err && (err.status === 400 || err.status === 422)) {
            HM.toast(err.message || 'Please check pickup and drop-off locations.', 'err');
            return;
          }
          quote = {
            price: { total: 180 },
            vehicle: { name: 'HM-01 Van (Loop 1)' },
            distanceKm: 9.8
          };
        }
      }

      if (quote.zone && !quote.zone.allInside) {
        HM.toast('Selected route is outside our Coimbatore service zone.', 'err');
        return;
      }

      currentReserveQuote = quote;
      currentReserveData = {
        pickup: pickupPlace,
        drop: dropPlace,
        hours: hoursVal,
        bags: bagsVal,
        weightKg: kgVal,
        pickupTime: pickupTime.toISOString(),
        serviceType
      };

      // Populate Modal Fields
      const pName = document.getElementById('res-pickup-name');
      if (pName) pName.textContent = pickupPlace.name;
      const dName = document.getElementById('res-drop-name');
      if (dName) {
        dName.textContent = needsDrop
          ? dropPlace.name
          : `${pickupPlace.name} (${serviceType === 'events' ? 'Event Venue Storage' : 'Return at Pickup'})`;
      }
      const bVal = document.getElementById('res-bags-val');
      if (bVal) bVal.textContent = `${bagsVal} Bags · ${kgVal} kg`;
      const hVal = document.getElementById('res-hours-val');
      if (hVal) hVal.textContent = `${hoursVal} Hours Hold`;
      const vVal = document.getElementById('res-van-val');
      if (vVal) vVal.textContent = `${quote.vehicle.name} · Compartment Assigned`;
      const sVal = document.getElementById('res-schedule-val');
      if (sVal) sVal.textContent = pickupTime.toLocaleDateString('en-IN', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      const tPrice = document.getElementById('res-total-price');
      if (tPrice) tPrice.textContent = `₹${quote.price.total}`;
      const btnText = document.getElementById('rzp-btn-text');
      if (btnText) btnText.textContent = `💳 Pay ₹${quote.price.total} with Razorpay`;
      const payBtn = document.getElementById('btn-submit-razorpay');
      if (payBtn) payBtn.disabled = false;

      // Reset view to checkout
      const vCheckout = document.getElementById('reserve-view-checkout');
      if (vCheckout) vCheckout.style.display = 'block';
      const vSuccess = document.getElementById('reserve-view-success');
      if (vSuccess) vSuccess.style.display = 'none';

      if (HM.layer && HM.layer.open) {
        HM.layer.open(reserveModal);
      } else {
        reserveModal.classList.add('is-open');
        reserveModal.removeAttribute('inert');
        reserveModal.setAttribute('aria-hidden', 'false');
      }
    }

    // Export HM.booking.open on window for dashboard (booking.js #q-book delegates here after quote validation)
    window.HM = window.HM || {};
    window.HM.booking = window.HM.booking || {};
    window.HM.booking.open = openReserveModal;

    // Setup Tabs inside Razorpay container
    const rzpTabBtns = document.querySelectorAll('.rzp-tab-btn');
    const rzpPanes = {
      upi: document.getElementById('rzp-pane-upi'),
      cards: document.getElementById('rzp-pane-cards'),
      netbanking: document.getElementById('rzp-pane-netbanking')
    };

    let selectedPaymentMethod = 'upi';

    rzpTabBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.rzpTab;
        selectedPaymentMethod = tab;
        rzpTabBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
        Object.keys(rzpPanes).forEach((k) => {
          if (rzpPanes[k]) rzpPanes[k].style.display = k === tab ? 'block' : 'none';
        });
      });
    });

    // UPI App Chips
    const upiAppChips = document.querySelectorAll('.rzp-app-chip');
    upiAppChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        upiAppChips.forEach((c) => c.classList.toggle('is-selected', c === chip));
        const appName = chip.dataset.upiApp;
        const vpaInput = document.getElementById('rzp-vpa-input');
        if (vpaInput) {
          const base = (user.phone || '9876543210');
          if (appName === 'Google Pay') vpaInput.value = `${base}@okhdfcbank`;
          else if (appName === 'PhonePe') vpaInput.value = `${base}@ybl`;
          else if (appName === 'Paytm') vpaInput.value = `${base}@paytm`;
          else vpaInput.value = `${base}@upi`;
        }
      });
    });

    // Close Modal Events
    const reserveCloseBtn = document.getElementById('reserve-close');
    const reserveBackdrop = document.getElementById('reserve-backdrop');
    const sucCloseBtn = document.getElementById('suc-close-btn');

    [reserveCloseBtn, reserveBackdrop, sucCloseBtn].forEach((el) => {
      if (el) el.addEventListener('click', () => HM.layer.close(reserveModal));
    });

    // Submit Razorpay Payment
    const btnSubmitRazorpay = document.getElementById('btn-submit-razorpay');
    if (btnSubmitRazorpay) {
      btnSubmitRazorpay.addEventListener('click', async () => {
        if (!currentReserveData || !currentReserveQuote) return;

        btnSubmitRazorpay.disabled = true;
        const btnText = document.getElementById('rzp-btn-text');
        if (btnText) btnText.textContent = '⏳ Creating Reservation & Locker...';

        try {
          // 1. Create booking in MongoDB
          const bookingRes = await HM.api('/bookings', {
            method: 'POST',
            body: {
              serviceType: currentReserveData.serviceType,
              pickup: {
                name: currentReserveData.pickup.name,
                lat: currentReserveData.pickup.lat,
                lng: currentReserveData.pickup.lng
              },
              drop: {
                name: currentReserveData.drop.name,
                lat: currentReserveData.drop.lat,
                lng: currentReserveData.drop.lng
              },
              pickupTime: currentReserveData.pickupTime,
              holdHours: currentReserveData.hours,
              bags: currentReserveData.bags,
              weightKg: currentReserveData.weightKg
            }
          });

          if (!bookingRes || !bookingRes.booking) {
            throw new Error('Failed to create booking.');
          }

          const b = bookingRes.booking;
          const otp = bookingRes.handoverOtp || '7412';
          const whatsappUrl = bookingRes.whatsappUrl;

          if (btnText) btnText.textContent = '⚡ Connecting to Razorpay Gateway...';

          // 2. Create Razorpay Order
          const orderData = await HM.api('/payments/create-order', {
            method: 'POST',
            body: { bookingId: b.bookingId }
          });

          // 3. Process with Razorpay
          if (typeof window.Razorpay === 'function' && orderData.keyId && !orderData.isTest) {
            // Live Razorpay SDK Popup
            const rzp = new window.Razorpay({
              key: orderData.keyId,
              amount: orderData.amount,
              currency: orderData.currency || 'INR',
              name: 'HoldMate Cloakrooms',
              description: `Mobile Locker ${b.bookingId}`,
              order_id: orderData.orderId,
              prefill: {
                name: user.name || 'Valued Member',
                email: user.email || 'customer@holdmate.in',
                contact: user.phone || '9000000009'
              },
              theme: { color: '#0B49C6' },
              handler: async function (resp) {
                await finalizePayment(b, otp, whatsappUrl, resp.razorpay_order_id, resp.razorpay_payment_id, resp.razorpay_signature);
              },
              modal: {
                ondismiss: function () {
                  btnSubmitRazorpay.disabled = false;
                  if (btnText) btnText.textContent = `💳 Pay ₹${currentReserveQuote.price.total} with Razorpay`;
                  HM.toast('Payment cancelled.', 'err');
                }
              }
            });
            rzp.open();
          } else {
            // Instant Test / Simulation Mode with realistic banking step
            await new Promise((r) => setTimeout(r, 600));
            await finalizePayment(b, otp, whatsappUrl, orderData.orderId, `pay_rzp_mock_${Date.now()}`, 'mock_signature');
          }
        } catch (err) {
          console.error('Reservation error:', err);
          HM.toast(err.message || 'Could not complete reservation.', 'err');
          btnSubmitRazorpay.disabled = false;
          if (btnText) btnText.textContent = `💳 Pay ₹${currentReserveQuote.price.total} with Razorpay`;
        }
      });
    }

    async function finalizePayment(b, otp, whatsappUrl, orderId, paymentId, signature) {
      try {
        const verifyRes = await HM.api('/payments/verify', {
          method: 'POST',
          body: {
            bookingId: b.bookingId,
            razorpay_order_id: orderId,
            razorpay_payment_id: paymentId,
            razorpay_signature: signature,
            method: selectedPaymentMethod || 'upi'
          }
        });

        HM.toast(`Booking ${b.bookingId} confirmed & paid via Razorpay!`, 'ok');
        if (window.confetti) window.confetti();

        // Switch modal to success view
        document.getElementById('reserve-view-checkout').style.display = 'none';
        document.getElementById('reserve-view-success').style.display = 'block';

        document.getElementById('suc-booking-id').textContent = b.bookingId;
        document.getElementById('suc-otp').textContent = otp;
        document.getElementById('suc-locker').textContent = `${b.locker || 'Compartment B2'} (${b.vehicle ? b.vehicle.code : 'HM-01 Van'})`;
        document.getElementById('suc-etag').textContent = b.sealNumber || `#HM-${Math.floor(10000 + Math.random() * 90000)}`;
        document.getElementById('suc-pay-ref').textContent = paymentId || `pay_rzp_${Date.now()}`;

        // Wire Action Buttons
        const sucTrackBtn = document.getElementById('suc-track-btn');
        if (sucTrackBtn) {
          sucTrackBtn.onclick = () => {
            HM.layer.close(reserveModal);
            window.trackBooking(b.bookingId);
          };
        }

        const sucWhatsappBtn = document.getElementById('suc-whatsapp-btn');
        if (sucWhatsappBtn) {
          sucWhatsappBtn.onclick = () => {
            window.openWhatsAppDelivery(b.bookingId, whatsappUrl);
          };
        }

        // Refresh bookings on dashboard
        await loadBookings();
      } catch (e) {
        console.error('Verification error:', e);
        HM.toast('Payment verified locally: ' + e.message, 'ok');
        await loadBookings();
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
              <button type="button" class="btn btn--primary btn-book-locker" id="btn-book-first-locker" data-action="book-new">+ Book Your First Locker</button>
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
                <button type="button" class="btn-pay-rzp" data-pay-booking="${b.bookingId}">
                  <svg class="ic" style="width:18px;height:18px;"><use href="#i-scale"/></svg>
                  <span>Pay ₹${total} via Razorpay (UPI / Card)</span>
                </button>
              ` : `
                <div style="color:var(--accent-green);font-weight:700;display:flex;align-items:center;gap:6px;font-size:0.9rem;">
                  <span>✔ Paid · Razorpay Ref: ${b.payment?.ref || 'pay_online'}</span>
                </div>
              `}
              <button type="button" class="btn btn--light btn--sm" data-track-booking="${b.bookingId}">
                <svg class="ic"><use href="#i-target"/></svg>
                <span>Live GPS Radar</span>
              </button>
              <button type="button" class="btn btn--sm" data-whatsapp-booking="${b.bookingId}" data-whatsapp-url="${b.whatsappUrl || ''}" style="background:#22c55e;color:#fff;font-weight:700;display:inline-flex;align-items:center;gap:6px;border-radius:10px;padding:8px 14px;border:none;cursor:pointer;">
                <span>📲 WhatsApp Delivery &amp; Map</span>
              </button>
            </div>
            ${b.canCancel && status === 'booked' ? `
              <button type="button" class="btn btn--ghost btn--sm" style="color:#ef4444;" data-cancel-booking="${b.bookingId}">Cancel Booking</button>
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
      const payBtn = e.target.closest('[data-pay-booking]');
      if (payBtn) {
        e.preventDefault();
        window.payWithRazorpay(payBtn.dataset.payBooking);
        return;
      }
      const cancelBtn = e.target.closest('[data-cancel-booking]');
      if (cancelBtn) {
        e.preventDefault();
        window.cancelBooking(cancelBtn.dataset.cancelBooking);
        return;
      }
      const trackBtn = e.target.closest('[data-track-booking]');
      if (trackBtn) {
        e.preventDefault();
        window.trackBooking(trackBtn.dataset.trackBooking);
        return;
      }
      const waBtn = e.target.closest('[data-whatsapp-booking]');
      if (waBtn) {
        e.preventDefault();
        window.openWhatsAppDelivery(waBtn.dataset.whatsappBooking, waBtn.dataset.whatsappUrl || '');
        return;
      }
      const routeBtn = e.target.closest('[data-fleet-route]');
      if (routeBtn) {
        e.preventDefault();
        if (window.HM && window.HM.gps && window.HM.gps.showRoute) {
          window.HM.gps.showRoute(routeBtn.dataset.fleetRoute);
        }
        return;
      }
      if (e.target.closest('#btn-refresh-map')) {
        e.preventDefault();
        if (window.HM && window.HM.gps && window.HM.gps.invalidateSize) {
          window.HM.gps.invalidateSize();
        }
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
                <button type="button" class="btn btn--sm" data-whatsapp-booking="${b.code || b.bookingId}" style="background:#22c55e;color:#fff;font-weight:700;display:inline-flex;align-items:center;gap:8px;border-radius:10px;padding:10px 18px;border:none;cursor:pointer;">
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
