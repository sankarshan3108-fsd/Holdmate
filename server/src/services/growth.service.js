/**
 * Growth, Retention, College Partnerships, Coupons, Reviews & Admin BI Service.
 * All metrics and operations read from real MongoDB documents (or memStore in offline mode).
 */
const { Booking, User, Review, College, Coupon, CommunityGroup } = require('../models');
const {
  isDbConnected,
  memUsers,
  memBookings,
  memReviews,
  memColleges,
  memCoupons,
  memCommunities,
  SEED_COLLEGES,
  SEED_COUPONS,
  SEED_COMMUNITIES
} = require('../models/memStore');
const AppError = require('../utils/AppError');
const ttlCache = require('../utils/ttlCache');

async function ensureEcosystemSeeded() {
  if (!isDbConnected()) return;
  try {
    const [colCount, cpnCount, grpCount] = await Promise.all([
      College.countDocuments(),
      Coupon.countDocuments(),
      CommunityGroup.countDocuments()
    ]);
    if (colCount === 0) await College.insertMany(SEED_COLLEGES);
    if (cpnCount === 0) await Coupon.insertMany(SEED_COUPONS);
    if (grpCount === 0) await CommunityGroup.insertMany(SEED_COMMUNITIES);
  } catch (e) {
    // non-fatal during startup races
  }
}

function computeLoyaltyTier(completedCount = 0, points = 0) {
  if (completedCount >= 7 || points >= 500) return { name: 'Gold Traveler', perk: 'Priority dispatch + 10% loyalty perk' };
  if (completedCount >= 3 || points >= 150) return { name: 'Silver Traveler', perk: 'Express queue + free extra bag allowance promo' };
  return { name: 'Bronze Traveler', perk: 'Earn 1 point per ₹10 spent' };
}

async function countUserPriorBookings(userId) {
  if (!userId) return 0;
  if (!isDbConnected()) {
    return Array.from(memBookings.values()).filter(
      (b) => String((b.user && b.user._id) || b.user) === String(userId) && b.status !== 'cancelled'
    ).length;
  }
  return Booking.countDocuments({ user: userId, status: { $ne: 'cancelled' } });
}

async function findCouponByCode(code) {
  if (!code) return null;
  const clean = String(code).trim().toUpperCase();
  if (!isDbConnected()) return memCoupons.get(clean) || null;
  return Coupon.findOne({ code: clean });
}

