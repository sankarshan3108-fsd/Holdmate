/**
 * Operational & WhatsApp dispatch audit logs for the Admin Portal.
 */
const mongoose = require('mongoose');

const activityLogSchema = new mongoose.Schema(
  {
    category: {
      type: String,
      enum: ['whatsapp', 'booking', 'payment', 'handover', 'fleet', 'auth', 'system'],
      default: 'system',
      index: true
    },
    level: { type: String, enum: ['info', 'warn', 'error'], default: 'info', index: true },
    action: { type: String, required: true, trim: true, maxlength: 80 },
    bookingId: { type: String, trim: true, uppercase: true, index: true },
    phone: { type: String, trim: true, maxlength: 20, index: true },
    actor: {
      id: { type: String },
      name: { type: String },
      role: { type: String }
    },
    summary: { type: String, required: true, trim: true, maxlength: 300 },
    message: { type: String, trim: true, maxlength: 4000 },
    meta: { type: mongoose.Schema.Types.Mixed }
  },
  { timestamps: { createdAt: true, updatedAt: false }, bufferCommands: false }
);

activityLogSchema.index({ createdAt: -1 });
activityLogSchema.index({ category: 1, createdAt: -1 });

module.exports = mongoose.model('ActivityLog', activityLogSchema);
