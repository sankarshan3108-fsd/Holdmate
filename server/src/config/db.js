/**
 * MongoDB (Atlas) connection via Mongoose.
 */
const dns = require('dns');
const mongoose = require('mongoose');
const env = require('./env');

mongoose.set('strictQuery', true);
mongoose.set('bufferCommands', false); // Never freeze/buffer queries for 10s when DB is offline

const PUBLIC_DNS = ['8.8.8.8', '1.1.1.1'];
let usedPublicDns = false;

/** Retry SRV lookup via public DNS when local router/Windows DNS blocks querySrv. */
async function connectWithDnsFallback() {
  const opts = {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    socketTimeoutMS: 20000,
    maxPoolSize: 20,
    minPoolSize: 2,
    maxIdleTimeMS: 60000,
    family: 4
  };
  try {
    return await mongoose.connect(env.MONGODB_URI, opts);
  } catch (err) {
    if (usedPublicDns || !/querySrv (ECONNREFUSED|ETIMEOUT|ESERVFAIL)/.test(err.message)) throw err;
    console.warn(`[db] SRV lookup failed (${err.message}) — retrying once with ${PUBLIC_DNS.join(', ')}`);
    dns.setServers(PUBLIC_DNS);
    usedPublicDns = true;
    return mongoose.connect(env.MONGODB_URI, opts);
  }
}

async function connectDB() {
  try {
    const conn = await connectWithDnsFallback();
    console.log(`\n✔ [db] connected to MongoDB (${conn.connection.host}/${conn.connection.name})\n`);
    return conn;
  } catch (err) {
    console.error('\n=============================================================');
    console.error('[db] Could not connect to MongoDB Atlas cluster:');
    console.error('     ' + err.message);
    console.error('\n🛠️  HOW TO FIX THIS IN 30 SECONDS:');
    console.error('  1. College / Campus Wi-Fi block (Most Common):');
    console.error('     → Institutional / College Wi-Fi blocks outbound port 27017.');
    console.error('     → Switch your laptop Wi-Fi to your phone Mobile Hotspot.');
    console.error('  2. IP Whitelist in Atlas:');
    console.error('     → Open cloud.mongodb.com → Network Access.');
    console.error('     → Click "ADD IP ADDRESS" → "ALLOW ACCESS FROM ANYWHERE (0.0.0.0/0)"');
    console.error('  3. Cluster Paused:');
    console.error('     → If your cluster was inactive, click "Resume" in MongoDB Atlas.');
    console.error('=============================================================');
    console.log('⚡ [server] Keeping server running so frontend & UI remain active.');
    console.log('🔄 [db] Will automatically retry connecting in 15 seconds...\n');

    setTimeout(() => {
      connectDB().catch(() => {});
    }, 15000);
    return null;
  }
}

async function disconnectDB() {
  await mongoose.disconnect();
}

module.exports = { connectDB, disconnectDB };
