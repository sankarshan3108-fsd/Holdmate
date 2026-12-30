/**
 * Reviews/Trust, College Partnerships, Coupons, Communities, and Admin BI Controller.
 * All metrics derive from real database/memStore records.
 */
const { Booking, User, Review, College, Coupon, CommunityGroup } = require('../models');
const {
  isDbConnected,
  memUsers,
  memBookings,
  memReviews,
  memColleges,
  memCoupons,
  memCommunities
} = require('../models/memStore');
const AppError = require('../utils/AppError');
const growth = require('../services/growth.service');
const audit = require('../services/audit.service');
const realtime = require('../services/realtime');
const ttlCache = require('../utils/ttlCache');

/* ==================== 1. TRUST, STATS & VERIFIED REVIEWS ==================== */

function publicReviewView(r) {
  const anon = Boolean(r.isAnonymous) || r.consentToPublish === false;
  return {
    id: r._id || r.bookingId,
    bookingId: r.bookingId,
    reviewerName: anon ? 'Verified Traveler (Anonymous)' : (r.reviewerName || 'Verified Traveler'),
    isAnonymous: anon,
    rating: Number(r.rating),
    comment: r.comment || '',
    photoUrl: r.photoUrl || null,
    createdAt: r.createdAt || new Date()
  };
}

// GET /api/trust/summary  (public real aggregates — zero fake numbers or private phones)
exports.getTrustSummary = async (req, res) => {
  if (typeof res.set === 'function') res.set('Cache-Control', 'public, max-age=15');
  const cached = ttlCache.get('trust_summary');
  if (cached) return res.json(cached);

  let completedBookings = 0;
  let customersServed = 0;
  let totalBagsStored = 0;
  let approvedReviews = [];

  if (!isDbConnected()) {
    const allBookings = Array.from(memBookings.values());
    const delivered = allBookings.filter((b) => b.status === 'delivered');
    completedBookings = delivered.length;
    totalBagsStored = allBookings.filter((b) => b.status !== 'cancelled').reduce((s, b) => s + (Number(b.bags) || 0), 0);
    const userSet = new Set(allBookings.filter((b) => b.status !== 'cancelled').map((b) => String((b.user && b.user._id) || b.user)));
    customersServed = userSet.size;
    approvedReviews = Array.from(memReviews.values())
      .filter((r) => r.status === 'approved')
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  } else {
    const [deliveredCount, bagsAgg, custIds, revs] = await Promise.all([
      Booking.countDocuments({ status: 'delivered' }),
      Booking.aggregate([
        { $match: { status: { $ne: 'cancelled' } } },
        { $group: { _id: null, totalBags: { $sum: '$bags' } } }
      ]),
      Booking.distinct('user', { status: { $ne: 'cancelled' } }),
      Review.find({ status: 'approved' }).sort({ createdAt: -1 }).limit(12).lean()
    ]);
    completedBookings = deliveredCount;
    totalBagsStored = (bagsAgg[0] && bagsAgg[0].totalBags) || 0;
    customersServed = custIds.length;
    approvedReviews = revs;
  }

  const avgRating = approvedReviews.length
    ? Math.round((approvedReviews.reduce((s, r) => s + Number(r.rating || 0), 0) / approvedReviews.length) * 10) / 10
    : 0;

  const payload = {
    stats: {
      completedBookings,
      customersServed,
      totalBagsStored,
      avgRating,
      reviewCount: approvedReviews.length
    },
    reviews: approvedReviews.slice(0, 8).map(publicReviewView)
  };
  ttlCache.set('trust_summary', payload, 15000);
  res.json(payload);
};

// GET /api/reviews/mine  (bookingIds already reviewed by the logged-in user)
exports.myReviewedBookingIds = async (req, res) => {
  const uid = String(req.user._id);
  const bookingIds = !isDbConnected()
    ? Array.from(memReviews.values()).filter((r) => String(r.user) === uid).map((r) => r.bookingId)
    : (await Review.find({ user: req.user._id }).select('bookingId -_id').lean()).map((r) => r.bookingId);
  res.json({ bookingIds });
};

