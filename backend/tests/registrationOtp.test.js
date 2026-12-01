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
if (!process.env.ADMIN_KEY) process.env.ADMIN_KEY = 'campusride_admin_test_key_secure_9988';

const { server } = require('../server');
const connectDB = require('../config/db');
const User = require('../users/users.model');
const OtpChallenge = require('../auth/otp.model');
const KycDocument = require('../kyc/kycDocument.model');
const authCtrl = require('../auth/auth.controller');
const { smsService, MockSMSProvider } = require('../services/sms/sms.service');

let baseUrl;
let testServer;
const createdUserIds = [];
const createdDocIds = [];
const createdTargets = [];

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

const hashSecret = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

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

async function createSeededVerificationTokens(email, phone) {
  const normEmail = email.toLowerCase();
  const normPhone = String(phone).replace(/\D/g, '').slice(-10);
  createdTargets.push(normEmail, normPhone);

  const emailVerificationToken = crypto.randomBytes(24).toString('hex');
  const emailHash = hashSecret(emailVerificationToken);
  const phoneVerificationToken = crypto.randomBytes(24).toString('hex');
  const phoneHash = hashSecret(phoneVerificationToken);
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

  await OtpChallenge.create([
    {
      key: `reg_email_verified:${emailHash}`,
      purpose: 'reg_email_verified',
      target: normEmail,
      secretHash: emailHash,
      expiresAt,
      consumedAt: null,
    },
    {
      key: `reg_phone_verified:${phoneHash}`,
      purpose: 'reg_phone_verified',
      target: normPhone,
      secretHash: phoneHash,
      expiresAt,
      consumedAt: null,
    },
  ]);

  return { emailVerificationToken, phoneVerificationToken };
}

async function mintVerifiedEmailAndPhoneTokens(email, phone) {
  createdTargets.push(email.toLowerCase(), phone);
  let capturedEmailOtp = null;
  const mockSms = new MockSMSProvider();
  smsService.setProvider(mockSms);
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

    const sendPhoneRes = await fetch(`${baseUrl}/api/auth/register/send-phone-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone }),
    });
    assert.equal(sendPhoneRes.status, 200);
    const smsOtpMatch = mockSms.sentLog[0]?.message.match(/\b(\d{6})\b/);
    assert.ok(smsOtpMatch, 'Phone OTP must be generated and sent');

    const verPhoneRes = await fetch(`${baseUrl}/api/auth/register/verify-phone-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, otp: smsOtpMatch[1] }),
    });
    assert.equal(verPhoneRes.status, 200);
    const { phoneVerificationToken } = await verPhoneRes.json();
    assert.ok(phoneVerificationToken);

    return { emailVerificationToken, phoneVerificationToken };
  } finally {
    authCtrl.setEmailSenderForTesting(null);
    smsService.setProvider(null);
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

test('1-3. Production registration fails closed without email OTP token (with phone OTP removed from mandatory flow)', async () => {
  const ts = Date.now();
  const prevNodeEnv = process.env.NODE_ENV;
  const hadReqOtp = Object.prototype.hasOwnProperty.call(process.env, 'REQUIRE_REGISTRATION_OTP');
  const prevReqOtp = process.env.REQUIRE_REGISTRATION_OTP;

  const email = `prod.failclosed.${ts}@rnsit.ac.in`;
  const phone = `98761${String(ts).slice(-5)}`;
  const { emailVerificationToken, phoneVerificationToken } = await createSeededVerificationTokens(email, phone);
  const kyc = await uploadStagingCollegeId();

  delete process.env.REQUIRE_REGISTRATION_OTP;
  process.env.NODE_ENV = 'production';
  try {
    // (3) Both tokens missing -> still rejected due to mandatory email OTP
    const bothMissing = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'No OTP User',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
      }),
    });
    assert.equal(bothMissing.status, 400);
    assert.equal((await bothMissing.json()).code, 'EMAIL_OTP_REQUIRED');

    // (1) Missing email token (even if optional phone token supplied) -> rejected
    const noEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'No Email Token User',
        email,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        phoneVerificationToken,
      }),
    });
    assert.equal(noEmailRes.status, 400);
    assert.equal((await noEmailRes.json()).code, 'EMAIL_OTP_REQUIRED');

    // (2) Valid email token succeeds cleanly without phoneVerificationToken (phone OTP removed)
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
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken,
      }),
    });
    assert.equal(okEmailOnlyRes.status, 201);
    const created = await okEmailOnlyRes.json();
    createdUserIds.push(created.user.id);

    // Even if REQUIRE_REGISTRATION_OTP='false' in production, backend still fails closed on missing email token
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
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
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

