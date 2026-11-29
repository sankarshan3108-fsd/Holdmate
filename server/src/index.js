/**
 * HoldMate API server: Express + Socket.IO + MongoDB.
 * Also serves the frontend (index.html, css/, js/) so everything runs at http://localhost:5000
 */
const path = require('path');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');

const env = require('./config/env');
env.assertRequired();

const { connectDB, disconnectDB } = require('./config/db');
const { ensureDemoBootstrap } = require('./seed/ensureDemo');
const routes = require('./routes');
const realtime = require('./services/realtime');
const redisSvc = require('./services/redis');
const { apiLimiter } = require('./middleware/rateLimit');
const { notFound, errorHandler } = require('./middleware/error');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // correct client IPs behind a proxy/load balancer (rate limiting)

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
    crossOriginResourcePolicy: { policy: 'same-site' }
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
app.use('/api', apiLimiter, routes);
app.use('/api', notFound);

/* ---------- Frontend (only these folders are public; server/ and .env are never served) ---------- */
const ROOT = path.resolve(__dirname, '..', '..');
const staticOpts = { maxAge: env.isProd ? '1d' : 0, index: false, dotfiles: 'ignore' };
app.use('/css', express.static(path.join(ROOT, 'css'), staticOpts));
app.use('/js', express.static(path.join(ROOT, 'js'), staticOpts));
app.use('/assets', express.static(path.join(ROOT, 'assets'), staticOpts));
app.use('/uploads', express.static(path.join(ROOT, 'uploads'), staticOpts));
app.get(['/', '/index.html'], (req, res) => res.sendFile(path.join(ROOT, 'index.html')));
app.get(['/login', '/login.html'], (req, res) => res.sendFile(path.join(ROOT, 'login.html')));
app.get(['/dashboard', '/dashboard.html'], (req, res) => res.sendFile(path.join(ROOT, 'dashboard.html')));
app.get(['/captain', '/captain.html'], (req, res) => res.sendFile(path.join(ROOT, 'captain.html')));
app.get(['/admin', '/admin.html'], (req, res) => res.sendFile(path.join(ROOT, 'admin.html')));
app.get(['/legal', '/legal.html'], (req, res) => res.sendFile(path.join(ROOT, 'legal.html')));
app.get('/robots.txt', (req, res) => res.sendFile(path.join(ROOT, 'robots.txt')));
app.get('/sitemap.xml', (req, res) => res.sendFile(path.join(ROOT, 'sitemap.xml')));
app.get('/favicon.ico', (req, res) => res.status(204).end());

app.use(errorHandler);

/* ---------- Start ---------- */
const server = http.createServer(app);

(async () => {
  try {
    await connectDB();
    await ensureDemoBootstrap().catch((err) => console.warn('[seed] bootstrap skipped:', err.message));
  } catch (err) {
    console.warn('[server] DB initial connection pending, server starting...');
  }
  await redisSvc.initRedis().catch((err) => {
    console.warn('[redis] startup skipped:', err.message);
  });
  realtime.init(server, [...allowedOrigins]);
  server.listen(env.PORT, () => {
    console.log(`[server] HoldMate running at http://localhost:${env.PORT} (${env.NODE_ENV})`);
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
