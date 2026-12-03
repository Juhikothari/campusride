const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const auth = require('../middleware/auth');
const cloudinary = require('../config/cloudinary');
const { validateMediaSignature } = require('../kyc/kyc.controller');
const { sanitizeLogText } = require('../utils/sanitize');

const router = express.Router();

const MAX_MEDIA_FILE_SIZE = 10 * 1024 * 1024; // 10 MB strict server-side limit
const SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_MEDIA_FILE_SIZE,
    files: 1,
  },
});

const mediaUploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?.userId || rateLimit.ipKeyGenerator(req.ip || 'anon')),
  message: {
    message: 'Too many media uploads from this account. Please wait a few minutes.',
    code: 'MEDIA_UPLOAD_RATE_LIMITED',
  },
});

function handleMediaUploadSingle(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        message: err.message || 'Invalid media upload',
        code: err.code || 'UPLOAD_ERROR',
      });
    }
    next();
  });
}

let customMediaUploader = null;

function setMediaUploaderForTesting(fn) {
  customMediaUploader = typeof fn === 'function' ? fn : null;
}

async function uploadBufferSignedCloudinary(buffer, sig, ownerId) {
  const resourceType = sig.mime === 'application/pdf' ? 'raw' : 'image';
  const safeOwner = String(ownerId || 'user').replace(/[^a-zA-Z0-9]/g, '').slice(0, 24);
  const publicId = `hogo_media/${safeOwner}/${crypto.randomUUID()}`;
  const expiresAtSec = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;

  if (customMediaUploader) {
    return customMediaUploader({
      buffer,
      sig,
      publicId,
      resourceType,
      type: 'authenticated',
      expiresAtSec,
    });
  }

  if (!cloudinary.isCloudinaryConfigured || !cloudinary.isCloudinaryConfigured()) {
    const err = new Error('Authenticated media storage is not configured on the server.');
    err.status = 503;
    err.code = 'MEDIA_UPLOAD_NOT_CONFIGURED';
    throw err;
  }

  const uploaded = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        public_id: publicId,
        resource_type: resourceType,
        type: 'authenticated',
        overwrite: false,
      },
      (uploadErr, result) => {
        if (uploadErr) return reject(uploadErr);
        return resolve(result);
      }
    );
    stream.end(buffer);
  });

  const finalPublicId = uploaded?.public_id || publicId;
  const signedUrl = cloudinary.url(finalPublicId, {
    type: 'authenticated',
    resource_type: resourceType,
    sign_url: true,
    secure: true,
    expires_at: expiresAtSec,
  });

  return {
    publicId: finalPublicId,
    resourceType,
    type: 'authenticated',
    url: signedUrl,
    expiresAt: new Date(expiresAtSec * 1000).toISOString(),
  };
}

// POST /api/media/upload — Authenticated community/incident/support/profile media upload
router.post('/upload', auth, mediaUploadLimiter, handleMediaUploadSingle, async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'No file provided', code: 'MISSING_FILE' });
    }

    const sig = validateMediaSignature(req.file.buffer);
    if (!sig.valid) {
      return res.status(400).json({ message: sig.reason, code: 'INVALID_MEDIA_SIGNATURE' });
    }

    const result = await uploadBufferSignedCloudinary(req.file.buffer, sig, req.user.userId);
    return res.status(201).json({
      message: 'Media uploaded securely',
      publicId: result.publicId,
      resourceType: result.resourceType,
      deliveryType: 'authenticated',
      mime: sig.mime,
      size: req.file.buffer.length,
      url: result.url,
      expiresAt: result.expiresAt,
    });
  } catch (err) {
    console.error('Authenticated media upload error:', sanitizeLogText(err?.message));
    const status = err.status || 500;
    return res.status(status).json({
      message: status === 503 ? err.message : 'Failed to upload media securely.',
      code: err.code || 'MEDIA_UPLOAD_FAILED',
    });
  }
});

// GET /api/media/signed-url?publicId=...&resourceType=image|raw
router.get('/signed-url', auth, async (req, res) => {
  try {
    const publicId = String(req.query.publicId || '').trim();
    const resourceType = req.query.resourceType === 'raw' ? 'raw' : 'image';
    if (!publicId || !/^hogo_media\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(publicId)) {
      return res.status(400).json({ message: 'Invalid media identifier', code: 'INVALID_MEDIA_ID' });
    }
    if (!cloudinary.isCloudinaryConfigured || !cloudinary.isCloudinaryConfigured()) {
      return res.status(503).json({ message: 'Media signing unavailable', code: 'MEDIA_UPLOAD_NOT_CONFIGURED' });
    }
    const expiresAtSec = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const url = cloudinary.url(publicId, {
      type: 'authenticated',
      resource_type: resourceType,
      sign_url: true,
      secure: true,
      expires_at: expiresAtSec,
    });
    return res.json({ url, expiresAt: new Date(expiresAtSec * 1000).toISOString() });
  } catch (err) {
    console.error('Media signed URL error:', sanitizeLogText(err?.message));
    return res.status(500).json({ message: 'Unable to generate signed media URL', code: 'MEDIA_SIGN_FAILED' });
  }
});

router.setMediaUploaderForTesting = setMediaUploaderForTesting;

module.exports = router;
