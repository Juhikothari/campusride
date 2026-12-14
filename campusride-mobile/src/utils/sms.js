import { Platform, Linking, NativeModules } from 'react-native';
import * as SMS from 'expo-sms';
import * as api from '../services/api';

/**
 * Resolve sanitized primary emergency contact phone number(s) for the user.
 * Always queries live server profile first so edits made in Profile take effect immediately.
 */
export async function resolveEmergencyPhone(user) {
  let raw = '';
  try {
    const prof = await api.getProfile();
    if (prof?.emergencyContact) {
      raw = String(prof.emergencyContact).replace(/[^\d+]/g, '');
    }
    if (!raw && Array.isArray(prof?.emergencyContacts) && prof.emergencyContacts.length > 0) {
      const primary = prof.emergencyContacts.find(c => c?.isPrimary && c?.phone);
      const verified = prof.emergencyContacts.filter(c => c?.verified !== false && c?.phone);
      const chosen = primary || verified[0] || prof.emergencyContacts[0];
      if (chosen?.phone) {
        raw = String(chosen.phone).replace(/[^\d+]/g, '');
      }
    }
  } catch {}
  if (!raw && user?.emergencyContact) {
    raw = String(user.emergencyContact).replace(/[^\d+]/g, '');
  }
  return raw || '';
}

/**
 * Launch ONLY the device's default native Phone Dialer directly (excludes WhatsApp/Zoom/Truecaller).
 */
export async function dialEmergencyDirect(phone = '112') {
  const cleanPhone = String(phone || '112').replace(/[^\d+*#]/g, '') || '112';
  if (Platform.OS === 'android' && NativeModules.HogoDirectIntent?.dialNumberDirect) {
    try {
      await NativeModules.HogoDirectIntent.dialNumberDirect(cleanPhone);
      return true;
    } catch {}
  }
  try {
    await Linking.openURL(`tel:${cleanPhone}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Launch ONLY the device's default native SMS app directly (excludes WhatsApp/Zoom/Truecaller).
 */
export async function openSmsOnlyComposer(phone = '', message = '') {
  const recipients = String(phone || '')
    .split(/[;,]/)
    .map(s => s.trim())
    .filter(Boolean);
  const cleanPhone = recipients[0] || '';
  const body = String(message || '');

  if (Platform.OS === 'android' && NativeModules.HogoDirectIntent?.sendSmsDirect) {
    try {
      await NativeModules.HogoDirectIntent.sendSmsDirect(recipients.join(';'), body);
      return true;
    } catch {}
  }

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
