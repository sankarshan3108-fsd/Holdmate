/**
 * HoldMate API server: Express + Socket.IO + MongoDB.
 * Also serves the frontend (index.html, css/, js/) so everything runs at http://localhost:5000
 */
const path = require('path');
const http = require('http');
const express = require('express');
const mongoose = require('mongoose');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');

const env = require('./config/env');
env.assertRequired();
const { printStartupWarnings } = require('./config/warnings');

const { connectDB, disconnectDB } = require('./config/db');
const { ensureDemoBootstrap } = require('./seed/ensureDemo');
const routes = require('./routes');
const realtime = require('./services/realtime');
const redisSvc = require('./services/redis');
const compress = require('./middleware/compress');
const { apiLimiter } = require('./middleware/rateLimit');
const { requireAuth } = require('./middleware/auth');
const auditRequest = require('./middleware/auditRequest');
const { notFound, errorHandler } = require('./middleware/error');
const audit = require('./services/audit.service');
const { LocationPing } = require('./models');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // correct client IPs behind a proxy/load balancer (rate limiting)
app.use(compress);

/* ---------- Security headers (CSP allows only the CDNs/APIs the frontend uses) ---------- */
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'", "'unsafe-inline'", 'https://unpkg.com', 'https://checkout.razorpay.com'],
        'frame-src': ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
        'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://unpkg.com'],
        'font-src': ["'self'", 'https://fonts.gstatic.com'],
        'img-src': ["'self'", 'data:', 'blob:', 'https://*.arcgisonline.com', 'https://server.arcgisonline.com', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org', 'https://*.basemaps.cartocdn.com', 'https://*.openstreetmap.fr', 'https://cdn.razorpay.com', 'https://res.cloudinary.com'],
        'connect-src': ["'self'", 'https://unpkg.com', 'https://nominatim.openstreetmap.org', 'https://router.project-osrm.org', 'https://api.razorpay.com', 'https://checkout.razorpay.com', 'https://lumberjack.razorpay.com', ...(env.isDev ? [`ws://localhost:${env.PORT}`, `ws://127.0.0.1:${env.PORT}`] : [])],
        'upgrade-insecure-requests': env.isProd ? [] : null
      }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    // OpenStreetMap tile servers reject requests without a Referer header (the "Access blocked" tiles)
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
  })
);

/* ---------- CORS (only needed when the frontend runs on another origin, e.g. Live Server) ---------- */
const allowedOrigins = new Set([`http://localhost:${env.PORT}`, `http://127.0.0.1:${env.PORT}`, ...env.CORS_ORIGINS]);
app.use(
  cors({
    origin: (origin, cb) => cb(null, !origin || allowedOrigins.has(origin)),
    credentials: true
  })
);

app.use(express.json({
  limit: '10mb',
  verify: (req, res, buf) => {
    if (req.originalUrl && req.originalUrl.startsWith('/api/payments/razorpay/webhook')) req.rawBody = buf;
  }
}));
app.use(morgan(env.isProd ? 'combined' : 'dev', { skip: (req) => !req.originalUrl.startsWith('/api') }));

/* ---------- API ---------- */
app.use('/api', auditRequest, apiLimiter, routes);
app.use('/api', notFound);