test('4-7. Rejects expired email/phone tokens and tokens bound to a different email or phone', async () => {
  const ts = Date.now() + 1;
  const emailA = `tok.a.${ts}@rnsit.ac.in`;
  const phoneA = `98762${String(ts).slice(-5)}`;
  const emailB = `tok.b.${ts}@rnsit.ac.in`;
  const phoneB = `98763${String(ts).slice(-5)}`;

  const tokensA = await createSeededVerificationTokens(emailA, phoneA);
  const kyc = await uploadStagingCollegeId();

  // Assert MongoDB stores hashed secrets, NOT plaintext token strings
  const storedEv = await OtpChallenge.findOne({ target: emailA, purpose: 'reg_email_verified' });
  assert.ok(storedEv);
  assert.equal(storedEv.secretHash, hashSecret(tokensA.emailVerificationToken));
  assert.notEqual(storedEv.secretHash, tokensA.emailVerificationToken);

  process.env.REQUIRE_REGISTRATION_OTP = 'true';
  try {
    // (6) Email token belonging to emailA rejected for emailB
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
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokensA.emailVerificationToken,
        phoneVerificationToken: tokensA.phoneVerificationToken,
      }),
    });
    assert.equal(crossEmailRes.status, 400);
    assert.equal((await crossEmailRes.json()).code, 'EMAIL_OTP_INVALID');

    // (7) Phone token belonging to phoneA rejected for phoneB
    const crossPhoneRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Cross Phone',
        email: emailA,
        password: 'Password123!',
        phone: phoneB,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokensA.emailVerificationToken,
        phoneVerificationToken: tokensA.phoneVerificationToken,
      }),
    });
    assert.equal(crossPhoneRes.status, 400);
    assert.equal((await crossPhoneRes.json()).code, 'PHONE_OTP_INVALID');

    // (4) Expired email token rejected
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
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokensA.emailVerificationToken,
        phoneVerificationToken: tokensA.phoneVerificationToken,
      }),
    });
    assert.equal(expEmailRes.status, 400);
    assert.equal((await expEmailRes.json()).code, 'EMAIL_OTP_INVALID');

    // Restore email token expiry, then test (5) Expired phone token rejected
    await OtpChallenge.updateOne(
      { key: `reg_email_verified:${hashSecret(tokensA.emailVerificationToken)}` },
      { $set: { expiresAt: new Date(Date.now() + 10 * 60 * 1000) } }
    );
    await OtpChallenge.updateOne(
      { key: `reg_phone_verified:${hashSecret(tokensA.phoneVerificationToken)}` },
      { $set: { expiresAt: new Date(Date.now() - 10000) } }
    );
    const expPhoneRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Expired Phone',
        email: emailA,
        password: 'Password123!',
        phone: phoneA,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokensA.emailVerificationToken,
        phoneVerificationToken: tokensA.phoneVerificationToken,
      }),
    });
    assert.equal(expPhoneRes.status, 400);
    assert.equal((await expPhoneRes.json()).code, 'PHONE_OTP_INVALID');
  } finally {
    delete process.env.REQUIRE_REGISTRATION_OTP;
  }
});

test('8-11. Valid registration succeeds (201), failed registration preserves valid tokens, and consumed tokens cannot be reused', async () => {
  const ts = Date.now() + 2;
  const email = `valid.reuse.${ts}@rnsit.ac.in`;
  const phone = `98764${String(ts).slice(-5)}`;
  const tokens = await createSeededVerificationTokens(email, phone);
  const kyc = await uploadStagingCollegeId();

  process.env.REQUIRE_REGISTRATION_OTP = 'true';
  try {
    // (11a) Failed registration (invalid KYC token) must NOT consume valid email or phone OTP tokens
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
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: 'invalid_kyc_token_xyz' },
        emailVerificationToken: tokens.emailVerificationToken,
        phoneVerificationToken: tokens.phoneVerificationToken,
      }),
    });
    assert.notEqual(badKycFail.status, 201);

    // (11b) Failed registration (Mongoose ValidationError: empty name) must NOT consume tokens or leave KYC orphaned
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
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokens.emailVerificationToken,
        phoneVerificationToken: tokens.phoneVerificationToken,
      }),
    });
    assert.equal(badSchemaFail.status, 400);

    // (10) Now register validly using the preserved tokens + staging KYC doc -> 201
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
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: kyc.storedRef,
        regUploadTokens: { collegeIdCard: kyc.regUploadToken },
        emailVerificationToken: tokens.emailVerificationToken,
        phoneVerificationToken: tokens.phoneVerificationToken,
      }),
    });
    assert.equal(okRes.status, 201);
    const okData = await okRes.json();
    assert.ok(okData.token);
    createdUserIds.push(okData.user.id);

    // Prepare fresh target pair to test (8) & (9) token reuse isolation
    const freshTs = ts + 50;
    const reuseEmail = `reuse.target.${freshTs}@rnsit.ac.in`;
    const reusePhone = `98765${String(freshTs).slice(-5)}`;
    const freshTokens = await createSeededVerificationTokens(reuseEmail, reusePhone);
    const reuseKyc = await uploadStagingCollegeId();

    // Remove created user so replay attempts reach the OTP verification check directly
    await User.deleteOne({ _id: okData.user.id });

    // (8) Reuse already-consumed emailVerificationToken -> 400 EMAIL_OTP_INVALID
    const replayEmailDirect = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Replay Email Direct',
        email,
        password: 'Password123!',
        phone: reusePhone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: reuseKyc.storedRef,
        regUploadTokens: { collegeIdCard: reuseKyc.regUploadToken },
        emailVerificationToken: tokens.emailVerificationToken,
        phoneVerificationToken: freshTokens.phoneVerificationToken,
      }),
    });
    assert.equal(replayEmailDirect.status, 400);
    assert.equal((await replayEmailDirect.json()).code, 'EMAIL_OTP_INVALID');

    // (9) Reuse already-consumed phoneVerificationToken with fresh emailVerificationToken -> 400 PHONE_OTP_INVALID
    const replayPhoneDirect = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Replay Phone Direct',
        email: reuseEmail,
        password: 'Password123!',
        phone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        collegeIdCard: reuseKyc.storedRef,
        regUploadTokens: { collegeIdCard: reuseKyc.regUploadToken },
        emailVerificationToken: freshTokens.emailVerificationToken,
        phoneVerificationToken: tokens.phoneVerificationToken,
      }),
    });
    assert.equal(replayPhoneDirect.status, 400);
    assert.equal((await replayPhoneDirect.json()).code, 'PHONE_OTP_INVALID');
  } finally {
    delete process.env.REQUIRE_REGISTRATION_OTP;
  }
});

