const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const crypto   = require('crypto');
const mongoose = require('mongoose');
const User     = require('../users/users.model');
const Admin    = require('../admin/admin.model');
const OtpChallenge = require('./otp.model');
const { validateCollegeEmail } = require('../config/collegeDomains');
const { bindRegistrationDocument, releaseFailedRegistrationDocuments } = require('../kyc/kyc.controller');
const {
  sendEmailViaGmail,
  sanitizeEmailError,
  setEmailSenderForTesting,
} = require('../services/email/gmail.service');
const { BCRYPT_COST, validatePasswordPolicy } = require('../utils/commonPasswords');
const { hashSecret, verifySecretHash } = require('../utils/otpCrypto');
const { issueSessionTokens, revokeAllUserRefreshTokens, rotateRefreshToken } = require('./refreshToken.service');
const { sendServerError } = require('../utils/sanitize');

// Pre-computed dummy bcrypt hash for constant-time comparison when user email does not exist
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), BCRYPT_COST);
const GENERIC_LOGIN_ERROR = 'Invalid email or password';
const GENERIC_RESET_OTP_MSG = 'If an account exists with this email, a verification OTP has been sent. Valid for 10 minutes.';

// ── Shared Persistent OTP helpers (MongoDB TTL-backed) ────────────
const OTP_EMAIL_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const OTP_EMAIL_RATE_MAX = 5;

const isRegistrationOtpRequired = () => {
  // Production always fails closed regardless of REQUIRE_REGISTRATION_OTP presence or value
  if (process.env.NODE_ENV === 'production') return true;
  const raw = String(process.env.REQUIRE_REGISTRATION_OTP || '').trim().toLowerCase();
  if (!raw) return process.env.NODE_ENV !== 'test';
  return raw === 'true' || raw === '1';
};

