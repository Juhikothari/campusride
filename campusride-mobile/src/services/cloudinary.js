// campusride-mobile/src/services/cloudinary.js
// Authenticated backend media upload service with automatic retry and exponential backoff.
// Stores permanent publicId + resourceType references; never persists short-lived signed URLs.

import * as api from './api';

export async function uploadMediaAssetWithRetry(uri, options = {}) {
  const {
    maxRetries = 3,
    type = 'image',
    visibility = 'private',
    college = null,
    incidentId = null,
    registrationDocType = null,
    onProgress,
  } = options;

  if (!uri || typeof uri !== 'string') {
    throw new Error('Invalid file URI provided for upload');
  }

  if (uri.startsWith('private://kyc_private/')) {
    return { publicId: uri, resourceType: 'image', url: '' };
  }
  if (api.isMediaPublicId(uri)) {
    return { publicId: uri.trim(), resourceType: type === 'pdf' ? 'raw' : 'image', url: '' };
  }
  if (uri.startsWith('http://') || uri.startsWith('https://')) {
    return { publicId: '', resourceType: type === 'pdf' ? 'raw' : 'image', url: uri };
  }

  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (onProgress) onProgress({ attempt, maxRetries, status: 'uploading' });

      if (registrationDocType) {
        const res = await api.uploadRegistrationKycDocument(uri, registrationDocType);
        if (onProgress) onProgress({ attempt, maxRetries, status: 'success' });
        return { publicId: res, resourceType: 'image', url: '' };
      }

      const data = await api.uploadAuthenticatedMedia(uri, { type, visibility, college, incidentId, timeoutMs: 25000 });
      if (data?.publicId) {
        if (onProgress) onProgress({ attempt, maxRetries, status: 'success' });
        return {
          publicId: data.publicId,
          resourceType: data.resourceType || (type === 'pdf' ? 'raw' : 'image'),
          url: data.url || '',
          expiresAt: data.expiresAt || '',
          mime: data.mime,
          size: data.size,
        };
      }

      throw new Error('Media upload response missing publicId');
    } catch (err) {
      lastError = err;
      console.warn(`Authenticated media upload attempt ${attempt}/${maxRetries} failed:`, err.message);

      if (attempt < maxRetries) {
        const delayMs = attempt * 800;
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  const finalError = new Error(
    `Failed to upload document after ${maxRetries} attempts. ${lastError?.message || 'Check your internet connection.'}`
  );
  finalError.isUploadError = true;
  throw finalError;
}

export async function uploadMediaWithRetry(uri, options = {}) {
  const asset = await uploadMediaAssetWithRetry(uri, options);
  if (options?.returnAsset) return asset;
  return asset.publicId || asset.url;
}

export const uploadToCloudinaryWithRetry = uploadMediaWithRetry;

export default uploadMediaWithRetry;
