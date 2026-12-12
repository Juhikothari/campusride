// backend/utils/kycCrypto.js
// AES-256-GCM at-rest encryption & key-rotation helper for private KYC documents.
// Binary format:
//   V1 (legacy, no AAD): [version (0x01) | keyId (1B) | iv (12B) | authTag (16B) | ciphertext (N B)]
//   V2 (AAD-bound):      [version (0x02) | keyId (1B) | iv (12B) | authTag (16B) | ciphertext (N B)]

const crypto = require('crypto');

const KYC_CIPHER_VERSION_LEGACY = 0x01;
const KYC_CIPHER_VERSION = 0x02;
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

function shouldAllowLegacyV1(env = process.env) {
  if (!env || typeof env !== 'object') return false;
  const raw = env.KYC_ALLOW_LEGACY_V1;
  if (raw !== undefined && String(raw).trim() !== '') {
    return String(raw).trim().toLowerCase() === 'true';
  }
  return false;
}

function normalizeCryptoCallArgs(optionsOrEnv, maybeEnv) {
  if (typeof optionsOrEnv === 'string') {
    const resolvedEnv = maybeEnv || process.env;
    return {
      aad: optionsOrEnv.trim() || null,
      env: resolvedEnv,
      allowLegacyV1: shouldAllowLegacyV1(resolvedEnv),
    };
  }
  if (
    optionsOrEnv &&
    typeof optionsOrEnv === 'object' &&
    (Object.prototype.hasOwnProperty.call(optionsOrEnv, 'aad') ||
      Object.prototype.hasOwnProperty.call(optionsOrEnv, 'env') ||
      Object.prototype.hasOwnProperty.call(optionsOrEnv, 'allowLegacyV1'))
  ) {
    const resolvedEnv = optionsOrEnv.env || maybeEnv || process.env;
    return {
      aad: typeof optionsOrEnv.aad === 'string' && optionsOrEnv.aad.trim() ? optionsOrEnv.aad.trim() : null,
      env: resolvedEnv,
      allowLegacyV1: optionsOrEnv.allowLegacyV1 !== undefined
        ? Boolean(optionsOrEnv.allowLegacyV1)
        : shouldAllowLegacyV1(resolvedEnv),
    };
  }
  const resolvedEnv = optionsOrEnv || maybeEnv || process.env;
  return {
    aad: null,
    env: resolvedEnv,
    allowLegacyV1: shouldAllowLegacyV1(resolvedEnv),
  };
}

function isEncryptedKycBuffer(buffer) {
  return Boolean(
    Buffer.isBuffer(buffer) &&
    buffer.length > HEADER_LENGTH &&
    (buffer[0] === KYC_CIPHER_VERSION || buffer[0] === KYC_CIPHER_VERSION_LEGACY)
  );
}

function encryptKycBuffer(plaintextBuffer, optionsOrEnv = process.env, maybeEnv) {
  if (!Buffer.isBuffer(plaintextBuffer) || plaintextBuffer.length === 0) {
    throw new Error('Cannot encrypt empty KYC buffer');
  }
  const { aad, env } = normalizeCryptoCallArgs(optionsOrEnv, maybeEnv);
  if (!aad) {
    throw new Error('KYC encryption requires document AAD context (aad is required)');
  }
  const { currentKey, currentKeyId } = getKeyRing(env);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', currentKey, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));

  const ciphertext = Buffer.concat([cipher.update(plaintextBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const header = Buffer.allocUnsafe(2);
  header[0] = KYC_CIPHER_VERSION;
  header[1] = currentKeyId;

  return Buffer.concat([header, iv, authTag, ciphertext]);
}

function decryptWithKey(key, iv, authTag, ciphertext, aadBuffer = null) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aadBuffer) {
    decipher.setAAD(aadBuffer);
  }
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function decryptKycBuffer(encryptedBuffer, optionsOrEnv = process.env, maybeEnv) {
  if (!isEncryptedKycBuffer(encryptedBuffer)) {
    throw new Error('Invalid or unencrypted KYC storage payload');
  }

  const { aad, env, allowLegacyV1 } = normalizeCryptoCallArgs(optionsOrEnv, maybeEnv);
  const version = encryptedBuffer[0];

  if (version !== KYC_CIPHER_VERSION && version !== KYC_CIPHER_VERSION_LEGACY) {
    throw new Error(`Unsupported KYC cipher version: ${version}`);
  }
  if (version === KYC_CIPHER_VERSION_LEGACY && !allowLegacyV1) {
    throw new Error('Legacy un-bound KYC cipher version 0x01 is disallowed');
  }

  let aadBuffer = null;
  if (version === KYC_CIPHER_VERSION) {
    if (!aad) {
      throw new Error('KYC decryption requires document AAD context');
    }
    aadBuffer = Buffer.from(aad, 'utf8');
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
    candidates.push(currentKey);
    if (prevKey) candidates.push(prevKey);
  }

  let lastErr = null;
  for (const key of candidates) {
    try {
      return decryptWithKey(key, iv, authTag, ciphertext, aadBuffer);
    } catch (err) {
      lastErr = err;
    }
  }

  const decErr = new Error(`KYC decryption/authentication failed: ${lastErr?.message || 'integrity mismatch'}`);
  decErr.code = 'DOCUMENT_DECRYPT_FAILED';
  throw decErr;
}

module.exports = {
  KYC_CIPHER_VERSION_LEGACY,
  KYC_CIPHER_VERSION,
  IV_LENGTH,
  AUTH_TAG_LENGTH,
  HEADER_LENGTH,
  validateKycEncryptionConfig,
  shouldAllowLegacyV1,
  isEncryptedKycBuffer,
  encryptKycBuffer,
  decryptKycBuffer,
};
