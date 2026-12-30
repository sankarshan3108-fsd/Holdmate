const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

process.env.MONGODB_URI = 'mongodb://localhost:27017/holdmate_test';
process.env.JWT_SECRET = 'test_jwt_secret_that_is_over_32_characters_long';

const {
  memUsers,
  memBookings,
  memReviews,
  memColleges,
  memCoupons,
  memCommunities
} = require('../src/models/memStore');
const growthSvc = require('../src/services/growth.service');
const payProvider = require('../src/services/payments/provider');
const bookingsCtrl = require('../src/controllers/bookings.controller');
const paymentCtrl = require('../src/controllers/payment.controller');
const captainCtrl = require('../src/controllers/captain.controller');
const growthCtrl = require('../src/controllers/growth.controller');
const adminCtrl = require('../src/controllers/admin.controller');
const pubCtrl = require('../src/controllers/public.controller');
const { seedBlockedReason } = require('../src/utils/guards');
const notifySvc = require('../src/services/notify.service');

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(k, v) { this.headers[k] = v; },
    json(data) { this.body = data; return this; },
    send(data) { this.body = data; return this; }
  };
}

function makeCustomer(overrides = {}) {
  const _id = overrides._id || new mongoose.Types.ObjectId();
  return {
    _id,
    id: String(_id),
    name: 'Diya Nair',
    phone: '9888811111',
    email: 'diya@karunya.edu.in',
    role: 'customer',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    communitySlugs: [],
    savedLocations: [],
    collegeCode: 'KARUNYA',
    ...overrides
  };
}

test('Pillar 1 & 6: availability returns real slot capacity and booking modifyMine updates eligible reservations', async (t) => {
  await growthSvc.ensureEcosystemSeeded();
  const futureTime = new Date(Date.now() + 3 * 3600000);
  const availRes = mockRes();
  await bookingsCtrl.availability({
    query: { pickupTime: futureTime.toISOString(), holdHours: '4', serviceType: 'standard', bags: '2', weightKg: '15' }
  }, availRes);

  assert.equal(availRes.statusCode, 200);
  assert.ok(availRes.body.availability);
  assert.ok(availRes.body.availability.totalSuitableLockers >= availRes.body.availability.availableLockers);
  assert.equal(availRes.body.availability.available, true);

  const user = makeCustomer();
  memUsers.push(user);
  const createRes = mockRes();
  await bookingsCtrl.create({
    user,
    body: {
      serviceType: 'scheduled',
      pickup: { name: 'Karunya Shuttle Gate (Kovaipudur)', lat: 10.945, lng: 76.935 },
      drop: { name: 'Coimbatore Junction', lat: 11.0018, lng: 76.9628 },
      pickupTime: futureTime,
      holdHours: 4,
      bags: 2,
      weightKg: 12,
      collegeCode: 'KARUNYA',
      couponCode: 'KARUNYA10'
    }
  }, createRes);

  assert.equal(createRes.statusCode, 201);
  const bookingId = createRes.body.booking.bookingId;
  t.after(() => {
    memBookings.delete(bookingId);
    const idx = memUsers.indexOf(user);
    if (idx !== -1) memUsers.splice(idx, 1);
  });
  assert.equal(createRes.body.booking.collegeCode, 'KARUNYA');
  assert.equal(createRes.body.booking.couponCode, 'KARUNYA10');
  assert.ok(createRes.body.booking.price.couponDiscount > 0);
  assert.ok(createRes.body.handoverOtp && createRes.body.handoverOtp.length === 4);

  const modRes = mockRes();
  await bookingsCtrl.modifyMine({
    user,
    params: { id: bookingId },
    body: {
      pickupTime: new Date(Date.now() + 5 * 3600000),
      holdHours: 6,
      drop: { name: 'Gandhipuram Bus Stand', lat: 11.0183, lng: 76.9674 },
      notes: 'Call at hostel main gate'
    }
  }, modRes);

  assert.equal(modRes.statusCode, 200);
  assert.equal(modRes.body.ok, true);
  assert.equal(modRes.body.booking.holdHours, 6);
  assert.equal(modRes.body.booking.drop.name, 'Gandhipuram Bus Stand');
  assert.equal(modRes.body.booking.notes, 'Call at hostel main gate');
});

