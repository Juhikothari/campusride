import { Platform, Linking } from 'react-native';
import * as api from '../services/api';

/**
 * Resolve sanitized emergency contact phone numbers for the current user.
 */
export async function resolveEmergencyPhone(user) {
  let raw = user?.emergencyContact || '';
  if (!raw) {
    try {
      const prof = await api.getProfile();
      if (Array.isArray(prof?.emergencyContacts) && prof.emergencyContacts.length > 0) {
        const verified = prof.emergencyContacts.filter(c => c?.verified !== false && c?.phone);
        const list = (verified.length > 0 ? verified : prof.emergencyContacts)
          .map(c => String(c.phone || '').replace(/[^\d+]/g, ''))
          .filter(Boolean);
        if (list.length > 0) return list.join(Platform.OS === 'android' ? ';' : ',');
      }
      raw = prof?.emergencyContact || '';
    } catch {}
  }
  return raw ? String(raw).replace(/[^\d+]/g, '') : '';
}

/**
 * Launch ONLY the device's native SMS composer app (uses `smsto:` on Android
 * so third-party apps like WhatsApp or generic share sheets are excluded).
 */
export async function openSmsOnlyComposer(phone = '', message = '') {
  const cleanPhone = String(phone || '').trim();
  const encodedBody = encodeURIComponent(String(message || ''));

  const urls = [];
  if (Platform.OS === 'android') {
    if (cleanPhone) {
      urls.push(`smsto:${cleanPhone}?body=${encodedBody}`);
      urls.push(`smsto:${cleanPhone}`);
      urls.push(`sms:${cleanPhone}?body=${encodedBody}`);
    } else {
      urls.push(`smsto:?body=${encodedBody}`);
      urls.push(`sms:?body=${encodedBody}`);
    }
  } else {
    if (cleanPhone) {
      urls.push(`sms:${cleanPhone}&body=${encodedBody}`);
      urls.push(`sms:${cleanPhone}`);
    } else {
      urls.push(`sms:&body=${encodedBody}`);
    }
  }

  for (const url of urls) {
    try {
      const can = await Linking.canOpenURL(url).catch(() => true);
      if (can) {
        await Linking.openURL(url);
        return true;
      }
    } catch {}
  }
  return false;
}
