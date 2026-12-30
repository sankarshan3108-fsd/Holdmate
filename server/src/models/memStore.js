const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const isDbConnected = () => mongoose.connection.readyState === 1;
// In production the in-memory demo data is never used, even if the database drops out
const memoryAllowed = () => !require('../config/env').isProd;

function publicUserView(u) {
  return {
    id: u._id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    gender: u.gender || '',
    role: u.role,
    loyaltyPoints: Number(u.loyaltyPoints) || 0,
    completedBookingsCount: Number(u.completedBookingsCount) || 0,
    referralCode: u.referralCode || null,
    collegeCode: u.collegeCode || null,
    communitySlugs: Array.isArray(u.communitySlugs) ? u.communitySlugs : [],
    savedLocations: Array.isArray(u.savedLocations) ? u.savedLocations : []
  };
}

const memUsers = [
  {
    _id: 'usr_demo_4821',
    name: 'Demo Traveler',
    email: 'traveler@holdmate.in',
    phone: '9000000009',
    gender: 'Male',
    role: 'customer',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    referralCode: 'HM-DEMO09',
    collegeCode: null,
    communitySlugs: [],
    savedLocations: [],
    toPublic() { return publicUserView(this); },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_admin',
    name: 'HoldMate Operations',
    email: 'admin@holdmate.in',
    phone: '9876543210',
    gender: 'Other',
    role: 'admin',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    referralCode: 'HM-OPS01',
    collegeCode: null,
    communitySlugs: [],
    savedLocations: [],
    toPublic() { return publicUserView(this); },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_admin_demo',
    name: 'HoldMate Admin',
    email: 'ops@holdmate.in',
    phone: '9000000001',
    gender: 'Other',
    role: 'admin',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    referralCode: 'HM-ADM01',
    collegeCode: null,
    communitySlugs: [],
    savedLocations: [],
    toPublic() { return publicUserView(this); },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_cap_kumar',
    name: 'Captain R. Kumar',
    email: 'kumar@holdmate.in',
    phone: '9000000002',
    gender: 'Male',
    role: 'captain',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    referralCode: 'HM-CAP02',
    collegeCode: null,
    communitySlugs: [],
    savedLocations: [],
    toPublic() { return publicUserView(this); },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_cap_priya',
    name: 'Captain S. Priya',
    email: 'priya@holdmate.in',
    phone: '9000000003',
    gender: 'Female',
    role: 'captain',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    referralCode: 'HM-CAP03',
    collegeCode: null,
    communitySlugs: [],
    savedLocations: [],
    toPublic() { return publicUserView(this); },
    async comparePassword() { return true; }
  }
];

