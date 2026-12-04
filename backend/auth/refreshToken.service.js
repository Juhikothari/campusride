const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const RefreshToken = require('./refreshToken.model');
const User = require('../users/users.model');
const { hashSecret } = require('../utils/otpCrypto');

const ACCESS_TOKEN_EXPIRY = '15m';
const ACCESS_TOKEN_EXPIRES_IN_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function signAccessToken({ userId, sessionSeed, deviceId = null }) {
  return jwt.sign(
    { userId, sessionSeed, deviceId },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: ACCESS_TOKEN_EXPIRY }
  );
}

async function issueSessionTokens({ user, sessionSeed, deviceId = null, familyId = null }) {
  const rawRefreshToken = crypto.randomBytes(32).toString('hex'); // 256-bit opaque token
  const resolvedFamilyId = familyId || crypto.randomBytes(16).toString('hex');
  const resolvedDeviceId = deviceId || user.activeDeviceId || null;

  await RefreshToken.create({
    userId: user._id,
    tokenHash: hashSecret(rawRefreshToken),
    familyId: resolvedFamilyId,
    sessionSeed,
    deviceId: resolvedDeviceId,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
  });

  const token = signAccessToken({
    userId: user._id,
    sessionSeed,
    deviceId: resolvedDeviceId,
  });

  return {
    token,
    refreshToken: rawRefreshToken,
    expiresIn: ACCESS_TOKEN_EXPIRES_IN_SECONDS,
  };
}

async function revokeAllUserRefreshTokens(userId, reason = 'session_revoked') {
  if (!userId) return;
  await RefreshToken.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } }
  ).catch(() => {});
}

async function revokeSessionFamily(familyId, userId, reason = 'refresh_token_reuse_detected', expectedSessionSeed = null) {
  const now = new Date();
  let targetSeed = expectedSessionSeed || null;

  if (!targetSeed && familyId) {
    const familyDoc = await RefreshToken.findOne({ familyId })
      .select('sessionSeed')
      .sort({ createdAt: -1 })
      .lean()
      .catch(() => null);
    targetSeed = familyDoc?.sessionSeed || null;
  }

  if (familyId) {
    await RefreshToken.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: reason } }
    ).catch(() => {});
  }

  if (userId && targetSeed) {
    const updateRes = await User.updateOne(
      { _id: userId, currentSessionSeed: targetSeed },
      {
        $set: {
          currentSessionSeed: crypto.randomBytes(16).toString('hex'),
          isLoggedIn: false,
          activeDeviceId: null,
        },
      }
    ).catch(() => null);

    if (updateRes && updateRes.modifiedCount > 0 && typeof global.disconnectUserSockets === 'function') {
      global.disconnectUserSockets(userId, reason);
    }
  }
}

