/**
 * Photo storage for seal and bag photos (base64/data URL endpoint /api/upload).
 * Delegates to upload.service so magic-byte checks, 5 MB limit, and optional Cloudinary apply.
 */
const AppError = require('../utils/AppError');
const { saveSealPhoto } = require('../services/upload.service');
const audit = require('../services/audit.service');

exports.uploadPhoto = async (req, res) => {
  const { image, bookingId } = req.body;
  if (!image || typeof image !== 'string') {
    throw new AppError(400, 'Image data (base64 or data URL) is required.', 'INVALID_IMAGE');
  }

  const match = image.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
  const b64 = match ? match[2] : image;
  const buffer = Buffer.from(b64, 'base64');
  const tag = typeof bookingId === 'string' && /^HM-[A-Z0-9]{4,8}$/i.test(bookingId.trim()) ? bookingId.trim().toUpperCase() : 'seal';

  const saved = await saveSealPhoto(buffer, tag);
  audit.recordFromReq(req, {
    category: 'upload',
    action: 'upload.photo_saved',
    bookingId: tag !== 'seal' ? tag : null,
    target: { type: 'upload', id: saved.url, label: tag },
    message: `Seal/bag photo uploaded (${saved.storage}, ${buffer.length} bytes)`,
    metadata: { url: saved.url, storage: saved.storage, size: buffer.length, tag }
  });
  res.status(201).json({
    ok: true,
    url: saved.url,
    storage: saved.storage,
    size: buffer.length
  });
};