const SEED_COLLEGES = [
  {
    code: 'KARUNYA',
    name: 'Karunya Institute (Kovaipudur Transit Hub)',
    shortName: 'Karunya Hub',
    address: 'Kovaipudur Shuttle Gate, Coimbatore 641042',
    lat: 10.9450,
    lng: 76.9350,
    pickupSpots: [
      { name: 'Karunya Shuttle Gate (Kovaipudur)', lat: 10.9450, lng: 76.9350 },
      { name: 'Ukkadam Hostel Feeder Stop', lat: 10.9870, lng: 76.9590 }
    ],
    storageCapacity: 32,
    defaultCouponCode: 'KARUNYA10',
    ambassadorCode: 'KITS-AMB-01',
    eventPricingNote: '10% off student luggage & hostel break holds via KARUNYA10',
    active: true
  },
  {
    code: 'PSGTECH',
    name: 'PSG College of Technology',
    shortName: 'PSG Tech',
    address: 'Avinashi Road, Peelamedu, Coimbatore 641004',
    lat: 11.0247,
    lng: 77.0028,
    pickupSpots: [
      { name: 'PSG Tech Main Gate (Peelamedu)', lat: 11.0247, lng: 77.0028 },
      { name: 'PSG Hostel Block Bay', lat: 11.0265, lng: 77.0055 }
    ],
    storageCapacity: 40,
    defaultCouponCode: 'COLLEGE20',
    ambassadorCode: 'PSG-AMB-01',
    eventPricingNote: '20% semester break & placement travel promo via COLLEGE20',
    active: true
  },
  {
    code: 'CIT',
    name: 'Coimbatore Institute of Technology',
    shortName: 'CIT',
    address: 'Civil Aerodrome Post, Peelamedu, Coimbatore 641014',
    lat: 11.0285,
    lng: 77.0273,
    pickupSpots: [
      { name: 'CIT Airport Road Gate', lat: 11.0285, lng: 77.0273 }
    ],
    storageCapacity: 24,
    defaultCouponCode: 'COLLEGE20',
    ambassadorCode: 'CIT-AMB-01',
    eventPricingNote: 'Airport shuttle & exam checkout hold with COLLEGE20',
    active: true
  },
  {
    code: 'KCT',
    name: 'Kumaraguru College of Technology',
    shortName: 'Kumaraguru (KCT)',
    address: 'Chinnavedampatti, Saravanampatti, Coimbatore 641049',
    lat: 11.0777,
    lng: 76.9892,
    pickupSpots: [
      { name: 'KCT Campus Main Arch', lat: 11.0777, lng: 76.9892 }
    ],
    storageCapacity: 28,
    defaultCouponCode: 'COLLEGE20',
    ambassadorCode: 'KCT-AMB-01',
    eventPricingNote: 'Group luggage pickup for campus fests & departures',
    active: true
  },
  {
    code: 'SKCET',
    name: 'Sri Krishna College of Engineering & Technology',
    shortName: 'SKCET Kuniamuthur',
    address: 'Sugunapuram, Kuniamuthur, Coimbatore 641008',
    lat: 10.9383,
    lng: 76.9587,
    pickupSpots: [
      { name: 'SKCET Palakkad Main Road Gate', lat: 10.9383, lng: 76.9587 }
    ],
    storageCapacity: 24,
    defaultCouponCode: 'FIRSTBOOK',
    ambassadorCode: 'SKCET-AMB-01',
    eventPricingNote: 'First-trip student discount via FIRSTBOOK or COLLEGE20',
    active: true
  },
  {
    code: 'BHARATHIAR',
    name: 'Bharathiar University & Maruthamalai Rd Hub',
    shortName: 'Bharathiar Univ',
    address: 'Maruthamalai Main Road, Vadavalli, Coimbatore 641046',
    lat: 11.0380,
    lng: 76.8850,
    pickupSpots: [
      { name: 'Bharathiar University / Vadavalli', lat: 11.0380, lng: 76.8850 }
    ],
    storageCapacity: 22,
    defaultCouponCode: 'COLLEGE20',
    ambassadorCode: 'BU-AMB-01',
    eventPricingNote: 'Weekend & exam run student passes via COLLEGE20',
    active: true
  },
  {
    code: 'KARPAGAM',
    name: 'Karpagam & Pollachi Rd Belt Hub',
    shortName: 'Pollachi Rd / Karpagam',
    address: 'Eachanari Pollachi Main Rd, Coimbatore 641021',
    lat: 10.9160,
    lng: 76.9760,
    pickupSpots: [
      { name: 'Pollachi Rd / Karpagam (Eachanari)', lat: 10.9160, lng: 76.9760 }
    ],
    storageCapacity: 24,
    defaultCouponCode: 'COLLEGE20',
    ambassadorCode: 'KAHE-AMB-01',
    eventPricingNote: '₹99 entry student corridor & goods-auto hostel pickup',
    active: true
  },
  {
    code: 'AMRITA',
    name: 'Amrita Vishwa Vidyapeetham (Ettimadai Feeder)',
    shortName: 'Amrita Feeder',
    address: 'Madukkarai Highway Feeder Gate, Coimbatore 641105',
    lat: 10.9050,
    lng: 76.9420,
    pickupSpots: [
      { name: 'Amrita Ettimadai Feeder (Madukkarai)', lat: 10.9050, lng: 76.9420 }
    ],
    storageCapacity: 26,
    defaultCouponCode: 'COLLEGE20',
    ambassadorCode: 'AMR-AMB-01',
    eventPricingNote: 'Scheduled weekend goods-auto runs via COLLEGE20',
    active: true
  }
];

const SEED_COUPONS = [
  {
    code: 'KARUNYA10',
    title: 'Karunya Student 10% Off',
    collegeCode: 'KARUNYA',
    discountType: 'percent',
    discountValue: 10,
    maxDiscount: 150,
    minOrderTotal: 90,
    firstBookingOnly: false,
    ambassadorCode: 'KITS-AMB-01',
    batchTag: 'campus-pilot',
    maxUses: null,
    usedCount: 0,
    active: true
  },
  {
    code: 'COLLEGE20',
    title: 'Campus & Hostel 20% Off',
    collegeCode: null,
    discountType: 'percent',
    discountValue: 20,
    maxDiscount: 200,
    minOrderTotal: 120,
    firstBookingOnly: false,
    ambassadorCode: 'CAMPUS-ALL',
    batchTag: 'campus-pilot',
    maxUses: null,
    usedCount: 0,
    active: true
  },
  {
    code: 'FIRSTBOOK',
    title: 'First Booking ₹50 Off',
    collegeCode: null,
    discountType: 'flat',
    discountValue: 50,
    maxDiscount: 50,
    minOrderTotal: 100,
    firstBookingOnly: true,
    ambassadorCode: null,
    batchTag: 'onboarding',
    maxUses: null,
    usedCount: 0,
    active: true
  },
  {
    code: 'GROUP15',
    title: 'Group Travel 15% Off',
    collegeCode: null,
    discountType: 'percent',
    discountValue: 15,
    maxDiscount: 300,
    minOrderTotal: 150,
    firstBookingOnly: false,
    ambassadorCode: null,
    batchTag: 'community-group',
    maxUses: null,
    usedCount: 0,
    active: true
  }
];

