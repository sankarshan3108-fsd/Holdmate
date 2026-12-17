const { Schema, model } = require('mongoose');

const STATUSES = ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived', 'delivered', 'cancelled'];
const ACTIVE_STATUSES = ['booked', 'picked_up', 'in_locker', 'on_the_way', 'arrived'];

const placeSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 }
  },
  { _id: false }
);

const bookingSchema = new Schema(
  {
    bookingId: { type: String, required: true, unique: true, match: /^HM-[A-Z0-9]{4,8}$/ },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    serviceType: { type: String, enum: ['standard', 'scheduled', 'express', 'store', 'events'], required: true },
    pickup: { type: placeSchema, required: true },
    drop: { type: placeSchema, required: true },
    pickupTime: { type: Date, required: true, index: true },
    dropTime: { type: Date, index: true },
    dropWindow: { type: String, enum: ['exact', '30min', '1hr'], default: '30min' },
    dropInstructions: { type: String, trim: true, maxlength: 300, default: '' },
    dropContact: {
      type: {
        name: { type: String, trim: true, maxlength: 80, default: null },
        phone: { type: String, trim: true, maxlength: 20, default: null }
      },
      _id: false,
      default: null
    },
    holdHours: { type: Number, required: true, min: 1, max: 48 },
    holdUntil: { type: Date, index: true },
    actualPickedUpAt: { type: Date, default: null },
    actualDeliveredAt: { type: Date, default: null },
    bags: { type: Number, required: true, min: 1 },
    weightKg: { type: Number, required: true, min: 1 },
    distanceKm: { type: Number, required: true, min: 0 },
    price: {
      base: Number,
      distance: Number,
      time: Number,
      weight: Number,
      bagCharge: Number,   // events only (₹20 per bag)
      multiplier: Number,
      subtotal: Number,
      discountTotal: { type: Number, default: 0 },
      couponDiscount: { type: Number, default: 0 },
      loyaltyDiscount: { type: Number, default: 0 },
      groupDiscount: { type: Number, default: 0 },
      total: { type: Number, required: true }
    },
    collegeCode: { type: String, uppercase: true, trim: true, default: null, index: true },
    couponCode: { type: String, uppercase: true, trim: true, default: null, index: true },
    ambassadorCode: { type: String, uppercase: true, trim: true, default: null, index: true },
    groupBookingId: { type: String, uppercase: true, trim: true, default: null, index: true },
    groupOrganizer: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    groupMemberLabel: { type: String, trim: true, maxlength: 80, default: null },
    loyaltyPointsEarned: { type: Number, default: 0 },
    loyaltyPointsRedeemed: { type: Number, default: 0 },
    reminderRequested: { type: Boolean, default: true },
    notes: { type: String, trim: true, maxlength: 300, default: '' },
    contactEmail: { type: String, trim: true, lowercase: true, maxlength: 160, default: null },
    vehicle: { type: Schema.Types.ObjectId, ref: 'Vehicle', index: true },
    locker: { type: Schema.Types.ObjectId, ref: 'Locker' },
    sealNumber: { type: String, index: true },
    photos: [{ type: String, maxlength: 500 }],
    otpHash: { type: String, required: true, select: false },
    handoverAttempts: { type: Number, default: 0, select: false },
    status: { type: String, enum: STATUSES, default: 'booked', index: true },
    statusHistory: [
      {
        _id: false,
        status: { type: String, enum: STATUSES, required: true },
        at: { type: Date, default: Date.now },
        by: { type: Schema.Types.ObjectId, ref: 'User' },
        actorName: { type: String, default: null },
        actorRole: { type: String, default: null },
        note: { type: String, default: null }
      }
    ],
    payment: {
      status: { type: String, enum: ['pending', 'pending_verification', 'paid', 'refund_pending', 'refunded', 'failed'], default: 'pending' },
      provider: { type: String, default: null },
      method: { type: String, default: null },
      ref: { type: String, default: null },
      orderId: { type: String, default: null, index: true },
      refundId: { type: String, default: null },
      paidAt: { type: Date, default: null },
      refundedAt: { type: Date, default: null },
      amountPaise: { type: Number, default: null },
      gatewayFeePaise: { type: Number, default: 0 },
      netSettlementPaise: { type: Number, default: null },
      receiptNumber: { type: String, default: null },
      adjustment: { type: Schema.Types.Mixed, default: null }
    }
  },
  { timestamps: true }
);

bookingSchema.pre('validate', function syncHoldUntil(next) {
  if (this.pickupTime && this.dropTime) {
    const startMs = new Date(this.pickupTime).getTime();
    const endMs = new Date(this.dropTime).getTime();
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      this.holdUntil = new Date(endMs);
      if (!this.holdHours) {
        this.holdHours = Math.max(1, Math.min(48, Math.ceil((endMs - startMs) / 3600000)));
      }
    }
  } else if (this.pickupTime && this.holdHours) {
    const computedEnd = new Date(new Date(this.pickupTime).getTime() + this.holdHours * 3600000);
    if (!this.dropTime) this.dropTime = computedEnd;
    if (!this.holdUntil) this.holdUntil = computedEnd;
  }
  next();
});

bookingSchema.index({ createdAt: -1 });
bookingSchema.index({ user: 1, createdAt: -1 });
bookingSchema.index({ status: 1, createdAt: -1 });
bookingSchema.index({ dropTime: 1, status: 1 });
bookingSchema.index({ vehicle: 1, status: 1, pickupTime: 1, holdUntil: 1 });
bookingSchema.index({ vehicle: 1, status: 1, pickupTime: 1, dropTime: 1 });
bookingSchema.index({ status: 1, collegeCode: 1 });

bookingSchema.statics.STATUSES = STATUSES;
bookingSchema.statics.ACTIVE_STATUSES = ACTIVE_STATUSES;

module.exports = model('Booking', bookingSchema);
module.exports.STATUSES = STATUSES;
module.exports.ACTIVE_STATUSES = ACTIVE_STATUSES;
