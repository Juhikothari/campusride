const crypto = require('crypto');

const DEV_FALLBACK_OTP_HMAC_SECRET = 'campusride-dev-test-otp-hmac-secret-do-not-use-in-prod-0123456789';
const MIN_OTP_HMAC_SECRET_LENGTH = 32;

/**
 * Resolve OTP HMAC secret.
 * Production fails closed unless OTP_HMAC_SECRET (>= 32 chars) is provided.
 */
function getOtpHmacSecret(env = process.env) {
  const configured = typeof env.OTP_HMAC_SECRET === 'string' ? env.OTP_HMAC_SECRET.trim() : '';
  if (configured) {
    if (env.NODE_ENV === 'production' && configured.length < MIN_OTP_HMAC_SECRET_LENGTH) {
      throw new Error(`FATAL: OTP_HMAC_SECRET must be at least ${MIN_OTP_HMAC_SECRET_LENGTH} characters in production.`);
    }
    return configured;
  }

  if (env.NODE_ENV === 'production') {
    throw new Error('FATAL: OTP_HMAC_SECRET environment variable is required in production.');
  }

  return DEV_FALLBACK_OTP_HMAC_SECRET;
}

function validateOtpHmacConfig(env = process.env) {
  getOtpHmacSecret(env);
  return { valid: true };
}

/**
 * HMAC-SHA256 digest of OTP codes / short-lived secret tokens.
 */
function hashSecret(value, env = process.env) {
  const secret = getOtpHmacSecret(env);
  return crypto.createHmac('sha256', secret).update(String(value)).digest('hex');
}

/**
 * Constant-time comparison between stored HMAC hex digest and candidate input value.
 */
function verifySecretHash(storedHex, candidateValue, env = process.env) {
  if (typeof storedHex !== 'string' || !/^[0-9a-f]{64}$/i.test(storedHex)) {
    return false;
  }
  const expectedHex = hashSecret(candidateValue, env);
  const storedBuf = Buffer.from(storedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (storedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(storedBuf, expectedBuf);
}

module.exports = {
  MIN_OTP_HMAC_SECRET_LENGTH,
  getOtpHmacSecret,
  validateOtpHmacConfig,
  hashSecret,
  verifySecretHash,
};
