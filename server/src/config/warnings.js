/**
 * Production start-up warnings (things that will not stop the server but will hurt you later).
 */
function startupWarnings(env, { cloudinaryConfigured }) {
  if (!env.isProd) return [];
  const out = [];
  if (!cloudinaryConfigured) {
    out.push(
      'CLOUDINARY IS NOT CONFIGURED. Seal photos will be saved on the local disk, and Render wipes that disk on every deploy/restart, ' +
      'so ALL captain photos will be LOST. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.'
    );
  }
  if (!env.RESEND_API_KEY) out.push('RESEND_API_KEY is empty: no customer or admin emails will be sent.');
  else if (!env.ADMIN_ALERT_EMAILS.length) out.push('ADMIN_ALERT_EMAIL is empty: you will not get new-booking or partner-enquiry alerts.');
  if (!env.PUBLIC_BASE_URL_SET) out.push(`PUBLIC_BASE_URL is not set: sitemap.xml, robots.txt and email links will use ${env.PUBLIC_BASE_URL}.`);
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
