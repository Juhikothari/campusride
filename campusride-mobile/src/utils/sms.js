import { Platform, Linking } from 'react-native';
import * as SMS from 'expo-sms';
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
 * Launch ONLY the device's default native SMS app directly (`setPackage(defaultSmsPackage)` via expo-sms)
 * so Android never displays WhatsApp or other messaging apps in an "Open with" chooser.
 */
export async function openSmsOnlyComposer(phone = '', message = '') {
  const recipients = String(phone || '')
    .split(/[;,]/)
    .map(s => s.trim())
    .filter(Boolean);
  const cleanPhone = recipients[0] || '';
  const body = String(message || '');

  try {
    const canTryExpoSms = Platform.OS === 'android' || (await SMS.isAvailableAsync());
    if (canTryExpoSms) {
      await SMS.sendSMSAsync(recipients, body);
      return true;
    }
  } catch {}

  const encodedBody = encodeURIComponent(body);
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
