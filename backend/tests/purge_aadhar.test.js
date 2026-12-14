// backend/tests/purge_aadhar.test.js
// Tests legacy Aadhaar purge script (with mocks) & HTTP 400 rejection of aadhar docType across all API endpoints.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'campusride_test_jwt_secret_secure_key_12345';
if (!process.env.KYC_ENCRYPTION_KEY) process.env.KYC_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
if (!process.env.OTP_HMAC_SECRET) process.env.OTP_HMAC_SECRET = 'campusride_test_otp_hmac_secret_at_least_32_chars_long';

const { server } = require('../server');
const connectDB = require('../config/db');
const User = require('../users/users.model');
const { resolveSafePrivatePath } = require('../kyc/kyc.controller');
const { purgeAadharData } = require('../scripts/purge_aadhar');

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

let baseUrl;
let testServer;
const createdUserIds = [];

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
  try {
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
  } finally {
    await new Promise((resolve) => (testServer ? testServer.close(resolve) : resolve()));
    await mongoose.connection.close();
  }
});

test('PURGE SCRIPT (MOCKED): dry-run preserves files/DB, skips unsafe traversal, --apply purges once idempotently, and logs counts only', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hogo-purge-aadhar-'));
  try {
    const file1 = path.join(tmpDir, 'enc_user_secret_111.png');
    fs.writeFileSync(file1, Buffer.from('ciphertext-payload'));

    let dbDocs = [
      { _id: 'doc1', docType: 'aadhar', storedRef: 'private://kyc_private/enc_user_secret_111.png' },
      { _id: 'doc2', docType: 'aadhar', storedRef: 'private://kyc_private/../outside_escape.png' },
    ];
    let dbUsers = [
      { _id: 'usr_sensitive_999', kycDocuments: { aadhar: 'private://kyc_private/enc_user_secret_111.png' } },
    ];

    const MockKycDocModel = {
      find(filter) {
        const res = dbDocs.filter((d) => d.docType === filter.docType);
        return { select: () => ({ lean: async () => res }) };
      },
      async deleteMany(filter) {
        const before = dbDocs.length;
        dbDocs = dbDocs.filter((d) => d.docType !== filter.docType);
        return { deletedCount: before - dbDocs.length };
      },
    };

    let observedUpdatePayload = null;
    let observedUpdateOptions = null;

    const MockUserModel = {
      find() {
        const res = dbUsers.filter((u) => u.kycDocuments && u.kycDocuments.aadhar !== undefined);
        return { select: () => ({ lean: async () => res }) };
      },
      async updateMany(filter, update, options) {
        observedUpdatePayload = update;
        observedUpdateOptions = options;
        let modifiedCount = 0;
        dbUsers = dbUsers.map((u) => {
          if (u.kycDocuments && Object.prototype.hasOwnProperty.call(u.kycDocuments, 'aadhar')) {
            const copy = { ...u, kycDocuments: { ...u.kycDocuments } };
            delete copy.kycDocuments.aadhar;
            modifiedCount++;
            return copy;
          }
          return u;
        });
        return { modifiedCount };
      },
    };

    const safeResolver = (ref) => {
      const check = resolveSafePrivatePath(ref);
      if (!check.valid) return check;
      return { valid: true, filePath: path.join(tmpDir, path.basename(check.filePath)) };
    };

    const logs = [];
    const logger = { log: (m) => logs.push(String(m)) };

    // 1. Default dry-run preserves files & mocked DB
    const drySummary = await purgeAadharData({
      dryRun: true,
      KycDocModel: MockKycDocModel,
      UserModel: MockUserModel,
      resolvePath: safeResolver,
      logger,
    });
    assert.equal(drySummary.dryRun, true);
    assert.equal(drySummary.kycDocumentsFound, 2);
    assert.equal(drySummary.filesMatched, 1);
    assert.equal(drySummary.filesDeleted, 0);
    assert.equal(drySummary.dbRecordsDeleted, 0);
    assert.equal(drySummary.usersUnsetCount, 0);
    assert.equal(drySummary.unsafePathsSkipped, 1);
    assert.equal(fs.existsSync(file1), true);
    assert.equal(dbDocs.length, 2);

    // 2. Apply deletes file, deletes DB records, unsets user field, and never logs filenames/user IDs
    const applySummary = await purgeAadharData({
      dryRun: false,
      KycDocModel: MockKycDocModel,
      UserModel: MockUserModel,
      resolvePath: safeResolver,
      logger,
    });
    assert.equal(applySummary.dryRun, false);
    assert.equal(applySummary.filesDeleted, 1);
    assert.equal(applySummary.dbRecordsDeleted, 2);
    assert.equal(applySummary.usersUnsetCount, 1);
    assert.equal(applySummary.unsafePathsSkipped, 1);
    assert.deepEqual(observedUpdatePayload, { $unset: { 'kycDocuments.aadhar': '' } });
    assert.equal(observedUpdateOptions?.strict, false);
    assert.equal(fs.existsSync(file1), false);
    assert.equal(dbDocs.length, 0);
    assert.equal('aadhar' in dbUsers[0].kycDocuments, false);

    // Logs must contain counts ONLY — never filenames or user IDs
    const combinedLogs = logs.join('\n');
    assert.equal(combinedLogs.includes('enc_user_secret_111'), false);
    assert.equal(combinedLogs.includes('usr_sensitive_999'), false);

    // 3. Idempotent second run reports 0s
    const secondRun = await purgeAadharData({
      dryRun: false,
      KycDocModel: MockKycDocModel,
      UserModel: MockUserModel,
      resolvePath: safeResolver,
      logger,
    });
    assert.equal(secondRun.kycDocumentsFound, 0);
    assert.equal(secondRun.usersWithFieldFound, 0);
    assert.equal(secondRun.filesDeleted, 0);
    assert.equal(secondRun.dbRecordsDeleted, 0);
    assert.equal(secondRun.usersUnsetCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('API REJECTION: docType aadhar and aadhar payloads return 400 at upload, register-upload, document, signed-url, submit, and register', async () => {
  const ts = Date.now() + 701;
  const user = await User.create({
    name: 'No Aadhar User',
    email: `no_aadhar_${ts}@rnsit.ac.in`,
    password: await bcrypt.hash('NoAadharPass#2026', 12),
    phone: `9188${String(ts).slice(-6)}`,
    college: 'RNS Institute of Technology',
    role: 'seeker',
    isLoggedIn: true,
    currentSessionSeed: 'seed-no-aadhar',
  });
  createdUserIds.push(user._id);

  const token = jwt.sign(
    { userId: user._id.toString(), role: user.role, sessionSeed: 'seed-no-aadhar' },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );

  // 1. POST /api/kyc/upload
  const upForm = new FormData();
  upForm.append('docType', 'aadhar');
  upForm.append('document', new Blob([SAMPLE_PNG], { type: 'image/png' }), 'doc.png');
  const upRes = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: upForm,
  });
  assert.equal(upRes.status, 400);

  // 2. POST /api/kyc/register-upload
  const regUpForm = new FormData();
  regUpForm.append('docType', 'aadhar');
  regUpForm.append('document', new Blob([SAMPLE_PNG], { type: 'image/png' }), 'doc.png');
  const regUpRes = await fetch(`${baseUrl}/api/kyc/register-upload`, {
    method: 'POST',
    body: regUpForm,
  });
  assert.equal(regUpRes.status, 400);

  // 3. GET /api/kyc/document/:userId/aadhar/signed-url
  const signRes = await fetch(`${baseUrl}/api/kyc/document/${user._id}/aadhar/signed-url`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(signRes.status, 400);

  // 4. GET /api/kyc/document/:userId/aadhar
  const docRes = await fetch(`${baseUrl}/api/kyc/document/${user._id}/aadhar`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(docRes.status, 400);

  // 5. POST /api/kyc/submit with aadharUrl must be rejected with 400
  const subRes = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      collegeIdCardUrl: 'private://kyc_private/placeholder.png',
      selfieUrl: 'private://kyc_private/selfie.png',
      aadharUrl: 'private://kyc_private/aadhar.png',
    }),
  });
  assert.equal(subRes.status, 400);

  // 6. POST /api/auth/register with aadhar field must be rejected with 400
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Reg Aadhar Rejected',
      email: `reg_aadhar_${ts}@rnsit.ac.in`,
      password: 'ValidPassword#2026',
      phone: `9189${String(ts).slice(-6)}`,
      role: 'seeker',
      college: 'RNS Institute of Technology',
      profilePhoto: 'private://kyc_private/selfie.png',
      collegeIdCard: 'private://kyc_private/id.png',
      aadhar: 'private://kyc_private/aadhar.png',
    }),
  });
  assert.equal(regRes.status, 400);
});

