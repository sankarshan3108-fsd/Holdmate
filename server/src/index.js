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
const routes = require('./routes');
const realtime = require('./services/realtime');
const redisSvc = require('./services/redis');
const { apiLimiter } = require('./middleware/rateLimit');
const { notFound, errorHandler } = require('./middleware/error');
const { createSiteRouter } = require('./routes/site');
const { printStartupWarnings } = require('./config/warnings');
const { isCloudinaryConfigured } = require('./services/upload.service');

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
        'script-src': ["'self'", 'https://unpkg.com', 'https://checkout.razorpay.com'],
        'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://unpkg.com'],
        'font-src': ["'self'", 'https://fonts.gstatic.com'],
        'img-src': ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org', 'https://*.basemaps.cartocdn.com', 'https://cdn.razorpay.com', 'https://res.cloudinary.com'],
        'frame-src': ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
        'connect-src': ["'self'", 'https://nominatim.openstreetmap.org', 'https://router.project-osrm.org', 'https://api.razorpay.com', 'https://checkout.razorpay.com', 'https://lumberjack.razorpay.com', ...(env.isDev ? [`ws://localhost:${env.PORT}`, `ws://127.0.0.1:${env.PORT}`] : [])],
        'upgrade-insecure-requests': env.isProd ? [] : null
      }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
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
  limit: '100kb',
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
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads'), staticOpts));
const site = createSiteRouter({ root: ROOT, baseUrl: env.PUBLIC_BASE_URL });
app.use(site.router); // pages, robots.txt, sitemap.xml
app.use(site.notFoundPage); // friendly 404

app.use(errorHandler);

/* ---------- Start ---------- */
const server = http.createServer(app);

async function start() {
  printStartupWarnings(env, { cloudinaryConfigured: isCloudinaryConfigured() });
  await connectDB();
  await redisSvc.initRedis().catch((err) => {
    console.warn('[redis] startup skipped:', err.message);
  });
  realtime.init(server, [...allowedOrigins]);
  server.listen(env.PORT, () => {
    console.log(`[server] HoldMate running at http://localhost:${env.PORT} (${env.NODE_ENV})`);
  });
}
start();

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
