const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const auth = require('../middleware/auth');
const cloudinary = require('../config/cloudinary');
const { validateMediaSignature } = require('../kyc/kyc.controller');
const { sanitizeLogText } = require('../utils/sanitize');
const { resolveAdminAuthorization, hasAdminPermission } = require('../admin/admin.middleware');
const MediaAsset = require('./mediaAsset.model');
const User = require('../users/users.model');

const router = express.Router();

const MAX_MEDIA_FILE_SIZE = 10 * 1024 * 1024; // 10 MB strict server-side limit
const SIGNED_URL_TTL_SECONDS = 180; // Short-lived 3-minute signed URLs
const ALLOWED_VISIBILITIES = new Set(['private', 'college', 'incident', 'support']);
const ALLOWED_RESOURCE_TYPES = new Set(['image', 'raw']);
const PUBLIC_ID_REGEX = /^hogo_media\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/;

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
let customSignedUrlGenerator = null;

function setMediaUploaderForTesting(fn) {
  customMediaUploader = typeof fn === 'function' ? fn : null;
}

function setSignedUrlGeneratorForTesting(fn) {
  customSignedUrlGenerator = typeof fn === 'function' ? fn : null;
}

function mimeToFormat(mimeType = '', resourceType = 'image') {
  const m = String(mimeType || '').toLowerCase();
  if (m === 'application/pdf' || resourceType === 'raw') return 'pdf';
  if (m === 'image/png') return 'png';
  if (m === 'image/webp') return 'webp';
  return 'jpg';
}