async function validateAndComputeDiscount({
  couponCode,
  subtotal,
  collegeCode,
  redeemPoints = 0,
  groupSize = 1,
  user = null
}) {
  const baseTotal = Math.max(0, Math.round(Number(subtotal) || 0));
  let couponDiscount = 0;
  let couponDoc = null;
  let appliedCode = null;
  let ambassadorCode = null;

  if (couponCode && String(couponCode).trim()) {
    const clean = String(couponCode).trim().toUpperCase();
    couponDoc = await findCouponByCode(clean);
    if (!couponDoc || !couponDoc.active) {
      throw new AppError(404, `Promo code "${clean}" is invalid or inactive.`, 'INVALID_COUPON');
    }
    if (couponDoc.expiresAt && new Date(couponDoc.expiresAt).getTime() < Date.now()) {
      throw new AppError(409, `Promo code "${clean}" has expired.`, 'COUPON_EXPIRED');
    }
    if (couponDoc.maxUses && couponDoc.usedCount >= couponDoc.maxUses) {
      throw new AppError(409, `Promo code "${clean}" has reached its redemption limit.`, 'COUPON_EXHAUSTED');
    }
    if (couponDoc.collegeCode && collegeCode && String(collegeCode).toUpperCase() !== String(couponDoc.collegeCode).toUpperCase()) {
      throw new AppError(409, `Promo code "${clean}" applies to ${couponDoc.collegeCode} bookings.`, 'COUPON_COLLEGE_MISMATCH');
    }
    if (baseTotal < (Number(couponDoc.minOrderTotal) || 0)) {
      throw new AppError(409, `Promo code "${clean}" requires a minimum booking value of ₹${couponDoc.minOrderTotal}.`, 'COUPON_MIN_ORDER');
    }
    if (couponDoc.firstBookingOnly && user) {
      const prior = await countUserPriorBookings(user._id);
      if (prior > 0) {
        throw new AppError(409, `Promo code "${clean}" is valid on first bookings only.`, 'COUPON_FIRST_BOOKING_ONLY');
      }
    }

    if (couponDoc.discountType === 'flat') {
      couponDiscount = Math.round(Number(couponDoc.discountValue) || 0);
    } else {
      couponDiscount = Math.round((baseTotal * (Number(couponDoc.discountValue) || 0)) / 100);
    }
    if (couponDoc.maxDiscount) {
      couponDiscount = Math.min(couponDiscount, Math.round(Number(couponDoc.maxDiscount)));
    }
    couponDiscount = Math.min(couponDiscount, Math.max(0, baseTotal - 1));
    appliedCode = couponDoc.code;
    ambassadorCode = couponDoc.ambassadorCode || null;
  }

  let groupDiscount = 0;
  const gSize = Number(groupSize) || 1;
  if (gSize >= 2 && baseTotal > couponDiscount) {
    const pct = gSize >= 4 ? 15 : 10;
    groupDiscount = Math.round(((baseTotal - couponDiscount) * pct) / 100);
  }

  let loyaltyDiscount = 0;
  let pointsRedeemed = 0;
  const reqPts = Math.max(0, Math.floor(Number(redeemPoints) || 0));
  if (reqPts > 0 && user) {
    const availPts = Number(user.loyaltyPoints) || 0;
    const capDiscount = Math.floor((baseTotal - couponDiscount - groupDiscount) * 0.25);
    pointsRedeemed = Math.min(reqPts, availPts, Math.max(0, capDiscount));
    loyaltyDiscount = pointsRedeemed;
  }

  const discountTotal = Math.min(Math.max(0, baseTotal - 1), couponDiscount + groupDiscount + loyaltyDiscount);
  const finalTotal = Math.max(1, baseTotal - discountTotal);

  return {
    coupon: couponDoc ? {
      code: appliedCode,
      title: couponDoc.title,
      collegeCode: couponDoc.collegeCode || null,
      ambassadorCode
    } : null,
    couponCode: appliedCode,
    ambassadorCode,
    couponDiscount,
    groupDiscount,
    loyaltyDiscount,
    pointsRedeemed,
    discountTotal,
    finalTotal
  };
}

function upsertRecentLocations(current = [], place) {
  if (!place || !place.name) return current || [];
  const next = Array.isArray(current) ? [...current] : [];
  const idx = next.findIndex((p) => String(p.name).toLowerCase() === String(place.name).toLowerCase());
  if (idx > -1) {
    next[idx] = {
      ...next[idx],
      name: place.name,
      lat: place.lat,
      lng: place.lng,
      usedCount: (Number(next[idx].usedCount) || 0) + 1,
      lastUsedAt: new Date()
    };
  } else {
    next.unshift({ label: place.name, name: place.name, lat: place.lat, lng: place.lng, usedCount: 1, lastUsedAt: new Date() });
  }
  return next.sort((a, b) => new Date(b.lastUsedAt) - new Date(a.lastUsedAt)).slice(0, 8);
}

async function applyPostBookingEffects({ user, couponCode, pickup, drop, collegeCode, pointsRedeemed = 0 }) {
  if (couponCode) {
    if (!isDbConnected()) {
      const c = memCoupons.get(String(couponCode).toUpperCase());
      if (c) c.usedCount = (Number(c.usedCount) || 0) + 1;
    } else {
      await Coupon.updateOne({ code: String(couponCode).toUpperCase() }, { $inc: { usedCount: 1 } }).catch(() => {});
    }
  }
  ttlCache.del('trust_summary', 'colleges_list');

  if (user) {
    let updatedLocs = upsertRecentLocations(user.savedLocations, pickup);
    if (drop && (!pickup || drop.name !== pickup.name)) {
      updatedLocs = upsertRecentLocations(updatedLocs, drop);
    }
    const nextPts = Math.max(0, (Number(user.loyaltyPoints) || 0) - Math.max(0, pointsRedeemed));
    user.savedLocations = updatedLocs;
    user.loyaltyPoints = nextPts;
    if (collegeCode && !user.collegeCode) user.collegeCode = String(collegeCode).toUpperCase();

    if (isDbConnected() && user._id) {
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            savedLocations: updatedLocs,
            loyaltyPoints: nextPts,
            ...(collegeCode ? { collegeCode: String(collegeCode).toUpperCase() } : {})
          }
        }
      ).catch(() => {});
    }
  }
}

