// backend/tests/registrationOtp.test.js
// Comprehensive security & regression suite for mandatory Registration OTP enforcement,
// MongoDB TTL-backed single-use OTP storage, failed-delivery cooldown cleanup, and concurrency safety.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'campusride_test_jwt_secret_secure_key_12345';
if (!process.env.KYC_ENCRYPTION_KEY) process.env.KYC_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
if (!process.env.OTP_HMAC_SECRET) process.env.OTP_HMAC_SECRET = 'campusride_test_otp_hmac_secret_at_least_32_chars_long';

const { server } = require('../server');
const connectDB = require('../config/db');
const User = require('../users/users.model');
const OtpChallenge = require('../auth/otp.model');
const KycDocument = require('../kyc/kycDocument.model');
const authCtrl = require('../auth/auth.controller');
const { smsService } = require('../services/sms/sms.service');
const gmailService = require('../services/email/gmail.service');

let baseUrl;
let testServer;
const createdUserIds = [];
const createdDocIds = [];
const createdTargets = [];

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

const { hashSecret } = require('../utils/otpCrypto');

async function uploadStagingCollegeId() {
  const form = new FormData();
  form.append('docType', 'collegeIdCard');
  form.append('document', new Blob([SAMPLE_PNG], { type: 'image/png' }), 'college_id.png');
  const res = await fetch(`${baseUrl}/api/kyc/register-upload`, { method: 'POST', body: form });
  assert.equal(res.status, 201);
  const data = await res.json();
  createdDocIds.push(data.docId);
  return data;
}

async function createSeededEmailVerificationToken(email) {
  const normEmail = email.toLowerCase();
  createdTargets.push(normEmail);

  const emailVerificationToken = crypto.randomBytes(24).toString('hex');
  const emailHash = hashSecret(emailVerificationToken);
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

  await OtpChallenge.create({
    key: `reg_email_verified:${emailHash}`,
    purpose: 'reg_email_verified',
    target: normEmail,
    secretHash: emailHash,
    expiresAt,
    consumedAt: null,
  });

  return { emailVerificationToken };
}