test('Pillar 4 & 7: colleges directory, partner dashboard, coupon validation, and bulk student coupon generation', async (t) => {
  await growthSvc.ensureEcosystemSeeded();

  const listRes = mockRes();
  await growthCtrl.listColleges({}, listRes);
  assert.ok(Array.isArray(listRes.body.colleges));
  assert.ok(listRes.body.colleges.some((c) => c.code === 'KARUNYA'));
  assert.ok(listRes.body.colleges.some((c) => c.code === 'PSGTECH'));

  const dashRes = mockRes();
  await growthCtrl.getCollegeDashboard({ params: { code: 'KARUNYA' } }, dashRes);
  assert.equal(dashRes.body.college.code, 'KARUNYA');
  // The public campus page gets counts only; revenue is for admins
  assert.equal(dashRes.body.stats.revenueGenerated, undefined);
  const adminDash = mockRes();
  await growthCtrl.getCollegeDashboard({ params: { code: 'KARUNYA' }, user: { _id: 'usr_admin', role: 'admin' } }, adminDash);
  assert.ok(adminDash.body.stats && typeof adminDash.body.stats.revenueGenerated === 'number');

  const valRes = mockRes();
  await growthCtrl.validateCoupon({
    user: makeCustomer(),
    body: { code: 'KARUNYA10', subtotal: 300, collegeCode: 'KARUNYA', redeemPoints: 0, groupSize: 1 }
  }, valRes);
  assert.equal(valRes.body.ok, true);
  assert.equal(valRes.body.discount.couponDiscount, 30);
  assert.equal(valRes.body.discount.finalTotal, 270);

  const adminUser = makeCustomer({ role: 'admin', name: 'Ops Admin' });
  const bulkRes = mockRes();
  await growthCtrl.adminCreateBulkCoupons({
    user: adminUser,
    body: {
      prefix: 'TESTFEST',
      count: 3,
      collegeCode: 'PSGTECH',
      discountType: 'percent',
      discountValue: 15,
      ambassadorCode: 'AMB-PSG'
    }
  }, bulkRes);
  assert.equal(bulkRes.statusCode, 201);
  assert.equal(bulkRes.body.coupons.length, 3);
  t.after(() => {
    bulkRes.body.coupons.forEach((c) => memCoupons.delete(c.code));
  });
});

test('Pillar 5: modular payment providers disclosure, upi_direct zero-fee accounting & digital receipt', async (t) => {
  await growthSvc.ensureEcosystemSeeded();
  const provRes = mockRes();
  paymentCtrl.providers({}, provRes);
  assert.equal(provRes.statusCode, 200);
  const cardFee = payProvider.calculateGatewayFee({ provider: 'razorpay', method: 'card', amountPaise: 20000 });
  const upiDirectFee = payProvider.calculateGatewayFee({ provider: 'upi_direct', method: 'upi', amountPaise: 20000 });
  assert.equal(cardFee.totalFeePaise, 472); // 2% of 20000 = 400 + 18% GST = 472
  assert.equal(upiDirectFee.totalFeePaise, 0);
  assert.equal(upiDirectFee.netSettlementPaise, 20000);

  const user = makeCustomer();
  const bookingId = 'HM-TUP101';
  memBookings.set(bookingId, {
    _id: new mongoose.Types.ObjectId(),
    bookingId,
    user: { _id: user._id, name: user.name, phone: user.phone },
    serviceType: 'standard',
    pickup: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    drop: { name: 'Coimbatore Junction', lat: 11.0018, lng: 76.9628 },
    pickupTime: new Date(Date.now() + 3600000),
    holdHours: 4,
    bags: 2,
    weightKg: 10,
    price: { base: 49, distance: 40, time: 24, weight: 15, total: 128 },
    status: 'booked',
    payment: { status: 'pending' },
    statusHistory: [],
    async save() { return this; }
  });
  t.after(() => memBookings.delete(bookingId));

  const orderRes = mockRes();
  await paymentCtrl.createOrder({ user, body: { bookingId, provider: 'upi_direct' } }, orderRes);
  assert.equal(orderRes.body.provider, 'upi_direct');
  assert.ok(orderRes.body.upiUri.startsWith('upi://pay?'));
  assert.equal(orderRes.body.feeEstimate.totalFeePaise, 0);

  const verRes = mockRes();
  await paymentCtrl.verifyPayment({
    user,
    body: { bookingId, razorpay_payment_id: 'UTR4123987654' }
  }, verRes);
  assert.equal(verRes.body.ok, true);
  assert.equal(verRes.body.pendingVerification, true);
  assert.equal(verRes.body.payment.status, 'pending_verification');
  assert.equal(verRes.body.payment.gatewayFeePaise, 0);
  assert.equal(verRes.body.payment.netSettlementPaise, 12800);
  assert.ok(verRes.body.payment.receiptNumber.startsWith('RCPT-'));

  // Admin confirms bank UTR receipt before marking Paid
  const admVerRes = mockRes();
  await adminCtrl.verifyUpiPayment({
    user: makeCustomer({ role: 'admin', name: 'Ops Admin' }),
    params: { id: bookingId },
    body: { approve: true, note: 'Bank UPI confirmed' }
  }, admVerRes);
  assert.equal(admVerRes.body.booking.payment.status, 'paid');

  const rcptRes = mockRes();
  await paymentCtrl.receipt({ user, params: { id: bookingId } }, rcptRes);
  assert.equal(rcptRes.body.receipt.bookingId, bookingId);
  assert.equal(rcptRes.body.receipt.payment.status, 'paid');
  assert.equal(rcptRes.body.receipt.payment.gatewayFeeInr, 0);
  assert.equal(rcptRes.body.receipt.priceBreakdown.total, 128);
});

