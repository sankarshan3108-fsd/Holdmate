const { Schema, model } = require('mongoose');

const partnerEnquirySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    organisation: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 160 },
    status: { type: String, enum: ['new', 'contacted', 'closed'], default: 'new', index: true },
    notes: { type: String, trim: true, maxlength: 500, default: '' }
  },
  { timestamps: true }
);

module.exports = model('PartnerEnquiry', partnerEnquirySchema);