/** Idempotently credit customer loyalty points & completed bookings count on delivery. */
async function creditCompletedBooking(booking) {
  if (!booking || booking.loyaltyPointsEarned > 0) return 0;
  ttlCache.del('trust_summary');
  const total = Number(booking.price && booking.price.total) || 0;
  const pts = Math.max(5, Math.floor(total / 10));
  booking.loyaltyPointsEarned = pts;

  const userId = booking.user && (booking.user._id || booking.user);
  if (!userId) return pts;

  if (!isDbConnected()) {
    const u = memUsers.find((x) => String(x._id) === String(userId));
    if (u) {
      u.loyaltyPoints = (Number(u.loyaltyPoints) || 0) + pts;
      u.completedBookingsCount = (Number(u.completedBookingsCount) || 0) + 1;
    }
    return pts;
  }

  await User.updateOne(
    { _id: userId },
    { $inc: { loyaltyPoints: pts, completedBookingsCount: 1 } }
  ).catch(() => {});
  return pts;
}

function daysAgo(n) {
  return new Date(Date.now() - n * 86400000);
}

/** Build authentic database-backed BI metrics for Admin Operations. */
async function buildAdminBIAnalytics() {
  const [bookings, reviews, coupons, colleges] = isDbConnected()
    ? await Promise.all([
        Booking.find().select('bookingId user serviceType pickup drop pickupTime dropTime holdUntil dropWindow actualDeliveredAt status price payment collegeCode couponCode createdAt bags weightKg distanceKm').lean(),
        Review.find().lean(),
        Coupon.find().lean(),
        College.find().lean()
      ])
    : [
        Array.from(memBookings.values()),
        Array.from(memReviews.values()),
        Array.from(memCoupons.values()),
        Array.from(memColleges.values())
      ];

  const now = new Date();
  const d1 = daysAgo(1);
  const d7 = daysAgo(7);
  const d30 = daysAgo(30);

  let dailyBookings = 0;
  let weeklyBookings = 0;
  let monthlyBookings = 0;
  let cancelledCount = 0;
  let grossRevenue = 0;
  let paidRevenue = 0;
  let gatewayFeesInr = 0;
  let netSettlementInr = 0;
  let evaluatedCompleted = 0;
  let onTimeDelivered = 0;
  let delayedDelivered = 0;
  let activeOverdue = 0;
  const userCounts = {};
  const collegeAgg = {};
  const pickupAgg = {};
  const hourDemand = new Array(24).fill(0);
  const dayDemand = new Array(7).fill(0); // 0=Sun..6=Sat
  const trendMap = {};

  for (const b of bookings) {
    const created = new Date(b.createdAt || b.pickupTime || now);
    if (created >= d1) dailyBookings += 1;
    if (created >= d7) weeklyBookings += 1;
    if (created >= d30) monthlyBookings += 1;

    const uid = String((b.user && b.user._id) || b.user || '');
    if (uid) userCounts[uid] = (userCounts[uid] || 0) + 1;

    if (b.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }

    const dropAt = b.dropTime || b.holdUntil;
    if (dropAt) {
      const graceMin = b.dropWindow === '1hr' ? 60 : b.dropWindow === '30min' ? 30 : 10;
      const deadlineMs = new Date(dropAt).getTime() + graceMin * 60000;
      if (b.status === 'delivered') {
        evaluatedCompleted += 1;
        const doneAtMs = new Date(b.actualDeliveredAt || b.updatedAt || dropAt).getTime();
        if (doneAtMs <= deadlineMs) onTimeDelivered += 1;
        else delayedDelivered += 1;
      } else if (now.getTime() > deadlineMs) {
        activeOverdue += 1;
      }
    }

    const tot = Number(b.price && b.price.total) || 0;
    grossRevenue += tot;
    const paySt = b.payment && b.payment.status;
    if (paySt === 'paid') {
      paidRevenue += tot;
      const feeInr = Number(((b.payment.gatewayFeePaise || 0) / 100).toFixed(2));
      const netInr = b.payment.netSettlementPaise != null
        ? Number((b.payment.netSettlementPaise / 100).toFixed(2))
        : Number((tot - feeInr).toFixed(2));
      gatewayFeesInr += feeInr;
      netSettlementInr += netInr;
    }

    if (b.collegeCode) {
      const cc = String(b.collegeCode).toUpperCase();
      if (!collegeAgg[cc]) collegeAgg[cc] = { code: cc, bookings: 0, revenue: 0 };
      collegeAgg[cc].bookings += 1;
      collegeAgg[cc].revenue += tot;
    }

    const pName = (b.pickup && b.pickup.name) || 'Unknown';
    pickupAgg[pName] = (pickupAgg[pName] || 0) + 1;

    const pTime = new Date(b.pickupTime || created);
    if (!Number.isNaN(pTime.getTime())) {
      hourDemand[pTime.getHours()] += 1;
      dayDemand[pTime.getDay()] += 1;
      const dayKey = pTime.toISOString().slice(0, 10);
      trendMap[dayKey] = (trendMap[dayKey] || 0) + 1;
    }
  }

  const nonCancelled = bookings.length - cancelledCount;
  const distinctUsers = Object.keys(userCounts).length;
  const returningUsers = Object.values(userCounts).filter((c) => c >= 2).length;
  const repeatBookingPct = distinctUsers > 0 ? Math.round((returningUsers / distinctUsers) * 1000) / 10 : 0;
  const cancellationPct = bookings.length > 0 ? Math.round((cancelledCount / bookings.length) * 1000) / 10 : 0;
  const avgOrderValue = nonCancelled > 0 ? Math.round(grossRevenue / nonCancelled) : 0;
  const onTimePct = evaluatedCompleted > 0 ? Math.round((onTimeDelivered / evaluatedCompleted) * 1000) / 10 : 100;

  const approvedReviews = reviews.filter((r) => r.status === 'approved');
  const avgRating = approvedReviews.length
    ? Math.round((approvedReviews.reduce((s, r) => s + Number(r.rating || 0), 0) / approvedReviews.length) * 10) / 10
    : 0;

  const topPickups = Object.entries(pickupAgg)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  return {
    windows: { daily: dailyBookings, weekly: weeklyBookings, monthly: monthlyBookings, total: bookings.length },
    customers: {
      distinctActive: distinctUsers,
      newCustomers: Math.max(0, distinctUsers - returningUsers),
      returningCustomers: returningUsers,
      repeatBookingPct
    },
    financials: {
      grossRevenue,
      paidRevenue,
      avgOrderValue,
      gatewayFeesInr: Number(gatewayFeesInr.toFixed(2)),
      netSettlementInr: Number(netSettlementInr.toFixed(2)),
      cancellationPct,
      cancelledCount
    },
    ratings: {
      average: avgRating,
      approvedCount: approvedReviews.length,
      pendingModerationCount: reviews.filter((r) => r.status === 'pending').length,
      totalReviews: reviews.length
    },
    sla: {
      evaluatedCompleted,
      onTimeDelivered,
      delayedDelivered,
      onTimePct,
      activeOverdue
    },
    colleges: colleges.map((c) => ({
      code: c.code,
      name: c.shortName || c.name,
      bookings: (collegeAgg[c.code] && collegeAgg[c.code].bookings) || 0,
      revenue: (collegeAgg[c.code] && collegeAgg[c.code].revenue) || 0
    })),
    coupons: coupons.map((c) => ({
      code: c.code,
      collegeCode: c.collegeCode || null,
      usedCount: Number(c.usedCount) || 0,
      active: Boolean(c.active)
    })),
    topPickups,
    demandByHour: hourDemand.map((count, hour) => ({ hour, count })),
    demandByDay: dayDemand.map((count, idx) => ({ day: dayNames[idx], count })),
    dailySeries: Object.entries(trendMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-14)
      .map(([date, count]) => ({ date, count }))
  };
}

module.exports = {
  ensureEcosystemSeeded,
  computeLoyaltyTier,
  validateAndComputeDiscount,
  applyPostBookingEffects,
  creditCompletedBooking,
  buildAdminBIAnalytics
};
