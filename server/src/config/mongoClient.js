// server/src/config/mongoClient.js
// Native MongoDB driver connection helper (CommonJS)
const { MongoClient } = require('mongodb');
const env = require('./env'); // loads MONGODB_URI from .env

// Create a client – the driver will parse the SRV URI automatically
const client = new MongoClient(env.MONGODB_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
});

/**
 * Connect to MongoDB – call this once at application start.
 * @returns {Promise<MongoClient>} the connected client
 */
async function connectToMongoDB() {
  try {
    await client.connect();
    console.log('[db] You successfully connected to MongoDB!');
    return client;
  } catch (err) {
    console.error('[db] Could not connect to MongoDB:', err.message);
    if (/authentication failed|bad auth/i.test(err.message)) {
      console.error('→ Check username/password in MONGODB_URI (URL‑encode special chars).');
    } else if (/ENOTFOUND|querySrv/i.test(err.message)) {
      console.error('→ Verify cluster host name and internet connectivity.');
    } else if (/timed out|Server selection/i.test(err.message)) {
      console.error('→ In Atlas, add your current IP address under Network Access.');
    }
    process.exit(1);
  }
}

/** Close the connection – call on shutdown */
async function disconnectFromMongoDB() {
  try {
    await client.close();
    console.log('[db] MongoDB connection closed.');
  } catch (e) {
    console.error('[db] Error while closing connection:', e);
  }
}

module.exports = { connectToMongoDB, disconnectFromMongoDB };
