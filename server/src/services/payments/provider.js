/**
 * Modular Payment Provider Registry & Transparent Indian Gateway Fee Calculator.
 * Keeps payment provider selection, UPI Intent generation, fee accounting, and
 * receipt building decoupled from booking business logic.
 */
const env = require('../../config/env');
const razorpay = require('../razorpay.service');

const PROVIDERS = [
  {
    id: 'upi_direct',
    name: 'Direct Merchant UPI Intent / QR',
    methods: ['upi'],
    supportsAutoWebhook: false,
    supportsAutoRefund: false,
    commissionSummary: '0% MDR on P2M UPI (bank settlement dependent; requires UTR / reference verification)',
    feeRates: { upi: 0 },
    settlement: 'T+0 / Instant via merchant bank UPI',
    recommendedForZeroFee: true
  },
  {
    id: 'razorpay',
    name: 'Razorpay Payment Gateway',
    methods: ['upi', 'card', 'netbanking', 'wallet'],
    supportsAutoWebhook: true,
    supportsAutoRefund: true,
    commissionSummary: '0% standard UPI per applicable RBI/NPCI P2M slabs (check merchant plan); 2% + 18% GST (2.36%) on Cards, NetBanking & Wallets',
    feeRates: { upi: 0, card: 0.02, netbanking: 0.02, wallet: 0.02 },
    gstOnFeeRate: 0.18,
    settlement: 'T+2 business days',
    recommendedForZeroFee: false
  },
  {
    id: 'cashfree_comparison',
    name: 'Cashfree / PayU (Comparison Reference)',
    methods: ['upi', 'card', 'netbanking'],
    supportsAutoWebhook: true,
    supportsAutoRefund: true,
    commissionSummary: '0% standard P2M UPI on eligible plans; ~1.95%–2% + 18% GST on Cards & NetBanking',
    feeRates: { upi: 0, card: 0.0195, netbanking: 0.0195 },
    gstOnFeeRate: 0.18,
    settlement: 'T+1 to T+2 business days',
    recommendedForZeroFee: false
  }
];

function calculateGatewayFee({ provider = 'razorpay', method = 'upi', amountPaise = 0 }) {
  const amt = Math.max(0, Math.round(Number(amountPaise) || 0));
  const m = String(method || 'upi').toLowerCase();
  const prov = String(provider || 'razorpay').toLowerCase();

  if (prov === 'simulated' || prov === 'upi_direct') {
    return {
      provider: prov,
      method: m,
      amountPaise: amt,
      feeRate: 0,
      baseFeePaise: 0,
      gstPaise: 0,
      totalFeePaise: 0,
      netSettlementPaise: amt,
      note: prov === 'upi_direct'
        ? '0% P2M UPI fee (verify customer UTR / bank ref in reconciliation).'
        : 'Development simulation (no external gateway charge).'
    };
  }

  // Razorpay default slab: 0% for standard UPI on eligible P2M plans, 2% + 18% GST on cards/netbanking/wallets
  const baseRate = m === 'upi' ? 0 : 0.02;
  const baseFeePaise = Math.round(amt * baseRate);
  const gstPaise = Math.round(baseFeePaise * 0.18);
  const totalFeePaise = baseFeePaise + gstPaise;
  return {
    provider: prov,
    method: m,
    amountPaise: amt,
    feeRate: baseRate,
    baseFeePaise,
    gstPaise,
    totalFeePaise,
    netSettlementPaise: Math.max(0, amt - totalFeePaise),
    note: m === 'upi'
      ? '0% standard UPI rate on eligible P2M merchant plans (check Razorpay dashboard for commercial overrides).'
      : '2.00% + 18% GST (2.36% effective) gateway charge.'
  };
}

function buildDirectUpiUri({ bookingId, amountInr, vpa }) {
  const pa = encodeURIComponent(vpa || process.env.MERCHANT_UPI_VPA || 'holdmate@okaxis');
  const pn = encodeURIComponent('HoldMate Logistics');
  const tr = encodeURIComponent(bookingId);
  const tn = encodeURIComponent(`HoldMate Cloakroom ${bookingId}`);
  const am = Number(amountInr || 0).toFixed(2);
  return `upi://pay?pa=${pa}&pn=${pn}&tr=${tr}&tn=${tn}&am=${am}&cu=INR`;
}

function listProviderComparison() {
  return {
    razorpayLiveConfigured: razorpay.isConfigured(),
    directUpiConfigured: true,
    merchantUpiVpa: process.env.MERCHANT_UPI_VPA || 'holdmate@okaxis',
    providers: PROVIDERS,
    recommendation:
      'Default customers to UPI first (0% MDR on eligible P2M UPI Intent or Razorpay UPI flow) and keep Cards/NetBanking available for fallback with transparent 2.36% gateway fee accounting.'
  };
}

function generateReceiptNumber(bookingId) {
  const suffix = String(bookingId || 'HM').replace(/[^A-Z0-9]/gi, '');
  return `RCPT-${suffix}-${Date.now().toString(36).toUpperCase().slice(-4)}`;
}

function buildReceipt(booking) {
  const p = booking.price || {};
  const pay = booking.payment || {};
  const amountPaise = pay.amountPaise || Math.round((p.total || 0) * 100);
  const feeBreakdown = calculateGatewayFee({
    provider: pay.provider || 'simulated',
    method: pay.method || 'upi',
    amountPaise
  });
  return {
    receiptNumber: pay.receiptNumber || generateReceiptNumber(booking.bookingId),
    bookingId: booking.bookingId,
    issuedAt: pay.paidAt || booking.createdAt || new Date(),
    customer: booking.user && booking.user.name ? booking.user.name : 'HoldMate Traveler',
    route: `${booking.pickup?.name || ''} → ${booking.drop?.name || ''}`,
    serviceType: booking.serviceType,
    pickupTime: booking.pickupTime || null,
    dropTime: booking.dropTime || booking.holdUntil || null,
    dropWindow: booking.dropWindow || '30min',
    dropInstructions: booking.dropInstructions || '',
    bags: booking.bags,
    weightKg: booking.weightKg,
    holdHours: booking.holdHours,
    couponCode: booking.couponCode || null,
    collegeCode: booking.collegeCode || null,
    priceBreakdown: {
      base: p.base || 0,
      distance: p.distance || 0,
      time: p.time || 0,
      weight: p.weight || 0,
      bagCharge: p.bagCharge || 0,
      subtotal: p.subtotal || p.total || 0,
      couponDiscount: p.couponDiscount || 0,
      loyaltyDiscount: p.loyaltyDiscount || 0,
      groupDiscount: p.groupDiscount || 0,
      total: p.total || 0
    },
    payment: {
      status: pay.status || 'pending',
      provider: pay.provider || null,
      method: pay.method || null,
      ref: pay.ref || null,
      orderId: pay.orderId || null,
      paidAt: pay.paidAt || null,
      gatewayFeeInr: Number(((pay.gatewayFeePaise ?? feeBreakdown.totalFeePaise) / 100).toFixed(2)),
      netSettlementInr: Number(((pay.netSettlementPaise ?? feeBreakdown.netSettlementPaise) / 100).toFixed(2))
    },
    supportPhone: '+91 93619 85853',
    supportEmail: 'support@holdmate.in'
  };
}

module.exports = {
  PROVIDERS,
  calculateGatewayFee,
  buildDirectUpiUri,
  listProviderComparison,
  generateReceiptNumber,
  buildReceipt
};
