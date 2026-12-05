/**
 * MongoDB (Atlas) connection via Mongoose.
 */
const dns = require('dns');
const mongoose = require('mongoose');
const env = require('./env');

mongoose.set('strictQuery', true);

const PUBLIC_DNS = ['8.8.8.8', '1.1.1.1'];

async function connectDB() {
  try {
    const conn = await connectWithDnsFallback();
    console.log(`[db] connected to MongoDB (${conn.connection.host}/${conn.connection.name})`);
    return conn;
  } catch (err) {
    console.error('\n[db] could not connect to MongoDB:', err.message);
    if (/authentication failed|bad auth/i.test(err.message)) {
      console.error('     → Check the username/password in MONGODB_URI (special characters in the password must be URL-encoded).');
    } else if (/ENOTFOUND|querySrv/i.test(err.message)) {
      console.error('     → Check the cluster host name in MONGODB_URI and your internet connection.');
    } else if (/timed out|Server selection/i.test(err.message)) {
      console.error('     → In Atlas, open Network Access and allow your current IP address.');
    }
    process.exit(1);
  }
}

/**
 * mongodb+srv:// needs a DNS SRV lookup. On some Windows setups Node picks up a
 * DNS server that refuses it (e.g. 127.0.0.1), even though the OS resolves fine.
 * If that happens, retry once using public DNS.
 */
async function connectWithDnsFallback() {
  const opts = { serverSelectionTimeoutMS: 15000 };
  try {
    return await mongoose.connect(env.MONGODB_URI, opts);
  } catch (err) {
    if (!/querySrv (ECONNREFUSED|ETIMEOUT|ESERVFAIL)/.test(err.message)) throw err;
    console.warn(`[db] SRV lookup failed with DNS ${dns.getServers().join(', ')} — retrying with ${PUBLIC_DNS.join(', ')}`);
    dns.setServers(PUBLIC_DNS);
    return mongoose.connect(env.MONGODB_URI, opts);
  }
}

async function disconnectDB() {
  await mongoose.disconnect();
}

module.exports = { connectDB, disconnectDB };