// POST /api/reviews  (authenticated customer for own delivered booking; prevents duplicates)
exports.submitReview = async (req, res) => {
  const bookingId = String(req.body.bookingId || '').trim().toUpperCase();
  const { rating, comment = '', photoUrl = null, isAnonymous = false, consentToPublish } = req.body;
  const anonFlag = Boolean(isAnonymous) || consentToPublish === false;

  let booking;
  if (!isDbConnected()) {
    booking = memBookings.get(bookingId);
  } else {
    booking = await Booking.findOne({ bookingId }).lean();
  }
  if (!booking) throw new AppError(404, `Booking ${bookingId} not found.`, 'BOOKING_NOT_FOUND');

  const ownerId = String((booking.user && booking.user._id) || booking.user || '');
  if (ownerId !== String(req.user._id) && req.user.role !== 'admin') {
    throw new AppError(403, 'You can only review your own completed booking.', 'FORBIDDEN');
  }
  if (booking.status !== 'delivered') {
    throw new AppError(409, 'Reviews can only be submitted after luggage delivery is completed.', 'BOOKING_NOT_DELIVERED');
  }

  const existing = !isDbConnected() ? memReviews.get(bookingId) : await Review.findOne({ bookingId });
  if (existing) {
    throw new AppError(409, `You have already submitted a review for ${bookingId}.`, 'DUPLICATE_REVIEW');
  }

  const reviewerName = req.user.name && req.user.name !== 'HoldMate customer' ? req.user.name : 'Verified Traveler';
  let reviewDoc;
  if (!isDbConnected()) {
    reviewDoc = {
      _id: 'rev_' + Date.now(),
      bookingId,
      user: req.user._id,
      reviewerName,
      rating: Number(rating),
      comment,
      photoUrl,
      isAnonymous: anonFlag,
      consentToPublish: !anonFlag,
      status: 'pending',
      createdAt: new Date()
    };
    memReviews.set(bookingId, reviewDoc);
  } else {
    reviewDoc = await Review.create({
      bookingId,
      user: req.user._id,
      reviewerName,
      rating: Number(rating),
      comment,
      photoUrl,
      isAnonymous: anonFlag,
      consentToPublish: !anonFlag,
      status: 'pending'
    });
  }

  audit.recordFromReq(req, {
    category: 'customer',
    action: 'review.submitted',
    bookingId,
    message: `Customer submitted ${rating}★ ${anonFlag ? 'anonymous ' : ''}review for ${bookingId} (pending moderation)`,
    metadata: { rating, hasPhoto: Boolean(photoUrl), isAnonymous: anonFlag }
  });
  realtime.emitSync({
    event: 'sync:review_submitted',
    bookingId,
    customerId: String(req.user._id),
    payload: { bookingId, rating },
    adminAlert: { category: 'customer', title: `New ${rating}★ Review (${bookingId})`, message: comment ? comment.slice(0, 80) : 'Ready for moderation.' }
  });

  res.status(201).json({
    ok: true,
    review: reviewDoc,
    message: 'Thank you! Your review has been submitted for verification.'
  });
};

// GET /api/admin/reviews
exports.adminListReviews = async (req, res) => {
  const status = req.query.status;
  let items = !isDbConnected()
    ? Array.from(memReviews.values())
    : await Review.find(status ? { status } : {}).sort({ createdAt: -1 }).limit(100).lean();
  if (!isDbConnected() && status) items = items.filter((r) => r.status === status);
  res.json({ reviews: items });
};