test('P0 Security, Guards & Green Emails: ownership checks, seed prod wipe guard, and green email HTML', async (t) => {
  assert.ok(seedBlockedReason('production', []));
  assert.equal(seedBlockedReason('production', ['--force']), null);
  assert.equal(seedBlockedReason('development', []), null);

  const mail = notifySvc.render('Test Subject', ['Line 1'], 'https://holdmate.in/dashboard.html');
  assert.ok(mail.html.includes('#10B981'));
  assert.ok(!mail.html.includes('#0B49C6'));

  const owner = makeCustomer({ phone: '9111122222' });
  const intruder = makeCustomer({ phone: '9333344444' });
  const bookingId = 'HM-P0PRIV1';
  memBookings.set(bookingId, {
    _id: new mongoose.Types.ObjectId(),
    bookingId,
    user: { _id: owner._id, phone: owner.phone, name: owner.name },
    pickup: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    drop: { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 },
    pickupTime: new Date(Date.now() + 5 * 3600000),
    holdHours: 4,
    price: { total: 150 },
    status: 'booked',
    payment: { status: 'pending' },
    statusHistory: []
  });
  t.after(() => memBookings.delete(bookingId));

  await assert.rejects(
    () => bookingsCtrl.getMine({ user: intruder, params: { id: bookingId } }, mockRes()),
    { code: 'FORBIDDEN' } // the booking exists but belongs to someone else
  );
  await assert.rejects(
    () => bookingsCtrl.getWhatsApp({ user: intruder, params: { id: bookingId } }, mockRes()),
    { code: 'FORBIDDEN' }
  );
});

test('E-Tag tracking resolves both public /api/track/:id and authenticated getMine using #HM-XXXXX or HM-XXXXX', async (t) => {
  const owner = makeCustomer({ phone: '9444455555' });
  const bookingId = 'HM-ETAG01';
  const sealNumber = '#HM-71234';
  memBookings.set(bookingId, {
    _id: new mongoose.Types.ObjectId(),
    bookingId,
    sealNumber,
    user: { _id: owner._id, phone: owner.phone, name: owner.name },
    serviceType: 'standard',
    pickup: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    drop: { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 },
    pickupTime: new Date(Date.now() + 3600000),
    holdHours: 4,
    price: { total: 150 },
    vehicle: { _id: 'veh_01', code: 'HM-01', type: 'van' },
    locker: { label: 'B1' },
    status: 'in_locker',
    payment: { status: 'pending' },
    statusHistory: []
  });
  t.after(() => memBookings.delete(bookingId));

  for (const queryRef of ['#HM-71234', 'HM-71234', '#HM-99999']) {
    const pubRes = mockRes();
    await pubCtrl.track({ params: { bookingId: queryRef } }, pubRes);
    assert.equal(pubRes.statusCode, 200);
    assert.equal(pubRes.body.tracking.bookingId, queryRef === '#HM-99999' ? 'HM-4821' : bookingId);
  }

  const mineRes = mockRes();
  await bookingsCtrl.getMine({ user: owner, params: { id: '#HM-71234' } }, mineRes);
  assert.equal(mineRes.body.booking.bookingId, bookingId);
  assert.equal(mineRes.body.booking.sealNumber, sealNumber);
});

