const { Schema, model } = require('mongoose');

const MODERATION_STATUSES = ['pending', 'approved', 'rejected'];

const reviewSchema = new Schema(
  {
    bookingId: { type: String, required: true, unique: true, uppercase: true, trim: true, index: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    reviewerName: { type: String, trim: true, maxlength: 80, default: 'Verified Traveler' },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, trim: true, maxlength: 800, default: '' },
    photoUrl: { type: String, trim: true, maxlength: 500, default: null },
    isAnonymous: { type: Boolean, default: false },
    consentToPublish: { type: Boolean, default: true },
    status: { type: String, enum: MODERATION_STATUSES, default: 'pending', index: true },
    moderatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    moderatedAt: { type: Date, default: null },
    moderationNote: { type: String, trim: true, maxlength: 300, default: '' }
  },
  { timestamps: true }
);

reviewSchema.index({ status: 1, createdAt: -1 });

module.exports = model('Review', reviewSchema);
module.exports.MODERATION_STATUSES = MODERATION_STATUSES;
