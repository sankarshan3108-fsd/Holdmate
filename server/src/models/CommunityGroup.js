const { Schema, model } = require('mongoose');

const GROUP_TYPES = ['college', 'university', 'hostel', 'corporate', 'frequent_travelers', 'event'];

const communityGroupSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, match: /^[a-z0-9-]{3,40}$/, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    type: { type: String, enum: GROUP_TYPES, required: true, default: 'college', index: true },
    collegeCode: { type: String, uppercase: true, trim: true, default: null },
    description: { type: String, trim: true, maxlength: 300, default: '' },
    groupDiscountPercent: { type: Number, min: 0, max: 35, default: 10 },
    memberIds: [{ type: String }],
    active: { type: Boolean, default: true, index: true }
  },
  { timestamps: true }
);

module.exports = model('CommunityGroup', communityGroupSchema);
module.exports.GROUP_TYPES = GROUP_TYPES;
