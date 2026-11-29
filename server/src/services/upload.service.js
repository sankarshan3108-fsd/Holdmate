/**
 * Image upload service for captain seal/bag proof photos.
 * - Validates image magic bytes (JPEG, PNG, WebP) and max size (5 MB).
 * - Uses Cloudinary when CLOUDINARY_CLOUD_NAME + API_KEY + API_SECRET are configured;
 *   otherwise saves locally under server/uploads/seals/ and returns /uploads/seals/<file>.
 */
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const env = require('../config/env');
const AppError = require('../utils/AppError');

const MAX_BYTES = 5 * 1024 * 1024;
const LOCAL_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'seals');

function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: 'png', mime: 'image/png' };
  // WebP: RIFF....WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

function isCloudinaryConfigured() {
  return !!(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET);
}

async function uploadToCloudinary(buffer, mime, bookingId) {
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = `holdmate/seals/${bookingId}`;
  const toSign = `folder=${folder}&timestamp=${timestamp}${env.CLOUDINARY_API_SECRET}`;
  const signature = crypto.createHash('sha1').update(toSign).digest('hex');

  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime }), `${bookingId}.${mime.split('/')[1]}`);
  form.append('api_key', env.CLOUDINARY_API_KEY);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let res;
  try {
    res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/image/upload`, {
      method: 'POST',
      body: form,
      signal: ctrl.signal
    });
  } catch (err) {
    throw new AppError(502, 'Could not upload photo to cloud storage. Please try again.', 'UPLOAD_FAILED');
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || !data || !data.secure_url) {
    throw new AppError(502, 'Cloud photo upload failed. Please try again.', 'UPLOAD_FAILED');
  }
  return { url: data.secure_url, storage: 'cloudinary' };
}

async function saveLocal(buffer, ext, bookingId) {
  await fs.mkdir(LOCAL_DIR, { recursive: true });
  const id = crypto.randomBytes(6).toString('hex');
  const filename = `${bookingId}-${Date.now()}-${id}.${ext}`;
  await fs.writeFile(path.join(LOCAL_DIR, filename), buffer);
  return { url: `/uploads/seals/${filename}`, storage: 'local' };
}

async function saveSealPhoto(buffer, bookingId) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new AppError(400, 'Please attach an image file (JPEG, PNG, or WebP).', 'EMPTY_FILE');
  }
  if (buffer.length > MAX_BYTES) {
    throw new AppError(413, 'Photo must be 5 MB or smaller.', 'FILE_TOO_LARGE');
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    throw new AppError(400, 'Unsupported file type. Upload a JPEG, PNG, or WebP photo.', 'BAD_IMAGE');
  }

  if (isCloudinaryConfigured()) {
    return uploadToCloudinary(buffer, detected.mime, bookingId);
  }
  return saveLocal(buffer, detected.ext, bookingId);
}

module.exports = { saveSealPhoto, detectImageType, isCloudinaryConfigured, MAX_BYTES, LOCAL_DIR };