const SEED_COMMUNITIES = [
  {
    slug: 'karunya-hostel-express',
    name: 'Karunya Hostel & Break Travelers',
    type: 'hostel',
    collegeCode: 'KARUNYA',
    description: 'Coordinated hostel check-out holds and Coimbatore Junction / CJB airport drops.',
    groupDiscountPercent: 10,
    memberIds: [],
    active: true
  },
  {
    slug: 'psg-tech-campus-circle',
    name: 'PSG Tech Campus Circle',
    type: 'college',
    collegeCode: 'PSGTECH',
    description: 'Student luggage transfers between Peelamedu hostels, Junction, and Airport.',
    groupDiscountPercent: 12,
    memberIds: [],
    active: true
  },
  {
    slug: 'coimbatore-frequent-travelers',
    name: 'Coimbatore Frequent Rail & Air Flyers',
    type: 'frequent_travelers',
    collegeCode: null,
    description: 'Priority locker holds and repeat-traveler perks across Coimbatore.',
    groupDiscountPercent: 10,
    memberIds: [],
    active: true
  },
  {
    slug: 'event-wedding-groups',
    name: 'Coimbatore Events & Wedding Convoy',
    type: 'event',
    collegeCode: null,
    description: 'Multi-bag group storage for weddings, conferences, and campus fests.',
    groupDiscountPercent: 15,
    memberIds: [],
    active: true
  }
];

const memBookings = new Map();
const memAuditLogs = [];
const memReviews = new Map();
const memColleges = new Map(SEED_COLLEGES.map((c) => [c.code, { ...c, pickupSpots: [...c.pickupSpots] }]));
const memCoupons = new Map(SEED_COUPONS.map((c) => [c.code, { ...c }]));
const memCommunities = new Map(SEED_COMMUNITIES.map((g) => [g.slug, { ...g, memberIds: [...g.memberIds] }]));

async function findUserById(id, UserModel) {
  if (isDbConnected()) {
    try {
      return (await UserModel.findById(id)) || null;
    } catch (e) {}
  }
  if (!memoryAllowed()) return null;
  return memUsers.find(u => String(u._id) === String(id)) || null;
}

async function findUserByEmail(email, UserModel) {
  if (isDbConnected()) {
    try {
      return (await UserModel.findOne({ email })) || null;
    } catch (e) {}
  }
  if (!memoryAllowed()) return null;
  return memUsers.find(u => u.email === email) || null;
}

async function findUserByPhone(phone, UserModel) {
  if (isDbConnected()) {
    try {
      return (await UserModel.findOne({ phone })) || null;
    } catch (e) {}
  }
  if (!memoryAllowed()) return null;
  return memUsers.find(u => u.phone === phone) || null;
}

async function findUserByEmailOrPhone(identifier, UserModel) {
  if (!identifier) return null;
  const str = identifier.trim();
  if (str.includes('@')) {
    return await findUserByEmail(str.toLowerCase(), UserModel);
  }
  const byPhone = await findUserByPhone(str, UserModel);
  if (byPhone) return byPhone;
  return await findUserByEmail(str.toLowerCase(), UserModel);
}

async function createUser(data, UserModel) {
  if (isDbConnected()) {
    try {
      const doc = await UserModel.create(data);
      console.log(`[db] User permanently saved to MongoDB Atlas: ${doc.email} (id: ${doc._id})`);
      return doc;
    } catch (e) {
      console.error('[db] MongoDB create error:', e.message);
      // If validation or duplicate error, rethrow so controller returns proper error to user
      if (e.code === 11000 || e.name === 'ValidationError') {
        throw e;
      }
    }
  }
  if (!memoryAllowed()) {
    const err = new Error('The database is not available. Please try again in a minute.');
    err.status = 503;
    err.code = 'DB_UNAVAILABLE';
    throw err;
  }
  const hashedPassword = data.password ? await bcrypt.hash(data.password, 10) : undefined;
  const user = {
    _id: 'usr_' + Date.now() + Math.floor(Math.random() * 1000),
    name: data.name || 'HoldMate customer',
    email: data.email,
    phone: data.phone,
    gender: data.gender || '',
    password: hashedPassword,
    role: data.role || 'customer',
    loyaltyPoints: 0,
    completedBookingsCount: 0,
    referralCode: `HM-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    referredBy: data.referredBy || null,
    collegeCode: data.collegeCode || null,
    communitySlugs: [],
    savedLocations: [],
    toPublic() { return publicUserView(this); },
    async comparePassword(cand) {
      if (!this.password) return false;
      return bcrypt.compare(cand, this.password);
    }
  };
  memUsers.push(user);
  return user;
}

module.exports = {
  isDbConnected,
  memoryAllowed,
  publicUserView,
  memUsers,
  memBookings,
  memAuditLogs,
  memReviews,
  memColleges,
  memCoupons,
  memCommunities,
  SEED_COLLEGES,
  SEED_COUPONS,
  SEED_COMMUNITIES,
  findUserById,
  findUserByEmail,
  findUserByPhone,
  findUserByEmailOrPhone,
  createUser
};
