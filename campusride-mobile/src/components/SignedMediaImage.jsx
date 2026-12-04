import React, { useState, useEffect, useCallback } from 'react';
import { View, Image, ActivityIndicator, Linking } from 'react-native';
import * as api from '../services/api';

/**
 * Renders authenticated Cloudinary media (stored as { publicId, resourceType } or "hogo_media/...")
 * by requesting a short-lived signed URL via GET /api/media/signed-url at render time,
 * while remaining backwards-compatible with direct local/HTTPS image URIs.
 */
export default function SignedMediaImage({
  media,
  fallbackType = 'image',
  style,
  resizeMode = 'contain',
  placeholderBg = '#0f172a',
  spinnerColor = '#27C7B5',
  onResolvedUrl,
  ...rest
}) {
  const [resolvedUri, setResolvedUri] = useState(null);
  const [loading, setLoading] = useState(true);
  const [retriedRefresh, setRetriedRefresh] = useState(false);

  const mediaKey = typeof media === 'string'
    ? media
    : `${media?.publicId || ''}|${media?.resourceType || ''}|${media?.uri || ''}|${media?.url || ''}`;

  const resolve = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const nextUrl = await api.resolveMediaRefUrl(media, fallbackType, { forceRefresh });
      setResolvedUri(nextUrl);
      if (nextUrl && onResolvedUrl) onResolvedUrl(nextUrl);
    } catch {
      setResolvedUri(null);
    } finally {
      setLoading(false);
    }
  }, [mediaKey, fallbackType]);

  useEffect(() => {
    setRetriedRefresh(false);
    resolve(false);
  }, [resolve]);

  const handleImageError = () => {
    const publicId = typeof media === 'string' ? (api.isMediaPublicId(media) ? media : '') : media?.publicId;
    if (!retriedRefresh && publicId) {
      setRetriedRefresh(true);
      const rt = media?.resourceType || 'image';
      api.clearSignedMediaUrlCache(publicId, rt);
      resolve(true);
    }
  };

  if (loading && !resolvedUri) {
    return (
      <View style={[style, { backgroundColor: placeholderBg, justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="small" color={spinnerColor} />
      </View>
    );
  }

  if (!resolvedUri) {
    return (
      <View style={[style, { backgroundColor: placeholderBg, justifyContent: 'center', alignItems: 'center' }]} />
    );
  }

  return (
    <Image
      source={{ uri: resolvedUri }}
      style={style}
      resizeMode={resizeMode}
      onError={handleImageError}
      {...rest}
    />
  );
}

export async function openSignedMediaDocument(item, fallbackType = 'raw') {
  const freshUrl = await api.resolveMediaRefUrl(item, fallbackType, { forceRefresh: true });
  if (!freshUrl) {
    throw new Error('Could not resolve secure document URL.');
  }
  await Linking.openURL(freshUrl);
  return freshUrl;
}
