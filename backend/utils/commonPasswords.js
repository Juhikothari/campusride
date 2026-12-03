const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;
const BCRYPT_COST = 12;

let cachedCommonSet = null;

function loadCommonPasswordsSet() {
  if (cachedCommonSet) return cachedCommonSet;
  const gzPath = path.join(__dirname, 'common-passwords-10k.txt.gz');
  const raw = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
  const set = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim().toLowerCase();
    if (trimmed) set.add(trimmed);
  }
  cachedCommonSet = set;
  return cachedCommonSet;
}

function isCommonPassword(password) {
  if (typeof password !== 'string') return false;
  const set = loadCommonPasswordsSet();
  return set.has(password.trim().toLowerCase());
}

function validatePasswordPolicy(password, email = '') {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      code: 'PASSWORD_TOO_SHORT',
      message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      valid: false,
      code: 'PASSWORD_TOO_LONG',
      message: `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }

  const pwLower = password.trim().toLowerCase();
  const emailLower = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (emailLower && pwLower === emailLower) {
    return {
      valid: false,
      code: 'PASSWORD_MATCHES_EMAIL',
      message: 'Password cannot be the same as your email address.',
    };
  }

  if (isCommonPassword(password)) {
    return {
      valid: false,
      code: 'PASSWORD_TOO_COMMON',
      message: 'This password is too common or has appeared in known breaches. Please choose a stronger unique password.',
    };
  }

  return { valid: true };
}

module.exports = {
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  BCRYPT_COST,
  loadCommonPasswordsSet,
  isCommonPassword,
  validatePasswordPolicy,
};