test('Post-handover anonymous vs named review workflow, moderation visibility, and PII/role guards', async (t) => {
  await growthSvc.ensureEcosystemSeeded();
  const custA = makeCustomer({ phone: '9555511111', name: 'Meera Krishnan' });
  const custB = makeCustomer({ phone: '9555522222', name: 'Rahul Menon' });
  const adminUser = makeCustomer({ role: 'admin', name: 'Ops Admin' });

  const bPendingId = 'HM-REV01';
  const bAnonId = 'HM-REV02';
  const bRejId = 'HM-REV03';
  const bBookedId = 'HM-REV04';

  const makeBk = (bookingId, user, status = 'delivered') => ({
    _id: new mongoose.Types.ObjectId(),
    bookingId,
    user: { _id: user._id, phone: user.phone, name: user.name },
    serviceType: 'standard',
    pickup: { name: 'RS Puram', lat: 11.0089, lng: 76.95 },
    drop: { name: 'Coimbatore Junction', lat: 10.9965, lng: 76.9667 },
    pickupTime: new Date(),
    holdHours: 4,
    price: { total: 150 },
    status,
    payment: { status: 'paid' },
    statusHistory: []
  });

  memBookings.set(bPendingId, makeBk(bPendingId, custA, 'delivered'));
  memBookings.set(bAnonId, makeBk(bAnonId, custA, 'delivered'));
  memBookings.set(bRejId, makeBk(bRejId, custB, 'delivered'));
  memBookings.set(bBookedId, makeBk(bBookedId, custA, 'booked'));

  t.after(() => {
    [bPendingId, bAnonId, bRejId, bBookedId].forEach((id) => {
      memBookings.delete(id);
      memReviews.delete(id);
    });
  });

  // 1. Cannot review undelivered booking or someone else's booking
  await assert.rejects(
    () => growthCtrl.submitReview({ user: custA, body: { bookingId: bBookedId, rating: 5, comment: 'Too early' } }, mockRes()),
    { code: 'BOOKING_NOT_DELIVERED' }
  );
  await assert.rejects(
    () => growthCtrl.submitReview({ user: custB, body: { bookingId: bAnonId, rating: 5, comment: 'Not mine' } }, mockRes()),
    { code: 'FORBIDDEN' }
  );

  // Submit named review (pending) & anonymous review & to-be-rejected review
  await growthCtrl.submitReview({
    user: custA,
    body: { bookingId: bPendingId, rating: 5, comment: 'Show my name', isAnonymous: false }
  }, mockRes());
  await growthCtrl.submitReview({
    user: custA,
    body: { bookingId: bAnonId, rating: 4, comment: 'Keep me anonymous', isAnonymous: true }
  }, mockRes());
  await growthCtrl.submitReview({
    user: custB,
    body: { bookingId: bRejId, rating: 2, comment: 'Spam test review', isAnonymous: false }
  }, mockRes());

  // Verify /api/reviews/mine lists user's submitted bookings
  const myIdsRes = mockRes();
  await growthCtrl.myReviewedBookingIds({ user: custA }, myIdsRes);
  assert.ok(myIdsRes.body.bookingIds.includes(bPendingId));
  assert.ok(myIdsRes.body.bookingIds.includes(bAnonId));

  // 2. Duplicate blocked
  await assert.rejects(
    () => growthCtrl.submitReview({ user: custA, body: { bookingId: bAnonId, rating: 5 } }, mockRes()),
    { code: 'DUPLICATE_REVIEW' }
  );

  // 3. Pending reviews do NOT appear on GET /api/trust/summary
  const trustBefore = mockRes();
  await growthCtrl.getTrustSummary({}, trustBefore);
  assert.ok(!trustBefore.body.reviews.some((r) => r.bookingId === bPendingId || r.bookingId === bAnonId));

  // 4 & 5. Admin approves named & anonymous reviews, rejects bRejId
  await growthCtrl.adminModerateReview({ user: adminUser, params: { id: bPendingId }, body: { status: 'approved' } }, mockRes());
  await growthCtrl.adminModerateReview({ user: adminUser, params: { id: bAnonId }, body: { status: 'approved' } }, mockRes());
  await growthCtrl.adminModerateReview({ user: adminUser, params: { id: bRejId }, body: { status: 'rejected' } }, mockRes());

  const trustAfter = mockRes();
  await growthCtrl.getTrustSummary({}, trustAfter);
  const namedPub = trustAfter.body.reviews.find((r) => r.bookingId === bPendingId);
  const anonPub = trustAfter.body.reviews.find((r) => r.bookingId === bAnonId);
  const rejPub = trustAfter.body.reviews.find((r) => r.bookingId === bRejId);

  assert.ok(namedPub);
  assert.equal(namedPub.reviewerName, 'Meera Krishnan');
  assert.equal(namedPub.isAnonymous, false);
  assert.equal(namedPub.phone, undefined);
  assert.equal(namedPub.email, undefined);

  assert.ok(anonPub);
  assert.equal(anonPub.reviewerName, 'Verified Traveler (Anonymous)');
  assert.equal(anonPub.isAnonymous, true);
  assert.equal(anonPub.phone, undefined);

  assert.equal(rejPub, undefined);
});