// PATCH /api/admin/reviews/:id  { status: 'approved' | 'rejected', moderationNote? }
exports.adminModerateReview = async (req, res) => {
  const id = req.params.id;
  const { status, moderationNote = '' } = req.body;
  let review;
  if (!isDbConnected()) {
    review = Array.from(memReviews.values()).find((r) => String(r._id) === id || r.bookingId === String(id).toUpperCase());
    if (!review) throw new AppError(404, 'Review not found.', 'REVIEW_NOT_FOUND');
    review.status = status;
    review.moderationNote = moderationNote;
    review.moderatedBy = req.user._id;
    review.moderatedAt = new Date();
  } else {
    const query = /^HM-/i.test(id) ? { bookingId: id.toUpperCase() } : { _id: id };
    review = await Review.findOneAndUpdate(
      query,
      { $set: { status, moderationNote, moderatedBy: req.user._id, moderatedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!review) throw new AppError(404, 'Review not found.', 'REVIEW_NOT_FOUND');
  }

  audit.recordFromReq(req, {
    category: 'admin',
    action: `review.${status}`,
    bookingId: review.bookingId,
    message: `Admin ${status} review for ${review.bookingId}`
  });
  ttlCache.del('trust_summary');
  realtime.emitSync({
    event: 'sync:review_moderated',
    bookingId: review.bookingId,
    payload: { bookingId: review.bookingId, status }
  });
  res.json({ ok: true, review });
};

/* ==================== 2. COLLEGES & CAMPUS PARTNERSHIPS ==================== */

// GET /api/colleges  (public campus directory with live booking counts)
exports.listColleges = async (req, res) => {
  if (typeof res.set === 'function') res.set('Cache-Control', 'public, max-age=15');
  const cached = ttlCache.get('colleges_list');
  if (cached) return res.json(cached);

  let colleges;
  const counts = {};
  if (!isDbConnected()) {
    colleges = Array.from(memColleges.values()).filter((c) => c.active !== false);
    for (const b of memBookings.values()) {
      if (b.status !== 'cancelled' && b.collegeCode) {
        const k = String(b.collegeCode).toUpperCase();
        counts[k] = (counts[k] || 0) + 1;
      }
    }
  } else {
    const [colDocs, countAgg] = await Promise.all([
      College.find({ active: true }).sort({ name: 1 }).lean(),
      Booking.aggregate([
        { $match: { status: { $ne: 'cancelled' }, collegeCode: { $ne: null } } },
        { $group: { _id: { $toUpper: '$collegeCode' }, count: { $sum: 1 } } }
      ])
    ]);
    colleges = colDocs;
    for (const row of countAgg) {
      if (row._id) counts[row._id] = row.count;
    }
  }

  const payload = {
    colleges: colleges.map((c) => ({
      ...c,
      bookingCount: counts[c.code] || 0,
      qrBookingUrl: `/index.html?college=${encodeURIComponent(c.code)}${c.defaultCouponCode ? `&coupon=${encodeURIComponent(c.defaultCouponCode)}` : ''}#booking`
    }))
  };
  ttlCache.set('colleges_list', payload, 15000);
  res.json(payload);
};

// GET /api/colleges/:code/dashboard
exports.getCollegeDashboard = async (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  let college;
  let bookings;
  let coupons;
  let studentRegistrations = 0;

  if (!isDbConnected()) {
    college = memColleges.get(code);
    if (!college) throw new AppError(404, `College ${code} not found.`, 'COLLEGE_NOT_FOUND');
    bookings = Array.from(memBookings.values()).filter((b) => String(b.collegeCode || '').toUpperCase() === code);
    coupons = Array.from(memCoupons.values()).filter((c) => String(c.collegeCode || '').toUpperCase() === code);
    studentRegistrations = memUsers.filter((u) => String(u.collegeCode || '').toUpperCase() === code).length;
  } else {
    const [colDoc, bkDocs, cpnDocs, regCount] = await Promise.all([
      College.findOne({ code }).lean(),
      Booking.find({ collegeCode: code }).select('status price couponCode ambassadorCode').lean(),
      Coupon.find({ collegeCode: code }).lean(),
      User.countDocuments({ collegeCode: code })
    ]);
    if (!colDoc) throw new AppError(404, `College ${code} not found.`, 'COLLEGE_NOT_FOUND');
    college = colDoc;
    bookings = bkDocs;
    coupons = cpnDocs;
    studentRegistrations = regCount;
  }

  let revenueGenerated = 0;
  let couponUsageCount = 0;
  const referralBreakdown = {};

  for (const b of bookings) {
    if (b.status === 'cancelled') continue;
    revenueGenerated += Number(b.price && b.price.total) || 0;
    if (b.couponCode) couponUsageCount += 1;
    const amb = b.ambassadorCode || 'DIRECT';
    if (!referralBreakdown[amb]) referralBreakdown[amb] = { ambassadorCode: amb, bookings: 0, revenue: 0 };
    referralBreakdown[amb].bookings += 1;
    referralBreakdown[amb].revenue += Number(b.price && b.price.total) || 0;
  }

  const isAdmin = Boolean(req.user && req.user.role === 'admin');
  // Revenue and coupon details are business data: only admins see them; the public campus page gets counts
  res.json({
    college,
    stats: {
      studentRegistrations,
      totalBookings: bookings.length,
      activeOrCompletedBookings: bookings.filter((b) => b.status !== 'cancelled').length,
      couponUsage: coupons.reduce((s, c) => s + (Number(c.usedCount) || 0), 0) || couponUsageCount,
      ...(isAdmin ? { revenueGenerated } : {}),
      referralPerformance: Object.values(referralBreakdown).sort((a, b) => b.bookings - a.bookings)
        .map((r) => (isAdmin ? r : { ambassadorCode: r.ambassadorCode, bookings: r.bookings }))
    },
    ...(isAdmin ? { coupons } : {})
  });
};

exports.adminCreateCollege = async (req, res) => {
  const code = String(req.body.code).trim().toUpperCase();
  let college;
  if (!isDbConnected()) {
    if (memColleges.has(code)) throw new AppError(409, `College ${code} already exists.`, 'DUPLICATE_COLLEGE');
    college = { ...req.body, code, active: true, createdAt: new Date() };
    memColleges.set(code, college);
  } else {
    college = await College.create({ ...req.body, code });
  }
  ttlCache.del('colleges_list');
  audit.recordFromReq(req, { category: 'admin', action: 'college.created', message: `Partner college ${code} added` });
  res.status(201).json({ ok: true, college });
};

exports.adminUpdateCollege = async (req, res) => {
  const code = String(req.params.code).trim().toUpperCase();
  let college;
  if (!isDbConnected()) {
    college = memColleges.get(code);
    if (!college) throw new AppError(404, `College ${code} not found.`, 'COLLEGE_NOT_FOUND');
    Object.assign(college, req.body);
  } else {
    college = await College.findOneAndUpdate({ code }, { $set: req.body }, { returnDocument: 'after' });
    if (!college) throw new AppError(404, `College ${code} not found.`, 'COLLEGE_NOT_FOUND');
  }
  ttlCache.del('colleges_list');
  audit.recordFromReq(req, { category: 'admin', action: 'college.updated', message: `Partner college ${code} updated` });
  res.json({ ok: true, college });
};

exports.adminDeleteCollege = async (req, res) => {
  const code = String(req.params.code).trim().toUpperCase();
  if (!isDbConnected()) {
    if (!memColleges.delete(code)) throw new AppError(404, `College ${code} not found.`, 'COLLEGE_NOT_FOUND');
  } else {
    const r = await College.findOneAndDelete({ code });
    if (!r) throw new AppError(404, `College ${code} not found.`, 'COLLEGE_NOT_FOUND');
  }
  ttlCache.del('colleges_list');
  audit.recordFromReq(req, { category: 'admin', action: 'college.deleted', message: `Partner college ${code} removed` });
  res.json({ ok: true });
};

/* ==================== 3. COUPONS & BULK STUDENT CODES ==================== */

// POST /api/coupons/validate
exports.validateCoupon = async (req, res) => {
  const { code, subtotal = 150, collegeCode = null, redeemPoints = 0, groupSize = 1 } = req.body;
  const result = await growth.validateAndComputeDiscount({
    couponCode: code,
    subtotal,
    collegeCode,
    redeemPoints,
    groupSize,
    user: req.user || null
  });
  res.json({ ok: true, discount: result });
};

exports.adminListCoupons = async (req, res) => {
  const coupons = !isDbConnected()
    ? Array.from(memCoupons.values())
    : await Coupon.find().sort({ createdAt: -1 }).lean();
  res.json({ coupons });
};

exports.adminCreateCoupon = async (req, res) => {
  const code = String(req.body.code).trim().toUpperCase();
  let coupon;
  if (!isDbConnected()) {
    if (memCoupons.has(code)) throw new AppError(409, `Coupon ${code} already exists.`, 'DUPLICATE_COUPON');
    coupon = { ...req.body, code, usedCount: 0, active: req.body.active !== false, createdAt: new Date() };
    memCoupons.set(code, coupon);
  } else {
    coupon = await Coupon.create({ ...req.body, code, createdBy: req.user._id });
  }
  audit.recordFromReq(req, { category: 'admin', action: 'coupon.created', message: `Coupon ${code} created (${req.body.discountType}: ${req.body.discountValue})` });
  res.status(201).json({ ok: true, coupon });
};

exports.adminCreateBulkCoupons = async (req, res) => {
  const {
    prefix = 'CAMPUS',
    count = 10,
    collegeCode = null,
    discountType = 'percent',
    discountValue = 15,
    maxDiscount = 200,
    ambassadorCode = null,
    batchTag = `batch_${Date.now().toString(36)}`
  } = req.body;

  const total = Math.max(1, Math.min(100, Number(count) || 10));
  const cleanPrefix = String(prefix).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) || 'CAMPUS';
  const generated = [];

  for (let i = 0; i < total; i++) {
    const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    const code = `${cleanPrefix}${rand}${String(i + 1).padStart(2, '0')}`;
    const doc = {
      code,
      title: `${cleanPrefix} Bulk Promo`,
      collegeCode: collegeCode ? String(collegeCode).toUpperCase() : null,
      discountType,
      discountValue,
      maxDiscount,
      minOrderTotal: 90,
      ambassadorCode,
      batchTag,
      maxUses: 1,
      usedCount: 0,
      active: true,
      createdBy: req.user._id
    };
    if (!isDbConnected()) {
      memCoupons.set(code, { ...doc, createdAt: new Date() });
      generated.push(memCoupons.get(code));
    } else {
      generated.push(await Coupon.create(doc));
    }
  }

  audit.recordFromReq(req, {
    category: 'admin',
    action: 'coupon.bulk_generated',
    message: `Generated ${generated.length} bulk coupons (prefix ${cleanPrefix}, batch ${batchTag})`,
    metadata: { count: generated.length, batchTag, collegeCode }
  });
  res.status(201).json({ ok: true, batchTag, coupons: generated });
};

exports.adminUpdateCoupon = async (req, res) => {
  const code = String(req.params.code).trim().toUpperCase();
  let coupon;
  if (!isDbConnected()) {
    coupon = memCoupons.get(code);
    if (!coupon) throw new AppError(404, `Coupon ${code} not found.`, 'COUPON_NOT_FOUND');
    Object.assign(coupon, req.body);
  } else {
    coupon = await Coupon.findOneAndUpdate({ code }, { $set: req.body }, { returnDocument: 'after' });
    if (!coupon) throw new AppError(404, `Coupon ${code} not found.`, 'COUPON_NOT_FOUND');
  }
  audit.recordFromReq(req, { category: 'admin', action: 'coupon.updated', message: `Coupon ${code} updated (active=${coupon.active})` });
  res.json({ ok: true, coupon });
};

/* ==================== 4. COMMUNITIES & REPEAT RETENTION ==================== */

exports.listCommunities = async (req, res) => {
  const groups = !isDbConnected()
    ? Array.from(memCommunities.values()).filter((g) => g.active !== false)
    : await CommunityGroup.find({ active: true }).sort({ name: 1 }).lean();

  const uid = req.user && String(req.user._id);
  const userSlugs = new Set((req.user && req.user.communitySlugs) || []);

  // Strictly never expose member IDs, phones, or private details to peers
  res.json({
    communities: groups.map((g) => ({
      slug: g.slug,
      name: g.name,
      type: g.type,
      collegeCode: g.collegeCode || null,
      description: g.description || '',
      groupDiscountPercent: g.groupDiscountPercent || 0,
      memberCount: Array.isArray(g.memberIds) ? g.memberIds.length : 0,
      joined: uid ? (userSlugs.has(g.slug) || (Array.isArray(g.memberIds) && g.memberIds.includes(uid))) : false
    }))
  });
};

exports.joinCommunity = async (req, res) => {
  const slug = String(req.params.slug || '').trim().toLowerCase();
  const uid = String(req.user._id);
  const leave = req.body && req.body.action === 'leave';

  let group;
  if (!isDbConnected()) {
    group = memCommunities.get(slug);
    if (!group) throw new AppError(404, `Community "${slug}" not found.`, 'COMMUNITY_NOT_FOUND');
    const set = new Set(group.memberIds || []);
    if (leave) set.delete(uid);
    else set.add(uid);
    group.memberIds = Array.from(set);
  } else {
    group = await CommunityGroup.findOneAndUpdate(
      { slug, active: true },
      leave ? { $pull: { memberIds: uid } } : { $addToSet: { memberIds: uid } },
      { returnDocument: 'after' }
    );
    if (!group) throw new AppError(404, `Community "${slug}" not found.`, 'COMMUNITY_NOT_FOUND');
    await User.updateOne(
      { _id: req.user._id },
      leave ? { $pull: { communitySlugs: slug } } : { $addToSet: { communitySlugs: slug } }
    ).catch(() => {});
  }

  const uSet = new Set(req.user.communitySlugs || []);
  if (leave) uSet.delete(slug);
  else uSet.add(slug);
  req.user.communitySlugs = Array.from(uSet);

  audit.recordFromReq(req, {
    category: 'customer',
    action: leave ? 'community.left' : 'community.joined',
    message: `${req.user.name || 'Customer'} ${leave ? 'left' : 'joined'} community ${slug}`
  });

  res.json({
    ok: true,
    joined: !leave,
    slug,
    memberCount: group.memberIds.length,
    groupDiscountPercent: group.groupDiscountPercent
  });
};

/* ==================== 5. ADMIN BI ANALYTICS & CSV EXPORT ==================== */

exports.adminBIAnalytics = async (req, res) => {
  const analytics = await growth.buildAdminBIAnalytics();
  res.json({ analytics });
};

exports.exportAdminBI = async (req, res) => {
  const bi = await growth.buildAdminBIAnalytics();
  const escCsv = (v) => {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [
    ['Section', 'Metric', 'Value', 'Notes'],
    ['Bookings', 'Daily (24h)', bi.windows.daily, ''],
    ['Bookings', 'Weekly (7d)', bi.windows.weekly, ''],
    ['Bookings', 'Monthly (30d)', bi.windows.monthly, ''],
    ['Bookings', 'Total All-Time', bi.windows.total, ''],
    ['Customers', 'New Customers', bi.customers.newCustomers, ''],
    ['Customers', 'Returning Customers', bi.customers.returningCustomers, ''],
    ['Customers', 'Repeat Booking %', `${bi.customers.repeatBookingPct}%`, ''],
    ['Financials', 'Gross Revenue (INR)', bi.financials.grossRevenue, ''],
    ['Financials', 'Paid Revenue (INR)', bi.financials.paidRevenue, ''],
    ['Financials', 'Avg Order Value (INR)', bi.financials.avgOrderValue, ''],
    ['Financials', 'Gateway Charges (INR)', bi.financials.gatewayFeesInr, ''],
    ['Financials', 'Net Settlement (INR)', bi.financials.netSettlementInr, ''],
    ['Financials', 'Cancellation %', `${bi.financials.cancellationPct}%`, ''],
    ['Ratings', 'Average Rating', bi.ratings.average, `${bi.ratings.approvedCount} approved`],
    ['SLA', 'On-Time Drop Rate', `${bi.sla ? bi.sla.onTimePct : 100}%`, `${bi.sla ? bi.sla.onTimeDelivered : 0} on-time / ${bi.sla ? bi.sla.delayedDelivered : 0} delayed`],
    ['SLA', 'Active Overdue Drops', bi.sla ? bi.sla.activeOverdue : 0, 'Requires dispatch priority']
  ];
  bi.colleges.forEach((c) => rows.push(['College', c.name, c.bookings, `Revenue INR ${c.revenue}`]));
  bi.coupons.forEach((c) => rows.push(['Coupon', c.code, c.usedCount, c.active ? 'active' : 'inactive']));
  bi.topPickups.forEach((p) => rows.push(['Top Pickup', p.name, p.count, 'bookings']));

  const csv = rows.map((r) => r.map(escCsv).join(',')).join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="holdmate-bi-report-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
};
