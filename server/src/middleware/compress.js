/**
 * Lightweight built-in gzip response compression middleware (zero external dependencies).
 * Shrinks HTML, CSS, JS, SVG, and JSON payloads (~70-80% smaller over wire) while
 * leaving images, 204/304, HEAD, SSE, and tiny (<1 KB) responses untouched.
 */
const zlib = require('zlib');

const COMPRESSIBLE_RE = /^(text\/|application\/(json|javascript|xml|x-javascript|manifest\+json)|image\/svg\+xml)/i;
const MIN_BYTES = 1024;

function isCompressible(contentType) {
  return COMPRESSIBLE_RE.test(String(contentType || '').split(';')[0].trim());
}

function appendVary(res) {
  const cur = res.getHeader('Vary');
  if (!cur) {
    res.setHeader('Vary', 'Accept-Encoding');
    return;
  }
  const s = String(cur);
  if (!/\baccept-encoding\b/i.test(s)) {
    res.setHeader('Vary', `${s}, Accept-Encoding`);
  }
}

function compress(req, res, next) {
  if (req.method === 'HEAD') return next();
  const accept = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (!accept.includes('gzip') || req.headers['x-no-compression']) return next();

  const origWrite = res.write;
  const origEnd = res.end;
  const origWriteHead = res.writeHead;

  let decided = false;
  let stream = null;
  let ended = false;
  let needDrain = false;

  res.on('drain', () => {
    if (stream && !ended) stream.resume();
  });

  function decide(firstChunkLen, isSingleChunkEnd) {
    if (decided) return;
    decided = true;

    if (res.headersSent) return;
    const status = res.statusCode;
    if (status === 204 || status === 304) return;
    if (res.getHeader('Content-Encoding')) return;

    const ct = res.getHeader('Content-Type');
    if (!isCompressible(ct)) return;
    if (String(ct || '').toLowerCase().includes('text/event-stream')) return;

    const headerLen = Number(res.getHeader('Content-Length') || 0);
    if (headerLen > 0 && headerLen < MIN_BYTES) return;
    if (isSingleChunkEnd && firstChunkLen < MIN_BYTES) return;

    appendVary(res);
    res.setHeader('Content-Encoding', 'gzip');
    res.removeHeader('Content-Length');
    const etag = res.getHeader('ETag');
    if (typeof etag === 'string' && !etag.startsWith('W/')) {
      res.setHeader('ETag', `W/${etag}`);
    }

    stream = zlib.createGzip({ level: 6 });
    stream.on('data', (buf) => {
      if (origWrite.call(res, buf) === false) {
        stream.pause();
      }
    });
    stream.on('drain', () => {
      if (needDrain && !ended) {
        needDrain = false;
        res.emit('drain');
      }
    });
    stream.on('end', () => {
      origEnd.call(res);
    });
    stream.on('error', () => {
      try { origEnd.call(res); } catch (e) {}
    });
  }

  res.writeHead = function writeHeadWrapped(statusCode, reasonPhrase, headersObj) {
    let hdrs = headersObj;
    let reason = reasonPhrase;
    if (typeof reasonPhrase === 'object' && reasonPhrase !== null) {
      hdrs = reasonPhrase;
      reason = undefined;
    }
    if (hdrs) {
      for (const [k, v] of Object.entries(hdrs)) {
        res.setHeader(k, v);
      }
    }
    res.statusCode = statusCode;
    decide(Number(res.getHeader('Content-Length') || MIN_BYTES), false);
    if (reason !== undefined) {
      return origWriteHead.call(res, statusCode, reason);
    }
    return origWriteHead.call(res, statusCode);
  };

  res.write = function writeWrapped(chunk, encoding, cb) {
    if (ended) return false;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ''), typeof encoding === 'string' ? encoding : 'utf8');
    decide(buf.length, false);
    if (stream) {
      const ok = stream.write(buf, typeof encoding === 'function' ? encoding : cb);
      if (!ok) needDrain = true;
      return ok;
    }
    return origWrite.call(res, chunk, encoding, cb);
  };

  res.end = function endWrapped(chunk, encoding, cb) {
    if (ended) return res;
    ended = true;
    const hasChunk = chunk !== undefined && chunk !== null && typeof chunk !== 'function';
    const buf = hasChunk
      ? (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8'))
      : Buffer.alloc(0);

    if (!decided) {
      decide(buf.length, true);
    }

    if (stream) {
      const doneCb = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : cb;
      if (typeof doneCb === 'function') stream.once('end', doneCb);
      if (buf.length > 0) stream.write(buf);
      stream.end();
      return res;
    }
    return origEnd.call(res, chunk, encoding, cb);
  };

  res.on('close', () => {
    if (stream && !stream.destroyed) {
      try { stream.destroy(); } catch (e) {}
    }
  });

  next();
}

module.exports = compress;
