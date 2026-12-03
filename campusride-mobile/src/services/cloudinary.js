// campusride-mobile/src/services/cloudinary.js
// Authenticated backend media upload service with automatic retry and exponential backoff.
// Never uses hardcoded Cloudinary cloud names, unsigned presets, or client-side Cloudinary secrets.

import * as api from './api';

export async function uploadMediaWithRetry(uri, options = {}) {
  const { maxRetries = 3, type = 'image', visibility = 'private', incidentId = null, registrationDocType = null, onProgress } = options;

  if (!uri || typeof uri !== 'string') {
    throw new Error('Invalid file URI provided for upload');
  }

  // Already a private KYC ref or remote signed URL
  if (uri.startsWith('private://kyc_private/')) {
    return uri;
  }
  if (uri.startsWith('http://') || uri.startsWith('https://')) {
    return uri;
  }

  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (onProgress) onProgress({ attempt, maxRetries, status: 'uploading' });

      if (registrationDocType) {
        const res = await api.uploadRegistrationKycDocument(uri, registrationDocType);
        if (onProgress) onProgress({ attempt, maxRetries, status: 'success' });
        return res;
      }

      const data = await api.uploadAuthenticatedMedia(uri, { type, visibility, incidentId, timeoutMs: 25000 });
      if (data?.url) {
        if (onProgress) onProgress({ attempt, maxRetries, status: 'success' });
        return data.url;
      }

      throw new Error('Media upload response missing signed URL');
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

// Backwards-compatible alias for existing callers (Community, Support, Incidents, Profile)
export const uploadToCloudinaryWithRetry = uploadMediaWithRetry;

export default uploadMediaWithRetry;
