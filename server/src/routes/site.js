/**
 * Public website routes: HTML pages, robots.txt, sitemap.xml and the friendly 404 page.
 * Only the listed pages are served; server/ and .env are never reachable.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');

const PAGES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/contact': 'contact.html',
  '/contact.html': 'contact.html',
  '/legal': 'legal.html',
  '/legal.html': 'legal.html',
  '/captain': 'captain.html',
  '/captain.html': 'captain.html',
  '/admin': 'admin.html',
  '/admin.html': 'admin.html'
};
const SITEMAP_PATHS = ['/', '/contact', '/legal'];
const BASE_TOKEN = '%%PUBLIC_BASE_URL%%';

function robotsTxt(baseUrl) {
  return ['User-agent: *', 'Allow: /', 'Disallow: /api/', 'Disallow: /admin', 'Disallow: /captain', '', `Sitemap: ${baseUrl}/sitemap.xml`, ''].join('\n');
}

function sitemapXml(baseUrl) {
  const urls = SITEMAP_PATHS.map((p) => `  <url><loc>${baseUrl}${p === '/' ? '/' : p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** @param {{root: string, baseUrl: string}} opts root = folder holding the .html files */
function createSiteRouter({ root, baseUrl }) {
  const router = express.Router();
  const sendPage = (res, file, status = 200) => {
    // Pages may contain %%PUBLIC_BASE_URL%% (canonical / Open Graph tags): fill it in with the real domain.
    fs.readFile(path.join(root, file), 'utf8', (err, html) => {
      if (err) return res.status(500).type('text/plain').send('Page unavailable.');
      res.status(status).type('html').send(html.split(BASE_TOKEN).join(baseUrl));
    });
  };

  router.get('/robots.txt', (req, res) => res.type('text/plain').send(robotsTxt(baseUrl)));
  router.get('/sitemap.xml', (req, res) => res.type('application/xml').send(sitemapXml(baseUrl)));
  router.get(Object.keys(PAGES), (req, res) => sendPage(res, PAGES[req.path]));
  router.get('/favicon.ico', (req, res) => res.status(204).end());

  /** Final handler for anything else: friendly HTML for browsers, plain JSON otherwise. */
  const notFoundPage = (req, res) => {
    if (req.method === 'GET' && req.accepts(['html', 'json']) === 'html') return sendPage(res, '404.html', 404);
    res.status(404).json({ error: { message: 'Not found.', code: 'NOT_FOUND' } });
  };
  return { router, notFoundPage };
}

module.exports = { createSiteRouter, robotsTxt, sitemapXml, PAGES };