async function rotateRefreshToken({ rawRefreshToken, deviceId = null }) {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string' || !/^[0-9a-f]{64}$/i.test(rawRefreshToken.trim())) {
    return { ok: false, status: 401, code: 'INVALID_REFRESH_TOKEN', message: 'Invalid refresh token.' };
  }

  const now = new Date();
  const tokenHash = hashSecret(rawRefreshToken.trim());
  const record = await RefreshToken.findOne({ tokenHash });
  if (!record) {
    return { ok: false, status: 401, code: 'INVALID_REFRESH_TOKEN', message: 'Invalid or expired refresh token.' };
  }

  const user = await User.findById(record.userId);
  if (!user) {
    await RefreshToken.updateMany(
      { familyId: record.familyId, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'user_not_found' } }
    ).catch(() => {});
    return { ok: false, status: 401, code: 'INVALID_REFRESH_TOKEN', message: 'Account not found.' };
  }

  if (user.blocked || user.isBlocked) {
    await revokeAllUserRefreshTokens(user._id, 'account_blocked');
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_BLOCKED',
      blocked: true,
      blockReason: user.blockReason || 'Violation of campus guidelines.',
      message: 'This account has been blocked by administrators.',
    };
  }

  if (user.suspended) {
    await revokeAllUserRefreshTokens(user._id, 'account_suspended');
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_SUSPENDED',
      suspended: true,
      suspensionReason: user.suspensionReason || 'Account suspended by administrators.',
      suspendedUntil: user.suspendedUntil || null,
      message: 'This account is currently suspended from campus rides.',
    };
  }

  // Reuse detection: ONLY an already-rotated token (usedAt set) triggers session-family revocation.
  // A token merely revoked on logout/forceLogout (revokedAt set, usedAt null) rejects with 401 without disrupting newer sessions.
  if (record.usedAt) {
    await revokeSessionFamily(record.familyId, user._id, 'refresh_token_reuse_detected', record.sessionSeed);
    return {
      ok: false,
      status: 401,
      code: 'REFRESH_TOKEN_REUSED',
      message: 'Session terminated due to refresh token reuse. Please sign in again.',
    };
  }
  if (record.revokedAt) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_REFRESH_TOKEN',
      message: 'Refresh token is invalid or revoked. Please sign in again.',
    };
  }

  if (!record.expiresAt || record.expiresAt <= now) {
    await RefreshToken.updateOne(
      { _id: record._id, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'expired' } }
    ).catch(() => {});
    return {
      ok: false,
      status: 401,
      code: 'REFRESH_TOKEN_EXPIRED',
      message: 'Refresh token expired. Please sign in again.',
    };
  }

  // Single-device & sessionSeed binding checks
  if (!user.currentSessionSeed || user.currentSessionSeed !== record.sessionSeed) {
    await RefreshToken.updateMany(
      { familyId: record.familyId, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: 'session_replaced' } }
    ).catch(() => {});
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REPLACED',
      message: 'Session expired or replaced on another device. Please sign in again.',
    };
  }

  const incomingDevice = typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim() : null;
  if (record.deviceId && incomingDevice && record.deviceId !== incomingDevice) {
    await revokeSessionFamily(record.familyId, user._id, 'refresh_device_mismatch', record.sessionSeed);
    return {
      ok: false,
      status: 401,
      code: 'SESSION_DEVICE_MISMATCH',
      message: 'Session device mismatch. Please sign in again.',
    };
  }
  if (user.role !== 'admin' && user.activeDeviceId && incomingDevice && user.activeDeviceId !== incomingDevice) {
    await revokeSessionFamily(record.familyId, user._id, 'active_device_mismatch', record.sessionSeed);
    return {
      ok: false,
      status: 401,
      code: 'SESSION_DEVICE_MISMATCH',
      message: 'Session device mismatch. Please sign in again.',
    };
  }

  // Atomically claim single-use token before issuing descendant
  const claimed = await RefreshToken.findOneAndUpdate(
    { _id: record._id, usedAt: null, revokedAt: null, expiresAt: { $gt: now } },
    { $set: { usedAt: now } },
    { returnDocument: 'after' }
  );

  if (!claimed) {
    await revokeSessionFamily(record.familyId, user._id, 'refresh_token_reuse_detected', record.sessionSeed);
    return {
      ok: false,
      status: 401,
      code: 'REFRESH_TOKEN_REUSED',
      message: 'Session terminated due to concurrent refresh token reuse. Please sign in again.',
    };
  }

  const nextTokens = await issueSessionTokens({
    user,
    sessionSeed: user.currentSessionSeed,
    deviceId: record.deviceId || user.activeDeviceId || null,
    familyId: record.familyId,
  });

  return {
    ok: true,
    ...nextTokens,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      college: user.college,
      phone: user.phone,
      emergencyContact: user.emergencyContact || '',
      usn: user.usn || '',
      gender: user.gender,
      kycStatus: user.kycStatus,
      profilePhoto: user.profilePhoto,
      activeDeviceId: user.activeDeviceId,
      isLoggedIn: user.isLoggedIn,
    },
  };
}

module.exports = {
  ACCESS_TOKEN_EXPIRY,
  ACCESS_TOKEN_EXPIRES_IN_SECONDS,
  REFRESH_TOKEN_TTL_MS,
  signAccessToken,
  issueSessionTokens,
  revokeAllUserRefreshTokens,
  revokeSessionFamily,
  rotateRefreshToken,
};
