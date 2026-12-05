/**
 * Production start-up warnings (things that will not stop the server but matter in production).
 */
function startupWarnings(env, { cloudinaryConfigured }) {
  if (!env.isProd) return [];
  const out = [];
  if (!cloudinaryConfigured) {
    out.push(
      'CLOUDINARY IS NOT CONFIGURED. Seal photos will be saved on the local disk, and ephemeral containers wipe disk on deploy/restart. ' +
      'Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.'
    );
  }
  if (!env.RESEND_API_KEY) out.push('RESEND_API_KEY is empty: transactional customer or admin alert emails will be skipped.');
  else if (!env.ADMIN_ALERT_EMAILS.length) out.push('ADMIN_ALERT_EMAIL is empty: admin email alerts are disabled.');
  if (!env.PUBLIC_BASE_URL_SET) out.push(`PUBLIC_BASE_URL is not set: email links will default to ${env.PUBLIC_BASE_URL}.`);
  return out;
}

function printStartupWarnings(env, opts) {
  const warnings = startupWarnings(env, opts);
  warnings.forEach((w) => {
    const bar = '!'.repeat(78);
    console.warn(`\n${bar}\n[WARNING] ${w}\n${bar}\n`);
  });
  return warnings;
}

module.exports = { startupWarnings, printStartupWarnings };
