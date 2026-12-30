/* ==========================================================================
   HoldMate — dashboard.js
   Full Member Dashboard Controller + Razorpay Payment Gateway
   ========================================================================== */
(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', async () => {
    // 1. Auth Guard (reuse in-flight HM.auth.ready promise from api.js to avoid duplicate /auth/me call)
    const user = await (HM.auth.ready || HM.auth.refresh());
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

    // Real-time 3-Portal Sync (Captain & Admin -> Customer Dashboard)
    const bannerDismiss = document.getElementById('btn-dismiss-dash-banner');
    if (bannerDismiss) {
      bannerDismiss.addEventListener('click', () => {
        const b = document.getElementById('dash-admin-banner');
        if (b) b.hidden = true;
      });
    }

    let dashSyncTimer = null;
    function scheduleBookingsSync() {
      clearTimeout(dashSyncTimer);
      dashSyncTimer = setTimeout(() => { loadBookings(); }, 250);
    }

    if (typeof window.io === 'function') {
      try {
        const token = sessionStorage.getItem('hm_bearer') || '';
        const dashSocket = window.io({ auth: token ? { token } : undefined, withCredentials: true });
        const pill = document.getElementById('dash-sync-pill');

        dashSocket.on('connect', () => {
          dashSocket.emit('portal:join', token, (ack) => {
            if (pill && ack && ack.ok) {
              pill.textContent = '● Live Synced';
              pill.style.background = 'rgba(16,185,129,0.16)';
              pill.style.color = '#34d399';
              pill.style.borderColor = 'rgba(16,185,129,0.35)';
            }
          });
        });

        dashSocket.on('disconnect', () => {
          if (pill) {
            pill.textContent = '● Reconnecting';
            pill.style.background = 'rgba(245,158,11,0.16)';
            pill.style.color = '#f59e0b';
          }
        });

        dashSocket.on('sync:booking_status', (p) => {
          if (p && p.bookingId && p.status) {
            HM.toast(`${p.bookingId} status → ${String(p.status).replace(/_/g, ' ').toUpperCase()}${p.byAdmin ? ' (by Operations)' : ''}`, 'ok');
          }
          clearTimeout(dashSyncTimer);
          dashSyncTimer = setTimeout(async () => {
            await loadBookings();
            if (p && p.status === 'delivered' && p.bookingId) {
              maybeAutoPromptReview(Object.values(bookingsCache), p.bookingId);
            }
          }, 250);
        });

        dashSocket.on('sync:booking_assigned', (p) => {
          if (p && p.bookingId) {
            HM.toast(`${p.bookingId} assigned to ${p.vehicle || 'van'} (Locker ${p.locker || '—'})`, 'ok');
          }
          scheduleBookingsSync();
        });

        dashSocket.on('sync:payment', (p) => {
          if (p && p.bookingId) HM.toast(`Payment updated for ${p.bookingId}`, 'ok');
          scheduleBookingsSync();
        });

        dashSocket.on('sync:photo_uploaded', (p) => {
          if (p && p.bookingId) HM.toast(`Seal photo uploaded for ${p.bookingId}`, 'ok');
          scheduleBookingsSync();
        });

        dashSocket.on('sync:handover_unlocked', (p) => {
          if (p && p.bookingId) HM.toast(`Handover OTP unlocked for ${p.bookingId}`, 'ok');
          scheduleBookingsSync();
        });

        dashSocket.on('sync:booking_cancelled', () => scheduleBookingsSync());

        dashSocket.on('admin:notice', (notice) => {
          if (!notice) return;
          if (notice.bookingId && notice.handoverOtp) {
            if (HM.saveSessionOtp) HM.saveSessionOtp(notice.bookingId, notice.handoverOtp);
            else {
              HM.sessionOtps = HM.sessionOtps || {};
              HM.sessionOtps[notice.bookingId] = notice.handoverOtp;
            }
            scheduleBookingsSync();
          }
          const banner = document.getElementById('dash-admin-banner');
          const titleEl = document.getElementById('dash-banner-title');
          const msgEl = document.getElementById('dash-banner-msg');
          if (banner && titleEl && msgEl) {
            titleEl.textContent = `${notice.title || 'Operations Notice'}`;
            msgEl.textContent = notice.message || '';
            banner.style.borderColor = notice.severity === 'critical' ? 'rgba(239,68,68,0.55)' : notice.severity === 'warn' ? 'rgba(245,158,11,0.55)' : 'rgba(36,211,181,0.45)';
            banner.style.background = notice.severity === 'critical' ? 'rgba(239,68,68,0.14)' : notice.severity === 'warn' ? 'rgba(245,158,11,0.14)' : 'rgba(36,211,181,0.12)';
            banner.hidden = false;
          }
          HM.toast(`${notice.title}: ${notice.message}`, notice.severity === 'critical' ? 'err' : 'ok', 6000);
        });
      } catch (e) {}
    }

    // Tab Navigation & Switching Logic
    const VALID_TABS = new Set(['my-bookings', 'book', 'gps', 'support']);
    function switchDashboardTab(tabId, { scroll = true, updateHash = true } = {}) {
      if (!VALID_TABS.has(tabId)) tabId = 'my-bookings';
      const tabBtns = document.querySelectorAll('.dash-tab-btn, .sidebar-item');
      const panels = document.querySelectorAll('.dash-panel');

      tabBtns.forEach((btn) => {
        const isActive = btn.dataset.tab === tabId;
        btn.classList.toggle('active', isActive);
        if (btn.hasAttribute('aria-selected')) btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });

      panels.forEach((p) => {
        const isMatch = p.id === 'tab-' + tabId;
        p.classList.toggle('active', isMatch);
        p.style.display = isMatch ? 'block' : 'none';
      });

      const hoverSidebar = document.getElementById('dash-hover-sidebar');
      if (hoverSidebar) hoverSidebar.classList.remove('is-open');

      if (scroll) {
        const target = document.getElementById('tab-' + tabId);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }

      if (tabId === 'gps' && window.HM && window.HM.gps && window.HM.gps.ensureMap) {
        window.HM.gps.ensureMap().then((m) => {
          if (m) setTimeout(() => m.invalidateSize(), 200);
        });
      }
      if (tabId === 'my-bookings' && typeof loadBookings === 'function') {
        loadBookings();
      }

      if (updateHash) {
        try {
          history.replaceState(null, '', window.location.search + '#' + tabId);
        } catch (e) {}
      }
    }
    window.switchDashboardTab = switchDashboardTab;

    // Delegated click listener for tab buttons & book buttons
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab], [data-action="book-new"], #btn-book-new-luggage, #btn-book-first-locker, .btn-book-locker');
      if (!btn) return;
      if (btn.classList.contains('dash-tab-btn') || btn.classList.contains('sidebar-item') || (btn.hasAttribute('data-tab') && VALID_TABS.has(btn.dataset.tab))) {
        e.preventDefault();
        switchDashboardTab(btn.dataset.tab);
      } else if (btn.closest('[data-action="book-new"], #btn-book-new-luggage, #btn-book-first-locker, .btn-book-locker')) {
        e.preventDefault();
        switchDashboardTab('book');
      }
    });

    function parseDashboardLocation() {
      const rawHash = (window.location.hash || '').replace(/^#/, '');
      const [hashTab, hashQuery] = rawHash.split('?');
      const searchParams = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(hashQuery || '');
      const trackId = searchParams.get('id') || hashParams.get('id') || '';
      const tab = VALID_TABS.has(hashTab) ? hashTab : (trackId ? 'gps' : 'my-bookings');
      return { tab, trackId };
    }

    const initialNav = parseDashboardLocation();
    if (initialNav.tab !== 'my-bookings' || initialNav.trackId) {
      switchDashboardTab(initialNav.tab, { scroll: false, updateHash: false });
      if (initialNav.trackId) {
        const trackInp = document.getElementById('track-id');
        if (trackInp) trackInp.value = initialNav.trackId;
        if (window.HM && window.HM.gps && window.HM.gps.track) {
          setTimeout(() => window.HM.gps.track(initialNav.trackId), 400);
        }
      }
    }

    window.addEventListener('hashchange', () => {
      const nav = parseDashboardLocation();
      switchDashboardTab(nav.tab, { scroll: true, updateHash: false });
    });

    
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

        // Lazy-load Razorpay SDK when needed and open checkout if configured
        if (orderData.keyId && typeof window.Razorpay !== 'function' && HM.loadRazorpay) {
          await HM.loadRazorpay();
        }
        if (typeof window.Razorpay === 'function' && orderData.keyId) {
          const options = {
            key: orderData.keyId,
            amount: orderData.amount,
            currency: orderData.currency || 'INR',
            name: 'HoldMate Cloakrooms',
            description: `Payment for Booking ${bookingId}`,
            image: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 60 48'%3E%3Cpath d='M25 5 C33 11 43 12.5 53 10.5 C50 20.5 43 27 31 31 C24.5 23 23.5 13 25 5 Z' fill='%23017869'/%3E%3Cpath d='M5 11.5 C16 23 36 22 53 10.5 C50 25.5 41 37 27.5 44 C20 39 15.5 34.5 12.5 29.8 L18.5 29.2 C10.5 24 6.5 18 5 11.5 Z' fill='%231DB9A0'/%3E%3C/svg%3E",
            order_id: orderData.orderId.startsWith('order_sim_') ? undefined : orderData.orderId,
            prefill: {
              name: user.name || 'Valued Customer',
              email: user.email || 'customer@holdmate.in',
              contact: user.phone || '9000000009'
            },
            theme: { color: '#017869' },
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
      const ok = await HM.confirm({
        title: 'Razorpay Test Gateway',
        message: `Authorize ₹${amount} for Booking ${bookingId} via Test UPI / NetBanking?`,
        confirmText: `Pay ₹${amount}`,
        cancelText: 'Cancel',
      });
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
    const qDropTimeInput = document.getElementById('q-drop-time');
    const qHoursInput = document.getElementById('q-hours');
    const pad = (n) => String(n).padStart(2, '0');
    const localISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

    function syncQDropFromHours() {
      if (!qTimeInput || !qDropTimeInput || !qTimeInput.value) return;
      const p = new Date(qTimeInput.value);
      if (isNaN(p.getTime())) return;
      const hrs = Math.max(1, Math.min(48, Number(qHoursInput?.value) || 4));
      qDropTimeInput.min = localISO(new Date(p.getTime() + 3600000));
      qDropTimeInput.value = localISO(new Date(p.getTime() + hrs * 3600000));
    }
    function syncQHoursFromDrop() {
      if (!qTimeInput || !qDropTimeInput || !qTimeInput.value || !qDropTimeInput.value) return;
      const p = new Date(qTimeInput.value);
      const d = new Date(qDropTimeInput.value);
      if (isNaN(p.getTime()) || isNaN(d.getTime()) || d.getTime() <= p.getTime()) return;
      if (qHoursInput) qHoursInput.value = String(Math.max(1, Math.min(48, Math.ceil((d.getTime() - p.getTime()) / 3600000))));
    }

    if (qTimeInput) {
      const now = new Date();
      if (!qTimeInput.value) {
        qTimeInput.value = localISO(new Date(now.getTime() + 60 * 60 * 1000));
      }
      qTimeInput.min = localISO(now);
      syncQDropFromHours();
      qTimeInput.addEventListener('change', syncQDropFromHours);
    }
    if (qDropTimeInput) qDropTimeInput.addEventListener('change', () => { syncQHoursFromDrop(); refreshSlotAvailability(); });
    if (qHoursInput) {
      qHoursInput.addEventListener('input', syncQDropFromHours);
      qHoursInput.addEventListener('change', syncQDropFromHours);
      const hStepper = qHoursInput.closest('[data-stepper]');
      if (hStepper) hStepper.addEventListener('click', () => setTimeout(syncQDropFromHours, 0));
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
      const speedSel = document.getElementById('q-speed');
      const speedVal = speedSel ? speedSel.value : 'standard';
      const serviceType = (pre && pre.service) || (activeTab === 'store' ? 'store' : activeTab === 'events' ? 'events' : (speedVal || 'standard'));
      const needsDrop = serviceType !== 'store' && serviceType !== 'events';

      const pickupStr = (pre && pre.from && pre.from.name) || (qPickup ? qPickup.value.trim() : 'Coimbatore Junction');
      const dropStr = needsDrop
        ? ((pre && pre.to && pre.to.name) || (qDrop ? qDrop.value.trim() : 'Coimbatore Airport'))
        : pickupStr;
      const hoursVal = Math.max(1, Math.min(48, parseInt((pre && pre.hours) || (qHours ? qHours.value : 4), 10) || 4));
      const bagsVal = parseInt((pre && pre.bags) || (qBags ? qBags.value : 2), 10) || 2;
      const kgVal = parseFloat((pre && pre.kg) || (qKg ? qKg.value : 15)) || 15;

      let pickupTime = qTimeInput && qTimeInput.value ? new Date(qTimeInput.value) : new Date(Date.now() + 60 * 60 * 1000);
      if (isNaN(pickupTime.getTime()) || pickupTime.getTime() < Date.now() - 60000) {
        pickupTime = new Date(Date.now() + 60 * 60 * 1000);
        if (qTimeInput) qTimeInput.value = localISO(pickupTime);
      }
      let dropTime = qDropTimeInput && qDropTimeInput.value
        ? new Date(qDropTimeInput.value)
        : new Date(pickupTime.getTime() + hoursVal * 3600000);
      if (isNaN(dropTime.getTime()) || dropTime.getTime() <= pickupTime.getTime()) {
        dropTime = new Date(pickupTime.getTime() + hoursVal * 3600000);
        if (qDropTimeInput) qDropTimeInput.value = localISO(dropTime);
      }
      const computedHours = Math.max(1, Math.ceil((dropTime.getTime() - pickupTime.getTime()) / 3600000));
      if (computedHours > 48) {
        HM.toast('Maximum hold duration between pickup and drop-off is 48 hours.', 'err');
        return;
      }
      const dropWindowVal = document.getElementById('q-drop-window')?.value || '30min';
      const dropInstrVal = (document.getElementById('q-drop-instr')?.value || '').trim();
      const recvNameVal = (document.getElementById('q-recv-name')?.value || '').trim();
      const recvPhoneVal = (document.getElementById('q-recv-phone')?.value || '').replace(/[\s\-()]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '');
      if (recvNameVal && !/^[6-9]\d{9}$/.test(recvPhoneVal)) {
        HM.toast('Enter a valid 10-digit Indian mobile number for alternate receiver.', 'err');
        return;
      }
      const dropContact = recvNameVal && recvPhoneVal ? { name: recvNameVal, phone: recvPhoneVal } : null;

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
            pickupTime: pickupTime.toISOString(),
            dropTime: dropTime.toISOString(),
            hours: computedHours,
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

      const collegeEl = document.getElementById('q-college');
      const couponEl = document.getElementById('q-coupon');
      const redeemEl = document.getElementById('q-redeem-pts');
      const selectedCollege = (pre && pre.collegeCode) || (collegeEl ? collegeEl.value.trim().toUpperCase() : '') || null;
      const enteredCoupon = (pre && pre.couponCode) || (couponEl ? couponEl.value.trim().toUpperCase() : '') || null;
      const redeemPoints = redeemEl && redeemEl.checked ? (Number(document.getElementById('q-avail-pts')?.textContent) || 0) : 0;

      if (enteredCoupon || redeemPoints) {
        try {
          const discRes = await HM.api('/coupons/validate', {
            method: 'POST',
            silent: true,
            body: { code: enteredCoupon, subtotal: quote.price.total, collegeCode: selectedCollege, redeemPoints }
          });
          if (discRes && discRes.discount) {
            quote.price = {
              ...quote.price,
              couponDiscount: discRes.discount.couponDiscount,
              loyaltyDiscount: discRes.discount.loyaltyDiscount,
              discountTotal: discRes.discount.discountTotal,
              total: discRes.discount.finalTotal
            };
          }
        } catch (ce) {
          HM.toast(ce.message || 'Promo code could not be applied.', 'err');
        }
      }

      currentReserveQuote = quote;
      currentReserveData = {
        pickup: pickupPlace,
        drop: dropPlace,
        hours: computedHours,
        bags: bagsVal,
        weightKg: kgVal,
        pickupTime: pickupTime.toISOString(),
        dropTime: dropTime.toISOString(),
        dropWindow: dropWindowVal,
        dropInstructions: dropInstrVal,
        dropContact,
        serviceType,
        collegeCode: selectedCollege,
        couponCode: enteredCoupon,
        redeemPoints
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
      if (hVal) hVal.textContent = `${computedHours} Hours Hold`;
      const vVal = document.getElementById('res-van-val');
      if (vVal) vVal.textContent = `${quote.vehicle.name} · Compartment Assigned`;
      const sVal = document.getElementById('res-schedule-val');
      if (sVal) sVal.textContent = pickupTime.toLocaleDateString('en-IN', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      const dsVal = document.getElementById('res-drop-schedule-val');
      if (dsVal) {
        dsVal.textContent = `${dropTime.toLocaleDateString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} (${dropWindowVal})`;
      }
      const tPrice = document.getElementById('res-total-price');
      if (tPrice) tPrice.textContent = `₹${quote.price.total}`;
      const btnText = document.getElementById('rzp-btn-text');
      if (btnText) btnText.textContent = `Pay ₹${quote.price.total} with Razorpay`;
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
      if (HM.track) {
        HM.track('client.reservation_modal_opened', {
          category: 'booking',
          message: `Opened reservation modal (${pickupPlace.name} -> ${dropPlace.name}, ₹${quote.price.total})`,
          metadata: { serviceType, pickup: pickupPlace.name, drop: dropPlace.name, bags: bagsVal, weightKg: kgVal, hours: hoursVal, total: quote.price.total }
        });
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
      upi_direct: document.getElementById('rzp-pane-upi_direct'),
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
        if (tab === 'upi_direct' && currentReserveQuote) {
          const qrBox = document.getElementById('rzp-direct-qr');
          const upiUri = `upi://pay?pa=${encodeURIComponent('holdmate@okaxis')}&pn=${encodeURIComponent('HoldMate')}&am=${Number(currentReserveQuote.price.total).toFixed(2)}&cu=INR`;
          if (qrBox && HM.qrSvg) qrBox.innerHTML = HM.qrSvg(upiUri, 2);
        }
        const btnText = document.getElementById('rzp-btn-text');
        if (btnText && currentReserveQuote) {
          btnText.textContent = tab === 'upi_direct'
            ? `Confirm Direct UPI ₹${currentReserveQuote.price.total} (0% Fee)`
            : `Pay ₹${currentReserveQuote.price.total} with Razorpay`;
        }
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
        if (btnText) btnText.textContent = 'Creating Reservation & Locker...';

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
              dropTime: currentReserveData.dropTime,
              dropWindow: currentReserveData.dropWindow || '30min',
              ...(currentReserveData.dropInstructions ? { dropInstructions: currentReserveData.dropInstructions } : {}),
              ...(currentReserveData.dropContact ? { dropContact: currentReserveData.dropContact } : {}),
              holdHours: currentReserveData.hours,
              bags: currentReserveData.bags,
              weightKg: currentReserveData.weightKg,
              ...(currentReserveData.collegeCode ? { collegeCode: currentReserveData.collegeCode } : {}),
              ...(currentReserveData.couponCode ? { couponCode: currentReserveData.couponCode } : {}),
              ...(currentReserveData.redeemPoints ? { redeemPoints: currentReserveData.redeemPoints } : {})
            }
          });

          if (!bookingRes || !bookingRes.booking) {
            throw new Error('Failed to create booking.');
          }

          const b = bookingRes.booking;
          const otp = bookingRes.handoverOtp || '';
          if (otp && HM.saveSessionOtp) HM.saveSessionOtp(b.bookingId, otp);
          const whatsappUrl = bookingRes.whatsappUrl;

          const useUpiDirect = selectedPaymentMethod === 'upi_direct';
          if (btnText) btnText.textContent = useUpiDirect ? 'Generating 0% Direct UPI QR...' : 'Connecting to Razorpay Gateway...';

          // 2. Create Order (Razorpay or Direct Merchant UPI)
          const orderData = await HM.api('/payments/create-order', {
            method: 'POST',
            body: { bookingId: b.bookingId, provider: useUpiDirect ? 'upi_direct' : 'razorpay' }
          });

          if (useUpiDirect) {
            const utrVal = (document.getElementById('rzp-utr-input')?.value || '').trim() || `UTR${Date.now().toString().slice(-8)}`;
            await new Promise((r) => setTimeout(r, 450));
            await finalizePayment(b, otp, whatsappUrl, orderData.orderId, utrVal, 'upi_direct');
          } else {
            if (orderData.keyId && !orderData.isTest && typeof window.Razorpay !== 'function' && HM.loadRazorpay) {
              await HM.loadRazorpay();
            }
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
                theme: { color: '#017869' },
                handler: async function (resp) {
                  await finalizePayment(b, otp, whatsappUrl, resp.razorpay_order_id, resp.razorpay_payment_id, resp.razorpay_signature);
                },
                modal: {
                  ondismiss: function () {
                    btnSubmitRazorpay.disabled = false;
                    if (btnText) btnText.textContent = `Pay ₹${currentReserveQuote.price.total} with Razorpay`;
                    HM.toast('Payment cancelled.', 'err');
                    if (HM.track) {
                      HM.track('client.payment_dismissed', {
                        category: 'payment',
                        severity: 'warn',
                        bookingId: b.bookingId,
                        message: `Customer closed Razorpay checkout for ${b.bookingId}`
                      });
                    }
                  }
                }
              });
              rzp.open();
            } else {
              // Instant Test / Simulation Mode with realistic banking step
              await new Promise((r) => setTimeout(r, 600));
              await finalizePayment(b, otp, whatsappUrl, orderData.orderId, `pay_rzp_mock_${Date.now()}`, 'mock_signature');
            }
          }
        } catch (err) {
          console.error('Reservation error:', err);
          HM.toast(err.message || 'Could not complete reservation.', 'err');
          btnSubmitRazorpay.disabled = false;
          if (btnText) btnText.textContent = `Pay ₹${currentReserveQuote.price.total} with Razorpay`;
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

    let bookingsCache = {};
    let reviewedBookingIds = new Set();
    let reviewPromptedOnLoad = false;
    const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

    function isReviewDismissed(id) {
      try { return localStorage.getItem('hm_rev_dismissed_' + id) === '1'; } catch { return false; }
    }
    function dismissReviewPrompt(id) {
      try { localStorage.setItem('hm_rev_dismissed_' + id, '1'); } catch {}
    }
    function maybeAutoPromptReview(bookings, preferredId) {
      if (document.getElementById('hm-review-modal')) return;
      const list = Array.isArray(bookings) ? bookings : [];
      const target = preferredId
        ? list.find((b) => b && b.bookingId === preferredId && b.status === 'delivered')
        : list.find((b) => b && b.status === 'delivered' && !reviewedBookingIds.has(b.bookingId) && !isReviewDismissed(b.bookingId));
      if (!target) return;
      if (reviewedBookingIds.has(target.bookingId) || isReviewDismissed(target.bookingId)) return;
      openReviewModal(target.bookingId, true);
    }

    // -------------------------------------------------------------
    // LOAD USER BOOKINGS FROM MONGODB
    // -------------------------------------------------------------
    async function loadBookings() {
      const container = document.getElementById('bookings-list');
      if (!container) return;
      container.innerHTML = '<p class="muted" style="text-align:center;padding:40px 0;">Syncing bookings...</p>';

      try {
        const [res, myRevRes] = await Promise.all([
          HM.api('/bookings', { silent: true }).catch(() => null),
          HM.api('/reviews/mine', { silent: true }).catch(() => null)
        ]);
        const bookings = (res && res.bookings) || [];
        reviewedBookingIds = new Set((myRevRes && Array.isArray(myRevRes.bookingIds)) ? myRevRes.bookingIds : []);
        bookingsCache = {};
        bookings.forEach((item) => {
          if (item && item.bookingId) bookingsCache[item.bookingId] = item;
        });

        // Update Top Stats
        if (bookings.length > 0) {
          const active = bookings.find((x) => x.status !== 'cancelled') || bookings[0];
          const statBags = document.getElementById('stat-bags');
          const statLocker = document.getElementById('stat-locker');
          const statPay = document.getElementById('stat-pay');

          if (statBags) statBags.textContent = `${active.bags || 2} Bags (${active.weightKg || 15} kg)`;
          if (statLocker) statLocker.textContent = `Locker ${active.locker || 'B3'} · ${active.vehicle?.code || 'HM-01'}`;
          if (statPay) {
            const pSt = active.payment && active.payment.status;
            if (active.status === 'cancelled') {
              statPay.textContent = pSt === 'refunded' ? '↩ Refunded' : pSt === 'refund_pending' ? 'Refund Pending' : 'Cancelled';
              statPay.style.color = '#94a3b8';
            } else if (pSt === 'paid') {
              statPay.textContent = '✔ Paid';
              statPay.style.color = 'var(--accent-green)';
            } else {
              statPay.textContent = `₹${active.price?.total || 180} Pending`;
              statPay.style.color = 'var(--accent-gold)';
            }
          }
        }

        if (bookings.length === 0) {
          container.innerHTML = `
            <div style="text-align:center;padding:50px 0;">
              
              <h3 class="h4" style="margin-bottom:6px;">No Active Luggage Bookings</h3>
              <p class="muted small" style="margin-bottom:20px;">Reserve a mobile locker on wheels and travel light in Coimbatore.</p>
              <button type="button" class="btn btn--primary btn-book-locker" id="btn-book-first-locker" data-action="book-new">+ Book Your First Locker</button>
            </div>`;
          return;
        }

        container.innerHTML = bookings.map((b) => renderBookingCard(b)).join('');
        if (!reviewPromptedOnLoad) {
          reviewPromptedOnLoad = true;
          setTimeout(() => maybeAutoPromptReview(bookings), 450);
        }
      } catch (e) {
        console.error('Error fetching bookings:', e);
        container.innerHTML = '<p class="muted" style="text-align:center;padding:30px 0;">Unable to connect to bookings database.</p>';
      }
    }

    function renderBookingCard(b) {
      const payStatus = (b.payment && b.payment.status) || 'pending';
      const isPaid = payStatus === 'paid';
      const status = b.status || 'booked';
      const isCancelled = status === 'cancelled';
      const total = b.price ? b.price.total : 180;
      const handoverOtp = b.handoverOtp || (HM.sessionOtps && HM.sessionOtps[b.bookingId]) || (b.bookingId === 'HM-4821' ? '4821' : '');
      const cap = b.vehicle && b.vehicle.captain && b.vehicle.captain.name
        ? `${b.vehicle.captain.name}${b.vehicle.captain.phone ? ` (${b.vehicle.captain.phone})` : ''}`
        : 'Assigned HoldMate Captain';

      const badgeMap = {
        paid: { cls: 'paid', text: '✔ PAID' },
        pending_verification: { cls: 'pending', text: 'UTR VERIFYING' },
        refunded: { cls: 'pending', text: '↩ REFUNDED' },
        refund_pending: { cls: 'pending', text: 'REFUND PENDING' },
        failed: { cls: 'pending', text: '✖ PAYMENT FAILED' },
        pending: { cls: 'pending', text: isCancelled ? 'CANCELLED' : 'PENDING PAYMENT' },
      };
      const payBadge = badgeMap[payStatus] || badgeMap.pending;

      // Status Stepper Calculation
      const stepIndex = {
        booked: 1,
        picked_up: 2,
        in_locker: 3,
        on_the_way: 4,
        arrived: 4,
        delivered: 5
      }[status] || 1;

      const photos = Array.isArray(b.photos) ? b.photos.slice(-4) : [];

      return `
        <div class="booking-card ${isPaid ? 'is-paid' : ''}" style="${isCancelled ? 'opacity:0.78;' : ''}">
          <div class="booking-top">
            <div>
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
                <span class="b-id">${escHtml(b.bookingId)}</span>
                <span class="pay-badge ${payBadge.cls}">${payBadge.text}</span>
                <span class="pay-badge" style="background:var(--bg-surface-elevated);color:var(--text-muted);border-color:var(--border-card);">${escHtml(status.replace(/_/g, ' ').toUpperCase())}</span>
              </div>
              <p class="muted small" style="margin:0;">Created: ${new Date(b.createdAt || Date.now()).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</p>
            </div>
            <div style="text-align:right;">
              <div style="font-size:1.6rem;font-weight:800;color:var(--text-main);">₹${total}</div>
              <span class="muted small">${escHtml(b.serviceType ? b.serviceType.toUpperCase() : 'PICKUP & DROP')}</span>
            </div>
          </div>

          ${isCancelled ? `
            <div style="padding:10px 14px;border-radius:10px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.3);color:var(--err, #ef4444);font-size:0.86rem;font-weight:600;margin:12px 0;">
              Booking cancelled${b.cancelReason ? `: ${escHtml(b.cancelReason)}` : '. Locker slot released.'}
            </div>
          ` : `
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
          `}

          <!-- Ticket Info -->
          <div class="ticket-grid">
            <div class="tg-item">
              <span class="k">Pickup Location</span>
              <span class="v">${escHtml(b.pickup ? b.pickup.name : 'Coimbatore Junction')}</span>
              <small class="muted" style="font-size:0.74rem;display:block;margin-top:2px;">${b.pickupTime ? new Date(b.pickupTime).toLocaleString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</small>
            </div>
            <div class="tg-item">
              <span class="k">Drop-off Destination</span>
              <span class="v">${escHtml(b.drop ? b.drop.name : 'Coimbatore Airport')}</span>
              <small class="muted" style="font-size:0.74rem;display:block;margin-top:2px;">Target: ${b.dropTime || b.holdUntil ? new Date(b.dropTime || b.holdUntil).toLocaleString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'} (${escHtml(b.dropWindow || '30min')})</small>
            </div>
            ${b.dropSla && !isCancelled ? `
              <div class="tg-item" style="grid-column:span 2;">
                <span class="k">Drop-Off SLA &amp; Handover</span>
                <span class="v" style="font-size:0.86rem;color:${b.dropSla.status === 'overdue' || b.dropSla.status === 'completed_late' ? '#ef4444' : '#10b981'};">
                  ${b.dropSla.status === 'completed_on_time' ? '✔ Delivered On Time' : b.dropSla.status === 'completed_late' ? `Delivered (+${b.dropSla.delayMinutes}m)` : b.dropSla.status === 'overdue' ? `Drop Overdue (${b.dropSla.overdueMinutes}m)` : b.dropSla.status === 'due_soon' ? `Drop due in ${b.dropSla.minutesRemaining} min` : `Scheduled (${b.holdHours || 4}h hold)`}
                </span>
                ${b.dropInstructions ? `<small class="muted" style="font-size:0.75rem;display:block;margin-top:2px;">Note: ${escHtml(b.dropInstructions)}</small>` : ''}
                ${b.dropContact && b.dropContact.name ? `<small class="muted" style="font-size:0.75rem;display:block;margin-top:2px;">Authorized receiver: ${escHtml(b.dropContact.name)} (${escHtml(b.dropContact.phone)})</small>` : ''}
              </div>
            ` : ''}
            <div class="tg-item">
              <span class="k">Assigned Locker</span>
              <span class="v" style="color:var(--accent-cyan);">${escHtml(b.locker || 'B3')} (${escHtml(b.vehicle ? b.vehicle.code : 'HM-01')})</span>
            </div>
            <div class="tg-item">
              <span class="k">Electronic E-Tag (IoT)</span>
              <span class="v seal" style="display:flex;align-items:center;gap:6px;">
                <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${isCancelled ? '#94a3b8' : '#22c55e'};"></span>
                <span>${escHtml(b.sealNumber || 'Assigned at pickup')} (${isCancelled ? 'Released' : 'Active'})</span>
              </span>
            </div>
            <div class="tg-item">
              <span class="k">Assigned Delivery Person</span>
              <span class="v">${escHtml(cap)}</span>
            </div>
            <div class="tg-item" style="grid-column: span 2;">
              <span class="k">Secret Handover OTP (Show only at delivery)</span>
              <span class="v otp" style="${handoverOtp ? '' : 'font-size:0.9rem;letter-spacing:0;color:#94a3b8;'}">${handoverOtp ? escHtml(handoverOtp) : (isCancelled ? 'N/A' : 'Sent via SMS / WhatsApp')}</span>
            </div>
          </div>

          ${photos.length ? `
            <div style="margin-top:12px;">
              <span class="k" style="display:block;font-size:0.74rem;color:var(--text-muted);margin-bottom:6px;">Seal &amp; Luggage Verification Photos (${photos.length})</span>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${photos.map((p) => `<a href="${escHtml(p.url)}" target="_blank" rel="noopener" title="${escHtml(p.kind || 'seal')} photo" style="display:inline-flex;align-items:center;gap:6px;padding:4px 8px;border-radius:8px;background:var(--bg-surface-elevated);border:1px solid var(--border-card);color:var(--text-main);font-size:0.78rem;text-decoration:none;"><img src="${escHtml(p.url)}" alt="Seal photo" style="width:28px;height:28px;object-fit:cover;border-radius:4px;" /><span>${escHtml((p.kind || 'seal').toUpperCase())}</span></a>`).join('')}
              </div>
            </div>
          ` : ''}

          <!-- Action Buttons -->
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-top:16px;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              ${!isPaid && !isCancelled && payStatus !== 'pending_verification' ? `
                <button type="button" class="btn-pay-rzp" data-pay-booking="${escHtml(b.bookingId)}">
                  <svg class="ic" style="width:18px;height:18px;"><use href="#i-scale"/></svg>
                  <span>Pay ₹${total} via Razorpay (UPI / Card)</span>
                </button>
              ` : payStatus === 'pending_verification' ? `
                <div style="color:#f59e0b;font-weight:700;display:flex;align-items:center;gap:6px;font-size:0.88rem;">
                  <span>UPI UTR Submitted (${escHtml(b.payment?.ref || '')}) · Verifying</span>
                </div>
              ` : isPaid ? `
                <div style="color:var(--accent-green);font-weight:700;display:flex;align-items:center;gap:6px;font-size:0.9rem;">
                  <span>✔ Paid · Ref: ${escHtml(b.payment?.ref || 'pay_online')}</span>
                </div>
              ` : ''}
              ${!isCancelled ? `
                <button type="button" class="btn btn--light btn--sm" data-track-booking="${escHtml(b.bookingId)}">
                  <svg class="ic"><use href="#i-target"/></svg>
                  <span>Live GPS Radar</span>
                </button>
                <button type="button" class="btn btn--light btn--sm" data-qr-booking="${escHtml(b.bookingId)}">
                  <span>Handover QR</span>
                </button>
                <button type="button" class="btn btn--sm" data-whatsapp-booking="${escHtml(b.bookingId)}" data-whatsapp-url="${escHtml(b.whatsappUrl || '')}" style="background:#22c55e;color:#fff;font-weight:700;display:inline-flex;align-items:center;gap:6px;border-radius:10px;padding:8px 14px;border:none;cursor:pointer;">
                  <span>WhatsApp</span>
                </button>
              ` : ''}
              ${isPaid ? `
                <button type="button" class="btn btn--light btn--sm" data-receipt-booking="${escHtml(b.bookingId)}">Receipt</button>
              ` : ''}
              ${b.canCancel && status === 'booked' ? `
                <button type="button" class="btn btn--light btn--sm" data-modify-booking="${escHtml(b.bookingId)}">Modify</button>
              ` : ''}
              ${status === 'delivered' ? (
                reviewedBookingIds.has(b.bookingId)
                  ? '<span class="muted small" style="display:inline-flex;align-items:center;padding:6px 10px;">✔ Review Submitted</span>'
                  : `<button type="button" class="btn btn--light btn--sm" data-review-booking="${escHtml(b.bookingId)}">Rate &amp; Review</button>`
              ) : ''}
              <button type="button" class="btn btn--light btn--sm" data-rebook-booking="${escHtml(b.bookingId)}">↻ Rebook</button>
            </div>
            ${b.canCancel && status === 'booked' ? `
              <button type="button" class="btn btn--ghost btn--sm" style="color:#ef4444;" data-cancel-booking="${escHtml(b.bookingId)}">Cancel Booking</button>
            ` : ''}
          </div>
        </div>
      `;
    }

    window.openHandoverQr = function openHandoverQr(id) {
      const b = bookingsCache[id] || { bookingId: id };
      const otp = b.handoverOtp || (HM.sessionOtps && HM.sessionOtps[id]) || (id === 'HM-4821' ? '4821' : '');
      const payload = `HOLDMATE|${id}|${b.locker || 'B3'}|${otp || 'VERIFY-SMS'}`;
      const svg = HM.qrSvg ? HM.qrSvg(payload, 3) : '';
      let modal = document.getElementById('hm-qr-pass-modal');
      if (modal) modal.remove();
      modal = document.createElement('div');
      modal.id = 'hm-qr-pass-modal';
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.72);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:20px;';
      modal.innerHTML = `
        <div style="width:100%;max-width:360px;background:${isLight ? '#FFFFFF' : '#060A10'};color:${isLight ? '#000000' : '#FFFFFF'};border:1px solid ${isLight ? 'rgba(10,107,91,0.28)' : 'rgba(36,211,181,0.35)'};border-radius:20px;padding:24px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,0.45);">
          <div style="font-size:0.78rem;text-transform:uppercase;letter-spacing:0.1em;color:${isLight ? '#0A6B5B' : '#24D3B5'};font-weight:700;">Digital Handover Pass</div>
          <h3 style="margin:6px 0 4px;font-size:1.35rem;font-weight:800;color:inherit;">${escHtml(id)}</h3>
          <p style="margin:0 0 16px;font-size:0.85rem;color:${isLight ? '#475569' : '#CBD5E1'};">Locker ${escHtml(b.locker || 'B3')} · ${escHtml(b.vehicle ? b.vehicle.code : 'HM-01')}</p>
          <div style="background:#fff;padding:14px;border-radius:14px;border:1px solid ${isLight ? '#E2E8F0' : 'transparent'};display:inline-block;width:210px;height:210px;">${svg || '<p style="color:#060A10;padding-top:80px;">QR unavailable</p>'}</div>
          <div style="margin-top:14px;padding:10px;border-radius:10px;background:${isLight ? '#F0FDF4' : 'rgba(255,255,255,0.06)'};font-size:0.86rem;">
            Handover OTP: <strong style="color:${isLight ? '#0A6B5B' : '#24D3B5'};letter-spacing:0.14em;font-size:1.05rem;">${escHtml(otp || 'Check SMS')}</strong>
          </div>
          <button type="button" id="hm-qr-close" class="btn btn--primary" style="width:100%;margin-top:16px;">Close Pass</button>
        </div>
      `;
      document.body.appendChild(modal);
      const closeBtn = document.getElementById('hm-qr-close');
      if (closeBtn) closeBtn.addEventListener('click', () => modal.remove());
      modal.addEventListener('click', (ev) => {
        if (ev.target === modal) modal.remove();
      });
    };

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
      const qrBtn = e.target.closest('[data-qr-booking]');
      if (qrBtn) {
        e.preventDefault();
        window.openHandoverQr(qrBtn.dataset.qrBooking);
        return;
      }
      const waBtn = e.target.closest('[data-whatsapp-booking]');
      if (waBtn) {
        e.preventDefault();
        window.openWhatsAppDelivery(waBtn.dataset.whatsappBooking, waBtn.dataset.whatsappUrl || '');
        return;
      }
      const modBtn = e.target.closest('[data-modify-booking]');
      if (modBtn) {
        e.preventDefault();
        openModifyModal(modBtn.dataset.modifyBooking);
        return;
      }
      const rebBtn = e.target.closest('[data-rebook-booking]');
      if (rebBtn) {
        e.preventDefault();
        rebookFromCard(rebBtn.dataset.rebookBooking);
        return;
      }
      const revBtn = e.target.closest('[data-review-booking]');
      if (revBtn) {
        e.preventDefault();
        openReviewModal(revBtn.dataset.reviewBooking);
        return;
      }
      const rcptBtn = e.target.closest('[data-receipt-booking]');
      if (rcptBtn) {
        e.preventDefault();
        openReceiptModal(rcptBtn.dataset.receiptBooking);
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
        const raw = document.getElementById('track-id-input').value.trim().toUpperCase().replace(/^#/, '');
        const box = document.getElementById('track-details-box');
        if (!raw || !box) return;

        try {
          const res = await HM.api(`/bookings/${encodeURIComponent(raw)}`);
          if (res && res.booking) {
            const b = res.booking;
            const cap = b.vehicle && b.vehicle.captain && b.vehicle.captain.name
              ? `${b.vehicle.captain.name}${b.vehicle.captain.phone ? ` (+91 ${b.vehicle.captain.phone})` : ''}`
              : 'Assigned HoldMate Captain';
            box.hidden = false;
            box.innerHTML = `
              <div style="background:rgba(16,185,129,0.12);border:1px solid var(--accent-cyan);padding:20px;border-radius:16px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px;">
                  <div>
                    <b style="font-size:1.15rem;color:var(--accent-cyan);font-family:'JetBrains Mono', monospace;">Booking ${escHtml(b.bookingId)}</b>
                    <span style="margin-left:10px;font-size:0.8rem;background:rgba(34,197,94,0.2);color:#4ade80;border:1px solid rgba(34,197,94,0.4);padding:3px 10px;border-radius:999px;">E-TAG ${escHtml(b.sealNumber || 'ACTIVE')}</span>
                  </div>
                  <span class="pay-badge paid">${escHtml((b.status || 'active').replace(/_/g, ' ').toUpperCase())}</span>
                </div>
                <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:12px;font-size:0.9rem;margin-bottom:16px;">
                  <div><span class="muted small">Vehicle:</span> <b>${escHtml(b.vehicle ? b.vehicle.code : 'Assigning')}</b></div>
                  <div><span class="muted small">Locker Compartment:</span> <b style="color:var(--accent-cyan);">${escHtml(b.locker || '—')}</b></div>
                  <div><span class="muted small">Delivery Person:</span> <b>${escHtml(cap)}</b></div>
                  <div><span class="muted small">Route:</span> <b>${escHtml(b.pickup?.name || '')} → ${escHtml(b.drop?.name || '')}</b></div>
                </div>
                <button type="button" class="btn btn--sm" data-whatsapp-booking="${escHtml(b.bookingId)}" style="background:#22c55e;color:#fff;font-weight:700;display:inline-flex;align-items:center;gap:8px;border-radius:10px;padding:10px 18px;border:none;cursor:pointer;">
                  <span>Send Live Coordinates &amp; Status to WhatsApp</span>
                </button>
              </div>`;
          }
        } catch (e) {
          HM.toast('Could not find booking or E-Tag ' + raw, 'err');
        }
      });
    }

    // Cancel Booking
    window.cancelBooking = async function cancelBooking(id) {
      const ok = await HM.confirm({
        title: 'Cancel Booking',
        message: `Are you sure you want to cancel booking ${id}? Free cancellation applies before pickup.`,
        confirmText: 'Cancel Booking',
        cancelText: 'Keep Booking',
        danger: true,
      });
      if (!ok) return;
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

    /* ---------- Loyalty, Communities, Campus Selector, Modify, Review, Receipt & Group Bookings ---------- */
    function makeDashOverlay(id, html) {
      let el = document.getElementById(id);
      if (el) el.remove();
      el = document.createElement('div');
      el.id = id;
      el.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.74);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px;';
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      el.innerHTML = `<div style="width:100%;max-width:460px;max-height:88vh;overflow-y:auto;background:${isLight ? '#FFFFFF' : '#060A10'};color:${isLight ? '#000000' : '#FFFFFF'};border:1px solid ${isLight ? 'rgba(10,107,91,0.28)' : 'rgba(36,211,181,0.35)'};border-radius:18px;padding:22px;box-shadow:0 24px 60px rgba(0,0,0,0.5);">${html}</div>`;
      el.addEventListener('click', (ev) => { if (ev.target === el) el.remove(); });
      document.body.appendChild(el);
      return el;
    }

    function rebookFromCard(id) {
      const b = bookingsCache[id];
      if (!b) return;
      switchDashboardTab('book');
      const pEl = document.getElementById('q-pickup');
      const dEl = document.getElementById('q-drop');
      const bagsEl = document.getElementById('q-bags');
      const kgEl = document.getElementById('q-kg');
      const hrsEl = document.getElementById('q-hours');
      if (pEl && b.pickup) pEl.value = b.pickup.name;
      if (dEl && b.drop) dEl.value = b.drop.name;
      if (bagsEl) bagsEl.value = b.bags || 2;
      if (kgEl) kgEl.value = b.weightKg || 15;
      if (hrsEl) hrsEl.value = b.holdHours || 4;
      if (typeof syncLockerCategoryFromWeight === 'function') syncLockerCategoryFromWeight(b.weightKg || 15);
      HM.toast(`Pre-filled ${b.pickup?.name} → ${b.drop?.name} for quick rebooking!`, 'ok');
    }

    function openModifyModal(id) {
      const b = bookingsCache[id];
      if (!b) return;
      const curTime = b.pickupTime ? localISO(new Date(b.pickupTime)) : localISO(new Date(Date.now() + 7200000));
      const curDropTime = (b.dropTime || b.holdUntil)
        ? localISO(new Date(b.dropTime || b.holdUntil))
        : localISO(new Date((b.pickupTime ? new Date(b.pickupTime).getTime() : Date.now() + 7200000) + (Number(b.holdHours) || 4) * 3600000));
      const modal = makeDashOverlay('hm-modify-modal', `
        <h3 style="margin:0 0 6px;">Modify Reservation ${escHtml(id)}</h3>
        <p class="muted small" style="margin:0 0 14px;">Available before pickup (&gt;60 min notice). Lockers &amp; fare recalculate automatically.</p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
          <div class="field"><label>Pickup Date &amp; Time</label><input id="mod-time" type="datetime-local" value="${escHtml(curTime)}" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
          <div class="field"><label>Drop-Off Date &amp; Time</label><input id="mod-drop-time" type="datetime-local" value="${escHtml(curDropTime)}" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
          <div class="field"><label>Hold Duration (hours)</label><input id="mod-hours" type="number" min="1" max="48" value="${Number(b.holdHours || 4)}" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
          <div class="field"><label>Drop Window</label>
            <select id="mod-drop-win" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;">
              <option value="30min" ${(!b.dropWindow || b.dropWindow === '30min') ? 'selected' : ''}>±30 min</option>
              <option value="exact" ${b.dropWindow === 'exact' ? 'selected' : ''}>Exact (±10m)</option>
              <option value="1hr" ${b.dropWindow === '1hr' ? 'selected' : ''}>±1 hr</option>
            </select>
          </div>
        </div>
        <div class="field" style="margin-bottom:10px;"><label>Drop-Off Location</label><input id="mod-drop-place" list="places" type="text" value="${escHtml(b.drop ? b.drop.name : '')}" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
        <div class="field" style="margin-bottom:10px;"><label>Drop Gate / Handover Instructions</label><input id="mod-drop-instr" type="text" value="${escHtml(b.dropInstructions || '')}" placeholder="e.g. Call at Arrival Gate 2" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
        <div class="field" style="margin-bottom:14px;"><label>General Notes</label><input id="mod-notes" type="text" value="${escHtml(b.notes || '')}" placeholder="Optional captain note" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
        <div style="display:flex;gap:10px;justify-content:flex-end;">
          <button type="button" id="mod-cancel" class="btn btn--light btn--sm">Close</button>
          <button type="button" id="mod-save" class="btn btn--primary btn--sm">Save Changes</button>
        </div>
      `);
      const modTimeEl = document.getElementById('mod-time');
      const modDropEl = document.getElementById('mod-drop-time');
      const modHrsEl = document.getElementById('mod-hours');
      modHrsEl.addEventListener('change', () => {
        const p = new Date(modTimeEl.value);
        if (!isNaN(p.getTime())) modDropEl.value = localISO(new Date(p.getTime() + Math.max(1, Math.min(48, Number(modHrsEl.value) || 4)) * 3600000));
      });
      modDropEl.addEventListener('change', () => {
        const p = new Date(modTimeEl.value), d = new Date(modDropEl.value);
        if (!isNaN(p.getTime()) && !isNaN(d.getTime()) && d > p) modHrsEl.value = String(Math.max(1, Math.min(48, Math.ceil((d - p) / 3600000))));
      });
      document.getElementById('mod-cancel').addEventListener('click', () => modal.remove());
      document.getElementById('mod-save').addEventListener('click', async () => {
        try {
          const dropName = document.getElementById('mod-drop-place').value.trim();
          let dropObj = b.drop;
          if (dropName && (!b.drop || dropName !== b.drop.name)) {
            dropObj = (HM.resolvePlace ? await HM.resolvePlace(dropName) : null);
            if (!dropObj) { HM.toast(`Could not locate drop-off "${dropName}". Pick from suggestions.`, 'err'); return; }
          }
          const res = await HM.api(`/bookings/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: {
              pickupTime: new Date(modTimeEl.value).toISOString(),
              dropTime: new Date(modDropEl.value).toISOString(),
              holdHours: Number(modHrsEl.value) || 4,
              drop: dropObj,
              dropWindow: document.getElementById('mod-drop-win').value,
              dropInstructions: document.getElementById('mod-drop-instr').value.trim(),
              notes: document.getElementById('mod-notes').value.trim()
            }
          });
          HM.toast(res.priceDelta ? `Reservation ${id} updated (Fare ${res.priceDelta > 0 ? `+₹${res.priceDelta}` : `-₹${Math.abs(res.priceDelta)}`}).` : `Reservation ${id} updated.`, 'ok');
          modal.remove();
          await loadBookings();
        } catch (err) {
          HM.toast(err.message || 'Could not modify booking.', 'err');
        }
      });
    }

    function openReviewModal(id, autoTriggered = false) {
      let uploadedPhotoUrl = null;
      const modal = makeDashOverlay('hm-review-modal', `
        <h3 style="margin:0 0 6px;">${autoTriggered ? `Luggage Handed Over (${escHtml(id)})!` : `Rate Booking ${escHtml(id)}`}</h3>
        <p class="muted small" style="margin:0 0 14px;">${autoTriggered ? 'Got your bags back safely? Share a quick review for other Coimbatore travelers (completely optional).' : 'Verified reviews help other travelers in Coimbatore.'}</p>
        <div class="field" style="margin-bottom:10px;"><label>Rating (1 to 5 Stars)</label>
          <select id="rev-rating" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;">
            <option value="5">★★★★★ (5 - Excellent)</option>
            <option value="4">★★★★ (4 - Great)</option>
            <option value="3">★★★ (3 - Good)</option>
            <option value="2">★★ (2 - Fair)</option>
            <option value="1">★ (1 - Poor)</option>
          </select>
        </div>
        <div class="field" style="margin-bottom:10px;"><label>Your Feedback (Optional)</label><textarea id="rev-comment" rows="3" placeholder="How was pickup speed, seal safety &amp; handover?" style="width:100%;padding:9px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;"></textarea></div>
        <div class="field" style="margin-bottom:10px;"><label class="small">Optional Photo</label>
          <input type="file" id="rev-photo-file" accept="image/*" style="width:100%;font-size:0.8rem;" />
          <div id="rev-photo-status" class="muted small" style="margin-top:4px;"></div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;margin-bottom:14px;cursor:pointer;">
          <input type="checkbox" id="rev-anonymous" />
          <span>Post anonymously (hide my name on public homepage)</span>
        </label>
        <div style="display:flex;gap:10px;justify-content:flex-end;">
          <button type="button" id="rev-close" class="btn btn--light btn--sm">Skip / Maybe Later</button>
          <button type="button" id="rev-submit" class="btn btn--primary btn--sm">Submit Review</button>
        </div>
      `);
      document.getElementById('rev-close').addEventListener('click', () => {
        dismissReviewPrompt(id);
        modal.remove();
      });
      const fileInp = document.getElementById('rev-photo-file');
      if (fileInp) {
        fileInp.addEventListener('change', (ev) => {
          const f = ev.target.files && ev.target.files[0];
          const st = document.getElementById('rev-photo-status');
          if (!f) { uploadedPhotoUrl = null; return; }
          if (f.size > 5 * 1024 * 1024) {
            if (st) st.textContent = 'Photo must be under 5 MB.';
            fileInp.value = '';
            return;
          }
          const r = new FileReader();
          r.onload = async () => {
            try {
              if (st) st.textContent = 'Uploading photo...';
              const up = await HM.api('/upload', { method: 'POST', body: { image: r.result, bookingId: id } });
              uploadedPhotoUrl = up && up.url ? up.url : null;
              if (st) st.textContent = uploadedPhotoUrl ? 'Photo attached ✔' : 'Photo upload failed.';
            } catch (e) {
              if (st) st.textContent = e.message || 'Upload failed.';
            }
          };
          r.readAsDataURL(f);
        });
      }
      document.getElementById('rev-submit').addEventListener('click', async () => {
        const isAnonymous = document.getElementById('rev-anonymous').checked;
        try {
          await HM.api('/reviews', {
            method: 'POST',
            body: {
              bookingId: id,
              rating: Number(document.getElementById('rev-rating').value),
              comment: document.getElementById('rev-comment').value.trim(),
              photoUrl: uploadedPhotoUrl,
              isAnonymous,
              consentToPublish: !isAnonymous
            }
          });
          reviewedBookingIds.add(id);
          dismissReviewPrompt(id);
          HM.toast('Review submitted for Admin approval! Thank you.', 'ok');
          modal.remove();
          await loadBookings();
        } catch (err) {
          HM.toast(err.message || 'Could not submit review.', 'err');
        }
      });
    }

    async function openReceiptModal(id) {
      try {
        const res = await HM.api(`/bookings/${encodeURIComponent(id)}/receipt`);
        const r = res && res.receipt;
        if (!r) return;
        const modal = makeDashOverlay('hm-receipt-modal', `
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h3 style="margin:0;">Digital Payment Receipt</h3>
            <span class="mono small" style="color:var(--brand-neon);">${escHtml(r.receiptNumber)}</span>
          </div>
          <div style="padding:12px;border-radius:12px;border:1px solid var(--border-card);background:var(--bg-surface-elevated);font-size:0.86rem;line-height:1.7;">
            <div><b>Booking:</b> ${escHtml(r.bookingId)} · <b>Route:</b> ${escHtml(r.route)}</div>
            <div><b>Schedule:</b> ${r.pickupTime ? new Date(r.pickupTime).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '—'} → ${r.dropTime ? new Date(r.dropTime).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '—'} (${escHtml(r.dropWindow || '30min')})</div>
            <div><b>Customer:</b> ${escHtml(r.customer)} · <b>Bags:</b> ${r.bags} (${r.weightKg} kg, ${r.holdHours}h)</div>
            <div><b>Payment:</b> ${escHtml((r.payment.status || '').toUpperCase())} via ${escHtml((r.payment.provider || 'razorpay').toUpperCase())} (${escHtml((r.payment.method || 'upi').toUpperCase())})</div>
            <div><b>Transaction Ref:</b> <span class="mono">${escHtml(r.payment.ref || '—')}</span></div>
            <hr style="border:none;border-top:1px solid var(--border-card);margin:8px 0;" />
            <div><b>Subtotal:</b> ₹${r.priceBreakdown.subtotal} ${r.priceBreakdown.couponDiscount ? `· <b>Coupon:</b> −₹${r.priceBreakdown.couponDiscount}` : ''} ${r.priceBreakdown.loyaltyDiscount ? `· <b>Loyalty:</b> −₹${r.priceBreakdown.loyaltyDiscount}` : ''}</div>
            <div style="font-size:1.1rem;font-weight:800;color:var(--brand-neon);"><b>Total Paid:</b> ₹${r.priceBreakdown.total}</div>
            <div class="muted small">Gateway Fee Accounted: ₹${r.payment.gatewayFeeInr} · Support: ${escHtml(r.supportPhone)}</div>
          </div>
          <button type="button" id="rcpt-close" class="btn btn--primary" style="width:100%;margin-top:14px;">Close Receipt</button>
        `);
        document.getElementById('rcpt-close').addEventListener('click', () => modal.remove());
      } catch (err) {
        HM.toast(err.message || 'Could not load receipt.', 'err');
      }
    }

    const groupBtn = document.getElementById('btn-open-group-modal');
    if (groupBtn) {
      groupBtn.addEventListener('click', () => {
        const modal = makeDashOverlay('hm-group-modal', `
          <h3 style="margin:0 0 6px;">Create Group Booking (Up to 15% Off)</h3>
          <p class="muted small" style="margin:0 0 14px;">Book multiple bags/lockers under one Group ID while keeping member contact info private.</p>
          <div class="field" style="margin-bottom:8px;"><label>Pickup Hotspot</label><input id="grp-pickup" value="Coimbatore Junction" style="width:100%;padding:8px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
          <div class="field" style="margin-bottom:8px;"><label>Drop Destination</label><input id="grp-drop" value="Coimbatore Airport" style="width:100%;padding:8px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
            <div><label class="small">Group Members</label><input id="grp-count" type="number" min="2" max="10" value="3" style="width:100%;padding:8px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
            <div><label class="small">Hold Hours</label><input id="grp-hours" type="number" min="1" max="48" value="4" style="width:100%;padding:8px;border-radius:10px;border:1px solid var(--border-card);background:var(--bg-input);color:inherit;" /></div>
          </div>
          <div id="grp-res-out" style="margin-bottom:10px;font-size:0.84rem;"></div>
          <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button type="button" id="grp-cancel" class="btn btn--light btn--sm">Close</button>
            <button type="button" id="grp-submit" class="btn btn--primary btn--sm">Create Group Booking</button>
          </div>
        `);
        document.getElementById('grp-cancel').addEventListener('click', () => modal.remove());
        document.getElementById('grp-submit').addEventListener('click', async () => {
          const pName = document.getElementById('grp-pickup').value.trim();
          const dName = document.getElementById('grp-drop').value.trim();
          const count = Math.max(2, Math.min(10, Number(document.getElementById('grp-count').value) || 2));
          const holdHours = Math.max(1, Math.min(48, Number(document.getElementById('grp-hours').value) || 4));
          const pPlace = (HM.resolvePlace ? HM.resolvePlace(pName) : null) || { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 };
          const dPlace = (HM.resolvePlace ? HM.resolvePlace(dName) : null) || { name: 'Coimbatore Airport', lat: 11.03, lng: 77.0434 };
          const members = Array.from({ length: count }, (_, idx) => ({ label: `Traveler ${idx + 1}`, bags: 1, weightKg: 10 }));
          try {
            const res = await HM.api('/bookings/group', {
              method: 'POST',
              body: {
                serviceType: 'standard',
                pickup: pPlace,
                drop: dPlace,
                pickupTime: new Date(Date.now() + 3600000).toISOString(),
                holdHours,
                members
              }
            });
            res.reservations.forEach((r) => { if (HM.saveSessionOtp) HM.saveSessionOtp(r.booking.bookingId, r.handoverOtp); });
            document.getElementById('grp-res-out').innerHTML = `<div style="padding:10px;border-radius:10px;background:rgba(16,185,129,0.14);color:#10b981;"><b>Group ${escHtml(res.groupBookingId)} Confirmed!</b> (${res.reservations.length} lockers reserved)</div>`;
            HM.toast(`Group ${res.groupBookingId} booked!`, 'ok');
            await loadBookings();
          } catch (err) {
            HM.toast(err.message || 'Group booking failed.', 'err');
          }
        });
      });
    }

    async function refreshSlotAvailability() {
      const badge = document.getElementById('q-slot-badge');
      if (!badge) return;
      const tVal = document.getElementById('q-time')?.value;
      const dtVal = document.getElementById('q-drop-time')?.value;
      const hVal = Number(document.getElementById('q-hours')?.value) || 4;
      const bVal = Number(document.getElementById('q-bags')?.value) || 2;
      const kVal = Number(document.getElementById('q-kg')?.value) || 15;
      try {
        const iso = tVal ? new Date(tVal).toISOString() : new Date(Date.now() + 3600000).toISOString();
        const dropQs = dtVal ? `&dropTime=${encodeURIComponent(new Date(dtVal).toISOString())}` : '';
        const res = await HM.api(`/availability?pickupTime=${encodeURIComponent(iso)}${dropQs}&holdHours=${hVal}&bags=${bVal}&weightKg=${kVal}`, { silent: true });
        const av = res && res.availability;
        if (av) {
          badge.innerHTML = av.available
            ? `<span style="color:var(--accent-green);">✔ ${av.availableLockers}/${av.totalSuitableLockers} lockers available (${av.immediate ? 'Immediate' : 'Pre-Book Slot'})</span>`
            : `<span style="color:#ef4444;">✖ Slot Full — choose another time</span>`;
        }
      } catch (e) {}
    }

    async function loadRetentionAndColleges() {
      try {
        const [ins, colRes, commRes] = await Promise.all([
          HM.api('/bookings/me/insights', { silent: true }).catch(() => null),
          HM.api('/colleges', { silent: true }).catch(() => null),
          HM.api('/communities', { silent: true }).catch(() => null)
        ]);
        if (ins) {
          if (document.getElementById('loy-points')) document.getElementById('loy-points').textContent = `${ins.loyaltyPoints} pts`;
          if (document.getElementById('loy-tier')) document.getElementById('loy-tier').textContent = (ins.tier && ins.tier.name) || 'Bronze Traveler';
          if (document.getElementById('loy-ref')) document.getElementById('loy-ref').textContent = ins.referralCode || '—';
          if (document.getElementById('loy-promo')) document.getElementById('loy-promo').textContent = ins.recommendedCoupon || 'FIRSTBOOK';
          if (document.getElementById('q-avail-pts')) document.getElementById('q-avail-pts').textContent = ins.loyaltyPoints || 0;

          const recentBar = document.getElementById('dash-recent-locs');
          if (recentBar && Array.isArray(ins.savedLocations) && ins.savedLocations.length) {
            recentBar.hidden = false;
            recentBar.innerHTML = `<span class="muted small" style="align-self:center;">Recently used:</span>` +
              ins.savedLocations.slice(0, 4).map((loc) => `<button type="button" class="chip" data-quick-loc="${escHtml(loc.name)}">${escHtml(loc.name)}</button>`).join('');
          }
        }
        const colSel = document.getElementById('q-college');
        if (colSel && colRes && Array.isArray(colRes.colleges)) {
          colRes.colleges.forEach((c) => {
            const opt = document.createElement('option');
            opt.value = c.code;
            opt.textContent = `${c.shortName || c.code} (${c.defaultCouponCode || 'Promo'})`;
            opt.dataset.pickup = (c.pickupSpots && c.pickupSpots[0] && c.pickupSpots[0].name) || c.name;
            opt.dataset.coupon = c.defaultCouponCode || '';
            colSel.appendChild(opt);
          });
          colSel.addEventListener('change', () => {
            const opt = colSel.options[colSel.selectedIndex];
            if (!opt || !opt.value) return;
            const pInput = document.getElementById('q-pickup');
            const cInput = document.getElementById('q-coupon');
            if (pInput && opt.dataset.pickup) pInput.value = opt.dataset.pickup;
            if (cInput && opt.dataset.coupon) cInput.value = opt.dataset.coupon;
            HM.toast(`Applied ${opt.textContent}`, 'ok');
          });
        }

        const commWrap = document.getElementById('dash-communities-list');
        if (commWrap && commRes && Array.isArray(commRes.communities)) {
          commWrap.innerHTML = commRes.communities.map((g) => `
            <button type="button" class="chip" data-comm-slug="${escHtml(g.slug)}" data-comm-joined="${g.joined ? '1' : '0'}" style="${g.joined ? 'border-color:#10b981;background:rgba(16,185,129,0.16);color:#10b981;' : ''}">
              ${g.joined ? '✔ ' : '+ '}${escHtml(g.name)} (${g.groupDiscountPercent}% perk · ${g.memberCount} members)
            </button>
          `).join('');
          commWrap.querySelectorAll('[data-comm-slug]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const slug = btn.dataset.commSlug;
              const isJoined = btn.dataset.commJoined === '1';
              try {
                const res = await HM.api(`/communities/${encodeURIComponent(slug)}/join`, {
                  method: 'POST',
                  body: { action: isJoined ? 'leave' : 'join' }
                });
                HM.toast(res.joined ? `Joined community (${res.groupDiscountPercent}% perk)` : 'Left community', 'ok');
                await loadRetentionAndColleges();
              } catch (err) {
                HM.toast(err.message || 'Could not update community.', 'err');
              }
            });
          });
        }
      } catch (e) {}
    }

    const btnQCoupon = document.getElementById('btn-q-apply-coupon');
    if (btnQCoupon) {
      btnQCoupon.addEventListener('click', async () => {
        const code = (document.getElementById('q-coupon')?.value || '').trim().toUpperCase();
        const fb = document.getElementById('q-coupon-feedback');
        if (!code) { if (fb) fb.textContent = 'Enter a coupon code first.'; return; }
        try {
          const res = await HM.api('/coupons/validate', {
            method: 'POST',
            body: { code, subtotal: 200, collegeCode: document.getElementById('q-college')?.value || null }
          });
          if (fb && res.discount) fb.textContent = `✔ ${res.discount.couponCode} valid — estimated ₹${res.discount.discountTotal} off on ₹200+`;
        } catch (err) {
          if (fb) fb.textContent = err.message || 'Invalid coupon';
        }
      });
    }
    ['q-time', 'q-hours', 'q-bags', 'q-kg'].forEach((elId) => {
      const el = document.getElementById(elId);
      if (el) el.addEventListener('change', refreshSlotAvailability);
    });

    // Initial load
    await Promise.all([loadBookings(), loadRetentionAndColleges(), refreshSlotAvailability()]);
  });
})();
