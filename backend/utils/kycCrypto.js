// backend/utils/kycCrypto.js
// AES-256-GCM at-rest encryption & key-rotation helper for private KYC documents.
// Binary format: [version (1B = 0x01) | keyId (1B) | iv (12B) | authTag (16B) | ciphertext (N B)]

const crypto = require('crypto');

const KYC_CIPHER_VERSION = 0x01;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const HEADER_LENGTH = 2 + IV_LENGTH + AUTH_TAG_LENGTH; // 30 bytes
const DEV_FALLBACK_KEY = crypto.createHash('sha256').update('campusride-dev-test-kyc-encryption-key').digest();

function parseKeyBase64(raw, label) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  const buf = Buffer.from(raw.trim(), 'base64');
  if (buf.length !== 32) {
    throw new Error(`${label} must decode from base64 to exactly 32 bytes (256 bits); got ${buf.length} bytes.`);
  }
  return buf;
}

function parseKeyId(raw, fallbackId = 1) {
  if (raw === undefined || raw === null || raw === '') return fallbackId;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 255) {
    throw new Error(`Invalid KYC keyId "${raw}": must be an integer between 0 and 255.`);
  }
  return n;
}

function validateKycEncryptionConfig(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const rawCurrent = env.KYC_ENCRYPTION_KEY;
  if (!rawCurrent || !String(rawCurrent).trim()) {
    if (isProd) {
      throw new Error('KYC_ENCRYPTION_KEY is required in production (32-byte base64 key).');
    }
  } else {
    parseKeyBase64(rawCurrent, 'KYC_ENCRYPTION_KEY');
  }

  if (env.KYC_ENCRYPTION_KEY_PREVIOUS && String(env.KYC_ENCRYPTION_KEY_PREVIOUS).trim()) {
    parseKeyBase64(env.KYC_ENCRYPTION_KEY_PREVIOUS, 'KYC_ENCRYPTION_KEY_PREVIOUS');
  }

  parseKeyId(env.KYC_ENCRYPTION_KEY_ID, 1);
  parseKeyId(env.KYC_ENCRYPTION_KEY_PREVIOUS_ID, 0);
  return true;
}

function getKeyRing(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const currentKeyId = parseKeyId(env.KYC_ENCRYPTION_KEY_ID, 1);
  const prevKeyId = parseKeyId(env.KYC_ENCRYPTION_KEY_PREVIOUS_ID, Math.max(0, currentKeyId - 1));

  let currentKey = parseKeyBase64(env.KYC_ENCRYPTION_KEY, 'KYC_ENCRYPTION_KEY');
  if (!currentKey) {
    if (isProd) {
      throw new Error('KYC_ENCRYPTION_KEY is required in production (32-byte base64 key).');
    }
    currentKey = DEV_FALLBACK_KEY;
  }

  const prevKey = parseKeyBase64(env.KYC_ENCRYPTION_KEY_PREVIOUS, 'KYC_ENCRYPTION_KEY_PREVIOUS');
  return { currentKey, currentKeyId, prevKey, prevKeyId };
}

function isEncryptedKycBuffer(buffer) {
  return Boolean(
    Buffer.isBuffer(buffer) &&
    buffer.length > HEADER_LENGTH &&
    buffer[0] === KYC_CIPHER_VERSION
  );
}

function encryptKycBuffer(plaintextBuffer, env = process.env) {
  if (!Buffer.isBuffer(plaintextBuffer) || plaintextBuffer.length === 0) {
    throw new Error('Cannot encrypt empty KYC buffer');
  }
  const { currentKey, currentKeyId } = getKeyRing(env);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', currentKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const header = Buffer.allocUnsafe(2);
  header[0] = KYC_CIPHER_VERSION;
  header[1] = currentKeyId;

  return Buffer.concat([header, iv, authTag, ciphertext]);
}

function decryptWithKey(key, iv, authTag, ciphertext) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function decryptKycBuffer(encryptedBuffer, env = process.env) {
  if (!isEncryptedKycBuffer(encryptedBuffer)) {
    throw new Error('Invalid or unencrypted KYC storage payload');
  }

  const version = encryptedBuffer[0];
  if (version !== KYC_CIPHER_VERSION) {
    throw new Error(`Unsupported KYC cipher version: ${version}`);
  }

  const keyId = encryptedBuffer[1];
  const iv = encryptedBuffer.subarray(2, 2 + IV_LENGTH);
  const authTag = encryptedBuffer.subarray(2 + IV_LENGTH, HEADER_LENGTH);
  const ciphertext = encryptedBuffer.subarray(HEADER_LENGTH);

  const { currentKey, currentKeyId, prevKey, prevKeyId } = getKeyRing(env);

  const candidates = [];
  if (keyId === currentKeyId) candidates.push(currentKey);
  if (prevKey && keyId === prevKeyId) candidates.push(prevKey);
  if (!candidates.length) {
    // Unknown keyId fallback order: try currentKey, then prevKey
    candidates.push(currentKey);
    if (prevKey) candidates.push(prevKey);
  }

  let lastErr = null;
  for (const key of candidates) {
    try {
      return decryptWithKey(key, iv, authTag, ciphertext);
    } catch (err) {
      lastErr = err;
    }
  }

  throw new Error(`KYC decryption/authentication failed: ${lastErr?.message || 'integrity mismatch'}`);
}

module.exports = {
  KYC_CIPHER_VERSION,
  IV_LENGTH,
  AUTH_TAG_LENGTH,
  HEADER_LENGTH,
  validateKycEncryptionConfig,
  isEncryptedKycBuffer,
  encryptKycBuffer,
  decryptKycBuffer,
};