test('12. Admin registration preserves ADMIN_KEY authorization even when OTP is required in production', async () => {
  const ts = Date.now() + 3;
  const adminEmail = `adm.otp.${ts}@campus.admin`;
  const prevNodeEnv = process.env.NODE_ENV;
  delete process.env.REQUIRE_REGISTRATION_OTP;
  process.env.NODE_ENV = 'production';

  try {
    const wrongKeyRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Admin',
        email: adminEmail,
        password: 'Password123!',
        phone: '9876600001',
        role: 'admin',
        adminKey: 'wrong_admin_key',
      }),
    });
    assert.equal(wrongKeyRes.status, 403);

    const validAdminRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Valid Admin',
        email: adminEmail,
        password: 'Password123!',
        phone: '9876600002',
        role: 'admin',
        adminKey: process.env.ADMIN_KEY,
      }),
    });
    assert.equal(validAdminRes.status, 201);
    const admData = await validAdminRes.json();
    createdUserIds.push(admData.user.id);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
});

test('13-14. Failed email OTP delivery clears cooldown for immediate retry & concurrent registrations cannot reuse same OTP token', async () => {
  const ts = Date.now() + 4;
  const failEmail = `brevo.fail.${ts}@rnsit.ac.in`;
  createdTargets.push(failEmail);

  // Simulate Brevo error first -> must return 503 AND clear cooldown record immediately
  authCtrl.setEmailSenderForTesting(async () => {
    throw new Error('Brevo API error 503: upstream temporary failure');
  });
  try {
    const firstAttempt = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: failEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    assert.equal(firstAttempt.status, 503);
    assert.equal((await firstAttempt.json()).code, 'EMAIL_DELIVERY_FAILED');

    // Immediate retry (within < 1s) when provider recovers must NOT hit 429 cooldown
    let resentOtp = null;
    authCtrl.setEmailSenderForTesting(async ({ html }) => {
      const m = String(html).match(/>(\d{6})</);
      resentOtp = m ? m[1] : null;
      return { messageId: 'recovered-1' };
    });
    const immediateRetry = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: failEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    assert.equal(immediateRetry.status, 200, 'Immediate resend after failed delivery must not be blocked by 60s cooldown');
    assert.ok(resentOtp);
  } finally {
    authCtrl.setEmailSenderForTesting(null);
  }

  // Concurrent registration race using the same OTP token pair
  const raceEmail = `race.otp.${ts}@rnsit.ac.in`;
  const racePhone = `98767${String(ts).slice(-5)}`;
  const raceTokens = await mintVerifiedEmailAndPhoneTokens(raceEmail, racePhone);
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
          profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
          collegeIdCard: kyc1.storedRef,
          regUploadTokens: { collegeIdCard: kyc1.regUploadToken },
          emailVerificationToken: raceTokens.emailVerificationToken,
          phoneVerificationToken: raceTokens.phoneVerificationToken,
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
          profilePhoto: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
          collegeIdCard: kyc2.storedRef,
          regUploadTokens: { collegeIdCard: kyc2.regUploadToken },
          emailVerificationToken: raceTokens.emailVerificationToken,
          phoneVerificationToken: raceTokens.phoneVerificationToken,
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
