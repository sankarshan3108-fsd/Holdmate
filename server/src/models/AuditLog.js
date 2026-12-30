const { Schema, model } = require('mongoose');

const SOURCES = ['server', 'client', 'webhook', 'socket', 'system'];
const CATEGORIES = [
  'auth',
  'booking',
  'payment',
  'captain',
  'fleet',
  'admin',
  'customer',
  'client_ui',
  'navigation',
  'quote',
  'gps',
  'upload',
  'partner',
  'notification',
  'realtime',
  'security',
  'error',
  'system'
];
const SEVERITIES = ['info', 'warn', 'error', 'critical'];

const auditLogSchema = new Schema(
  {
    eventId: { type: String, required: true, unique: true, index: true },
    occurredAt: { type: Date, required: true, default: Date.now, index: true },
    source: { type: String, enum: SOURCES, default: 'server', index: true },
    category: { type: String, enum: CATEGORIES, required: true, index: true },
    action: { type: String, required: true, trim: true, maxlength: 120, index: true },
    severity: { type: String, enum: SEVERITIES, default: 'info', index: true },
    message: { type: String, trim: true, maxlength: 500, default: '' },
    actor: {
      userId: { type: String, default: null, index: true },
      name: { type: String, default: null },
      email: { type: String, default: null },
      phone: { type: String, default: null },
      role: { type: String, default: 'anonymous' }
    },
    target: {
      type: { type: String, default: null },
      id: { type: String, default: null, index: true },
      label: { type: String, default: null }
    },
    bookingId: { type: String, default: null, index: true },
    vehicleCode: { type: String, default: null, index: true },
    sessionId: { type: String, default: null, index: true },
    request: {
      requestId: { type: String, default: null },
      method: { type: String, default: null },
      path: { type: String, default: null },
      statusCode: { type: Number, default: null },
      durationMs: { type: Number, default: null },
      ip: { type: String, default: null },
      userAgent: { type: String, default: null },
      origin: { type: String, default: null }
    },
    page: {
      url: { type: String, default: null },
      path: { type: String, default: null },
      title: { type: String, default: null },
      referrer: { type: String, default: null },
      viewport: { type: String, default: null }
    },
    changes: {
      before: { type: Schema.Types.Mixed, default: undefined },
      after: { type: Schema.Types.Mixed, default: undefined }
    },
    metadata: { type: Schema.Types.Mixed, default: undefined },
    immutable: { type: Boolean, default: true, immutable: true }
  },
  {
    timestamps: { createdAt: 'ingestedAt', updatedAt: false },
    versionKey: false
  }
);

// Compound indexes for fast admin audit exploration (no TTL — logs are permanently retained).
auditLogSchema.index({ occurredAt: -1 });
auditLogSchema.index({ category: 1, occurredAt: -1 });
auditLogSchema.index({ source: 1, occurredAt: -1 });
auditLogSchema.index({ severity: 1, occurredAt: -1 });
auditLogSchema.index({ 'actor.userId': 1, occurredAt: -1 });
auditLogSchema.index({ bookingId: 1, occurredAt: -1 });
auditLogSchema.index({ sessionId: 1, occurredAt: -1 });
auditLogSchema.index({ action: 1, occurredAt: -1 });

// Enforce append-only immutability at the ODM layer.
// Mongoose 9 middleware: throwing rejects the query (no next callback)
const blockMutation = function blockMutation() {
  throw new Error('AuditLog is append-only and cannot be modified or deleted.');
};

[
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
  'findByIdAndDelete',
  'findByIdAndUpdate'
].forEach((hook) => {
  auditLogSchema.pre(hook, blockMutation);
});

module.exports = model('AuditLog', auditLogSchema);
module.exports.SOURCES = SOURCES;
module.exports.CATEGORIES = CATEGORIES;
module.exports.SEVERITIES = SEVERITIES;
