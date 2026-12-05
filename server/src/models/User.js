const { Schema, model } = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new Schema(
  {
    name: { type: String, trim: true, maxlength: 80, default: 'HoldMate customer' },
    email: { type: String, trim: true, lowercase: true, unique: true, sparse: true },
    phone: { type: String, trim: true, sparse: true },
    gender: { type: String, trim: true, default: '' },
    password: { type: String }, // bcrypt hash
    role: { type: String, enum: ['customer', 'captain', 'admin'], default: 'customer', index: true },
    lastLoginAt: { type: Date, default: null },
    lastSeenAt: { type: Date, default: null },
    loginCount: { type: Number, default: 0 }
  },
  { timestamps: true }
);

userSchema.pre('save', async function () {
  if (!this.isModified('password') || !this.password) return;
  this.password = await bcrypt.hash(this.password, 10);
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  if (!this.password) return false;
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id,
    name: this.name,
    email: this.email,
    phone: this.phone,
    gender: this.gender || '',
    role: this.role
  };
};

module.exports = model('User', userSchema);
