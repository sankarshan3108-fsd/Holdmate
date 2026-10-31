/**
 * Photo storage for seal and bag photos.
 * Stores photos safely in the /uploads directory and returns their public URL.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AppError = require('../utils/AppError');

const UPLOADS_DIR = path.resolve(__dirname, '..', '..', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

exports.uploadPhoto = async (req, res) => {
  const { image } = req.body;
  if (!image || typeof image !== 'string') {
    throw new AppError(400, 'Image data (base64 or data URL) is required.', 'INVALID_IMAGE');
  }

  // Parse data URL format: data:image/jpeg;base64,...
  const match = image.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
  let ext = 'jpg';
  let buffer;

  if (match) {
    const format = match[1].toLowerCase();
    ext = format === 'jpeg' || format === 'jpg' ? 'jpg' : format === 'png' ? 'png' : 'webp';
    buffer = Buffer.from(match[2], 'base64');
  } else {
    // raw base64 string
    buffer = Buffer.from(image, 'base64');
  }

  // Max 5 MB check
  if (buffer.length > 5 * 1024 * 1024) {
    throw new AppError(400, 'Photo size must be under 5 MB.', 'FILE_TOO_LARGE');
  }

  const filename = `seal-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const filepath = path.join(UPLOADS_DIR, filename);

  await fs.promises.writeFile(filepath, buffer);

  const url = `/uploads/${filename}`;
  res.status(201).json({
    ok: true,
    url,
    size: buffer.length,
    filename
  });
};