function buildSignedMediaUrl({ publicId, resourceType, mimeType = '', expiresAtSec }) {
  if (customSignedUrlGenerator) {
    return customSignedUrlGenerator({ publicId, resourceType, mimeType, expiresAtSec });
  }
  if (!cloudinary.isCloudinaryConfigured || !cloudinary.isCloudinaryConfigured()) {
    const err = new Error('Media signing unavailable');
    err.status = 503;
    err.code = 'MEDIA_UPLOAD_NOT_CONFIGURED';
    throw err;
  }
  const format = mimeToFormat(mimeType, resourceType);
  return cloudinary.utils.private_download_url(publicId, format, {
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    type: 'authenticated',
    resource_type: resourceType,
    expires_at: expiresAtSec,
  });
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
  const format = mimeToFormat(sig?.mime, resourceType);
  const signedUrl = cloudinary.utils.private_download_url(finalPublicId, format, {
    type: 'authenticated',
    resource_type: resourceType,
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

async function canAccessMediaAsset(asset, userId) {
  const authCtx = await resolveAdminAuthorization(userId);
  const liveUser = authCtx?.user;
  if (!liveUser || !authCtx.isActive) {
    return { allowed: false, status: 403, code: 'ACCOUNT_RESTRICTED', message: 'Account is suspended, blocked, or inactive' };
  }

  const isOwner = String(asset.ownerId) === String(userId);
  if (isOwner) {
    return { allowed: true, authCtx };
  }

  const isAdmin = Boolean(authCtx.isVerifiedAdmin);
  const hasPermission = (perm) => authCtx.isSuperAdmin || hasAdminPermission(authCtx, perm);

  switch (asset.visibility) {
    case 'college': {
      if (isAdmin && (authCtx.isSuperAdmin || hasPermission('reports') || hasPermission('users') || hasPermission('verifications'))) {
        return { allowed: true, authCtx };
      }
      const userCollege = String(liveUser.college || '').trim().toLowerCase();
      const assetCollege = String(asset.college || '').trim().toLowerCase();
      if (
        liveUser.kycStatus === 'approved' &&
        (assetCollege === '__all__' || (Boolean(assetCollege) && Boolean(userCollege) && userCollege === assetCollege))
      ) {
        return { allowed: true, authCtx };
      }
      return { allowed: false, status: 403, code: 'MEDIA_FORBIDDEN', message: 'Not authorized to access this campus media asset' };
    }
    case 'incident': {
      if (isAdmin && hasPermission('reports')) {
        return { allowed: true, authCtx };
      }
      return { allowed: false, status: 403, code: 'MEDIA_FORBIDDEN', message: 'Incident media is restricted to the reporter and authorized report admins' };
    }
    case 'support': {
      if (isAdmin && (hasPermission('reports') || hasPermission('users'))) {
        return { allowed: true, authCtx };
      }
      return { allowed: false, status: 403, code: 'MEDIA_FORBIDDEN', message: 'Support media is restricted to the owner and authorized admins' };
    }
    case 'private':
    default: {
      if (isAdmin && (hasPermission('users') || hasPermission('verifications'))) {
        return { allowed: true, authCtx };
      }
      return { allowed: false, status: 403, code: 'MEDIA_FORBIDDEN', message: 'Private media is restricted to the owner and authorized admins' };
    }
  }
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

    const authCtx = await resolveAdminAuthorization(req.user.userId);
    const liveUser = authCtx?.user;
    if (!liveUser || !authCtx.isActive) {
      return res.status(403).json({ message: 'Unauthorized account status', code: 'ACCOUNT_RESTRICTED' });
    }

    const rawVisibility = req.body?.visibility !== undefined ? String(req.body.visibility).trim().toLowerCase() : 'private';
    if (!ALLOWED_VISIBILITIES.has(rawVisibility)) {
      return res.status(400).json({ message: 'Invalid media visibility scope', code: 'INVALID_MEDIA_VISIBILITY' });
    }

    const isAdmin = Boolean(authCtx.isVerifiedAdmin);
    if (rawVisibility === 'college' && !isAdmin && liveUser.kycStatus !== 'approved') {
      return res.status(403).json({ message: 'Approved KYC required for campus community uploads', code: 'KYC_REQUIRED' });
    }

    let incidentId = null;
    if (req.body?.incidentId !== undefined && req.body.incidentId !== null && String(req.body.incidentId).trim() !== '') {
      const rawIncidentId = String(req.body.incidentId).trim();
      if (!mongoose.isValidObjectId(rawIncidentId)) {
        return res.status(400).json({ message: 'Invalid incident reference', code: 'INVALID_INCIDENT_ID' });
      }
      incidentId = rawIncidentId;
    }

    const result = await uploadBufferSignedCloudinary(req.file.buffer, sig, req.user.userId);
    let normalizedCollege = String(liveUser.college || '').trim().toLowerCase();
    if (rawVisibility === 'college' && isAdmin && req.body?.college !== undefined && String(req.body.college).trim() !== '') {
      const requestedCollege = String(req.body.college).trim().toLowerCase();
      normalizedCollege = (requestedCollege === 'all' || requestedCollege === '__all__') ? '__all__' : requestedCollege;
    }

    await MediaAsset.create({
      publicId: result.publicId,
      ownerId: liveUser._id,
      resourceType: result.resourceType,
      mimeType: sig.mime,
      size: req.file.buffer.length,
      visibility: rawVisibility,
      college: normalizedCollege,
      incidentId,
    });

    return res.status(201).json({
      message: 'Media uploaded securely',
      publicId: result.publicId,
      resourceType: result.resourceType,
      deliveryType: 'authenticated',
      visibility: rawVisibility,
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
    const rawResourceType = req.query.resourceType !== undefined ? String(req.query.resourceType).trim() : '';

    if (!publicId || !PUBLIC_ID_REGEX.test(publicId)) {
      return res.status(400).json({ message: 'Invalid media identifier', code: 'INVALID_MEDIA_ID' });
    }
    if (rawResourceType && !ALLOWED_RESOURCE_TYPES.has(rawResourceType)) {
      return res.status(400).json({ message: 'Invalid media resourceType', code: 'INVALID_RESOURCE_TYPE' });
    }

    const asset = await MediaAsset.findOne({ publicId });
    if (!asset) {
      return res.status(404).json({ message: 'Media asset not found', code: 'MEDIA_NOT_FOUND' });
    }
    if (asset.deletedAt || asset.revokedAt) {
      return res.status(403).json({ message: 'Media asset access has been revoked or deleted', code: 'MEDIA_REVOKED' });
    }
    if (rawResourceType && rawResourceType !== asset.resourceType) {
      return res.status(400).json({ message: 'Media resourceType mismatch', code: 'RESOURCE_TYPE_MISMATCH' });
    }

    const policyDecision = await canAccessMediaAsset(asset, req.user.userId);
    if (!policyDecision.allowed) {
      return res.status(policyDecision.status).json({
        message: policyDecision.message,
        code: policyDecision.code,
      });
    }

    const expiresAtSec = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const url = buildSignedMediaUrl({
      publicId: asset.publicId,
      resourceType: asset.resourceType,
      mimeType: asset.mimeType,
      expiresAtSec,
    });

    return res.json({
      url,
      expiresAt: new Date(expiresAtSec * 1000).toISOString(),
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    });
  } catch (err) {
    console.error('Media signed URL error:', sanitizeLogText(err?.message));
    const status = err.status || 500;
    return res.status(status).json({
      message: status === 503 ? err.message : 'Unable to generate signed media URL',
      code: err.code || 'MEDIA_SIGN_FAILED',
    });
  }
});

// GET /api/media/file?publicId=...&resourceType=image|raw — Authenticated server-side media stream
router.get('/file', auth, async (req, res) => {
  try {
    const publicId = String(req.query.publicId || '').trim();
    const rawResourceType = req.query.resourceType !== undefined ? String(req.query.resourceType).trim() : '';

    if (!publicId || !PUBLIC_ID_REGEX.test(publicId)) {
      return res.status(400).json({ message: 'Invalid media identifier', code: 'INVALID_MEDIA_ID' });
    }
    if (rawResourceType && !ALLOWED_RESOURCE_TYPES.has(rawResourceType)) {
      return res.status(400).json({ message: 'Invalid media resourceType', code: 'INVALID_RESOURCE_TYPE' });
    }

    const asset = await MediaAsset.findOne({ publicId });
    if (!asset) {
      return res.status(404).json({ message: 'Media asset not found', code: 'MEDIA_NOT_FOUND' });
    }
    if (asset.deletedAt || asset.revokedAt) {
      return res.status(403).json({ message: 'Media asset access has been revoked or deleted', code: 'MEDIA_REVOKED' });
    }
    if (rawResourceType && rawResourceType !== asset.resourceType) {
      return res.status(400).json({ message: 'Media resourceType mismatch', code: 'RESOURCE_TYPE_MISMATCH' });
    }

    const policyDecision = await canAccessMediaAsset(asset, req.user.userId);
    if (!policyDecision.allowed) {
      return res.status(policyDecision.status).json({
        message: policyDecision.message,
        code: policyDecision.code,
      });
    }

    const expiresAtSec = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const downloadUrl = buildSignedMediaUrl({
      publicId: asset.publicId,
      resourceType: asset.resourceType,
      mimeType: asset.mimeType,
      expiresAtSec,
    });

    const upstream = await fetch(downloadUrl, { signal: AbortSignal.timeout(12000) });
    if (!upstream.ok) {
      return res.status(502).json({ message: 'Unable to retrieve media content from storage', code: 'MEDIA_FETCH_FAILED' });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', asset.mimeType || (asset.resourceType === 'raw' ? 'application/pdf' : 'image/jpeg'));
    res.setHeader('Cache-Control', 'private, max-age=120');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(buf);
  } catch (err) {
    console.error('Media file stream error:', sanitizeLogText(err?.message));
    const status = err.status || 500;
    return res.status(status).json({
      message: status === 503 ? err.message : 'Unable to stream media content',
      code: err.code || 'MEDIA_FILE_FAILED',
    });
  }
});

// DELETE /api/media/asset?publicId=... — Soft-delete & revoke access immediately
router.delete('/asset', auth, async (req, res) => {
  try {
    const publicId = String(req.query.publicId || '').trim();
    if (!publicId || !PUBLIC_ID_REGEX.test(publicId)) {
      return res.status(400).json({ message: 'Invalid media identifier', code: 'INVALID_MEDIA_ID' });
    }
    const asset = await MediaAsset.findOne({ publicId });
    if (!asset) {
      return res.status(404).json({ message: 'Media asset not found', code: 'MEDIA_NOT_FOUND' });
    }

    const authCtx = await resolveAdminAuthorization(req.user.userId);
    const isOwner = String(asset.ownerId) === String(req.user.userId);
    const canAdminDelete = Boolean(
      authCtx?.isActive &&
      authCtx?.isVerifiedAdmin &&
      (authCtx.isSuperAdmin || hasAdminPermission(authCtx, 'reports') || hasAdminPermission(authCtx, 'users') || hasAdminPermission(authCtx, 'verifications'))
    );
    if (!isOwner && !canAdminDelete) {
      return res.status(403).json({ message: 'Not authorized to revoke this media asset', code: 'MEDIA_FORBIDDEN' });
    }

    asset.deletedAt = asset.deletedAt || new Date();
    asset.revokedAt = asset.revokedAt || new Date();
    await asset.save();
    return res.json({ message: 'Media asset revoked', publicId: asset.publicId });
  } catch (err) {
    console.error('Media asset revoke error:', sanitizeLogText(err?.message));
    return res.status(500).json({ message: 'Unable to revoke media asset', code: 'MEDIA_REVOKE_FAILED' });
  }
});

router.setMediaUploaderForTesting = setMediaUploaderForTesting;
router.setSignedUrlGeneratorForTesting = setSignedUrlGeneratorForTesting;
router.buildSignedMediaUrl = buildSignedMediaUrl;

module.exports = router;
