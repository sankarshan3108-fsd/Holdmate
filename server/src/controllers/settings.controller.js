/**
 * Business settings: public read (the website uses these to show weight
 * ranges, the service radius and limits) and admin read / update / reset.
 */
const AppError = require('../utils/AppError');
const settings = require('../services/settings.service');
const realtime = require('../services/realtime');
const audit = require('../services/audit.service');
const ttlCache = require('../utils/ttlCache');

// GET /api/settings
exports.publicSettings = (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json(settings.publicView());
};

// GET /api/admin/settings
exports.adminGet = (req, res) => {
  res.json({ settings: settings.get(), defaults: settings.defaults() });
};

function broadcast() {
  // Every open homepage, dashboard and console re-reads the ranges and re-prices
  realtime.emitToRole('all', 'settings:updated', settings.publicView());
  if (ttlCache && typeof ttlCache.clear === 'function') ttlCache.clear();
}

async function save(req, res, fn, action) {
  let result;
  try {
    result = await fn();
  } catch (err) {
    if (err instanceof settings.SettingsError) throw new AppError(422, err.message, 'BAD_SETTINGS', [{ field: err.field, message: err.message }]);
    throw err;
  }
  const strip = (x) => ({ rates: x.rates, weightRanges: x.weightRanges, serviceRadiusKm: x.serviceRadiusKm, limits: x.limits });
  audit.recordFromReq(req, {
    category: 'admin',
    action,
    severity: 'warn',
    target: { type: 'settings', id: 'global' },
    message: `${req.user.name || 'Admin'} ${action === 'admin.settings_reset' ? 'reset settings to the defaults' : 'updated business settings'}`,
    changes: { before: strip(result.before), after: strip(result.after) }
  });
  broadcast();
  res.json({ settings: settings.get(), public: settings.publicView() });
}

// PUT /api/admin/settings { rates?, weightRanges?, serviceRadiusKm?, limits? }
exports.adminUpdate = (req, res) => save(req, res, () => settings.update(req.body, req.user), 'admin.settings_updated');

// POST /api/admin/settings/reset
exports.adminReset = (req, res) => save(req, res, () => settings.reset(req.user), 'admin.settings_reset');