const verifyOtpChallenge = async ({
  key,
  purpose,
  otp,
  missingMsg,
  expiredMsg,
  tooManyMsg,
  wrongMsgPrefix,
  attemptSuffix = 'attempt(s) left.',
}) => {
  const now = new Date();
  const existing = await OtpChallenge.findOne({ key, purpose, consumedAt: null });
  if (!existing) return { status: 400, message: missingMsg };
  if (existing.expiresAt <= now) {
    await OtpChallenge.deleteOne({ _id: existing._id });
    return { status: 400, message: expiredMsg };
  }

  const updated = await OtpChallenge.findOneAndUpdate(
    { _id: existing._id, consumedAt: null, expiresAt: { $gt: now } },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' }
  );
  if (!updated) return { status: 400, message: missingMsg };

  if (updated.attempts > 5) {
    await OtpChallenge.deleteOne({ _id: updated._id });
    return { status: 429, message: tooManyMsg };
  }

  if (!verifySecretHash(updated.secretHash, String(otp).trim())) {
    const remaining = Math.max(0, 5 - updated.attempts);
    return { status: 400, message: `${wrongMsgPrefix} ${remaining} ${attemptSuffix}` };
  }

  const consumed = await OtpChallenge.findOneAndUpdate(
    { _id: updated._id, consumedAt: null },
    { $set: { consumedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!consumed) return { status: 400, message: missingMsg };
  return { ok: true, challenge: consumed };
};

const reserveEmailOtpSlot = async ({ storeKey, purpose, target, userId = null, otpHash, expiresAt, label = 'OTP' }) => {
  const now = new Date();
  const cooldownCutoff = new Date(now.getTime() - 60000);
  const windowCutoff = new Date(now.getTime() - OTP_EMAIL_RATE_WINDOW_MS);

  const eligibleFilter = {
    key: storeKey,
    purpose,
    $or: [
      { consumedAt: { $ne: null } },
      { requestedAt: { $lte: cooldownCutoff } },
    ],
    $and: [
      {
        $or: [
          { windowStartAt: { $lte: windowCutoff } },
          { requestCount: { $lt: OTP_EMAIL_RATE_MAX } },
          { requestCount: { $exists: false } },
        ],
      },
    ],
  };

  try {
    const doc = await OtpChallenge.findOneAndUpdate(
      eligibleFilter,
      [
        {
          $set: {
            key: storeKey,
            purpose,
            target,
            userId,
            secretHash: otpHash,
            attempts: 0,
            requestedAt: now,
            expiresAt,
            consumedAt: null,
            requestCount: {
              $cond: [
                { $gt: ['$windowStartAt', windowCutoff] },
                { $add: [{ $ifNull: ['$requestCount', 0] }, 1] },
                1,
              ],
            },
            windowStartAt: {
              $cond: [
                { $gt: ['$windowStartAt', windowCutoff] },
                '$windowStartAt',
                now,
              ],
            },
          },
        },
      ],
      { upsert: true, returnDocument: 'after', updatePipeline: true }
    );
    return { reserved: true, doc };
  } catch (err) {
    if (err?.code === 11000) {
      const existing = await OtpChallenge.findOne({ key: storeKey, purpose });
      const nowMs = Date.now();
      if (
        existing &&
        existing.consumedAt === null &&
        existing.requestedAt &&
        nowMs - existing.requestedAt.getTime() < 60000
      ) {
        const remainingSec = Math.max(1, Math.ceil((60000 - (nowMs - existing.requestedAt.getTime())) / 1000));
        return {
          reserved: false,
          status: 429,
          code: 'OTP_COOLDOWN_ACTIVE',
          message: `Please wait ${remainingSec} second(s) before requesting another ${label}.`,
        };
      }
      return {
        reserved: false,
        status: 429,
        code: 'OTP_RATE_LIMITED',
        message: `Too many ${label} requests for this email. Please try again later.`,
      };
    }
    throw err;
  }
};

const ALLOWED_REGISTER_BODY_KEYS = new Set([
  'name', 'email', 'password', 'phone', 'role', 'college',
  'drivingLicense', 'collegeIdCard', 'vehiclePhoto', 'vehicleNumber', 'vehicleName', 'vehicleType',
  'emergencyContact', 'gender', 'usn', 'profilePhoto', 'selfie', 'deviceId',
  'regUploadTokens', 'emailVerificationToken',
]);
const ALLOWED_REG_TOKEN_KEYS = new Set(['collegeIdCard', 'drivingLicense', 'vehiclePhoto', 'selfie', 'profilePhoto']);

// ── Register ──────────────────────────────────────────────────────
const register = async (req, res) => {
  try {
    const {
      name, email, password, phone, role, college,
      drivingLicense, collegeIdCard,
      vehiclePhoto, vehicleNumber, vehicleName,
      emergencyContact, gender, usn,
      profilePhoto, selfie, deviceId,
      regUploadTokens, emailVerificationToken
    } = req.body;

    if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const pwdCheck = validatePasswordPolicy(password, email);
    if (!pwdCheck.valid) {
      return res.status(400).json({ code: pwdCheck.code, message: pwdCheck.message });
    }

    // Profile avatar stays separate from private KYC identity document storage
    const effectivePhoto = profilePhoto || selfie || '';

    const { normalizeCollege } = require('../config/collegeDomains');

    const ALLOWED_REGISTER_ROLES = ['seeker', 'provider', 'both'];
    const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
    if (!ALLOWED_REGISTER_ROLES.includes(normalizedRole)) {
      return res.status(400).json({
        code: 'INVALID_ROLE',
        message: 'Public registration only supports seeker, provider, or both roles.',
      });
    }

    const unexpectedBodyKey = Object.keys(req.body || {}).find((k) => !ALLOWED_REGISTER_BODY_KEYS.has(k));
    if (unexpectedBodyKey) {
      return res.status(400).json({
        code: 'INVALID_DOC_TYPE',
        message: 'Invalid document type or unsupported registration field.',
      });
    }
    if (regUploadTokens && typeof regUploadTokens === 'object') {
      const badTokenKey = Object.keys(regUploadTokens).find((k) => !ALLOWED_REG_TOKEN_KEYS.has(k));
      if (badTokenKey) {
        return res.status(400).json({
          code: 'INVALID_DOC_TYPE',
          message: 'Invalid document type in registration upload tokens.',
        });
      }
    }

    const safeEmail = email.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blockedUser = await User.findOne({ email: { $regex: new RegExp(`^${safeEmail}$`, 'i') }, blocked: true });
    if (blockedUser) return res.status(403).json({ message: 'This account has been blocked. Contact support.' });

    const blockedPhone = await User.findOne({ phone, blocked: true });
    if (blockedPhone) return res.status(403).json({ message: 'This phone number has been blocked. Contact support.' });

    const { valid, message } = validateCollegeEmail(email, college, normalizedRole);
    if (!valid) return res.status(400).json({ message: message || 'Please use your official college email address' });

    // Mandatory selfie verification
    if (!effectivePhoto) {
      return res.status(400).json({ message: 'Live selfie capture is mandatory for account creation. Please take a selfie.' });
    }

    if (!collegeIdCard) {
      return res.status(400).json({ message: 'College ID Card is compulsory for campus registration.' });
    }

    const existing = await User.findOne({ email: { $regex: new RegExp(`^${safeEmail}$`, 'i') } });
    if (existing) return res.status(400).json({ message: 'User already exists' });

    // Non-destructive validation of mandatory College Email OTP verification token before KYC/user creation.
    // Registration uses college email OTP only; token is atomically consumed ONLY after KYC & User checks succeed.
    const requireRegOtp = isRegistrationOtpRequired();
    const normEmailLower = String(email || '').trim().toLowerCase();
    const emailTokenStr = typeof emailVerificationToken === 'string' ? emailVerificationToken.trim() : '';
    const nowDate = new Date();

    let emailVerifKey = null;

    if (requireRegOtp && !emailTokenStr) {
      return res.status(400).json({ message: 'College email OTP verification is required before registering.', code: 'EMAIL_OTP_REQUIRED' });
    }

    if (emailTokenStr) {
      const emailTokenHash = hashSecret(emailTokenStr);
      emailVerifKey = `reg_email_verified:${emailTokenHash}`;
      const evRecord = await OtpChallenge.findOne({
        key: emailVerifKey,
        purpose: 'reg_email_verified',
        target: normEmailLower,
        secretHash: emailTokenHash,
        consumedAt: null,
        expiresAt: { $gt: nowDate },
      });
      if (!evRecord) {
        return res.status(400).json({ message: 'Email verification is invalid or expired. Please verify your email OTP again.', code: 'EMAIL_OTP_INVALID' });
      }
    }

    const hasKycDocs = !!(collegeIdCard || drivingLicense || vehicleNumber);
    let kycStatus = 'not_required';
    if (['provider', 'both'].includes(role)) {
      kycStatus = hasKycDocs ? 'pending' : 'not_required';
    } else if (hasKycDocs) {
      kycStatus = 'pending';
    }

    const newUserId = new mongoose.Types.ObjectId();
    const tokensMap = regUploadTokens && typeof regUploadTokens === 'object' ? regUploadTokens : {};

    // Bind private KYC documents atomically to newUserId and roll back all claimed refs on any failure
    const claimedDocs = [];
    const claimedTokenIds = [];
    const releaseClaimedTokens = async () => {
      if (claimedTokenIds.length > 0) {
        await OtpChallenge.updateMany(
          { _id: { $in: claimedTokenIds } },
          { $set: { consumedAt: null } }
        ).catch(() => {});
        claimedTokenIds.length = 0;
      }
    };

    let boundCollegeId = null;
    let boundLicense = null;
    let boundVehiclePhoto = null;
    let boundSelfie = null;

    const claimOrRollback = async (payload, token, docType) => {
      if (!payload) return null;
      const proc = await bindRegistrationDocument(payload, token, newUserId, docType);
      if (!proc.valid) {
        await releaseFailedRegistrationDocuments(claimedDocs, newUserId);
        return { failed: proc };
      }
      claimedDocs.push(proc);
      return { storedRef: proc.storedRef };
    };

    try {
      if (effectivePhoto) {
        const resClaim = await claimOrRollback(effectivePhoto, tokensMap.selfie || tokensMap.profilePhoto, 'selfie');
        if (resClaim?.failed) return res.status(resClaim.failed.statusCode || 400).json({ message: resClaim.failed.message, code: resClaim.failed.code });
        boundSelfie = resClaim.storedRef;
      }

      if (collegeIdCard) {
        const resClaim = await claimOrRollback(collegeIdCard, tokensMap.collegeIdCard, 'collegeIdCard');
        if (resClaim?.failed) return res.status(resClaim.failed.statusCode || 400).json({ message: resClaim.failed.message, code: resClaim.failed.code });
        boundCollegeId = resClaim.storedRef;
      }

      if (drivingLicense) {
        const resClaim = await claimOrRollback(drivingLicense, tokensMap.drivingLicense, 'drivingLicense');
        if (resClaim?.failed) return res.status(resClaim.failed.statusCode || 400).json({ message: resClaim.failed.message, code: resClaim.failed.code });
        boundLicense = resClaim.storedRef;
      }

      if (vehiclePhoto) {
        const resClaim = await claimOrRollback(vehiclePhoto, tokensMap.vehiclePhoto, 'vehiclePhoto');
        if (resClaim?.failed) return res.status(resClaim.failed.statusCode || 400).json({ message: resClaim.failed.message, code: resClaim.failed.code });
        boundVehiclePhoto = resClaim.storedRef;
      }

      const salt = await bcrypt.genSalt(BCRYPT_COST);
      const hashedPassword = await bcrypt.hash(password, salt);
      const sessionSeed = crypto.randomBytes(16).toString('hex');

      const vNum = vehicleNumber ? vehicleNumber.toUpperCase().trim() : null;
      const vName = vehicleName ? vehicleName.trim() : 'Vehicle';
      const vType = req.body.vehicleType || 'car';

      const user = new User({
        _id: newUserId,
        name,
        email: email.toLowerCase(),
        password: hashedPassword,
        phone,
        role: normalizedRole,
        college: normalizeCollege(college),
        gender: gender || 'prefer_not_to_say',
        usn: usn || '',
        profilePhoto: boundSelfie,
        kycStatus,
        kycDocuments: {
          drivingLicense: boundLicense,
          collegeIdCard:  boundCollegeId,
          selfie:         boundSelfie,
          vehiclePhoto:   boundVehiclePhoto,
          vehicleNumber:  vNum,
          vehicleName:    vNum ? vName : null,
          vehicleType:    vNum ? vType : null,
          vehicleStatus:  vNum ? 'pending' : null,
          vehicleSubmittedAt: vNum ? new Date() : undefined,
        },
        vehicles: vNum ? [{
          vehicleNumber: vNum,
          vehicleName: vName,
          vehicleType: vType,
          status: 'pending',
          isDefault: true,
        }] : [],
        kycSubmittedAt: hasKycDocs ? new Date() : undefined,
        emergencyContact: emergencyContact || '',
        currentSessionSeed: sessionSeed,
        activeDeviceId: deviceId || null,
        isLoggedIn: true,
      });

      // Validate Mongoose schema BEFORE consuming OTP verification tokens
      await user.validate();

      // Atomically consume email OTP verification token only after all validation & KYC checks succeed
      if (emailVerifKey) {
        const claimedEmail = await OtpChallenge.findOneAndUpdate(
          {
            key: emailVerifKey,
            purpose: 'reg_email_verified',
            target: normEmailLower,
            consumedAt: null,
            expiresAt: { $gt: new Date() },
          },
          { $set: { consumedAt: new Date() } },
          { returnDocument: 'after' }
        );
        if (!claimedEmail) {
          await releaseFailedRegistrationDocuments(claimedDocs, newUserId);
          return res.status(400).json({ message: 'Email verification is invalid, expired, or already used. Please verify your email OTP again.', code: 'EMAIL_OTP_INVALID' });
        }
        claimedTokenIds.push(claimedEmail._id);
      }

      await user.save();

      // If the user registered with a custom college name, record it and notify admin
      if (user.college) {
        try {
          const College = require('../colleges/colleges.model');
          const Notification = require('../notifications/notifications.model');
          const trimmedCollege = user.college.trim();
          const existingApproved = await College.findOne({
            name: { $regex: new RegExp(`^${trimmedCollege.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
            status: 'approved'
          });

          const isCustom = Boolean(req.body.isCustomCollege);
          if (isCustom || !existingApproved) {
            await College.findOneAndUpdate(
              { name: { $regex: new RegExp(`^${trimmedCollege.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } },
              {
                $setOnInsert: {
                  name: trimmedCollege,
                  rawRequestedName: trimmedCollege,
                  status: 'pending',
                  requestedBy: user._id,
                  requestedByName: user.name,
                  requestedByEmail: user.email,
                }
              },
              { upsert: true, new: true }
            );

            const adminUsers = await User.find({ role: 'admin' }).select('_id');
            for (const adm of adminUsers) {
              await Notification.create({
                userId: adm._id,
                userType: 'admin',
                type: 'NEW_COLLEGE_REQUEST',
                title: '🏫 New College Added by User',
                message: `${user.name} (${user.email}) registered with custom college: "${trimmedCollege}". Please review, standardize the name, and add it to the directory.`,
                data: {
                  collegeName: trimmedCollege,
                  userId: user._id,
                  userEmail: user.email,
                }
              });
            }
          }
        } catch (colErr) {
          console.error('Error logging new custom college request:', colErr.message);
        }
      }

      const { token, refreshToken, expiresIn } = await issueSessionTokens({
        user,
        sessionSeed,
        deviceId: user.activeDeviceId,
      });

      res.status(201).json({
        token,
        refreshToken,
        expiresIn,
        user: {
          id: user._id, name: user.name, email: user.email,
          role: user.role, college: user.college, phone: user.phone,
          emergencyContact: user.emergencyContact || '',
          usn: user.usn || '',
          gender: user.gender, profilePhoto: user.profilePhoto, kycStatus: user.kycStatus,
          activeDeviceId: user.activeDeviceId, isLoggedIn: user.isLoggedIn
        }
      });
    } catch (createErr) {
      await releaseClaimedTokens();
      await releaseFailedRegistrationDocuments(claimedDocs, newUserId);
      if (createErr?.code === 11000) {
        return res.status(409).json({ message: 'User already exists' });
      }
      if (createErr?.name === 'ValidationError') {
        return res.status(400).json({ message: createErr.message });
      }
      throw createErr;
    }
  } catch (error) {
    console.error('❌ Registration error:', error);
    sendServerError(res, error);
  }
};

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const BASE_LOGIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes initial lockout
const MAX_LOGIN_LOCKOUT_MS = 24 * 60 * 60 * 1000; // Cap escalation at 24 hours
const LOGIN_ATTEMPT_TTL_MS = 24 * 60 * 60 * 1000; // 24h TTL on LoginAttempt documents
const GLOBAL_EMAIL_FAILURE_WINDOW_MS = 60 * 60 * 1000; // 1-hour sliding window across all IPs
const MAX_GLOBAL_EMAIL_FAILURES_PER_HOUR = 30;
const GLOBAL_IP_KEY = '__global__';
const PASSWORD_RESET_REQUIRED_MSG = 'Sign-in is temporarily restricted due to repeated failed attempts. Please reset your password via OTP to continue.';
const ACCOUNT_LOCKED_MSG = 'Too many failed sign-in attempts from this network. Please wait before trying again or reset your password.';
const LoginAttempt = require('./loginAttempt.model');

function getClientIp(req) {
  const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(rawIp).replace(/^::ffff:/, '').trim() || 'unknown';
}

async function recordFailedLoginAndRespond(res, { cleanLoginEmail, clientIp, attemptDoc, globalDoc, now }) {
  const expiresAt = new Date(now.getTime() + LOGIN_ATTEMPT_TTL_MS);

  // 1. Track per-(email + IP) failures symmetrically for both known and unknown emails
  let failedIpDoc;
  if (attemptDoc?.lockUntil && new Date(attemptDoc.lockUntil).getTime() <= now.getTime()) {
    failedIpDoc = await LoginAttempt.findOneAndUpdate(
      { email: cleanLoginEmail, ip: clientIp },
      { $set: { failedAttempts: 1, lockUntil: null, expiresAt } },
      { upsert: true, returnDocument: 'after' }
    );
  } else {
    failedIpDoc = await LoginAttempt.findOneAndUpdate(
      { email: cleanLoginEmail, ip: clientIp },
      {
        $inc: { failedAttempts: 1 },
        $set: { expiresAt },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }

  // 2. Track global email-only failures across ALL IPs within 1 hour
  const globalWindowExpired = !globalDoc || !globalDoc.windowStartedAt ||
    (now.getTime() - new Date(globalDoc.windowStartedAt).getTime()) > GLOBAL_EMAIL_FAILURE_WINDOW_MS;

  let failedGlobalDoc;
  if (globalWindowExpired) {
    failedGlobalDoc = await LoginAttempt.findOneAndUpdate(
      { email: cleanLoginEmail, ip: GLOBAL_IP_KEY },
      {
        $set: {
          failedAttempts: 1,
          windowStartedAt: now,
          passwordResetRequired: Boolean(globalDoc?.passwordResetRequired),
          expiresAt,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  } else {
    failedGlobalDoc = await LoginAttempt.findOneAndUpdate(
      { email: cleanLoginEmail, ip: GLOBAL_IP_KEY },
      {
        $inc: { failedAttempts: 1 },
        $set: { expiresAt },
      },
      { upsert: true, returnDocument: 'after' }
    );
  }

  if (failedGlobalDoc && failedGlobalDoc.failedAttempts >= MAX_GLOBAL_EMAIL_FAILURES_PER_HOUR) {
    await LoginAttempt.updateOne(
      { email: cleanLoginEmail, ip: GLOBAL_IP_KEY },
      { $set: { passwordResetRequired: true, expiresAt } }
    );
    return res.status(429).json({
      code: 'PASSWORD_RESET_REQUIRED',
      message: PASSWORD_RESET_REQUIRED_MSG,
    });
  }

  if (failedIpDoc && failedIpDoc.failedAttempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
    const nextLockoutCount = (failedIpDoc.lockoutCount || 0) + 1;
    const lockDurationMs = Math.min(
      BASE_LOGIN_LOCKOUT_MS * Math.pow(2, nextLockoutCount - 1),
      MAX_LOGIN_LOCKOUT_MS
    );
    const lockUntilDate = new Date(now.getTime() + lockDurationMs);
    await LoginAttempt.updateOne(
      { email: cleanLoginEmail, ip: clientIp },
      {
        $set: {
          lockUntil: lockUntilDate,
          failedAttempts: 0,
          lockoutCount: nextLockoutCount,
          expiresAt,
        },
      }
    );
    res.set('Retry-After', String(Math.ceil(lockDurationMs / 1000)));
    return res.status(429).json({
      code: 'ACCOUNT_LOCKED',
      message: ACCOUNT_LOCKED_MSG,
    });
  }

  return res.status(400).json({ message: GENERIC_LOGIN_ERROR });
}

// ── Login ─────────────────────────────────────────────────────────
const login = async (req, res) => {
  try {
    const { email, password, deviceId, forceLogout } = req.body;
    if (!email || typeof email !== 'string' || !password || typeof password !== 'string')
      return res.status(400).json({ message: 'Email and password are required' });

    const cleanLoginEmail = email.trim().toLowerCase();
    const clientIp = getClientIp(req);
    const now = new Date();

    const [attemptDoc, globalDoc] = await Promise.all([
      LoginAttempt.findOne({ email: cleanLoginEmail, ip: clientIp }),
      LoginAttempt.findOne({ email: cleanLoginEmail, ip: GLOBAL_IP_KEY }),
    ]);

    if (globalDoc?.passwordResetRequired) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return res.status(429).json({
        code: 'PASSWORD_RESET_REQUIRED',
        message: PASSWORD_RESET_REQUIRED_MSG,
      });
    }

    // Keyed strictly on (email + IP) so a remote attacker cannot lock out a victim's account from another IP
    if (attemptDoc?.lockUntil && new Date(attemptDoc.lockUntil).getTime() > now.getTime()) {
      const remainingSeconds = Math.max(1, Math.ceil((new Date(attemptDoc.lockUntil).getTime() - now.getTime()) / 1000));
      res.set('Retry-After', String(remainingSeconds));
      return res.status(429).json({
        code: 'ACCOUNT_LOCKED',
        message: ACCOUNT_LOCKED_MSG,
      });
    }

    const safeLoginEmail = email.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const user = await User.findOne({ email: { $regex: new RegExp(`^${safeLoginEmail}$`, 'i') } });
    if (!user) {
      // Timing parity + identical failure recording so unknown emails cannot be enumerated via lockout behavior
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return recordFailedLoginAndRespond(res, { cleanLoginEmail, clientIp, attemptDoc, globalDoc, now });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return recordFailedLoginAndRespond(res, { cleanLoginEmail, clientIp, attemptDoc, globalDoc, now });
    }

    if (user.blocked || user.isBlocked) {
      return res.status(403).json({
        code: 'ACCOUNT_BLOCKED',
        blocked: true,
        blockReason: user.blockReason || 'Violation of campus guidelines.',
        message: `Your account has been blocked. Reason: ${user.blockReason || 'Policy violation'}.`,
      });
    }

    if (user.suspended) {
      return res.status(403).json({
        code: 'ACCOUNT_SUSPENDED',
        suspended: true,
        suspensionReason: user.suspensionReason || 'Account suspended by campus administrators.',
        suspendedUntil: user.suspendedUntil || null,
        message: `Your account is currently suspended. Reason: ${user.suspensionReason || 'Policy violation'}.`,
      });
    }

    // ── Single-Device Login Enforcement ────────────────────────────
    // If the account is already logged into another device, block login.
    if (user.role !== 'admin' && !forceLogout) {
      if (user.isLoggedIn && user.activeDeviceId && deviceId && user.activeDeviceId !== deviceId) {
        return res.status(403).json({
          code: 'ACTIVE_SESSION_EXISTS',
          message: 'This account is already logged in on another device. Please log out from that device first.'
        });
      }
    }

    // Transparently upgrade legacy lower-cost bcrypt hashes on successful login
    try {
      const rounds = typeof bcrypt.getRounds === 'function' ? bcrypt.getRounds(user.password) : BCRYPT_COST;
      if (rounds < BCRYPT_COST) {
        const upgradeSalt = await bcrypt.genSalt(BCRYPT_COST);
        user.password = await bcrypt.hash(password, upgradeSalt);
      }
    } catch {}

    const sessionSeed = crypto.randomBytes(16).toString('hex');
    user.currentSessionSeed = sessionSeed;
    user.isLoggedIn = true;
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    user.lockoutCount = 0;
    if (deviceId) {
      user.activeDeviceId = deviceId;
    }
    await user.save();
    await LoginAttempt.deleteOne({ email: cleanLoginEmail, ip: clientIp }).catch(() => {});
    await revokeAllUserRefreshTokens(user._id, 'new_login');

    const { token, refreshToken, expiresIn } = await issueSessionTokens({
      user,
      sessionSeed,
      deviceId: user.activeDeviceId,
    });

    res.json({
      token,
      refreshToken,
      expiresIn,
      user: {
        id: user._id, name: user.name, email: user.email,
        role: user.role, college: user.college, phone: user.phone,
        emergencyContact: user.emergencyContact || '',
        usn: user.usn || '',
        gender: user.gender, kycStatus: user.kycStatus, profilePhoto: user.profilePhoto,
        activeDeviceId: user.activeDeviceId, isLoggedIn: user.isLoggedIn
      }
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

// ── Logout ────────────────────────────────────────────────────────
const logout = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (user) {
      user.isLoggedIn = false;
      user.activeDeviceId = null;
      user.currentSessionSeed = crypto.randomBytes(16).toString('hex');
      user.pushToken = null;
      user.pushPlatform = null;
      await user.save();
      await revokeAllUserRefreshTokens(user._id, 'logout');
      if (typeof global.disconnectUserSockets === 'function') {
        global.disconnectUserSockets(user._id, 'logout');
      }
    }
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    sendServerError(res, error);
  }
};

// ── Get current user ──────────────────────────────────────────────
const getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select('-password');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    if (user.role === 'admin') {
      const { resolveAdminAuthorization } = require('../admin/admin.middleware');
      const authCtx = await resolveAdminAuthorization(user._id);
      const userObj = user.toObject();
      userObj.adminAuthorized = Boolean(authCtx?.isVerifiedAdmin);
      userObj.adminRole = authCtx?.adminRole || null;
      userObj.adminPermissions = Array.isArray(authCtx?.permissions) ? authCtx.permissions : [];
      return res.json(userObj);
    }
    res.json(user);
  } catch (error) {
    sendServerError(res, error);
  }
};

function buildHogoEmailHtml({ badge = 'SECURITY VERIFICATION', title, bodyHtml, footerNote = '' }) {
  return (
    '<!DOCTYPE html><html><body style="margin:0;padding:28px 12px;background-color:#EEF2F7;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">' +
    '<div style="max-width:540px;margin:0 auto;background-color:#FFFFFF;border-radius:18px;overflow:hidden;border:1px solid #D8E2EE;box-shadow:0 8px 28px rgba(11,22,35,0.08);">' +
    '<div style="background-color:#0B1623;background-image:linear-gradient(135deg,#0B1623 0%,#142536 68%,#0D4B4B 100%);padding:22px 26px;">' +
    '<table role="presentation" style="width:100%;border-collapse:collapse;"><tr>' +
    '<td style="vertical-align:middle;">' +
    '<table role="presentation" style="border-collapse:collapse;"><tr>' +
    '<td style="padding-right:12px;vertical-align:middle;">' +
    '<div style="width:44px;height:44px;background-color:#FFFFFF;border-radius:12px;padding:3px;box-sizing:border-box;border:1px solid rgba(39,199,181,0.45);">' +
    '<img src="cid:hogo-logo@hogo.company" alt="HOGO" width="38" height="38" style="display:block;width:38px;height:38px;border-radius:9px;" />' +
    '</div>' +
    '</td>' +
    '<td style="vertical-align:middle;">' +
    '<div style="font-size:21px;font-weight:900;letter-spacing:1.4px;line-height:1.1;color:#FFFFFF;">HO<span style="color:#27C7B5;">GO</span></div>' +
    '<div style="font-size:11px;font-weight:600;color:#94A3B8;margin-top:3px;letter-spacing:0.3px;">Campus Ride Sharing</div>' +
    '</td>' +
    '</tr></table>' +
    '</td>' +
    '<td style="text-align:right;vertical-align:middle;">' +
    '<span style="display:inline-block;background-color:rgba(39,199,181,0.16);color:#27C7B5;border:1px solid rgba(39,199,181,0.45);font-size:10px;font-weight:800;letter-spacing:1px;padding:5px 11px;border-radius:999px;">' + badge + '</span>' +
    '</td>' +
    '</tr></table></div>' +
    '<div style="height:4px;background-color:#27C7B5;background-image:linear-gradient(90deg,#007F73,#27C7B5);"></div>' +
    '<div style="padding:30px 28px;color:#1E293B;">' +
    '<h2 style="margin:0 0 12px 0;font-size:21px;font-weight:800;color:#102A43;">' + title + '</h2>' +
    bodyHtml +
    '</div>' +
    '<div style="background-color:#F8FAFC;padding:18px 28px;border-top:1px solid #E2E8F0;font-size:12px;color:#64748B;line-height:1.6;">' +
    (footerNote ? '<p style="margin:0 0 6px 0;">' + footerNote + '</p>' : '') +
    '<p style="margin:0;">Hogo Campus Commute &middot; Support: <a href="mailto:admin@hogo.company" style="color:#007F73;text-decoration:none;font-weight:700;">admin@hogo.company</a></p>' +
    '</div></div></body></html>'
  );
}

// ── Send OTP (Cryptographically secure, rate-limited, enumeration-protected) ──
const sendOtp = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || typeof email !== 'string') return res.status(400).json({ message: 'Valid email is required' });

    const normalizedEmail = email.trim().toLowerCase();
    const safeEmail = normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const storeKey = `reset_otp:${normalizedEmail}`;

    const user = await User.findOne({ email: { $regex: new RegExp(`^${safeEmail}$`, 'i') } });
    if (!user) {
      // Identical generic response as existing user to prevent account enumeration
      return res.json({ message: GENERIC_RESET_OTP_MSG });
    }

    // Cryptographically secure 6-digit OTP (100000 to 999999) + atomic cooldown/rate reservation
    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = hashSecret(otp);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
    const slot = await reserveEmailOtpSlot({
      storeKey,
      purpose: 'reset_otp',
      target: normalizedEmail,
      userId: user._id,
      otpHash,
      expiresAt,
      label: 'OTP',
    });
    if (!slot.reserved) {
      return res.status(slot.status).json({ message: slot.message, code: slot.code });
    }

    try {
      await sendEmailViaGmail({
        to:      normalizedEmail,
        toName:  user.name,
        subject: 'Hogo — Password Reset Verification Code',
        html: buildHogoEmailHtml({
          badge: 'PASSWORD RESET',
          title: 'Reset Your Password',
          bodyHtml:
            '<p style="margin:0 0 12px 0;font-size:14px;line-height:1.6;color:#334155;">Hi <strong>' + String(user.name || 'Commuter').replace(/</g, '&lt;') + '</strong>,</p>' +
            '<p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#334155;">Use this one-time verification code to reset your Hogo password:</p>' +
            '<div style="background-color:#F0FDFA;border:1.5px solid #007F73;border-radius:12px;text-align:center;padding:20px 16px;margin:18px 0;">' +
            '<span style="font-size:36px;font-weight:900;letter-spacing:10px;color:#0F172A;font-family:\'Courier New\',monospace;">' + otp + '</span>' +
            '</div>' +
            '<p style="margin:0;font-size:13px;color:#475569;">This code expires in <strong style="color:#0F172A;">10 minutes</strong>. Never share your OTP with anyone.</p>',
          footerNote: 'If you did not request a password reset, you can safely ignore this email.',
        }),
      });
      res.json({ message: GENERIC_RESET_OTP_MSG });
    } catch (mailErr) {
      await OtpChallenge.deleteOne({ key: storeKey, secretHash: otpHash }).catch(() => {});
      console.error('Email delivery error:', sanitizeEmailError(mailErr.message));
      return res.status(503).json({
        message: 'Could not send verification email right now. Please try again later.',
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }
  } catch (error) {
    console.error('sendOtp error:', sanitizeEmailError(error.message));
    res.status(500).json({ message: 'Internal server error processing OTP request' });
  }
};

// ── Verify OTP (Brute-force protected: max 5 attempts) ─────────────
const verifyOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) return res.status(400).json({ message: 'Email and OTP are required' });

    const normalizedEmail = email.trim().toLowerCase();
    const storeKey = `reset_otp:${normalizedEmail}`;
    const check = await verifyOtpChallenge({
      key: storeKey,
      purpose: 'reset_otp',
      otp,
      missingMsg: 'No active OTP request found for this email. Please request a new one.',
      expiredMsg: 'OTP has expired. Please request a new one.',
      tooManyMsg: 'Too many incorrect attempts. This OTP has been invalidated. Please request a new code.',
      wrongMsgPrefix: 'Incorrect OTP.',
      attemptSuffix: 'attempt(s) remaining.',
    });
    if (!check.ok) return res.status(check.status).json({ message: check.message });

    // Cryptographically secure single-use reset token
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetHash = hashSecret(resetToken);
    await OtpChallenge.create({
      key: `reset_token:${resetHash}`,
      purpose: 'reset_token',
      target: normalizedEmail,
      userId: check.challenge.userId,
      secretHash: resetHash,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000), // 15 mins
      consumedAt: null,
    });

    res.json({ message: 'OTP verified successfully', resetToken });
  } catch (error) {
    sendServerError(res, error);
  }
};

// ── Reset Password with token or verified OTP ─────────────────────
const resetPasswordWithToken = async (req, res) => {
  try {
    const resetToken = req.body.resetToken || req.body.token;
    const newPwd     = req.body.password || req.body.newPassword;
    const { email, otp } = req.body;

    if (!newPwd || typeof newPwd !== 'string') {
      return res.status(400).json({ code: 'PASSWORD_TOO_SHORT', message: 'New password must be at least 10 characters long.' });
    }

    let targetEmail = null;

    if (resetToken) {
      const resetHash = hashSecret(resetToken);
      const resetKey = `reset_token:${resetHash}`;
      const record = await OtpChallenge.findOneAndUpdate(
        { key: resetKey, purpose: 'reset_token', consumedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { consumedAt: new Date() } },
        { returnDocument: 'after' }
      );
      if (!record) {
        const stale = await OtpChallenge.findOne({ key: resetKey, purpose: 'reset_token' });
        if (stale && stale.expiresAt <= new Date()) {
          await OtpChallenge.deleteOne({ _id: stale._id });
          return res.status(400).json({ message: 'Password reset session expired. Please start over.' });
        }
        return res.status(400).json({ message: 'Invalid or expired password reset session. Please start over.' });
      }
      targetEmail = record.target;
    } else if (email && otp) {
      const normalizedEmail = email.trim().toLowerCase();
      const check = await verifyOtpChallenge({
        key: `reset_otp:${normalizedEmail}`,
        purpose: 'reset_otp',
        otp,
        missingMsg: 'No active OTP request found for this email. Please request a new code.',
        expiredMsg: 'OTP expired. Please request a new one.',
        tooManyMsg: 'Too many incorrect attempts. Please request a new OTP.',
        wrongMsgPrefix: 'Incorrect OTP.',
        attemptSuffix: 'attempt(s) remaining.',
      });
      if (!check.ok) return res.status(check.status).json({ message: check.message });
      targetEmail = normalizedEmail;
    } else {
      return res.status(400).json({ message: 'Reset token or verified OTP with email is required' });
    }

    const pwdCheck = validatePasswordPolicy(newPwd, targetEmail);
    if (!pwdCheck.valid) {
      return res.status(400).json({ code: pwdCheck.code, message: pwdCheck.message });
    }

    const safeTargetEmail = targetEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const user = await User.findOne({ email: { $regex: new RegExp(`^${safeTargetEmail}$`, 'i') } });
    if (!user) return res.status(404).json({ message: 'User account not found.' });

    // Hash password securely at cost 12
    const salt = await bcrypt.genSalt(BCRYPT_COST);
    user.password = await bcrypt.hash(newPwd, salt);

    // Invalidate all existing sessions and refresh tokens & clear login lockout
    user.currentSessionSeed = crypto.randomBytes(16).toString('hex');
    user.isLoggedIn = false;
    user.activeDeviceId = null;
    user.failedLoginAttempts = 0;
    user.lockUntil = null;
    user.lockoutCount = 0;
    await user.save();
    await LoginAttempt.deleteMany({ email: user.email.trim().toLowerCase() });
    await revokeAllUserRefreshTokens(user._id, 'password_reset');
    if (typeof global.disconnectUserSockets === 'function') {
      global.disconnectUserSockets(user._id, 'password_reset');
    }

    res.json({ message: 'Password reset successfully. All active sessions have been invalidated. You can now log in.' });
  } catch (error) {
    sendServerError(res, error);
  }
};


// ── Contact Support — sends message via Google Workspace Gmail OAuth2 ───
const contactSupport = async (req, res) => {
  try {
    const { fromName, fromEmail, college, role, subject, message, attachments } = req.body;
    if (!subject?.trim() || !message?.trim()) {
      return res.status(400).json({ message: 'Subject and message are required' });
    }

    const { isValidMediaPublicId } = require('../utils/mediaRef');
    const safeAttachments = Array.isArray(attachments)
      ? attachments
          .slice(0, 5)
          .map((item) => {
            if (typeof item === 'string' && item.startsWith('https://')) {
              return { name: item.split('/').pop() || 'Attachment', url: item };
            }
            if (typeof item === 'string' && isValidMediaPublicId(item)) {
              return { name: item.split('/').pop() || 'Attachment', publicId: item.trim() };
            }
            if (item && typeof item === 'object') {
              if (typeof item.publicId === 'string' && isValidMediaPublicId(item.publicId)) {
                return {
                  name: String(item.name || 'Attachment').slice(0, 80),
                  publicId: item.publicId.trim(),
                  url: typeof item.url === 'string' && item.url.startsWith('https://') ? item.url.slice(0, 500) : '',
                };
              }
              if (typeof item.url === 'string' && item.url.startsWith('https://')) {
                return { name: String(item.name || 'Attachment').slice(0, 80), url: item.url.slice(0, 500) };
              }
            }
            return null;
          })
          .filter(Boolean)
      : [];

    const supportEmail = (process.env.GOOGLE_EMAIL || process.env.SUPPORT_EMAIL || 'admin@hogo.company').trim().toLowerCase();

    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const attachmentHtml = safeAttachments.length > 0
      ? '<div style="margin-top:12px;"><strong style="color:#27C7B5;">Attachments:</strong><ul>' +
        safeAttachments.map((a) => (
          a.url
            ? `<li><a href="${esc(a.url)}" style="color:#38bdf8;">${esc(a.name)}</a>${a.publicId ? ` <span style="color:#94a3b8;font-size:11px;">(${esc(a.publicId)})</span>` : ''}</li>`
            : `<li style="color:#CBD5E1;">${esc(a.name)} <span style="color:#94a3b8;font-size:11px;">(Media ID: ${esc(a.publicId)})</span></li>`
        )).join('') +
        '</ul></div>'
      : '';

    const html = buildHogoEmailHtml({
      badge: 'SUPPORT TICKET',
      title: 'New Support Request',
      bodyHtml:
        '<table style="width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:14px;">' +
        '<tr><td style="padding:6px 0;color:#64748B;width:96px;font-weight:700;">From</td><td style="padding:6px 0;color:#0F172A;">' + esc(fromName) + ' (' + esc(fromEmail) + ')</td></tr>' +
        '<tr><td style="padding:6px 0;color:#64748B;font-weight:700;">College</td><td style="padding:6px 0;color:#0F172A;">' + esc(college || '—') + '</td></tr>' +
        '<tr><td style="padding:6px 0;color:#64748B;font-weight:700;">Role</td><td style="padding:6px 0;color:#0F172A;">' + esc(role || '—') + '</td></tr>' +
        '<tr><td style="padding:6px 0;color:#64748B;font-weight:700;">Subject</td><td style="padding:6px 0;color:#0F172A;font-weight:700;">' + esc(subject) + '</td></tr>' +
        '</table>' +
        '<div style="padding:14px 16px;background-color:#F8FAFC;border:1px solid #E2E8F0;border-left:4px solid #007F73;border-radius:8px;">' +
        '<p style="margin:0;color:#1E293B;font-size:14px;line-height:1.6;white-space:pre-wrap;">' + esc(message) + '</p>' +
        attachmentHtml +
        '</div>',
      footerNote: 'Reply directly to this email to respond to the commuter.',
    });

    await sendEmailViaGmail({
      to:       supportEmail,
      toName:   'Hogo Support',
      fromName: 'Hogo Support',
      replyTo:  fromEmail || supportEmail,
      subject:  '[Hogo Support] ' + subject.replace(/[\r\n]+/g, ' '),
      html,
    });

    res.json({ message: 'Support message sent successfully' });
  } catch (err) {
    console.error('contactSupport error:', sanitizeEmailError(err.message));
    res.status(503).json({ message: 'Failed to deliver support message right now.' });
  }
};

// ── Registration Email OTP ────────────────────────────────────────
const sendRegistrationEmailOtp = async (req, res) => {
  const rawEmail = req.body?.email;
  const normalizedEmail = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const storeKey = `reg_email_otp:${normalizedEmail}`;
  let reservedOtpHash = null;

  try {
    const { college, role } = req.body;
    const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : 'seeker';

    // Public registration OTP must NEVER permit admin role or bypass college-domain validation
    if (normalizedRole === 'admin') {
      return res.status(403).json({
        message: 'Administrator accounts cannot use public email OTP registration.',
        code: 'ADMIN_OTP_FORBIDDEN',
      });
    }
    const ALLOWED_PUBLIC_ROLES = ['seeker', 'provider', 'both'];
    if (!ALLOWED_PUBLIC_ROLES.includes(normalizedRole)) {
      return res.status(400).json({
        message: 'Invalid registration role specified.',
        code: 'INVALID_ROLE',
      });
    }

    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Valid college email is required' });
    }
    const safeEmail = normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const { valid, message } = validateCollegeEmail(normalizedEmail, college || '', normalizedRole);
    if (!valid) return res.status(400).json({ message: message || 'Please use a valid college email address' });

    const existingUser = await User.findOne({ email: { $regex: new RegExp(`^${safeEmail}$`, 'i') } });
    if (existingUser) {
      // Return identical neutral payload so registration OTP cannot enumerate existing or blocked accounts
      return res.json({
        message: 'Email verification OTP request accepted for delivery via Gmail. Valid for 10 minutes.',
        cooldownSec: 60,
      });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    reservedOtpHash = hashSecret(otp);
    const slot = await reserveEmailOtpSlot({
      storeKey,
      purpose: 'reg_email_otp',
      target: normalizedEmail,
      otpHash: reservedOtpHash,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      label: 'email OTP',
    });
    if (!slot.reserved) {
      reservedOtpHash = null;
      return res.status(slot.status).json({ message: slot.message, code: slot.code });
    }

    await sendEmailViaGmail({
      to: normalizedEmail,
      toName: normalizedEmail.split('@')[0],
      subject: 'Hogo — Email Verification OTP',
      html: buildHogoEmailHtml({
        badge: 'EMAIL VERIFICATION',
        title: 'Verify Your College Email',
        bodyHtml:
          '<p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#334155;">Enter this 6-digit verification code in Hogo to confirm your campus email address and complete registration:</p>' +
          '<div style="background-color:#F0FDFA;border:1.5px solid #007F73;border-radius:12px;text-align:center;padding:20px 16px;margin:18px 0;">' +
          '<span style="font-size:36px;font-weight:900;letter-spacing:10px;color:#0F172A;font-family:\'Courier New\',monospace;">' + otp + '</span>' +
          '</div>' +
          '<p style="margin:0;font-size:13px;color:#475569;">Valid for <strong style="color:#0F172A;">10 minutes</strong>. Never share this verification code with anyone.</p>',
        footerNote: 'You received this code because this college email was entered during Hogo sign-up.',
      }),
    });

    res.json({
      message: 'Email verification OTP request accepted for delivery via Gmail. Valid for 10 minutes.',
      cooldownSec: 60,
    });
  } catch (err) {
    if (reservedOtpHash) {
      await OtpChallenge.deleteOne({ key: storeKey, secretHash: reservedOtpHash }).catch(() => {});
    }
    console.error('sendRegistrationEmailOtp error:', sanitizeEmailError(err.message));
    res.status(503).json({
      message: 'Could not send email verification OTP right now. Please check Gmail OAuth2 configuration and try again.',
      code: 'EMAIL_DELIVERY_FAILED',
    });
  }
};

const verifyRegistrationEmailOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) return res.status(400).json({ message: 'Email and OTP are required' });

    const normalizedEmail = email.trim().toLowerCase();
    const storeKey = `reg_email_otp:${normalizedEmail}`;
    const check = await verifyOtpChallenge({
      key: storeKey,
      purpose: 'reg_email_otp',
      otp,
      missingMsg: 'No active OTP for this email. Please send OTP first.',
      expiredMsg: 'Email OTP expired. Please request a new one.',
      tooManyMsg: 'Too many invalid attempts. Request a new email OTP.',
      wrongMsgPrefix: 'Incorrect email OTP.',
      attemptSuffix: 'attempt(s) left.',
    });
    if (!check.ok) return res.status(check.status).json({ message: check.message });

    const emailVerificationToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = hashSecret(emailVerificationToken);
    await OtpChallenge.create({
      key: `reg_email_verified:${tokenHash}`,
      purpose: 'reg_email_verified',
      target: normalizedEmail,
      secretHash: tokenHash,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      consumedAt: null,
    });
    res.json({ verified: true, message: 'Email verified successfully', emailVerificationToken });
  } catch (err) {
    sendServerError(res, err);
  }
};

// ── Refresh Access Token (Single-Use Rotation + Reuse Detection) ───
const refresh = async (req, res) => {
  try {
    const { refreshToken, deviceId } = req.body || {};
    const result = await rotateRefreshToken({ rawRefreshToken: refreshToken, deviceId });
    if (!result.ok) {
      return res.status(result.status).json({
        message: result.message,
        code: result.code,
        ...(result.blocked ? { blocked: true, blockReason: result.blockReason } : {}),
        ...(result.suspended ? { suspended: true, suspensionReason: result.suspensionReason, suspendedUntil: result.suspendedUntil } : {}),
      });
    }

    return res.json({
      token: result.token,
      refreshToken: result.refreshToken,
      expiresIn: result.expiresIn,
      user: result.user,
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

module.exports = {
  register,
  login,
  logout,
  refresh,
  getMe,
  sendOtp,
  verifyOtp,
  resetPasswordWithToken,
  contactSupport,
  sendRegistrationEmailOtp,
  verifyRegistrationEmailOtp,
  setEmailSenderForTesting,
};
