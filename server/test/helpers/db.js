/**
 * Test helper: make the code take its "MongoDB connected" paths while the
 * models themselves are mocked. Without it, controllers use the in-memory
 * store (memStore / memFleet), which is what runs when no database is set up.
 */
const mongoose = require('mongoose');

function simulateDb(t) {
  Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 1 });
  t.after(() => { delete mongoose.connection.readyState; });
}

module.exports = { simulateDb };