/* ---------- Frontend (only these folders are public; server/ and .env are never served) ---------- */
const ROOT = path.resolve(__dirname, '..', '..');
const staticOpts = { maxAge: env.isProd ? '1d' : 0, index: false, dotfiles: 'ignore', etag: true };
// CSS/JS: instant revalidation in dev; 1h browser cache + ETag in production
const codeOpts = { ...staticOpts, maxAge: env.isProd ? '1h' : 0 };
app.use('/css', express.static(path.join(ROOT, 'css'), codeOpts));
app.use('/js', express.static(path.join(ROOT, 'js'), codeOpts));
app.use('/assets', express.static(path.join(ROOT, 'assets'), staticOpts));
app.use('/uploads/seals', requireAuth, express.static(path.resolve(__dirname, '..', 'uploads', 'seals'), staticOpts));
app.use('/uploads', requireAuth, express.static(path.join(ROOT, 'uploads'), staticOpts));
app.get(['/', '/index.html'], (req, res) => res.sendFile(path.join(ROOT, 'index.html')));
app.get(['/login', '/login.html'], (req, res) => res.sendFile(path.join(ROOT, 'login.html')));
app.get(['/dashboard', '/dashboard.html'], (req, res) => res.sendFile(path.join(ROOT, 'dashboard.html')));
app.get(['/captain', '/captain.html'], (req, res) => res.sendFile(path.join(ROOT, 'captain.html')));
app.get(['/admin', '/admin.html'], (req, res) => res.sendFile(path.join(ROOT, 'admin.html')));
app.get(['/legal', '/legal.html'], (req, res) => res.sendFile(path.join(ROOT, 'legal.html')));
app.get(['/contact', '/contact.html'], (req, res) => res.sendFile(path.join(ROOT, 'contact.html')));
app.get(['/college', '/college.html'], (req, res) => res.sendFile(path.join(ROOT, 'college.html')));
// Homepage design alternatives under review (redesign branch), kept out of search results
// option-5a is the same page as option-5
const OPTION_PAGES = { 'option-4': 'option-4', 'option-5': 'option-5', 'option-5a': 'option-5', 'option-5b': 'option-5b', 'option-5c': 'option-5c', 'option-5d': 'option-5d', 'option-5e': 'option-5e', 'option-6': 'option-6' };
Object.entries(OPTION_PAGES).forEach(([route, file]) => {
  app.get([`/${route}`, `/${route}.html`], (req, res) => {
    res.set('X-Robots-Tag', 'noindex');
    res.sendFile(path.join(ROOT, `${file}.html`));
  });
});
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send([
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /admin',
    'Disallow: /captain',
    '',
    `Sitemap: ${env.PUBLIC_BASE_URL}/sitemap.xml`
  ].join('\n'));
});
app.get('/sitemap.xml', (req, res) => {
  const urls = ['/', '/college.html', '/contact.html', '/legal.html']
    .map((p) => `  <url><loc>${env.PUBLIC_BASE_URL}${p}</loc></url>`)
    .join('\n');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
});
app.get('/favicon.ico', (req, res) => res.status(204).end());

// Friendly 404 for unmatched non-API routes
app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'API route not found', code: 'NOT_FOUND' });
  }
  return res.status(404).send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>404 — HoldMate</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000000;color:#FFFFFF;font-family:"Plus Jakarta Sans",system-ui,-apple-system,sans-serif;text-align:center;padding:24px}.card{max-width:420px;background:#060A10;border:1px solid rgba(36,211,181,0.3);border-radius:18px;padding:32px}h1{color:#24D3B5;margin:8px 0 6px}a{display:inline-block;margin:8px 6px 0;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:700}.p{background:linear-gradient(135deg,#10B981,#059669);color:#FFFFFF}.s{border:1px solid rgba(255,255,255,0.22);color:#FFFFFF}</style></head><body><div class="card"><h1>Page not found</h1><p style="color:#CBD5E1;margin:0 0 18px">The HoldMate page you asked for does not exist or moved.</p><a class="p" href="/">Go Home</a><a class="s" href="/dashboard.html">Dashboard</a></div></body></html>`);
});

app.use(errorHandler);

/* ---------- Start ---------- */
const server = http.createServer(app);

function runDbHousekeeping() {
  if (mongoose.connection.readyState !== 1) return;
  ensureDemoBootstrap().catch((err) => console.warn('[seed] bootstrap skipped:', err.message));
  LocationPing.collection.dropIndex('at_1').catch(() => {});
  audit.flushPending().catch(() => {});
}

mongoose.connection.on('connected', runDbHousekeeping);

(async () => {
  await Promise.all([
    connectDB().catch((err) => {
      console.warn('[server] DB initial connection pending, server starting...', err && err.message);
    }),
    redisSvc.initRedis().catch((err) => {
      console.warn('[redis] startup skipped:', err.message);
    })
  ]);

  realtime.init(server, [...allowedOrigins]);
  server.listen(env.PORT, () => {
    console.log(`[server] HoldMate running at http://localhost:${env.PORT} (${env.NODE_ENV})`);
    printStartupWarnings(env, {
      cloudinaryConfigured: !!(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET)
    });

    // Run non-blocking background housekeeping after HTTP server is accepting traffic
    runDbHousekeeping();
  });
})();

async function shutdown(signal) {
  console.log(`[server] ${signal} received, shutting down gracefully…`);
  server.close(async () => {
    await Promise.all([disconnectDB().catch(() => {}), redisSvc.closeRedis().catch(() => {})]);
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`[server] Port ${env.PORT} is already in use. Stop the other process or change PORT in server/.env.`);
  else console.error('[server]', err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

module.exports = { app, server };
