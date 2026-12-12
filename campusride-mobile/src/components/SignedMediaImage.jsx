import React, { useState, useEffect, useCallback, useRef } from 'react';
import { View, Image, ActivityIndicator, Linking } from 'react-native';
import * as api from '../services/api';

/**
 * Renders authenticated Cloudinary media (stored as { publicId, resourceType } or "hogo_media/...")
 * by requesting a truly expiring private_download_url via GET /api/media/signed-url at render time,
 * refreshing automatically on expiry and falling back to authenticated GET /api/media/file streaming if needed.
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
  const [imageSource, setImageSource] = useState(null);
  const [loading, setLoading] = useState(true);
  const errorStepRef = useRef(0);

  const mediaKey = typeof media === 'string'
    ? media
    : `${media?.publicId || ''}|${media?.resourceType || ''}|${media?.uri || ''}|${media?.url || ''}`;

  const resolve = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const nextUrl = await api.resolveMediaRefUrl(media, fallbackType, { forceRefresh });
      if (nextUrl) {
        setImageSource({ uri: nextUrl });
        if (onResolvedUrl) onResolvedUrl(nextUrl);
      } else {
        setImageSource(null);
      }
    } catch {
      const proxySource = await api.getMediaFileRequestSource(media, fallbackType).catch(() => null);
      setImageSource(proxySource);
    } finally {
      setLoading(false);
    }
  }, [mediaKey, fallbackType]);

  useEffect(() => {
    errorStepRef.current = 0;
    resolve(false);
  }, [resolve]);

  const handleImageError = async () => {
    const publicId = typeof media === 'string' ? (api.isMediaPublicId(media) ? media : '') : media?.publicId;
    if (!publicId) return;

    if (errorStepRef.current === 0) {
      errorStepRef.current = 1;
      const rt = media?.resourceType || (fallbackType === 'pdf' || fallbackType === 'raw' ? 'raw' : 'image');
      api.clearSignedMediaUrlCache(publicId, rt);
      await resolve(true);
      return;
    }

    if (errorStepRef.current === 1) {
      errorStepRef.current = 2;
      const proxySource = await api.getMediaFileRequestSource(media, fallbackType).catch(() => null);
      if (proxySource) {
        setImageSource(proxySource);
      }
    }
  };

  if (loading && !imageSource?.uri) {
    return (
      <View style={[style, { backgroundColor: placeholderBg, justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="small" color={spinnerColor} />
      </View>
    );
  }

  if (!imageSource?.uri) {
    return (
      <View style={[style, { backgroundColor: placeholderBg, justifyContent: 'center', alignItems: 'center' }]} />
    );
  }

  return (
    <Image
      source={imageSource}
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
