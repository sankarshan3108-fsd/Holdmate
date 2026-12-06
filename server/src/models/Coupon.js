const { Schema, model } = require('mongoose');

const couponSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z0-9_-]{3,32}$/, index: true },
    title: { type: String, trim: true, maxlength: 120, default: 'HoldMate Promo' },
    collegeCode: { type: String, uppercase: true, trim: true, default: null, index: true },
    discountType: { type: String, enum: ['percent', 'flat'], required: true, default: 'percent' },
    discountValue: { type: Number, required: true, min: 1, max: 5000 },
    maxDiscount: { type: Number, min: 1, default: null },
    minOrderTotal: { type: Number, min: 0, default: 0 },
    firstBookingOnly: { type: Boolean, default: false },
    ambassadorCode: { type: String, uppercase: true, trim: true, default: null, index: true },
    batchTag: { type: String, trim: true, maxlength: 64, default: null },
    maxUses: { type: Number, min: 1, default: null },
    usedCount: { type: Number, min: 0, default: 0 },
    expiresAt: { type: Date, default: null },
    active: { type: Boolean, default: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

module.exports = model('Coupon', couponSchema);
