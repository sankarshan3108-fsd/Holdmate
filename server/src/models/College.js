const { Schema, model } = require('mongoose');

const pickupSpotSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 140 },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 }
  },
  { _id: false }
);

const collegeSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z0-9_-]{2,24}$/, index: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    shortName: { type: String, required: true, trim: true, maxlength: 60 },
    address: { type: String, trim: true, maxlength: 240, default: 'Coimbatore, Tamil Nadu' },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 },
    pickupSpots: { type: [pickupSpotSchema], default: [] },
    storageCapacity: { type: Number, default: 24, min: 1, max: 500 },
    defaultCouponCode: { type: String, uppercase: true, trim: true, default: null },
    ambassadorCode: { type: String, uppercase: true, trim: true, default: null },
    eventPricingNote: { type: String, trim: true, maxlength: 240, default: '' },
    active: { type: Boolean, default: true, index: true }
  },
  { timestamps: true }
);

module.exports = model('College', collegeSchema);
