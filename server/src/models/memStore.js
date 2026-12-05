const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const isDbConnected = () => mongoose.connection.readyState === 1;

const memUsers = [
  {
    _id: 'usr_demo_4821',
    name: 'Demo Traveler',
    email: 'traveler@holdmate.in',
    phone: '9000000009',
    gender: 'Male',
    role: 'customer',
    toPublic() { return { id: this._id, name: this.name, email: this.email, phone: this.phone, gender: this.gender, role: this.role }; },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_admin',
    name: 'HoldMate Operations',
    email: 'admin@holdmate.in',
    phone: '9876543210',
    gender: 'Other',
    role: 'admin',
    toPublic() { return { id: this._id, name: this.name, email: this.email, phone: this.phone, gender: this.gender, role: this.role }; },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_admin_demo',
    name: 'HoldMate Admin',
    email: 'ops@holdmate.in',
    phone: '9000000001',
    gender: 'Other',
    role: 'admin',
    toPublic() { return { id: this._id, name: this.name, email: this.email, phone: this.phone, gender: this.gender, role: this.role }; },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_cap_kumar',
    name: 'Captain R. Kumar',
    email: 'kumar@holdmate.in',
    phone: '9000000002',
    gender: 'Male',
    role: 'captain',
    toPublic() { return { id: this._id, name: this.name, email: this.email, phone: this.phone, gender: this.gender, role: this.role }; },
    async comparePassword() { return true; }
  },
  {
    _id: 'usr_cap_priya',
    name: 'Captain S. Priya',
    email: 'priya@holdmate.in',
    phone: '9000000003',
    gender: 'Female',
    role: 'captain',
    toPublic() { return { id: this._id, name: this.name, email: this.email, phone: this.phone, gender: this.gender, role: this.role }; },
    async comparePassword() { return true; }
  }
];

const memBookings = new Map();
const memAuditLogs = [];

async function findUserById(id, UserModel) {
  if (isDbConnected()) {
    try {
      return (await UserModel.findById(id)) || null;
    } catch (e) {}
  }
  return memUsers.find(u => String(u._id) === String(id)) || null;
}

async function findUserByEmail(email, UserModel) {
  if (isDbConnected()) {
    try {
      return (await UserModel.findOne({ email })) || null;
    } catch (e) {}
  }
  return memUsers.find(u => u.email === email) || null;
}

async function findUserByPhone(phone, UserModel) {
  if (isDbConnected()) {
    try {
      return (await UserModel.findOne({ phone })) || null;
    } catch (e) {}
  }
  return memUsers.find(u => u.phone === phone) || null;
}

async function findUserByEmailOrPhone(identifier, UserModel) {
  if (!identifier) return null;
  const str = identifier.trim();
  if (str.includes('@')) {
    return await findUserByEmail(str.toLowerCase(), UserModel);
  }
  const byPhone = await findUserByPhone(str, UserModel);
  if (byPhone) return byPhone;
  return await findUserByEmail(str.toLowerCase(), UserModel);
}

async function createUser(data, UserModel) {
  if (isDbConnected()) {
    try {
      const doc = await UserModel.create(data);
      console.log(`[db] User permanently saved to MongoDB Atlas: ${doc.email} (id: ${doc._id})`);
      return doc;
    } catch (e) {
      console.error('[db] MongoDB create error:', e.message);
      // If validation or duplicate error, rethrow so controller returns proper error to user
      if (e.code === 11000 || e.name === 'ValidationError') {
        throw e;
      }
    }
  }
  const hashedPassword = data.password ? await bcrypt.hash(data.password, 10) : undefined;
  const user = {
    _id: 'usr_' + Date.now() + Math.floor(Math.random() * 1000),
    name: data.name || 'HoldMate customer',
    email: data.email,
    phone: data.phone,
    gender: data.gender || '',
    password: hashedPassword,
    role: data.role || 'customer',
    toPublic() { return { id: this._id, name: this.name, email: this.email, phone: this.phone, gender: this.gender || '', role: this.role }; },
    async comparePassword(cand) {
      if (!this.password) return false;
      return bcrypt.compare(cand, this.password);
    }
  };
  memUsers.push(user);
  return user;
}

module.exports = {
  isDbConnected,
  memUsers,
  memBookings,
  memAuditLogs,
  findUserById,
  findUserByEmail,
  findUserByPhone,
  findUserByEmailOrPhone,
  createUser
};