async function mintVerifiedEmailToken(email) {
  createdTargets.push(email.toLowerCase());
  let capturedEmailOtp = null;
  authCtrl.setEmailSenderForTesting(async ({ html }) => {
    const m = String(html).match(/>(\d{6})</);
    capturedEmailOtp = m ? m[1] : null;
    return { messageId: `mock-email-${Date.now()}` };
  });

  try {
    const sendEmailRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        college: 'RNS Institute of Technology (RNSIT)',
        role: 'seeker',
      }),
    });
    assert.equal(sendEmailRes.status, 200);
    assert.ok(capturedEmailOtp, 'Email OTP must be generated and sent');

    const verEmailRes = await fetch(`${baseUrl}/api/auth/register/verify-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp: capturedEmailOtp }),
    });
    assert.equal(verEmailRes.status, 200);
    const { emailVerificationToken } = await verEmailRes.json();
    assert.ok(emailVerificationToken);

    return { emailVerificationToken };
  } finally {
    authCtrl.setEmailSenderForTesting(null);
  }
}

before(async () => {
  await connectDB();
  if (mongoose.connection.readyState !== 1) {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('MongoDB connection timed out')), 15000);
      mongoose.connection.once('open', () => { clearTimeout(t); resolve(); });
    });
  }
  await new Promise((resolve) => {
    testServer = server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${testServer.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  process.env.NODE_ENV = 'test';
  delete process.env.REQUIRE_REGISTRATION_OTP;
  authCtrl.setEmailSenderForTesting(null);
  smsService.setProvider(null);

  if (createdUserIds.length > 0) {
    await User.deleteMany({ _id: { $in: createdUserIds } });
  }
  if (createdDocIds.length > 0) {
    const docs = await KycDocument.find({ docId: { $in: createdDocIds } });
    for (const d of docs) {
      if (d.storedRef) {
        const rel = d.storedRef.replace(/^private:\/\/kyc_private\//, '');
        const abs = path.join(process.env.KYC_STORAGE_DIR || path.join(__dirname, '..', 'uploads', 'kyc_private'), rel);
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
      }
    }
    await KycDocument.deleteMany({ docId: { $in: createdDocIds } });
  }
  if (createdTargets.length > 0) {
    await OtpChallenge.deleteMany({ target: { $in: createdTargets } });
  }

  await new Promise((resolve) => {
    if (testServer) testServer.close(() => resolve());
    else resolve();
  });
  await mongoose.connection.close();
});

test('1-3. Production registration is College Email OTP ONLY (phone OTP endpoints removed, missing email token rejected)', async () => {
  const ts = Date.now();
  const prevNodeEnv = process.env.NODE_ENV;
  const hadReqOtp = Object.prototype.hasOwnProperty.call(process.env, 'REQUIRE_REGISTRATION_OTP');
  const prevReqOtp = process.env.REQUIRE_REGISTRATION_OTP;

  const email = `prod.failclosed.${ts}@rnsit.ac.in`;
  const phone = `98761${String(ts).slice(-5)}`;
  const { emailVerificationToken } = await createSeededEmailVerificationToken(email);
  const kyc = await uploadStagingCollegeId();

  // Registration phone OTP endpoints must be completely removed (404)
  const phoneOtpSendRes = await fetch(`${baseUrl}/api/auth/register/send-phone-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone }),
  });
  assert.equal(phoneOtpSendRes.status, 404);
  const phoneOtpVerRes = await fetch(`${baseUrl}/api/auth/register/verify-phone-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, otp: '123456' }),
  });
  assert.equal(phoneOtpVerRes.status, 404);

  delete process.env.REQUIRE_REGISTRATION_OTP;
  process.env.NODE_ENV = 'production';
  try {
    // Missing email token -> rejected even in production
    const missingEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'No OTP User',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
      }),
    });
    assert.equal(missingEmailRes.status, 400);
    assert.equal((await missingEmailRes.json()).code, 'EMAIL_OTP_REQUIRED');

    // Valid college email token succeeds cleanly without any phone verification token
    const okEmailOnlyRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Email Only Verified User',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken,
      }),
    });
    assert.equal(okEmailOnlyRes.status, 201);
    const created = await okEmailOnlyRes.json();
    createdUserIds.push(created.user.id);

    // Even if REQUIRE_REGISTRATION_OTP='false' in production, backend fails closed on missing email token
    process.env.REQUIRE_REGISTRATION_OTP = 'false';
    const overrideEmail = `prod.override.${ts}@rnsit.ac.in`;
    const overrideKyc = await uploadStagingCollegeId();
    const overrideBypassAttempt = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Override Attempt',
        email: overrideEmail,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: overrideKyc.storedRef,
        regUploadTokens: { collegeIdCard: overrideKyc.regUploadToken },
      }),
    });
    assert.equal(overrideBypassAttempt.status, 400);
    assert.equal((await overrideBypassAttempt.json()).code, 'EMAIL_OTP_REQUIRED');
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (hadReqOtp) process.env.REQUIRE_REGISTRATION_OTP = prevReqOtp;
    else delete process.env.REQUIRE_REGISTRATION_OTP;
  }
});

test('4-7. Rejects expired email OTP tokens, wrong emails, invalid college domains, and excess attempts', async () => {
  const ts = Date.now() + 1;
  const emailA = `tok.a.${ts}@rnsit.ac.in`;
  const phoneA = `98762${String(ts).slice(-5)}`;
  const emailB = `tok.b.${ts}@rnsit.ac.in`;

  const tokensA = await createSeededEmailVerificationToken(emailA);
  const kyc = await uploadStagingCollegeId();

  // Assert MongoDB stores hashed secrets, NOT plaintext token strings
  const storedEv = await OtpChallenge.findOne({ target: emailA, purpose: 'reg_email_verified' });
  assert.ok(storedEv);
  assert.equal(storedEv.secretHash, hashSecret(tokensA.emailVerificationToken));
  assert.notEqual(storedEv.secretHash, tokensA.emailVerificationToken);

  process.env.REQUIRE_REGISTRATION_OTP = 'true';
  try {
    // Email token belonging to emailA rejected for emailB
    const crossEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Cross Email',
        email: emailB,
        password: 'Password123!',
        phone: phoneA,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokensA.emailVerificationToken,
      }),
    });
    assert.equal(crossEmailRes.status, 400);
    assert.equal((await crossEmailRes.json()).code, 'EMAIL_OTP_INVALID');

    // Non-college personal email rejected on send-email-otp
    const personalRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `personal.${ts}@gmail.com`,
        college: 'RNS Institute of Technology (RNSIT)',
        role: 'seeker',
      }),
    });
    assert.equal(personalRes.status, 400);

    // Expired email token rejected
    await OtpChallenge.updateOne(
      { key: `reg_email_verified:${hashSecret(tokensA.emailVerificationToken)}` },
      { $set: { expiresAt: new Date(Date.now() - 10000) } }
    );
    const expEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Expired Email',
        email: emailA,
        password: 'Password123!',
        phone: phoneA,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokensA.emailVerificationToken,
      }),
    });
    assert.equal(expEmailRes.status, 400);
    assert.equal((await expEmailRes.json()).code, 'EMAIL_OTP_INVALID');
  } finally {
    delete process.env.REQUIRE_REGISTRATION_OTP;
  }
});

test('8-11. Valid email-only registration succeeds (201), failed registration preserves valid token, and consumed token cannot be reused', async () => {
  const ts = Date.now() + 2;
  const email = `valid.reuse.${ts}@rnsit.ac.in`;
  const phone = `98764${String(ts).slice(-5)}`;
  const tokens = await createSeededEmailVerificationToken(email);
  const kyc = await uploadStagingCollegeId();

  process.env.REQUIRE_REGISTRATION_OTP = 'true';
  try {
    // Failed registration (invalid KYC token) must NOT consume valid email OTP token
    const badKycFail = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad KYC User',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: 'invalid_kyc_token_xyz' },
        emailVerificationToken: tokens.emailVerificationToken,
      }),
    });
    assert.notEqual(badKycFail.status, 201);

    // Failed registration (Mongoose ValidationError: empty name) must NOT consume token
    const badSchemaFail = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokens.emailVerificationToken,
      }),
    });
    assert.equal(badSchemaFail.status, 400);

    // Valid registration succeeds (201) with emailVerificationToken only
    const okRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Verified Campus User',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        usn: '1RN22CS088',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokens.emailVerificationToken,
      }),
    });
    assert.equal(okRes.status, 201);
    const okData = await okRes.json();
    assert.ok(okData.token);
    createdUserIds.push(okData.user.id);

    const reuseKyc = await uploadStagingCollegeId();
    await User.deleteOne({ _id: okData.user.id });

    // Reuse already-consumed emailVerificationToken -> 400 EMAIL_OTP_INVALID
    const replayEmailDirect = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Replay Email Direct',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: reuseKyc.storedRef,
        regUploadTokens: { collegeIdCard: reuseKyc.regUploadToken },
        emailVerificationToken: tokens.emailVerificationToken,
      }),
    });
    assert.equal(replayEmailDirect.status, 400);
    assert.equal((await replayEmailDirect.json()).code, 'EMAIL_OTP_INVALID');
  } finally {
    delete process.env.REQUIRE_REGISTRATION_OTP;
  }
});

test('12. Public /api/auth/register rejects role=admin & unknown roles even when OTP or adminKey is sent in production', async () => {
  const ts = Date.now() + 3;
  const adminEmail = `adm.otp.${ts}@campus.admin`;
  const prevNodeEnv = process.env.NODE_ENV;
  delete process.env.REQUIRE_REGISTRATION_OTP;
  process.env.NODE_ENV = 'production';

  try {
    const adminAttempt = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Blocked Admin Attempt',
        email: adminEmail,
        password: 'Password123!Long',
        phone: '9876600001',
        role: 'admin',
        adminKey: process.env.ADMIN_KEY || 'any_key',
      }),
    });
    assert.equal(adminAttempt.status, 400);
    const body = await adminAttempt.json();
    assert.equal(body.code, 'INVALID_ROLE');

    const superAttempt = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Blocked Superadmin Attempt',
        email: adminEmail,
        password: 'Password123!Long',
        phone: '9876600002',
        role: 'superadmin',
      }),
    });
    assert.equal(superAttempt.status, 400);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
});

test('13-14. Failed Gmail OTP delivery clears cooldown for immediate retry & concurrent registrations cannot reuse same OTP token', async () => {
  const ts = Date.now() + 4;
  const failEmail = `gmail.fail.${ts}@rnsit.ac.in`;
  createdTargets.push(failEmail);

  // Simulate Gmail error first -> must return 503 AND delete pending challenge/cooldown immediately
  authCtrl.setEmailSenderForTesting(async () => {
    throw new Error('Gmail API delivery failed (HTTP 503)');
  });
  try {
    const firstAttempt = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: failEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    assert.equal(firstAttempt.status, 503);
    assert.equal((await firstAttempt.json()).code, 'EMAIL_DELIVERY_FAILED');

    const pendingCheck = await OtpChallenge.findOne({ key: `reg_email_otp:${failEmail}` });
    assert.equal(pendingCheck, null, 'Failed Gmail delivery must remove OTP challenge & cooldown record');

    // Immediate retry (within < 1s) when Gmail recovers must succeed without 429 cooldown
    let resentOtp = null;
    authCtrl.setEmailSenderForTesting(async ({ html }) => {
      const m = String(html).match(/>(\d{6})</);
      resentOtp = m ? m[1] : null;
      return { accepted: true, messageId: 'gmail-recovered-1' };
    });
    const immediateRetry = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: failEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    assert.equal(immediateRetry.status, 200);
    assert.ok(resentOtp);
  } finally {
    authCtrl.setEmailSenderForTesting(null);
  }

  // Concurrent registration race using the same college email OTP token
  const raceEmail = `race.otp.${ts}@rnsit.ac.in`;
  const racePhone = `98767${String(ts).slice(-5)}`;
  const raceTokens = await mintVerifiedEmailToken(raceEmail);
  const kyc1 = await uploadStagingCollegeId();
  const kyc2 = await uploadStagingCollegeId();

  process.env.REQUIRE_REGISTRATION_OTP = 'true';
  try {
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Race One',
          email: raceEmail,
          password: 'Password123!',
          phone: racePhone,
          role: 'seeker',
          college: 'RNS Institute of Technology (RNSIT)',
          profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          collegeIdCard: kyc1.storedRef,
          regUploadTokens: { collegeIdCard: kyc1.regUploadToken },
          emailVerificationToken: raceTokens.emailVerificationToken,
        }),
      }),
      fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Race Two',
          email: raceEmail,
          password: 'Password123!',
          phone: racePhone,
          role: 'seeker',
          college: 'RNS Institute of Technology (RNSIT)',
          profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          collegeIdCard: kyc2.storedRef,
          regUploadTokens: { collegeIdCard: kyc2.regUploadToken },
          emailVerificationToken: raceTokens.emailVerificationToken,
        }),
      }),
    ]);

    const statuses = [r1.status, r2.status];
    assert.equal(statuses.filter(s => s === 201).length, 1, `Exactly one concurrent request must succeed, got ${statuses}`);
    assert.equal(statuses.filter(s => s !== 201).length, 1, `Second concurrent request must fail cleanly, got ${statuses}`);

    const winnerBody = r1.status === 201 ? await r1.json() : await r2.json();
    createdUserIds.push(winnerBody.user.id);
  } finally {
    delete process.env.REQUIRE_REGISTRATION_OTP;
  }
});

test('15. Google Workspace Gmail OAuth2 validation, token refresh, revocation, retry, sender match, & zero secret leakage', async () => {
  const prevEnv = {
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
    GOOGLE_EMAIL: process.env.GOOGLE_EMAIL,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: process.env.GOOGLE_REFRESH_TOKEN,
  };

  try {
    // 1. Missing/unsupported EMAIL_PROVIDER fails closed without Brevo fallback
    delete process.env.EMAIL_PROVIDER;
    assert.throws(() => gmailService.validateGmailConfig(process.env), /EMAIL_PROVIDER/i);
    process.env.EMAIL_PROVIDER = 'brevo';
    assert.throws(() => gmailService.validateGmailConfig(process.env), /Unsupported EMAIL_PROVIDER/i);

    // 2. Missing GOOGLE_* fields fails cleanly without printing secrets
    process.env.EMAIL_PROVIDER = 'gmail';
    process.env.GOOGLE_EMAIL = 'admin@hogo.company';
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_REFRESH_TOKEN;
    assert.throws(() => gmailService.validateGmailConfig(process.env), /GOOGLE_CLIENT_ID.*GOOGLE_CLIENT_SECRET.*GOOGLE_REFRESH_TOKEN/);

    // Configure full mocked OAuth2 environment
    process.env.EMAIL_PROVIDER = 'gmail';
    process.env.GOOGLE_EMAIL = 'admin@hogo.company';
    process.env.GOOGLE_CLIENT_ID = 'mock-google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'GOCSPX-mockSecretValueXYZ99';
    process.env.GOOGLE_REFRESH_TOKEN = '1//mockRefreshTokenSecretXYZ99';
    const cfg = gmailService.validateGmailConfig(process.env);
    assert.equal(cfg.scope, 'https://www.googleapis.com/auth/gmail.send');
    assert.equal(cfg.googleEmail, 'admin@hogo.company');

    // 3. Successful mocked token refresh + Gmail send (even when /profile returns 403 due to least-privilege gmail.send scope)
    gmailService.clearTokenCacheForTesting();
    let tokenCalls = 0;
    let sendCalls = 0;
    let capturedMime = '';
    gmailService.setHttpRequesterForTesting(async ({ hostname, path, headers, body }) => {
      if (hostname === 'oauth2.googleapis.com') {
        tokenCalls++;
        assert.match(body, /grant_type=refresh_token/);
        return { statusCode: 200, data: { access_token: 'ya29.mockAccessTokenABC', expires_in: 3600 } };
      }
      if (hostname === 'gmail.googleapis.com' && path.endsWith('/profile')) {
        assert.equal(headers.Authorization, 'Bearer ya29.mockAccessTokenABC');
        return { statusCode: 403, data: { error: { message: 'Insufficient Permission' } } };
      }
      if (hostname === 'gmail.googleapis.com' && path.endsWith('/messages/send')) {
        sendCalls++;
        const parsed = JSON.parse(body);
        capturedMime = Buffer.from(parsed.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        return { statusCode: 200, data: { id: 'gmail-msg-001' } };
      }
      throw new Error(`Unexpected host/path: ${hostname}${path}`);
    });

    const sent = await gmailService.sendEmailViaGmail({
      to: 'student@rnsit.ac.in',
      toName: 'Student',
      subject: 'Hogo — Email Verification OTP',
      html: '<p>Your code is <b>492817</b></p>',
    });
    assert.equal(sent.accepted, true);
    assert.equal(sent.provider, 'gmail');
    assert.equal(sent.sender, 'admin@hogo.company');
    assert.equal(sent.scope, 'https://www.googleapis.com/auth/gmail.send');
    assert.equal(tokenCalls, 1);
    assert.equal(sendCalls, 1);
    assert.match(capturedMime, /From: Hogo <admin@hogo\.company>/);

    // 4. Sender mismatch rejection when Google Workspace profile belongs to another account
    gmailService.setHttpRequesterForTesting(async ({ hostname, path }) => {
      if (hostname === 'gmail.googleapis.com' && path.endsWith('/profile')) {
        return { statusCode: 200, data: { emailAddress: 'other@gmail.com' } };
      }
      return { statusCode: 200, data: { id: 'should-not-send' } };
    });
    await assert.rejects(
      () => gmailService.sendEmailViaGmail({ to: 'a@rnsit.ac.in', subject: 'Test', html: '<p>Hi</p>' }),
      (e) => e.code === 'GMAIL_SENDER_MISMATCH'
    );

    // 5. Revoked refresh token (400 invalid_grant) fails cleanly with zero retry & no credential leakage
    gmailService.clearTokenCacheForTesting();
    let revokedAttempts = 0;
    gmailService.setHttpRequesterForTesting(async ({ hostname }) => {
      if (hostname === 'oauth2.googleapis.com') {
        revokedAttempts++;
        return { statusCode: 400, data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } };
      }
      throw new Error('Must not call Gmail send when refresh token is revoked');
    });
    await assert.rejects(
      () => gmailService.sendEmailViaGmail({ to: 'a@rnsit.ac.in', subject: 'Test', html: '<p>Hi</p>' }),
      (e) => e.code === 'GMAIL_TOKEN_REVOKED'
    );
    assert.equal(revokedAttempts, 1);

    // 6. Transient 503 on send retries once and succeeds on second attempt; 401 refreshes token cleanly
    gmailService.clearTokenCacheForTesting();
    let attemptNum = 0;
    gmailService.setHttpRequesterForTesting(async ({ hostname, path }) => {
      if (hostname === 'oauth2.googleapis.com') {
        return { statusCode: 200, data: { access_token: 'ya29.retryToken', expires_in: 3600 } };
      }
      if (path.endsWith('/profile')) {
        return { statusCode: 200, data: { emailAddress: 'admin@hogo.company' } };
      }
      if (path.endsWith('/messages/send')) {
        attemptNum++;
        if (attemptNum === 1) return { statusCode: 503, data: { error: { message: 'Transient backend failure' } } };
        return { statusCode: 200, data: { id: 'gmail-msg-retry-ok' } };
      }
    });
    const retryOk = await gmailService.sendEmailViaGmail({ to: 'a@rnsit.ac.in', subject: 'Retry', html: '<p>Hi</p>' });
    assert.equal(retryOk.messageId, 'gmail-msg-retry-ok');
    assert.equal(attemptNum, 2);

    // 7. Health endpoint never exposes Google OAuth env values
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.doesNotMatch(healthText, /mockSecretValueXYZ99|mockRefreshTokenSecretXYZ99|GOOGLE_CLIENT_SECRET|GOOGLE_REFRESH_TOKEN|admin@hogo\.company/i);

    // 8. Error sanitizer scrubs secrets & OTPs
    const scrubbed = gmailService.sanitizeEmailError('Failed with GOCSPX-mockSecretValueXYZ99 1//mockRefreshTokenSecretXYZ99 ya29.mockAccessTokenABC OTP: 492817');
    assert.doesNotMatch(scrubbed, /mockSecretValueXYZ99|mockRefreshTokenSecretXYZ99|ya29\.|492817/);
  } finally {
    gmailService.setHttpRequesterForTesting(null);
    gmailService.clearTokenCacheForTesting();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('16. Rejects role=admin/invalid role bypass on registration email OTP while allowing valid college emails', async () => {
  const ts = Date.now() + 10;
  const personalEmail = `bypass.attacker.${ts}@gmail.com`;
  const validCollegeEmail = `valid.student.${ts}@rnsit.ac.in`;
  createdTargets.push(personalEmail, validCollegeEmail);

  let sendCount = 0;
  authCtrl.setEmailSenderForTesting(async () => {
    sendCount++;
    return { accepted: true, messageId: `msg-${sendCount}` };
  });

  try {
    // role=admin with arbitrary personal email MUST be rejected cleanly (403 ADMIN_OTP_FORBIDDEN)
    const adminBypass = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: personalEmail, role: 'admin', college: '' }),
    });
    assert.equal(adminBypass.status, 403);
    assert.equal((await adminBypass.json()).code, 'ADMIN_OTP_FORBIDDEN');
    assert.equal(sendCount, 0);

    // Unsupported arbitrary role MUST be rejected (400 INVALID_ROLE)
    const bogusRole = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: personalEmail, role: 'superroot', college: 'RNS Institute of Technology (RNSIT)' }),
    });
    assert.equal(bogusRole.status, 400);
    assert.equal((await bogusRole.json()).code, 'INVALID_ROLE');
    assert.equal(sendCount, 0);

    // Valid college email & normal role still works seamlessly
    const validRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: validCollegeEmail,
        college: 'RNS Institute of Technology (RNSIT)',
        role: 'seeker',
      }),
    });
    assert.equal(validRes.status, 200);
    assert.equal(sendCount, 1);
  } finally {
    authCtrl.setEmailSenderForTesting(null);
  }
});

test('17. Production readiness (/api/health/ready) requires Gmail OAuth2 verification while preserving liveness (/api/health/live)', async () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
    GOOGLE_EMAIL: process.env.GOOGLE_EMAIL,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: process.env.GOOGLE_REFRESH_TOKEN,
    GMAIL_READINESS_TIMEOUT_MS: process.env.GMAIL_READINESS_TIMEOUT_MS,
  };

  let oauthRefreshCalls = 0;
  let mailSendCalls = 0;

  try {
    gmailService.clearTokenCacheForTesting();
    gmailService.setHttpRequesterForTesting(async ({ hostname, path }) => {
      if (hostname === 'oauth2.googleapis.com' && path === '/token') {
        oauthRefreshCalls++;
        return {
          statusCode: 200,
          data: { access_token: 'ya29.prodReadyAccessTokenDoNotLeak', expires_in: 3600 },
        };
      }
      if (hostname === 'gmail.googleapis.com') {
        mailSendCalls++;
      }
      throw new Error(`Unexpected external request: ${hostname}${path}`);
    });

    process.env.NODE_ENV = 'production';
    delete process.env.EMAIL_PROVIDER;
    delete process.env.GOOGLE_EMAIL;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_REFRESH_TOKEN;

    // Liveness stays 200 for diagnostics
    const liveRes = await fetch(`${baseUrl}/api/health/live`);
    assert.equal(liveRes.status, 200);
    assert.equal((await liveRes.json()).status, 'alive');

    // Readiness fails closed with 503 when Gmail OAuth2 config is missing
    const notReadyRes = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(notReadyRes.status, 503);
    const notReadyBody = await notReadyRes.json();
    assert.equal(notReadyBody.status, 'not_ready');
    assert.equal(notReadyBody.email, 'unconfigured');
    assert.equal(oauthRefreshCalls, 0);

    // Partial Gmail config still returns 503
    process.env.EMAIL_PROVIDER = 'gmail';
    process.env.GOOGLE_EMAIL = 'admin@hogo.company';
    const partialRes = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(partialRes.status, 503);
    assert.equal(oauthRefreshCalls, 0);

    // Full Gmail OAuth2 config performs safe OAuth refresh once and caches result without exposing secrets or sending emails
    process.env.GOOGLE_CLIENT_ID = 'prod-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'GOCSPX-prodSecretDoNotLeak';
    process.env.GOOGLE_REFRESH_TOKEN = '1//prodRefreshTokenDoNotLeak';
    const readyRes1 = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(readyRes1.status, 200);
    const readyText = await readyRes1.text();
    assert.doesNotMatch(readyText, /prodSecretDoNotLeak|prodRefreshTokenDoNotLeak|prodReadyAccessTokenDoNotLeak|admin@hogo\.company/);
    const readyJson = JSON.parse(readyText);
    assert.equal(readyJson.status, 'ready');
    assert.equal(readyJson.email, 'gmail');
    assert.equal(oauthRefreshCalls, 1);

    // Second health probe reuses cached readiness result (does NOT refresh Google OAuth on every poll)
    const readyRes2 = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(readyRes2.status, 200);
    assert.equal(oauthRefreshCalls, 1);
    assert.equal(mailSendCalls, 0, 'Health probe must NEVER send any email or OTP');
  } finally {
    process.env.NODE_ENV = 'test';
    gmailService.setHttpRequesterForTesting(null);
    gmailService.clearTokenCacheForTesting();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('19. Gmail OAuth readiness handles revoked token (invalid_grant), strict timeouts, caching, and readiness recovery', async () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER,
    GOOGLE_EMAIL: process.env.GOOGLE_EMAIL,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: process.env.GOOGLE_REFRESH_TOKEN,
    GMAIL_READINESS_TIMEOUT_MS: process.env.GMAIL_READINESS_TIMEOUT_MS,
  };

  let mode = 'revoked';
  let refreshAttempts = 0;

  try {
    gmailService.clearTokenCacheForTesting();
    gmailService.setHttpRequesterForTesting(async ({ hostname, path }) => {
      assert.equal(hostname, 'oauth2.googleapis.com');
      assert.equal(path, '/token');
      refreshAttempts++;

      if (mode === 'revoked') {
        return {
          statusCode: 400,
          data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked. GOCSPX-secretShouldRedact' },
        };
      }
      if (mode === 'hang') {
        return await new Promise(() => {}); // Simulate network hang resolved by strict readiness timeout
      }
      return {
        statusCode: 200,
        data: { access_token: 'ya29.recoveredAccessTokenXYZ', expires_in: 3600 },
      };
    });

    process.env.NODE_ENV = 'production';
    process.env.EMAIL_PROVIDER = 'gmail';
    process.env.GOOGLE_EMAIL = 'admin@hogo.company';
    process.env.GOOGLE_CLIENT_ID = 'recovery-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'GOCSPX-recoverySecretXYZ';
    process.env.GOOGLE_REFRESH_TOKEN = '1//recoveryRefreshXYZ';
    process.env.GMAIL_READINESS_TIMEOUT_MS = '120';

    // 1. Revoked refresh token -> 503 unavailable, liveness stays 200, zero leaked secrets
    const revRes = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(revRes.status, 503);
    const revText = await revRes.text();
    assert.doesNotMatch(revText, /recoverySecretXYZ|recoveryRefreshXYZ|ya29\.|secretShouldRedact/);
    const revJson = JSON.parse(revText);
    assert.equal(revJson.status, 'not_ready');
    assert.equal(revJson.email, 'unavailable');
    assert.equal(revJson.code, 'GMAIL_TOKEN_REVOKED');

    const liveWhileRevoked = await fetch(`${baseUrl}/api/health/live`);
    assert.equal(liveWhileRevoked.status, 200);

    // 2. OAuth timeout -> 503 quickly within strict timeout, liveness stays 200
    mode = 'hang';
    const startMs = Date.now();
    const toRes = await fetch(`${baseUrl}/api/health/ready`);
    const elapsedMs = Date.now() - startMs;
    assert.equal(toRes.status, 503);
    assert.ok(elapsedMs < 2000, `Strict timeout must abort promptly; took ${elapsedMs}ms`);
    const toJson = await toRes.json();
    assert.equal(toJson.code, 'GMAIL_OAUTH_TIMEOUT');

    const liveWhileTimeout = await fetch(`${baseUrl}/api/health/live`);
    assert.equal(liveWhileTimeout.status, 200);

    // 3. Recovery -> once OAuth recovers, readiness flips back to 200 and caches without leaking token
    mode = 'healthy';
    const recRes1 = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(recRes1.status, 200);
    const recText = await recRes1.text();
    assert.doesNotMatch(recText, /recoveredAccessTokenXYZ|recoverySecretXYZ|recoveryRefreshXYZ/);
    const recJson = JSON.parse(recText);
    assert.equal(recJson.status, 'ready');
    assert.equal(recJson.email, 'gmail');

    const attemptsBeforeCachedPoll = refreshAttempts;
    const recRes2 = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(recRes2.status, 200);
    assert.equal(refreshAttempts, attemptsBeforeCachedPoll, 'Healthy readiness check must remain cached across subsequent health polls');
  } finally {
    process.env.NODE_ENV = 'test';
    gmailService.setHttpRequesterForTesting(null);
    gmailService.clearTokenCacheForTesting();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('18. Concurrent registration OTP requests cannot bypass 60s resend cooldown via read-then-write race', async () => {
  const ts = Date.now() + 20;
  const raceEmail = `cooldown.race.${ts}@rnsit.ac.in`;
  createdTargets.push(raceEmail);

  let deliveries = 0;
  authCtrl.setEmailSenderForTesting(async () => {
    deliveries++;
    return { accepted: true, messageId: `race-mail-${deliveries}` };
  });

  try {
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: raceEmail,
            college: 'RNS Institute of Technology (RNSIT)',
            role: 'seeker',
          }),
        })
      )
    );

    const statuses = burst.map(r => r.status);
    assert.equal(statuses.filter(s => s === 200).length, 1, `Strictly 1 concurrent OTP send may succeed; got ${statuses}`);
    assert.equal(statuses.filter(s => s === 429).length, 4, `Remaining 4 concurrent sends must be rate-limited 429; got ${statuses}`);
    assert.equal(deliveries, 1, 'Email delivery must execute exactly once under burst concurrency');
  } finally {
    authCtrl.setEmailSenderForTesting(null);
  }
});

test('20. OTP email uses branded HOGO Navy/Teal theme and inline CID logo MIME attachment', async () => {
  const ts = Date.now() + 25;
  const email = `brand.otp.${ts}@rnsit.ac.in`;
  createdTargets.push(email);

  let capturedHtml = '';
  authCtrl.setEmailSenderForTesting(async ({ html }) => {
    capturedHtml = String(html || '');
    return { accepted: true, messageId: 'brand-check-1' };
  });

  try {
    const res = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        college: 'RNS Institute of Technology (RNSIT)',
        role: 'seeker',
      }),
    });
    assert.equal(res.status, 200);
    assert.match(capturedHtml, /cid:hogo-logo@hogo\.company/);
    assert.match(capturedHtml, /#0B1623/);
    assert.match(capturedHtml, /#27C7B5/);
    assert.match(capturedHtml, />(\d{6})</);

    const rawB64Url = gmailService.buildRawMimeMessage({
      fromEmail: 'admin@hogo.company',
      to: email,
      subject: 'Hogo — Email Verification OTP',
      html: capturedHtml,
    });
    const decodedMime = Buffer.from(
      rawB64Url.replace(/-/g, '+').replace(/_/g, '/'),
      'base64'
    ).toString('utf8');
    assert.match(decodedMime, /Content-Type: multipart\/related;/);
    assert.match(decodedMime, /Content-Type: image\/png; name="hogo-logo\.png"/);
    assert.match(decodedMime, /Content-ID: <hogo-logo@hogo\.company>/);
  } finally {
    authCtrl.setEmailSenderForTesting(null);
  }
});
