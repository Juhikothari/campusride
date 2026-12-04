const PUBLIC_ID_REGEX = /^hogo_media\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/;
const ALLOWED_RESOURCE_TYPES = new Set(['image', 'raw']);
const EXPIRING_SIGNED_URL_REGEX = /(?:res\.cloudinary\.com\/[^/]+\/(?:image|raw|video)\/authenticated\/|\/authenticated\/s--[^/]+--|\/s--[a-zA-Z0-9_-]{6,}--\/)/i;

function isValidMediaPublicId(value) {
  return typeof value === 'string' && PUBLIC_ID_REGEX.test(value.trim());
}

function isExpiringSignedMediaUrl(value) {
  return typeof value === 'string' && EXPIRING_SIGNED_URL_REGEX.test(value.trim());
}

/**
 * Normalize an incoming attachment/fileAttachment payload to permanent metadata
 * ({ publicId, resourceType, ... }) and reject expiring signed URLs.
 */
function normalizeStoredMediaItem(item, { defaultKind = 'image', allowLegacyUrl = false } = {}) {
  if (!item) {
    return { error: 'Empty media reference', code: 'INVALID_MEDIA_ID' };
  }

  const isStringInput = typeof item === 'string';
  const rawPublicId = isStringInput
    ? (isValidMediaPublicId(item) ? item.trim() : '')
    : (typeof item.publicId === 'string' ? item.publicId.trim() : '');
  const rawUrl = isStringInput
    ? (isValidMediaPublicId(item) ? '' : item.trim())
    : (typeof item.url === 'string' ? item.url.trim() : '');

  if (rawPublicId) {
    if (!isValidMediaPublicId(rawPublicId)) {
      return { error: 'Invalid media identifier format', code: 'INVALID_MEDIA_ID' };
    }

    const rawRt = !isStringInput && item.resourceType ? String(item.resourceType).trim() : '';
    if (rawRt && !ALLOWED_RESOURCE_TYPES.has(rawRt)) {
      return { error: 'Invalid media resourceType', code: 'INVALID_RESOURCE_TYPE' };
    }

    const inferredRt = rawRt || ((item?.type === 'pdf' || item?.fileType === 'pdf' || defaultKind === 'pdf') ? 'raw' : 'image');

    const normalized = {
      publicId: rawPublicId,
      resourceType: inferredRt,
    };

    if (!isStringInput) {
      if (item.type === 'image' || item.type === 'pdf') normalized.type = item.type;
      if (item.fileType) normalized.fileType = String(item.fileType).slice(0, 20);
      if (item.name) normalized.name = String(item.name).slice(0, 140);
      if (item.size !== undefined) normalized.size = Math.max(0, Number(item.size) || 0);
    }

    return { value: normalized };
  }

  if (rawUrl && isExpiringSignedMediaUrl(rawUrl)) {
    return {
      error: 'Expiring signed media URLs cannot be stored permanently; store publicId and resourceType instead.',
      code: 'EXPIRING_MEDIA_URL_FORBIDDEN',
    };
  }

  if (allowLegacyUrl && rawUrl) {
    return {
      value: isStringInput
        ? rawUrl.slice(0, 2000)
        : {
            url: rawUrl.slice(0, 2000),
            ...(item.type ? { type: item.type } : {}),
            ...(item.fileType ? { fileType: String(item.fileType).slice(0, 20) } : {}),
            ...(item.name ? { name: String(item.name).slice(0, 140) } : {}),
            ...(item.size !== undefined ? { size: Math.max(0, Number(item.size) || 0) } : {}),
          },
    };
  }

  return { error: 'Valid media publicId is required', code: 'INVALID_MEDIA_ID' };
}

module.exports = {
  PUBLIC_ID_REGEX,
  ALLOWED_RESOURCE_TYPES,
  EXPIRING_SIGNED_URL_REGEX,
  isValidMediaPublicId,
  isExpiringSignedMediaUrl,
  normalizeStoredMediaItem,
};