test('PURGE SCRIPT (REAL MONGOOSE STRICT=FALSE): unsets legacy kycDocuments.aadhar in MongoDB without stripping update to {}', async () => {
  const ts = Date.now() + 909;
  const insertedId = new mongoose.Types.ObjectId();
  await User.collection.insertOne({
    _id: insertedId,
    name: 'Legacy Aadhar User',
    email: `legacy_aadhar_${ts}@rnsit.ac.in`,
    password: '$2b$12$teststaticplaceholderhashvalue1234567890123456789012',
    phone: `9177${String(ts).slice(-6)}`,
    college: 'RNS Institute of Technology',
    role: 'seeker',
    kycDocuments: {
      collegeIdCard: 'private://kyc_private/keep_college_id.png',
      aadhar: 'private://kyc_private/nonexistent_legacy_aadhar.png',
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  createdUserIds.push(insertedId);

  const logs = [];
  const logger = { log: (m) => logs.push(String(m)) };

  // Confirm UserModel.updateMany with { strict: false } modifies the raw MongoDB document
  const NoopKycDoc = {
    find() { return { select: () => ({ lean: async () => [] }) }; },
    async deleteMany() { return { deletedCount: 0 }; },
  };
  const realSummary = await purgeAadharData({
    dryRun: false,
    KycDocModel: NoopKycDoc,
    UserModel: User,
    logger,
  });

  assert.ok(realSummary.usersWithFieldFound >= 1, 'Expected inserted legacy user to be found');
  assert.ok(realSummary.usersUnsetCount >= 1, 'Expected strict:false $unset to modify the user document');

  const afterRaw = await User.collection.findOne({ _id: insertedId });
  assert.ok(afterRaw);
  assert.equal('aadhar' in (afterRaw.kycDocuments || {}), false, 'kycDocuments.aadhar must be unset in MongoDB');
  assert.equal(afterRaw.kycDocuments?.collegeIdCard, 'private://kyc_private/keep_college_id.png');
});