test('Pillar 2, 3, 8 & 9: QR handover credits loyalty points, review prevents duplicates & admin moderation updates trust summary', async (t) => {
  await growthSvc.ensureEcosystemSeeded();
  const user = makeCustomer({ phone: '9777766666', name: 'Kiran Rao' });
  memUsers.push(user);

  const otp = '7391';
  const otpHash = await bcrypt.hash(otp, 10);
  const bookingId = 'HM-TQR202';
  const captainUser = makeCustomer({ role: 'captain', name: 'Captain Senthil' });

  memBookings.set(bookingId, {
    _id: new mongoose.Types.ObjectId(),
    bookingId,
    user: { _id: user._id, name: user.name, phone: user.phone },
    serviceType: 'standard',
    pickup: { name: 'PSG Tech', lat: 11.0247, lng: 77.0028 },
    drop: { name: 'Coimbatore Junction', lat: 11.0018, lng: 76.9628 },
    pickupTime: new Date(),
    holdHours: 4,
    bags: 3,
    weightKg: 18,
    price: { total: 220 },
    vehicle: { _id: new mongoose.Types.ObjectId(), code: 'HM-01', captain: captainUser._id },
    locker: { _id: new mongoose.Types.ObjectId(), label: 'A2' },
    otpHash,
    handoverAttempts: 0,
    status: 'arrived',
    statusHistory: [],
    payment: { status: 'paid' },
    async save() { return this; }
  });
  t.after(() => {
    memBookings.delete(bookingId);
    memReviews.delete(bookingId);
    const idx = memUsers.indexOf(user);
    if (idx !== -1) memUsers.splice(idx, 1);
  });

  // Handover via scanned QR payload HOLDMATE|bookingId|locker|otp
  const hoRes = mockRes();
  await captainCtrl.handover({
    user: captainUser,
    params: { id: bookingId },
    body: { qrToken: `HOLDMATE|${bookingId}|A2|${otp}` }
  }, hoRes);
  assert.equal(hoRes.body.booking.status, 'delivered');
  assert.equal(user.loyaltyPoints, 22);
  assert.equal(user.completedBookingsCount, 1);

  // Submit review
  const revRes = mockRes();
  await growthCtrl.submitReview({
    user,
    body: { bookingId, rating: 5, comment: 'Smooth campus luggage handover!', consentToPublish: true }
  }, revRes);
  assert.equal(revRes.statusCode, 201);
  assert.equal(revRes.body.review.status, 'pending');

  // Duplicate review blocked
  await assert.rejects(
    () => growthCtrl.submitReview({
      user,
      body: { bookingId, rating: 4, comment: 'Duplicate check' }
    }, mockRes()),
    { code: 'DUPLICATE_REVIEW' }
  );

  // Admin approves review
  const modRes = mockRes();
  await growthCtrl.adminModerateReview({
    user: makeCustomer({ role: 'admin', name: 'Ops Admin' }),
    params: { id: bookingId },
    body: { status: 'approved', moderationNote: 'Verified completed booking' }
  }, modRes);
  assert.equal(modRes.body.review.status, 'approved');

  // Public trust summary includes verified stats & approved review without private phone/email
  const trustRes = mockRes();
  await growthCtrl.getTrustSummary({}, trustRes);
  assert.ok(trustRes.body.stats.completedBookings >= 1);
  const pubRev = trustRes.body.reviews.find((r) => r.bookingId === bookingId);
  assert.ok(pubRev);
  assert.equal(pubRev.phone, undefined);
  assert.equal(pubRev.email, undefined);
});

