import { Platform, Linking } from 'react-native';
import * as api from '../services/api';

/**
 * Resolve sanitized primary emergency contact phone number(s) for the user.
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
        if (list.length > 0) return list[0];
      }
      raw = prof?.emergencyContact || '';
    } catch {}
  }
  return raw ? String(raw).replace(/[^\d+]/g, '') : '';
}

/**
 * Launch ONLY the device's native SMS composer app (`smsto:` then `sms:` fallback).
 * Avoids `Linking.canOpenURL` pre-checks that return false on Android 11+ without `<queries>`.
 */
export async function openSmsOnlyComposer(phone = '', message = '') {
  const cleanPhone = String(phone || '').split(/[;,]/)[0].trim();
  const encodedBody = encodeURIComponent(String(message || ''));

  const urls = [];
  if (Platform.OS === 'android') {
    if (cleanPhone) {
      urls.push(`smsto:${cleanPhone}?body=${encodedBody}`);
      urls.push(`sms:${cleanPhone}?body=${encodedBody}`);
      urls.push(`smsto:${cleanPhone}`);
      urls.push(`sms:${cleanPhone}`);
    } else {
      urls.push(`smsto:?body=${encodedBody}`);
      urls.push(`sms:?body=${encodedBody}`);
      urls.push('sms:');
    }
  } else {
    if (cleanPhone) {
      urls.push(`sms:${cleanPhone}&body=${encodedBody}`);
      urls.push(`sms:${cleanPhone}`);
    } else {
      urls.push(`sms:&body=${encodedBody}`);
      urls.push('sms:');
    }
  }

  for (const url of urls) {
    try {
      await Linking.openURL(url);
      return true;
    } catch {}
  }
  return false;
}
