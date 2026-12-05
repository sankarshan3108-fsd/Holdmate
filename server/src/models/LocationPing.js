const { Schema, model } = require('mongoose');
const pointSchema = require('./pointSchema');

const pingSchema = new Schema({
  vehicle: { type: Schema.Types.ObjectId, ref: 'Vehicle', required: true, index: true },
  location: { type: pointSchema, required: true },
  speed: { type: Number, default: 0 },
  heading: { type: Number, default: 0 },
  at: { type: Date, default: Date.now }
});

// Retain GPS history permanently (ordered index for timeline queries; no TTL expiration).
pingSchema.index({ at: -1 });
pingSchema.index({ vehicle: 1, at: -1 });

module.exports = model('LocationPing', pingSchema);