test('Pillar 9 & 10: communities join/leave, group bookings hide peer PII, and BI analytics + CSV export', async (t) => {
  await growthSvc.ensureEcosystemSeeded();
  const user = makeCustomer();
  memUsers.push(user);

  const commRes = mockRes();
  await growthCtrl.joinCommunity({
    user,
    params: { slug: 'karunya-hostel-express' },
    body: { action: 'join' }
  }, commRes);
  assert.equal(commRes.body.joined, true);
  assert.ok(memCommunities.get('karunya-hostel-express').memberIds.includes(String(user._id)));

  const listCommRes = mockRes();
  await growthCtrl.listCommunities({ user }, listCommRes);
  const karunyaGrp = listCommRes.body.communities.find((c) => c.slug === 'karunya-hostel-express');
  assert.equal(karunyaGrp.joined, true);
  assert.equal(karunyaGrp.memberIds, undefined); // never expose member IDs to peers

  // Group booking
  const grpRes = mockRes();
  await bookingsCtrl.createGroupBooking({
    user,
    body: {
      serviceType: 'standard',
      pickup: { name: 'Karunya Shuttle Gate (Kovaipudur)', lat: 10.945, lng: 76.935 },
      drop: { name: 'Coimbatore Junction', lat: 11.0018, lng: 76.9628 },
      pickupTime: new Date(Date.now() + 4 * 3600000),
      holdHours: 4,
      collegeCode: 'KARUNYA',
      members: [
        { label: 'Hostel Block A - Ravi', bags: 2, weightKg: 14 },
        { label: 'Hostel Block B -Arjun', bags: 1, weightKg: 8 }
      ]
    }
  }, grpRes);
  assert.equal(grpRes.statusCode, 201);
  assert.equal(grpRes.body.reservations.length, 2);
  t.after(() => {
    grpRes.body.reservations.forEach((r) => memBookings.delete(r.booking.bookingId));
    const idx = memUsers.indexOf(user);
    if (idx !== -1) memUsers.splice(idx, 1);
  });

  const fetchGrpRes = mockRes();
  await bookingsCtrl.getGroupBooking({ user, params: { groupId: grpRes.body.groupBookingId } }, fetchGrpRes);
  assert.equal(fetchGrpRes.body.totalMembers, 2);
  assert.equal(fetchGrpRes.body.members[0].phone, undefined);

  // Admin BI JSON + CSV
  const biRes = mockRes();
  await growthCtrl.adminBIAnalytics({ user: makeCustomer({ role: 'admin' }) }, biRes);
  assert.ok(biRes.body.analytics.windows);
  assert.ok(Array.isArray(biRes.body.analytics.demandByHour));
  assert.equal(biRes.body.analytics.demandByHour.length, 24);

  const csvRes = mockRes();
  await growthCtrl.exportAdminBI({ user: makeCustomer({ role: 'admin' }), query: { format: 'csv' } }, csvRes);
  assert.ok(String(csvRes.body).includes('Section,Metric,Value,Notes'));
  assert.ok(String(csvRes.body).includes('Net Settlement (INR)'));
});
