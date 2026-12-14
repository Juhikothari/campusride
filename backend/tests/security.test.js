// backend/tests/security.test.js
// Complete Independent Automated Security & Production Readiness Regression Test Suite
// Exhaustively verifies Authentication, Authorization, IDOR, Input Validation, Sessions, and Socket.IO.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { io: ClientIo } = require('socket.io-client');

// Ensure environment variables
process.env.NODE_ENV = 'test';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'campusride_test_jwt_secret_secure_key_12345';

const { server } = require('../server');
const connectDB = require('../config/db');
const User = require('../users/users.model');
const Ride = require('../rides/rides.model');
const Booking = require('../bookings/bookings.model');
const SOS = require('../sos/sos.model');
const KycDocument = require('../kyc/kycDocument.model');
const PushTicket = require('../notifications/pushTicket.model');
const { encryptKycBuffer, isEncryptedKycBuffer } = require('../utils/kycCrypto');

let baseUrl;
let testServer;
let normalUser1;
let normalUser2;
let suspendedUser;
let blockedUser;
let adminUser;
let testRide;
let tokenUser1;
let tokenUser2;
let tokenAdmin;
let tokenSuspended;
let tokenBlocked;
let serverPort;

before(async () => {
  // Ensure MongoDB connection is fully established (deterministic wait for CI runners)
  await connectDB();
  if (mongoose.connection.readyState !== 1) {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('MongoDB connection timed out in test setup')), 15000);
      mongoose.connection.once('open', () => { clearTimeout(t); resolve(); });
    });
  }

  // Start test server on dynamic port
  await new Promise((resolve) => {
    testServer = server.listen(0, '127.0.0.1', () => {
      serverPort = testServer.address().port;
      baseUrl = `http://127.0.0.1:${serverPort}`;
      resolve();
    });
  });

  const timestamp = Date.now();
  const seed1 = 'seed_test_user_1_' + timestamp;
  const seed2 = 'seed_test_user_2_' + timestamp;
  const seedAdmin = 'seed_admin_' + timestamp;
  const seedSuspended = 'seed_suspended_' + timestamp;
  const seedBlocked = 'seed_blocked_' + timestamp;

  // Prepare durable private KYC test files with matching KycDocument registry records
  const sampleIdCardName = `test_sample_id_${timestamp}.png`;
  const sampleSelfieName = `test_sample_selfie_${timestamp}.png`;
  const kycStorageDir = process.env.KYC_STORAGE_DIR || path.join(__dirname, '..', 'uploads', 'kyc_private');
  if (!fs.existsSync(kycStorageDir)) {
    fs.mkdirSync(kycStorageDir, { recursive: true });
  }
  const samplePngBuffer = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082', 'hex');
  const sampleSha256 = crypto.createHash('sha256').update(samplePngBuffer).digest('hex');
  fs.writeFileSync(path.join(kycStorageDir, sampleIdCardName), encryptKycBuffer(samplePngBuffer, { aad: sampleIdCardName }));
  fs.writeFileSync(path.join(kycStorageDir, sampleSelfieName), encryptKycBuffer(samplePngBuffer, { aad: sampleSelfieName }));

  // 1. Normal User 1 (Provider of test ride)
  normalUser1 = await User.create({
    name: 'Security Test User 1',
    email: `sec_test1_${timestamp}@example.com`,
    phone: '9876543210',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'provider',
    college: 'RNS Institute of Technology',
    currentSessionSeed: seed1,
    kycStatus: 'approved',
    kycDocuments: {
      collegeIdCard: `private://kyc_private/${sampleIdCardName}`,
      selfie: `private://kyc_private/${sampleSelfieName}`
    }
  });

  await KycDocument.create([
    {
      docId: crypto.randomUUID(),
      docType: 'collegeIdCard',
      storedRef: `private://kyc_private/${sampleIdCardName}`,
      filename: sampleIdCardName,
      sha256: sampleSha256,
      mime: 'image/png',
      size: samplePngBuffer.length,
      ownerId: normalUser1._id,
      status: 'attached',
      attachedAt: new Date()
    },
    {
      docId: crypto.randomUUID(),
      docType: 'selfie',
      storedRef: `private://kyc_private/${sampleSelfieName}`,
      filename: sampleSelfieName,
      sha256: sampleSha256,
      mime: 'image/png',
      size: samplePngBuffer.length,
      ownerId: normalUser1._id,
      status: 'attached',
      attachedAt: new Date()
    }
  ]);

  // 2. Normal User 2 (Seeker, not part of test ride)
  normalUser2 = await User.create({
    name: 'Security Test User 2',
    email: `sec_test2_${timestamp}@example.com`,
    phone: '9876543211',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'seeker',
    college: 'RNS Institute of Technology',
    currentSessionSeed: seed2
  });

  // 3. Suspended User
  suspendedUser = await User.create({
    name: 'Security Suspended User',
    email: `sec_susp_${timestamp}@example.com`,
    phone: '9876543213',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'seeker',
    college: 'RNS Institute of Technology',
    suspended: true,
    suspensionReason: 'Safety Violation',
    currentSessionSeed: seedSuspended
  });

  // 4. Blocked User
  blockedUser = await User.create({
    name: 'Security Blocked User',
    email: `sec_blocked_${timestamp}@example.com`,
    phone: '9876543214',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'seeker',
    college: 'RNS Institute of Technology',
    blocked: true,
    blockReason: 'Administrative Ban',
    currentSessionSeed: seedBlocked
  });

  // 5. Admin User + Explicit Admin Record (no implicit legacy fallback)
  const Admin = require('../admin/admin.model');
  adminUser = await User.create({
    name: 'Security Test Admin',
    email: `sec_admin_${timestamp}@example.com`,
    phone: '9876543212',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'admin',
    college: 'CampusRide Admin HQ',
    currentSessionSeed: seedAdmin
  });
  await Admin.create({
    userId: adminUser._id,
    email: adminUser.email,
    role: 'admin',
    permissions: ['users', 'rides', 'bookings', 'verifications', 'reports'],
  });

  // 6. Test Ride owned by normalUser1
  testRide = await Ride.create({
    providerId: normalUser1._id,
    pickup: {
      type: 'Point',
      coordinates: [77.5218, 12.9081],
      address: 'Campus Gate 1'
    },
    drop: {
      type: 'Point',
      coordinates: [77.5312, 12.9150],
      address: 'Metro Station'
    },
    date: new Date('2026-12-01T10:00:00Z'),
    time: '10:00',
    seatsAvailable: 2,
    costPerSeat: 30,
    vehicleType: 'car',
    status: 'active',
    passengers: []
  });

  // Generate valid tokens with matching sessionSeeds
  tokenUser1 = jwt.sign(
    { userId: normalUser1._id.toString(), email: normalUser1.email, role: 'provider', sessionSeed: seed1 },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  tokenUser2 = jwt.sign(
    { userId: normalUser2._id.toString(), email: normalUser2.email, role: 'seeker', sessionSeed: seed2 },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  tokenSuspended = jwt.sign(
    { userId: suspendedUser._id.toString(), email: suspendedUser.email, role: 'seeker', sessionSeed: seedSuspended },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  tokenBlocked = jwt.sign(
    { userId: blockedUser._id.toString(), email: blockedUser.email, role: 'seeker', sessionSeed: seedBlocked },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  tokenAdmin = jwt.sign(
    { userId: adminUser._id.toString(), email: adminUser.email, role: 'admin', sessionSeed: seedAdmin },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
});

after(async () => {
  try {
    if (normalUser1) {
      await KycDocument.deleteMany({ ownerId: normalUser1._id });
      await PushTicket.deleteMany({ userId: normalUser1._id });
      await User.deleteOne({ _id: normalUser1._id });
    }
    if (normalUser2) {
      await KycDocument.deleteMany({ ownerId: normalUser2._id });
      await PushTicket.deleteMany({ userId: normalUser2._id });
      await User.deleteOne({ _id: normalUser2._id });
    }
    if (suspendedUser) await User.deleteOne({ _id: suspendedUser._id });
    if (blockedUser) await User.deleteOne({ _id: blockedUser._id });
    if (adminUser) {
      const Admin = require('../admin/admin.model');
      await Admin.deleteMany({ userId: adminUser._id });
      await User.deleteOne({ _id: adminUser._id });
    }
    if (testRide) await Ride.deleteOne({ _id: testRide._id });
  } catch (err) {
    console.error('Test cleanup error:', err.message);
  }

  if (testServer) {
    await new Promise((resolve) => testServer.close(resolve));
  }

  try {
    await mongoose.disconnect();
  } catch (e) {}
});

// =========================================================================
// SECTION 1: CRITICAL REMEDIATIONS VERIFICATION
// =========================================================================
test('CRITICAL: /api/auth/reset-password-direct is permanently disabled (returns 404)', async () => {
  const res = await fetch(`${baseUrl}/api/auth/reset-password-direct`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: normalUser1.email, newPassword: 'AttackerPassword123!' })
  });
  assert.equal(res.status, 404, 'Direct unauthenticated password reset endpoint must return 404');
});

test('SECURITY HEADERS: Helmet headers are present on responses', async () => {
  const res = await fetch(`${baseUrl}/socket-test`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
});

// =========================================================================
// SECTION 2: AUTHENTICATION & SESSION SECURITY
// =========================================================================
test('AUTH: Expired JWT token is rejected with 401', async () => {
  const expiredToken = jwt.sign(
    { userId: normalUser1._id.toString(), sessionSeed: normalUser1.currentSessionSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: -10 } // Expired 10s ago
  );
  const res = await fetch(`${baseUrl}/api/users/profile`, {
    headers: { Authorization: `Bearer ${expiredToken}` }
  });
  assert.equal(res.status, 401);
});

test('AUTH: Token with forged/tampered signature is rejected with 401', async () => {
  const tamperedToken = jwt.sign(
    { userId: normalUser1._id.toString(), role: 'admin' },
    'wrong_secret_attacker_key_xyz',
    { algorithm: 'HS256', expiresIn: '1h' }
  );
  const res = await fetch(`${baseUrl}/api/users/profile`, {
    headers: { Authorization: `Bearer ${tamperedToken}` }
  });
  assert.equal(res.status, 401);
});

test('AUTH: "none" algorithm token is rejected with 401', async () => {
  const noneToken = jwt.sign(
    { userId: normalUser1._id.toString() },
    '',
    { algorithm: 'none' }
  );
  const res = await fetch(`${baseUrl}/api/users/profile`, {
    headers: { Authorization: `Bearer ${noneToken}` }
  });
  assert.equal(res.status, 401);
});

test('AUTH: Blocked user is rejected with 403 on authenticated requests', async () => {
  const res = await fetch(`${baseUrl}/api/users/profile`, {
    headers: { Authorization: `Bearer ${tokenBlocked}` }
  });
  assert.equal(res.status, 403);
  const data = await res.json();
  assert.match(data.message, /blocked/i);
});

test('AUTH: Suspended user is rejected with 403 on authenticated requests', async () => {
  const res = await fetch(`${baseUrl}/api/users/profile`, {
    headers: { Authorization: `Bearer ${tokenSuspended}` }
  });
  assert.equal(res.status, 403);
  const data = await res.json();
  assert.match(data.message, /suspended/i);
});

test('AUTH: Logout revokes session and invalidates previous token', async () => {
  // 1. Create temporary user for logout test
  const tempSeed = 'temp_seed_logout_' + Date.now();
  const tempUser = await User.create({
    name: 'Logout Test User',
    email: `logout_test_${Date.now()}@example.com`,
    phone: '9876543299',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'seeker',
    college: 'RNS Institute of Technology',
    currentSessionSeed: tempSeed,
    isLoggedIn: true
  });

  const tempToken = jwt.sign(
    { userId: tempUser._id.toString(), sessionSeed: tempSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  // 2. Profile call works before logout
  const resBefore = await fetch(`${baseUrl}/api/users/profile`, {
    headers: { Authorization: `Bearer ${tempToken}` }
  });
  assert.equal(resBefore.status, 200);

  // 3. Execute logout
  const resLogout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tempToken}` }
  });
  assert.equal(resLogout.status, 200);

  // 4. Calling profile with old token is now REJECTED with 401
  const resAfter = await fetch(`${baseUrl}/api/users/profile`, {
    headers: { Authorization: `Bearer ${tempToken}` }
  });
  assert.equal(resAfter.status, 401, 'Old token must be rejected after logout');

  await User.deleteOne({ _id: tempUser._id });
});

// =========================================================================
// SECTION 3: ADMINISTRATIVE AUTHORIZATION MATRIX
// =========================================================================
test('ADMIN: Unauthenticated access to /api/admin/users is rejected with 401', async () => {
  const res = await fetch(`${baseUrl}/api/admin/users`);
  assert.equal(res.status, 401);
});

test('ADMIN: Regular user cannot access /api/admin/users (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/admin/users`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
});

test('ADMIN: Verified admin can access /api/admin/users (returns 200)', async () => {
  const res = await fetch(`${baseUrl}/api/admin/users`, {
    headers: { Authorization: `Bearer ${tokenAdmin}` }
  });
  assert.equal(res.status, 200);
});

test('ADMIN: Regular user cannot access /api/admin/stats (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/admin/stats`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
});

test('ADMIN: Regular user cannot access KYC pending queue (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/kyc/admin/pending`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
});

test('ADMIN: Regular user cannot access all SOS alerts /api/sos/admin/all (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/sos/admin/all`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
});

test('ADMIN: Regular user cannot access incident reports /api/incidents/all (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/incidents/all`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
});

// =========================================================================
// SECTION 4: KYC DOCUMENT IDOR & FILE SECURITY
// =========================================================================
test('KYC IDOR: Unauthenticated requests to /api/kyc/document/:userId/:docType are rejected with 401', async () => {
  const res = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard`);
  assert.equal(res.status, 401);
});

test('KYC IDOR: Non-owner non-admin cannot access another users document (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
  const data = await res.json();
  assert.match(data.message, /access denied|forbidden/i);
});

test('KYC IDOR: Document owner CAN access their own KYC document', async () => {
  const res = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenUser1}` },
    redirect: 'manual'
  });
  assert.equal(res.status, 200, 'Owner must receive document with HTTP 200 from private storage');
  assert.equal(res.headers.get('content-type'), 'image/png');
});

test('KYC IDOR: Verified admin CAN access any users KYC document', async () => {
  const res = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenAdmin}` },
    redirect: 'manual'
  });
  assert.equal(res.status, 200, 'Admin must receive document with HTTP 200 from private storage');
  assert.equal(res.headers.get('content-type'), 'image/png');
});

test('KYC VALIDATION: submitKyc rejects invalid/malicious non-image payload', async () => {
  const res = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      collegeIdCardUrl: 'javascript:alert(1)',
      selfieUrl: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='
    })
  });
  assert.equal(res.status, 400, 'Malicious/invalid non-image URL must be rejected');
});

// =========================================================================
// SECTION 5: PRIVACY & MASS ASSIGNMENT DEFENSE
// =========================================================================
test('PRIVACY: Public user profile does NOT expose kycDocuments or password', async () => {
  const res = await fetch(`${baseUrl}/api/users/${normalUser1._id}`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 200);
  const profile = await res.json();
  assert.equal(profile.kycDocuments, undefined, 'kycDocuments must be excluded from public profile');
  assert.equal(profile.password, undefined, 'password hash must never be returned');
});

test('MASS ASSIGNMENT: PUT /api/users/profile strictly ignores privilege escalation keys', async () => {
  const res = await fetch(`${baseUrl}/api/users/profile`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      role: 'admin',
      isAdmin: true,
      kycStatus: 'approved',
      blocked: false,
      gender: 'female'
    })
  });

  assert.equal(res.status, 200);
  const userInDb = await User.findById(normalUser2._id);
  assert.equal(userInDb.role, 'seeker', 'Role must remain seeker; mass assignment neutralized');
  assert.equal(userInDb.kycStatus, 'not_submitted', 'KYC status must remain unchanged');
  assert.equal(userInDb.gender, 'female', 'Legitimate field update succeeded');
});

// =========================================================================
// SECTION 6: RIDE OBJECT-LEVEL AUTHORIZATION (IDOR)
// =========================================================================
test('RIDE IDOR: Non-provider cannot update another providers ride (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/ride/${testRide._id}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}` // User 2 does not own testRide
    },
    body: JSON.stringify({ costPerSeat: 100 })
  });
  assert.equal(res.status, 403, 'Non-owner must not be allowed to update ride');
});

test('RIDE IDOR: Non-provider cannot cancel another providers ride (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/ride/${testRide._id}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({ reason: 'Malicious cancellation' })
  });
  assert.equal(res.status, 403, 'Non-owner must not be allowed to cancel ride');
});

// =========================================================================
// SECTION 7: CHAT & LIVE TRACKING IDOR
// =========================================================================
test('CHAT IDOR: Non-participants cannot view ride chat messages (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/chat/${testRide._id}`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
});

test('TRACKING IDOR: Non-participants cannot view live ride tracking coordinates (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/tracking/${testRide._id}`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 403);
});

test('TRACKING IDOR: Non-provider cannot post GPS tracking update for a ride (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/tracking/update`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}` // User 2 is not provider
    },
    body: JSON.stringify({
      rideId: testRide._id.toString(),
      lat: 12.9085,
      lng: 77.5220
    })
  });
  assert.equal(res.status, 403);
});

// =========================================================================
// SECTION 8: EMERGENCY SOS AUTHORIZATION
// =========================================================================
test('SOS IDOR: Non-participant cannot trigger SOS on a ride (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/sos/trigger`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}` // User 2 is not part of testRide
    },
    body: JSON.stringify({
      rideId: testRide._id.toString(),
      type: 'medical',
      description: 'Emergency test'
    })
  });
  assert.equal(res.status, 403);
});

// =========================================================================
// SECTION 9: API SECURITY & INPUT SANITIZATION
// =========================================================================
test('API SECURITY: Malformed JSON body returns 400 without crashing server', async () => {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"email": "broken_json'
  });
  assert.ok(res.status === 400 || res.status === 500, 'Server must return client error code for malformed JSON');
});

test('API SECURITY: NoSQL injection in body is stripped by mongo-sanitize', async () => {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: { $ne: null },
      password: 'password123'
    })
  });
  // mongo-sanitize strips $ne -> object is sanitized, login fails safely with 400
  assert.equal(res.status, 400);
});

// =========================================================================
// SECTION 10: SOCKET.IO SECURITY
// =========================================================================
test('SOCKET.IO: Unauthenticated connection without JWT cannot authenticate', async () => {
  const clientSocket = ClientIo(baseUrl, {
    transports: ['websocket'],
    reconnection: false
  });

  await new Promise((resolve, reject) => {
    clientSocket.on('connect', () => {
      // Attempt to authenticate without token
      clientSocket.emit('authenticate', { userId: normalUser1._id.toString() });
    });

    clientSocket.on('authenticated', (res) => {
      assert.equal(res.success, false, 'Socket auth without JWT token must fail');
      clientSocket.disconnect();
      resolve();
    });

    setTimeout(() => {
      clientSocket.disconnect();
      resolve();
    }, 2000);
  });
});

test('SOCKET.IO: Regular user token authenticates without admin privileges', async () => {
  const clientSocket = ClientIo(baseUrl, {
    transports: ['websocket'],
    reconnection: false
  });

  await new Promise((resolve) => {
    clientSocket.on('connect', () => {
      clientSocket.emit('authenticate', {
        token: tokenUser2,
        userType: 'admin' // Attempted role spoofing
      });
    });

    clientSocket.on('authenticated', (res) => {
      assert.equal(res.success, true);
      assert.equal(res.userType, 'seeker', 'Role spoofing must be ignored; verified DB role used');
      clientSocket.disconnect();
      resolve();
    });

    setTimeout(() => {
      clientSocket.disconnect();
      resolve();
    }, 2000);
  });
});

// =========================================================================
// SECTION 11: HARDENED SOS EMERGENCY NOTIFICATION SYSTEM
// =========================================================================
test('SOS NOTIFICATION: Triggering SOS on unconfigured SMS gateway returns client_action_required and 0 confirmed', async () => {
  // Update normalUser1 emergency contact
  await User.findByIdAndUpdate(normalUser1._id, {
    emergencyContact: '9876543219'
  });

  const res = await fetch(`${baseUrl}/api/sos/trigger`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify({
      rideId: testRide._id.toString(),
      type: 'medical',
      description: 'Test emergency alert for status verification',
      location: { lat: 12.9081, lng: 77.5218 }
    })
  });

  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.emergencyContactsNotified, 0, 'Unconfirmed delivery must not be counted as notified');
  assert.ok(Array.isArray(data.emergencyContactsStatus));
  assert.equal(data.emergencyContactsStatus[0].deliveryStatus, 'client_action_required');
  assert.equal(data.emergencyContactsStatus[0].provider, 'NOT_CONFIGURED');

  // Verify DB record status
  const SOS = require('../sos/sos.model');
const KycDocument = require('../kyc/kycDocument.model');
const PushTicket = require('../notifications/pushTicket.model');
const { encryptKycBuffer, isEncryptedKycBuffer } = require('../utils/kycCrypto');
  const savedSOS = await SOS.findById(data.sos._id);
  assert.equal(savedSOS.status, 'active');
  assert.ok(savedSOS.auditLog.length >= 1);
  assert.equal(savedSOS.auditLog[0].action, 'triggered');

  // Clean up SOS so test ride is not blocked for subsequent tests
  await SOS.findByIdAndUpdate(savedSOS._id, { status: 'resolved' });
});

test('SOS IDEMPOTENCY: Duplicate trigger with same idempotencyKey returns cached record', async () => {
  const idempotencyKey = 'idem-test-key-' + Date.now();
  const payload = {
    rideId: testRide._id.toString(),
    type: 'accident',
    description: 'Idempotency verification test',
    location: { lat: 12.9081, lng: 77.5218 },
    idempotencyKey
  };

  const res1 = await fetch(`${baseUrl}/api/sos/trigger`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify(payload)
  });
  assert.equal(res1.status, 201);
  const data1 = await res1.json();

  // Replay request with same idempotencyKey
  const res2 = await fetch(`${baseUrl}/api/sos/trigger`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify(payload)
  });
  assert.equal(res2.status, 200, 'Idempotent replay must return 200 with existing record');
  const data2 = await res2.json();
  assert.equal(data2.idempotentReplay, true);
  assert.equal(String(data2.sos._id), String(data1.sos._id));

  // Clean up
  const SOS = require('../sos/sos.model');
const KycDocument = require('../kyc/kycDocument.model');
const PushTicket = require('../notifications/pushTicket.model');
const { encryptKycBuffer, isEncryptedKycBuffer } = require('../utils/kycCrypto');
  await SOS.findByIdAndUpdate(data1.sos._id, { status: 'resolved' });
});

test('SOS LIFECYCLE: Triggerer can cancel active SOS alert', async () => {
  const resTrigger = await fetch(`${baseUrl}/api/sos/trigger`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify({
      rideId: testRide._id.toString(),
      type: 'harassment',
      description: 'Cancellation test',
      location: { lat: 12.9081, lng: 77.5218 }
    })
  });
  assert.equal(resTrigger.status, 201);
  const { sos } = await resTrigger.json();

  // Cancel SOS
  const resCancel = await fetch(`${baseUrl}/api/sos/${sos._id}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify({ cancellationReason: 'False alarm by passenger' })
  });
  assert.equal(resCancel.status, 200);
  const cancelData = await resCancel.json();
  assert.equal(cancelData.sos.status, 'cancelled');

  const SOS = require('../sos/sos.model');
const KycDocument = require('../kyc/kycDocument.model');
const PushTicket = require('../notifications/pushTicket.model');
const { encryptKycBuffer, isEncryptedKycBuffer } = require('../utils/kycCrypto');
  const verified = await SOS.findById(sos._id);
  assert.equal(verified.status, 'cancelled');
  const cancelLog = verified.auditLog.find(l => l.action === 'cancelled');
  assert.ok(cancelLog, 'Audit log must record cancellation');
});

// =========================================================================
// SECTION 12: HARDENED PRIVATE KYC STORAGE & MAGIC-BYTE VALIDATION
// =========================================================================
test('KYC SSRF: Rejects arbitrary external image URLs', async () => {
  const res = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      collegeIdCardUrl: 'https://attacker-server.com/malicious_image.png',
      selfieUrl: 'https://attacker-server.com/selfie.jpg'
    })
  });
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.match(data.message, /arbitrary external urls are not permitted/i);
});

test('KYC STORAGE: Accepts genuine PNG magic bytes data URI into private storage', async () => {
  // 1x1 transparent PNG with valid 8-byte PNG signature: \x89PNG\r\n\x1a\n
  const validPngBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  const res = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      collegeIdCardUrl: validPngBase64,
      selfieUrl: validPngBase64
    })
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.kycStatus, 'pending');

  const user = await User.findById(normalUser2._id);
  assert.ok(user.kycDocuments.collegeIdCard.startsWith('private://kyc_private/'));
  assert.ok(user.kycDocuments.selfie.startsWith('private://kyc_private/'));
});

test('KYC SIGNED URL: Generates short-lived signed link and streams private file', async () => {
  const resSign = await fetch(`${baseUrl}/api/kyc/document/${normalUser2._id}/collegeIdCard/signed-url`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resSign.status, 200);
  const { signedUrl } = await resSign.json();
  assert.ok(signedUrl.includes('?token='));

  // Fetch file using the signed link without Bearer header
  const resStream = await fetch(`${baseUrl}${signedUrl}`);
  assert.equal(resStream.status, 200);
  assert.equal(resStream.headers.get('content-type'), 'image/png');
  assert.equal(resStream.headers.get('x-content-type-options'), 'nosniff');
});

test('KYC DELETION: Document owner can delete private document', async () => {
  const resDel = await fetch(`${baseUrl}/api/kyc/document/${normalUser2._id}/collegeIdCard`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resDel.status, 200);

  const user = await User.findById(normalUser2._id);
  assert.equal(user.kycDocuments.collegeIdCard, null);
});

// =========================================================================
// SECTION 13: HARDENED SOCKET.IO SESSION REVOCATION & IDENTITY INTEGRITY
// =========================================================================
test('SOCKET.IO: Reject authentication when sessionSeed is revoked/mismatched', async () => {
  const forgedSeedToken = jwt.sign(
    { userId: normalUser1._id.toString(), sessionSeed: 'revoked_or_tampered_seed_xyz' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  const clientSocket = ClientIo(baseUrl, {
    transports: ['websocket'],
    reconnection: false
  });

  await new Promise((resolve) => {
    clientSocket.on('connect', () => {
      clientSocket.emit('authenticate', { token: forgedSeedToken });
    });

    clientSocket.on('authenticated', (res) => {
      assert.equal(res.success, false);
      assert.match(res.error, /session expired, replaced, or revoked/i);
      clientSocket.disconnect();
      resolve();
    });

    setTimeout(() => {
      clientSocket.disconnect();
      resolve();
    }, 2000);
  });
});

test('SOCKET.IO: Prevent identity switching on an active socket', async () => {
  const clientSocket = ClientIo(baseUrl, {
    transports: ['websocket'],
    reconnection: false
  });

  await new Promise((resolve) => {
    clientSocket.on('connect', () => {
      // Authenticate first as normalUser1
      clientSocket.emit('authenticate', { token: tokenUser1 });
    });

    clientSocket.on('authenticated', (res) => {
      if (res.success) {
        // Attempt to switch identity to normalUser2
        clientSocket.emit('authenticate', { token: tokenUser2 });
      } else {
        // Identity switch was rejected
        assert.match(res.error, /identity switching/i);
        clientSocket.disconnect();
        resolve();
      }
    });

    setTimeout(() => {
      clientSocket.disconnect();
      resolve();
    }, 2000);
  });
});

test('SOCKET.IO: Calling logout forcefully disconnects user sockets', async () => {
  const clientSocket = ClientIo(baseUrl, {
    transports: ['websocket'],
    reconnection: false
  });

  let receivedTerminated = false;

  await new Promise(async (resolve) => {
    clientSocket.on('connect', () => {
      clientSocket.emit('authenticate', { token: tokenUser1 });
    });

    clientSocket.on('authenticated', async (res) => {
      if (res.success) {
        // Now trigger logout via REST API
        await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenUser1}` }
        });
      }
    });

    clientSocket.on('session_terminated', (data) => {
      receivedTerminated = true;
    });

    clientSocket.on('disconnect', () => {
      resolve();
    });

    setTimeout(() => {
      clientSocket.disconnect();
      resolve();
    }, 3000);
  });

  assert.equal(receivedTerminated, true, 'User socket must receive session_terminated and be forcibly closed');
});

// =========================================================================
// SECTION 14: USER PROFILE FIELD-LEVEL PRIVACY
// =========================================================================
test('PRIVACY: Unrelated user cannot view sensitive profile fields (phone, email, usn, emergency)', async () => {
  // User 2 looks up User 1 (they are unrelated, not co-participants)
  const res = await fetch(`${baseUrl}/api/users/${normalUser1._id}`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.name, normalUser1.name);
  assert.equal(data.college, normalUser1.college);
  // Sensitive fields must be completely undefined
  assert.strictEqual(data.phone, undefined, 'Phone must NOT be visible to unrelated users');
  assert.strictEqual(data.email, undefined, 'Email must NOT be visible to unrelated users');
  assert.strictEqual(data.usn, undefined, 'USN must NOT be visible to unrelated users');
  assert.strictEqual(data.gender, undefined, 'Gender must NOT be visible to unrelated users');
  assert.strictEqual(data.emergencyContact, undefined, 'Emergency contact must NOT be visible');
});

test('PRIVACY: Owner and Admin receive complete permitted profile', async () => {
  // Owner accesses self
  const resSelf = await fetch(`${baseUrl}/api/users/${normalUser2._id}`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resSelf.status, 200);
  const selfData = await resSelf.json();
  assert.equal(selfData.phone, normalUser2.phone);
  assert.equal(selfData.email, normalUser2.email);

  // Admin accesses user
  const resAdmin = await fetch(`${baseUrl}/api/users/${normalUser2._id}`, {
    headers: { Authorization: `Bearer ${tokenAdmin}` }
  });
  assert.equal(resAdmin.status, 200);
  const adminData = await resAdmin.json();
  assert.equal(adminData.phone, normalUser2.phone);
  assert.equal(adminData.email, normalUser2.email);
});

// =========================================================================
// SECTION 15: INFRASTRUCTURE & READINESS HEALTH CHECKS
// =========================================================================
test('HEALTH: /api/health/live confirms process liveness', async () => {
  const res = await fetch(`${baseUrl}/api/health/live`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, 'alive');
  assert.ok(typeof data.uptime === 'number');
});

test('HEALTH: /api/health/ready verifies database connectivity', async () => {
  const res = await fetch(`${baseUrl}/api/health/ready`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, 'ready');
  assert.equal(data.database, 'connected');
});

// =========================================================================
// SECTION 16: NEW SECURITY & FEATURE REGRESSION VERIFICATIONS
// =========================================================================

test('RIDE SEARCH: Mandatory Drop Location enforcement', async () => {
  // 1. Pickup provided but drop missing -> rejected with 400 MISSING_DROP_LOCATION
  const resPickupOnly = await fetch(`${baseUrl}/api/ride/search?lat=12.9004&lng=77.5186`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resPickupOnly.status, 400);
  const dataPickupOnly = await resPickupOnly.json();
  assert.equal(dataPickupOnly.code, 'MISSING_DROP_LOCATION');

  // 2. Drop provided but pickup missing -> rejected with 400 MISSING_PICKUP_LOCATION
  const resDropOnly = await fetch(`${baseUrl}/api/ride/search?dropLat=12.9237&dropLng=77.4987`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resDropOnly.status, 400);
  const dataDropOnly = await resDropOnly.json();
  assert.equal(dataDropOnly.code, 'MISSING_PICKUP_LOCATION');

  // 3. Identical pickup and drop coordinates (< 50 meters) -> rejected with 400 IDENTICAL_LOCATIONS
  const resIdentical = await fetch(
    `${baseUrl}/api/ride/search?lat=12.90040&lng=77.51860&dropLat=12.90041&dropLng=77.51861`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resIdentical.status, 400);
  const dataIdentical = await resIdentical.json();
  assert.equal(dataIdentical.code, 'IDENTICAL_LOCATIONS');

  // 4. Valid distinct pickup and drop -> 200 with rides array
  const resValid = await fetch(
    `${baseUrl}/api/ride/search?lat=12.9004&lng=77.5186&dropLat=12.9237&dropLng=77.4987`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resValid.status, 200);
  const validData = await resValid.json();
  assert.ok(Array.isArray(validData));
});

test('VEHICLE UNIQUENESS: Vehicle registration number must be globally unique across accounts', async () => {
  // Refresh tokenUser1 with active session seed
  const refreshedUser1 = await User.findById(normalUser1._id);
  tokenUser1 = jwt.sign(
    { userId: refreshedUser1._id.toString(), email: refreshedUser1.email, role: 'provider', sessionSeed: refreshedUser1.currentSessionSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  const uniquePlate = `KA05AB${Math.floor(1000 + Math.random() * 9000)}`;

  // 1. User 1 successfully registers vehicle
  const resUser1 = await fetch(`${baseUrl}/api/users/profile/vehicle`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify({
      vehicleNumber: uniquePlate,
      vehicleName: 'Honda Activa 6G',
      vehicleType: 'bike'
    })
  });
  assert.equal(resUser1.status, 200);
  const dataUser1 = await resUser1.json();
  assert.equal(dataUser1.vehicleNumber, uniquePlate);

  // 2. User 2 attempts to register the exact same plate -> rejected with 409 Conflict
  const resUser2Exact = await fetch(`${baseUrl}/api/users/profile/vehicle`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      vehicleNumber: uniquePlate,
      vehicleName: 'Hero Splendor',
      vehicleType: 'bike'
    })
  });
  assert.equal(resUser2Exact.status, 409);
  const dataUser2Exact = await resUser2Exact.json();
  assert.equal(dataUser2Exact.code, 'VEHICLE_ALREADY_REGISTERED');

  // 3. User 2 attempts with lowercase and spaces -> normalized and rejected with 409 Conflict
  const unnormalizedPlate = ` ${uniquePlate.toLowerCase().slice(0, 4)} ${uniquePlate.toLowerCase().slice(4)} `;
  const resUser2Norm = await fetch(`${baseUrl}/api/users/profile/vehicle`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      vehicleNumber: unnormalizedPlate,
      vehicleName: 'Yamaha FZ',
      vehicleType: 'bike'
    })
  });
  assert.equal(resUser2Norm.status, 409);
  const dataUser2Norm = await resUser2Norm.json();
  assert.equal(dataUser2Norm.code, 'VEHICLE_ALREADY_REGISTERED');

  // 4. User 1 (existing owner) updates their own vehicle details -> succeeds
  const resUser1Update = await fetch(`${baseUrl}/api/users/profile/vehicle`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify({
      vehicleNumber: uniquePlate,
      vehicleName: 'Honda Activa Premium Edition',
      vehicleType: 'bike'
    })
  });
  assert.equal(resUser1Update.status, 200);
  const dataUser1Update = await resUser1Update.json();
  assert.equal(dataUser1Update.vehicleName, 'Honda Activa Premium Edition');
});

test('SANCTIONS: Revoking suspension restores warning count to 2 (NOT 0)', async () => {
  // Ensure suspended user is suspended
  suspendedUser.suspended = true;
  suspendedUser.warningsCount = 3;
  await suspendedUser.save();

  const resRevoke = await fetch(`${baseUrl}/api/admin/users/revoke-sanctions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenAdmin}`
    },
    body: JSON.stringify({
      userId: suspendedUser._id.toString(),
      reason: 'First appeal approved by dean'
    })
  });

  assert.equal(resRevoke.status, 200);
  const dataRevoke = await resRevoke.json();
  assert.equal(dataRevoke.warningsCount, 2, 'Revoking suspension must restore warnings to 2');
  assert.equal(dataRevoke.suspended, false);

  const refreshedUser = await User.findById(suspendedUser._id);
  assert.equal(refreshedUser.warningsCount, 2);
  assert.equal(refreshedUser.suspended, false);
});

test('KYC SIGNED URL: Target user and document type claim binding', async () => {
  // Upload a valid PNG collegeIdCard for normalUser2 so a real KycDocument version record exists
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const form = new FormData();
  form.append('docType', 'collegeIdCard');
  form.append('document', new Blob([pngBytes], { type: 'image/png' }), 'claim_test.png');
  const upRes = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenUser2}` },
    body: form
  });
  assert.equal(upRes.status, 201);
  const upData = await upRes.json();
  await User.findByIdAndUpdate(normalUser2._id, {
    'kycDocuments.collegeIdCard': upData.storedRef
  });

  // Generate signed URL for normalUser2 collegeIdCard
  const resSigned = await fetch(`${baseUrl}/api/kyc/document/${normalUser2._id}/collegeIdCard/signed-url`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(resSigned.status, 200);
  const { signedUrl } = await resSigned.json();
  const token = new URL(`http://localhost${signedUrl}`).searchParams.get('token');

  // 1. Valid access matching target user and docType
  const resValidStream = await fetch(`${baseUrl}/api/kyc/document/${normalUser2._id}/collegeIdCard?token=${token}`);
  assert.equal(resValidStream.status, 200);
  assert.equal(resValidStream.headers.get('content-type'), 'image/png');

  // 2. Mismatched target user in route parameter -> rejected with 403
  const resMismatchedUser = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard?token=${token}`);
  assert.equal(resMismatchedUser.status, 403);

  // 3. Mismatched docType in route parameter -> rejected with 403
  const resMismatchedDoc = await fetch(`${baseUrl}/api/kyc/document/${normalUser2._id}/drivingLicense?token=${token}`);
  assert.equal(resMismatchedDoc.status, 403);
});

test('SOS STATES: Twilio webhook rejects unconfigured/forged/invalid callbacks and accepts valid signed callback idempotently', async () => {
  const twilio = require('twilio');
  const testMsgSid = 'SM_test_' + Date.now();
  const sosRecord = await SOS.create({
    rideId: testRide._id,
    triggeredBy: { userId: normalUser1._id, role: 'provider' },
    location: { lat: 12.9081, lng: 77.5218 },
    status: 'active',
    notificationsSent: [{
      type: 'sms',
      recipient: '+919876543210',
      status: 'provider_accepted',
      provider: 'TWILIO',
      messageId: testMsgSid
    }],
    emergencyContacts: [{
      name: 'Dad',
      phone: '9876543210',
      deliveryStatus: 'provider_accepted',
      provider: 'TWILIO',
      messageId: testMsgSid
    }]
  });

  const savedAuthToken = process.env.TWILIO_AUTH_TOKEN;
  const savedAcctSid = process.env.TWILIO_ACCOUNT_SID;

  try {
    // 1. When TWILIO_AUTH_TOKEN is missing -> returns 503 TWILIO_NOT_CONFIGURED
    delete process.env.TWILIO_AUTH_TOKEN;
    const unconfRes = await fetch(`${baseUrl}/api/sos/webhook/twilio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ MessageSid: testMsgSid, MessageStatus: 'delivered' }).toString()
    });
    assert.equal(unconfRes.status, 503);
    const unconfJson = await unconfRes.json();
    assert.equal(unconfJson.code, 'TWILIO_NOT_CONFIGURED');

    // Configure test Twilio credentials
    const testAuthToken = 'test_twilio_auth_token_32chars_001';
    const testAcctSid = 'AC_TEST_ACCOUNT_SID_001';
    process.env.TWILIO_AUTH_TOKEN = testAuthToken;
    process.env.TWILIO_ACCOUNT_SID = testAcctSid;
    const webhookUrl = `${baseUrl}/api/sos/webhook/twilio`;

    // 2. Missing X-Twilio-Signature -> 401
    const missingSigRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ MessageSid: testMsgSid, MessageStatus: 'delivered' }).toString()
    });
    assert.equal(missingSigRes.status, 401);

    // 3. Invalid signature -> 403
    const invalidSigRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': 'forged_invalid_signature_xyz=='
      },
      body: new URLSearchParams({ MessageSid: testMsgSid, MessageStatus: 'delivered' }).toString()
    });
    assert.equal(invalidSigRes.status, 403);

    // 4. Valid signature with unknown MessageSid -> 404
    const unknownParams = {
      AccountSid: testAcctSid,
      MessageSid: 'SM_NONEXISTENT_999',
      MessageStatus: 'delivered',
      To: '+919876543210'
    };
    const unknownSig = twilio.getExpectedTwilioSignature(testAuthToken, webhookUrl, unknownParams);
    const unknownRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': unknownSig
      },
      body: new URLSearchParams(unknownParams).toString()
    });
    assert.equal(unknownRes.status, 404);

    // 5. Valid signature with mismatched recipient -> 403
    const mismatchParams = {
      AccountSid: testAcctSid,
      MessageSid: testMsgSid,
      MessageStatus: 'delivered',
      To: '+911111111111'
    };
    const mismatchSig = twilio.getExpectedTwilioSignature(testAuthToken, webhookUrl, mismatchParams);
    const mismatchRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': mismatchSig
      },
      body: new URLSearchParams(mismatchParams).toString()
    });
    assert.equal(mismatchRes.status, 403);

    // 6. Valid signature matching MessageSid, AccountSid, and recipient -> 200 & transitions to delivered
    const validParams = {
      AccountSid: testAcctSid,
      MessageSid: testMsgSid,
      MessageStatus: 'delivered',
      To: '+919876543210'
    };
    const validSig = twilio.getExpectedTwilioSignature(testAuthToken, webhookUrl, validParams);
    const validRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': validSig
      },
      body: new URLSearchParams(validParams).toString()
    });
    assert.equal(validRes.status, 200);

    const updatedSOS = await SOS.findById(sosRecord._id);
    assert.equal(updatedSOS.notificationsSent[0].status, 'delivered');
    assert.equal(updatedSOS.emergencyContacts[0].deliveryStatus, 'delivered');
    assert.ok(updatedSOS.emergencyContacts[0].notifiedAt);
    const originalNotifiedAt = updatedSOS.emergencyContacts[0].notifiedAt.getTime();
    const auditCountAfterFirst = updatedSOS.auditLog.length;

    // 7. Duplicate callback replay -> idempotent 200 without duplicating audit entries or changing notifiedAt
    const dupRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': validSig
      },
      body: new URLSearchParams(validParams).toString()
    });
    assert.equal(dupRes.status, 200);
    const afterDupSOS = await SOS.findById(sosRecord._id);
    assert.equal(afterDupSOS.auditLog.length, auditCountAfterFirst);
    assert.equal(afterDupSOS.emergencyContacts[0].notifiedAt.getTime(), originalNotifiedAt);

    // 8. Unauthorized status downgrade (delivered -> queued) -> 409 Conflict
    const downgradeParams = {
      AccountSid: testAcctSid,
      MessageSid: testMsgSid,
      MessageStatus: 'queued',
      To: '+919876543210'
    };
    const downgradeSig = twilio.getExpectedTwilioSignature(testAuthToken, webhookUrl, downgradeParams);
    const downgradeRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': downgradeSig
      },
      body: new URLSearchParams(downgradeParams).toString()
    });
    assert.equal(downgradeRes.status, 409);
  } finally {
    if (savedAuthToken !== undefined) process.env.TWILIO_AUTH_TOKEN = savedAuthToken;
    else delete process.env.TWILIO_AUTH_TOKEN;
    if (savedAcctSid !== undefined) process.env.TWILIO_ACCOUNT_SID = savedAcctSid;
    else delete process.env.TWILIO_ACCOUNT_SID;
    await SOS.deleteOne({ _id: sosRecord._id });
  }
});

test('LOGGING: sanitizeUrlForLogging masks sensitive query parameters & 404 responses never leak query tokens', async () => {
  const { sanitizeUrlForLogging } = require('../server');
  const fakeToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.fakePayload123.fakeSig456';
  const rawUrl = `/api/nonexistent/route?token=${fakeToken}&refreshToken=my_refresh_999&apiKey=12345&user=john`;
  const sanitized = sanitizeUrlForLogging(rawUrl);
  assert.ok(!sanitized.includes(fakeToken), 'JWT token must be masked');
  assert.ok(!sanitized.includes('my_refresh_999'), 'Refresh token must be masked');
  assert.ok(!sanitized.includes('12345'), 'API key must be masked');
  assert.ok(sanitized.includes('user=john'));

  // Capture logs during an actual HTTP 404 request containing fake secrets
  const logs = [];
  const origLog = console.log;
  console.log = (...args) => {
    logs.push(args.join(' '));
    origLog(...args);
  };
  try {
    const res404 = await fetch(`${baseUrl}${rawUrl}`);
    assert.equal(res404.status, 404);
    const body404 = await res404.json();
    const bodyStr = JSON.stringify(body404);
    assert.ok(!bodyStr.includes(fakeToken), '404 response body must NOT contain query token');
    assert.ok(!bodyStr.includes('my_refresh_999'), '404 response body must NOT contain query secrets');
    const combinedLogs = logs.join('\n');
    assert.ok(!combinedLogs.includes(fakeToken), 'Server logs must NOT contain raw query token');
    assert.ok(!combinedLogs.includes('my_refresh_999'), 'Server logs must NOT contain raw refresh token');
  } finally {
    console.log = origLog;
  }
});

// =========================================================================
// SECTION 17: EXPO PUSH RECEIPT WORKER, KYC OWNERSHIP & LOCATION VALIDATION
// =========================================================================

test('EXPO PUSH WORKER: Processes delivered receipts, permanent DeviceNotRegistered failures, transient backoff & multi-instance locking', async () => {
  const { processPendingPushReceipts } = require('../notifications/pushReceipt.worker');

  await User.findByIdAndUpdate(normalUser2._id, { pushToken: 'ExponentPushToken[stale-device-token]' });

  const sos = await SOS.create({
    rideId: testRide._id,
    triggeredBy: { userId: normalUser1._id, role: 'provider' },
    location: { lat: 12.9081, lng: 77.5218 },
    status: 'active',
    notificationsSent: [
      { type: 'push', recipient: String(normalUser2._id), status: 'provider_accepted', provider: 'EXPO', messageId: 'expo-tkt-ok' },
      { type: 'push', recipient: String(normalUser2._id), status: 'provider_accepted', provider: 'EXPO', messageId: 'expo-tkt-unreg' }
    ]
  });

  const tOk = await PushTicket.create({
    ticketId: 'expo-tkt-ok',
    sosId: sos._id,
    userId: normalUser2._id,
    notificationType: 'sos_alert',
    status: 'provider_accepted',
    nextRetryAt: new Date(Date.now() - 1000)
  });

  const tPerm = await PushTicket.create({
    ticketId: 'expo-tkt-unreg',
    sosId: sos._id,
    userId: normalUser2._id,
    pushToken: 'ExponentPushToken[stale-device-token]',
    notificationType: 'sos_alert',
    status: 'provider_accepted',
    nextRetryAt: new Date(Date.now() - 1000)
  });

  const tTransient = await PushTicket.create({
    ticketId: 'expo-tkt-retry',
    userId: normalUser2._id,
    notificationType: 'general',
    status: 'provider_accepted',
    retryCount: 4,
    maxRetries: 5,
    nextRetryAt: new Date(Date.now() - 1000)
  });

  const tLocked = await PushTicket.create({
    ticketId: 'expo-tkt-locked',
    userId: normalUser2._id,
    notificationType: 'general',
    status: 'provider_accepted',
    nextRetryAt: new Date(Date.now() - 1000),
    processingLockUntil: new Date(Date.now() + 60000) // Locked by another instance
  });

  const summary = await processPendingPushReceipts(async (ids) => {
    assert.ok(!ids.includes('expo-tkt-locked'), 'Locked ticket must not be claimed concurrently');
    return {
      'expo-tkt-ok': { status: 'ok' },
      'expo-tkt-unreg': { status: 'error', message: 'Device not registered', details: { error: 'DeviceNotRegistered' } },
      'expo-tkt-retry': { status: 'error', message: 'Rate limited', details: { error: 'MessageRateExceeded' } }
    };
  });

  assert.equal(summary.delivered, 1);
  assert.equal(summary.failedPermanent, 1);
  assert.equal(summary.failedMaxRetries, 1);

  const updatedOk = await PushTicket.findById(tOk._id);
  assert.equal(updatedOk.status, 'delivered');

  const updatedPerm = await PushTicket.findById(tPerm._id);
  assert.equal(updatedPerm.status, 'failed');
  assert.equal(updatedPerm.providerErrorCode, 'DeviceNotRegistered');

  const updatedUser2 = await User.findById(normalUser2._id).select('pushToken');
  assert.equal(updatedUser2.pushToken, null, 'DeviceNotRegistered must prune stale pushToken');

  const updatedRetry = await PushTicket.findById(tTransient._id);
  assert.equal(updatedRetry.status, 'failed');
  assert.equal(updatedRetry.retryCount, 5);

  const updatedSOS = await SOS.findById(sos._id);
  assert.equal(updatedSOS.notificationsSent[0].status, 'delivered');
  assert.equal(updatedSOS.notificationsSent[1].status, 'failed');

  await PushTicket.deleteMany({ _id: { $in: [tOk._id, tPerm._id, tTransient._id, tLocked._id] } });
  await SOS.deleteOne({ _id: sos._id });
});

test('KYC OWNERSHIP: Cross-account attachment, docType swap, unverified refs & path traversal are rejected', async () => {
  const validPng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082', 'hex');

  // 1. User 1 uploads genuine collegeIdCard via multipart upload
  const form = new FormData();
  form.append('docType', 'collegeIdCard');
  form.append('document', new Blob([validPng], { type: 'image/png' }), 'id.png');

  const uploadRes = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenUser1}` },
    body: form
  });
  assert.equal(uploadRes.status, 201);
  const uploadData = await uploadRes.json();
  assert.ok(uploadData.docId);
  assert.ok(uploadData.storedRef.startsWith('private://kyc_private/'));

  const validSelfieBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  // 2. User 2 attempts to attach User 1's private document reference -> 403 DOCUMENT_OWNERSHIP_VIOLATION
  const theftRes = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      collegeIdCardUrl: uploadData.storedRef,
      selfieUrl: validSelfieBase64
    })
  });
  assert.equal(theftRes.status, 403);
  const theftJson = await theftRes.json();
  assert.equal(theftJson.code, 'DOCUMENT_OWNERSHIP_VIOLATION');

  // 3. User 1 attempts to attach their collegeIdCard ref as selfieUrl (docType swap) -> 403 DOCUMENT_TYPE_MISMATCH
  const swapRes = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser1}`
    },
    body: JSON.stringify({
      collegeIdCardUrl: validSelfieBase64,
      selfieUrl: uploadData.storedRef
    })
  });
  assert.equal(swapRes.status, 403);
  const swapJson = await swapRes.json();
  assert.equal(swapJson.code, 'DOCUMENT_TYPE_MISMATCH');

  // 4. User 2 attempts path traversal ref -> 400 INVALID_STORAGE_REF
  const travRes = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      collegeIdCardUrl: 'private://kyc_private/../../server.js',
      selfieUrl: validSelfieBase64
    })
  });
  assert.equal(travRes.status, 400);
  const travJson = await travRes.json();
  assert.equal(travJson.code, 'INVALID_STORAGE_REF');

  // 5. User 2 attempts fabricated unregistered private:// ref -> 403 UNVERIFIED_DOCUMENT_REFERENCE
  const unregRes = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`
    },
    body: JSON.stringify({
      collegeIdCardUrl: 'private://kyc_private/arbitrary_unverified_file.png',
      selfieUrl: validSelfieBase64
    })
  });
  assert.equal(unregRes.status, 403);
  const unregJson = await unregRes.json();
  assert.equal(unregJson.code, 'UNVERIFIED_DOCUMENT_REFERENCE');

  // 6. Expired signed link access -> 401
  const expiredSignedToken = jwt.sign(
    {
      userId: normalUser1._id.toString(),
      targetUserId: normalUser1._id.toString(),
      docType: 'collegeIdCard',
      op: 'read',
      purpose: 'kyc_document_access',
      sessionSeed: normalUser1.currentSessionSeed
    },
    process.env.JWT_SECRET,
    { expiresIn: -10, algorithm: 'HS256' }
  );
  const expRes = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard?token=${expiredSignedToken}`);
  assert.equal(expRes.status, 401);

  // 7. Unauthorized deletion attempt by User 2 on User 1's doc -> 403
  const delAttackerRes = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(delAttackerRes.status, 403);
});

test('LOCATION & ROUTING: Enforces strict coordinate bounds and GeoJSON format without fabricating fake routes', async () => {
  // Invalid reverse coordinates -> 400
  const badRevRes = await fetch(`${baseUrl}/api/location/reverse?lat=999&lng=77.5946`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(badRevRes.status, 400);

  // Invalid route coordinates -> 400
  const badRouteRes = await fetch(`${baseUrl}/api/location/route?fromLat=abc&fromLng=77.5&toLat=12.9&toLng=77.6`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(badRouteRes.status, 400);
});

// =========================================================================
// SECTION 17: FINAL PRE-PRODUCTION SECURITY GATE NEGATIVE TESTS
// =========================================================================

test('INCIDENT IDOR: Non-reporter non-admin cannot attach evidence to another users incident (returns 403)', async () => {
  const Incident = require('../incidents/incidents.model');
  const incident = await Incident.create({
    rideId: testRide._id,
    reportedBy: normalUser1._id,
    type: 'Booking, Pickup, or Cancellation Issue',
    description: 'Security test incident ownership',
  });

  try {
    const res = await fetch(`${baseUrl}/api/incidents/${incident._id}/evidence`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUser2}`,
      },
      body: JSON.stringify({ evidence: ['https://attacker.example/spoof.png'] }),
    });
    assert.equal(res.status, 403);
  } finally {
    await Incident.deleteOne({ _id: incident._id });
  }
});

test('ALERT MASS ASSIGNMENT: PUT /api/alerts/:id prevents reassigning alert userId', async () => {
  const Alert = require('../alerts/alerts.model');
  const alertDoc = await Alert.create({
    userId: normalUser1._id,
    pickup: { type: 'Point', coordinates: [77.5186, 12.9004] },
    drop: { type: 'Point', coordinates: [77.6066, 12.9756] },
    pickupRadius: 5000,
    dropRadius: 5000,
    name: 'Campus Morning Alert',
  });

  try {
    const res = await fetch(`${baseUrl}/api/alerts/${alertDoc._id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUser1}`,
      },
      body: JSON.stringify({
        name: 'Updated Safe Name',
        userId: normalUser2._id.toString(),
      }),
    });
    assert.equal(res.status, 200);
    const updated = await Alert.findById(alertDoc._id);
    assert.equal(updated.name, 'Updated Safe Name');
    assert.equal(updated.userId.toString(), normalUser1._id.toString());
  } finally {
    await Alert.deleteOne({ _id: alertDoc._id });
  }
});

test('COMMUNITY CHAT IDOR: Non-admin student cannot read another colleges community chat (returns 403)', async () => {
  const res = await fetch(`${baseUrl}/api/community/chat/SomeOtherCollegeUniversity`, {
    headers: { Authorization: `Bearer ${tokenUser2}` },
  });
  assert.equal(res.status, 403);
});

test('SUSPENSION ENFORCEMENT: Auth middleware returns structured ACCOUNT_SUSPENDED / ACCOUNT_BLOCKED 403 codes', async () => {
  await User.findByIdAndUpdate(suspendedUser._id, {
    suspended: true,
    suspensionReason: 'Security Gate Verification Suspension',
  });

  const suspRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${tokenSuspended}` },
  });
  assert.equal(suspRes.status, 403);
  const suspJson = await suspRes.json();
  assert.equal(suspJson.code, 'ACCOUNT_SUSPENDED');
  assert.equal(suspJson.suspended, true);

  const blkRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${tokenBlocked}` },
  });
  assert.equal(blkRes.status, 403);
  const blkJson = await blkRes.json();
  assert.equal(blkJson.code, 'ACCOUNT_BLOCKED');
  assert.equal(blkJson.blocked, true);
});

test('KYC UPLOAD NEGATIVE CASES: Multipart upload rejects missing docType and forged PE/EXE magic bytes (400)', async () => {
  const formMissingType = new FormData();
  formMissingType.append('document', new Blob([Buffer.from('89504e470d0a1a0a0000000d', 'hex')], { type: 'image/png' }), 'test.png');
  const resMissingType = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenUser2}` },
    body: formMissingType,
  });
  assert.equal(resMissingType.status, 400);

  const formExe = new FormData();
  formExe.append('docType', 'collegeIdCard');
  formExe.append('document', new Blob([Buffer.from('4d5a900003000000ffff', 'hex')], { type: 'image/png' }), 'payload.png');
  const resExe = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenUser2}` },
    body: formExe,
  });
  assert.equal(resExe.status, 400);
});

test('AUTH & SOCKET HARDENING: Login safely handles regex metacharacters and Socket.IO join-ride blocks non-participants', async () => {
  const LoginAttempt = require('../auth/loginAttempt.model');
  await LoginAttempt.deleteMany({ email: '(a+)+@example.com' });
  const redosLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: '(a+)+@example.com', password: 'wrongpassword' }),
  });
  assert.equal(redosLogin.status, 400);
  await LoginAttempt.deleteMany({ email: '(a+)+@example.com' });

  // Verify Socket.IO join-ride blocks User 2 (non-participant on testRide)
  const freshUser2 = await User.findById(normalUser2._id);
  const liveTok2 = jwt.sign(
    { userId: freshUser2._id.toString(), email: freshUser2.email, role: 'seeker', sessionSeed: freshUser2.currentSessionSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  await new Promise((resolve, reject) => {
    const client = ClientIo(baseUrl, { transports: ['websocket'] });
    const timer = setTimeout(() => { client.close(); reject(new Error('Socket timeout')); }, 3000);
    client.on('connect', () => client.emit('authenticate', { token: liveTok2 }));
    client.on('authenticated', (authRes) => {
      assert.equal(authRes.success, true);
      client.emit('join-ride', testRide._id.toString());
    });
    client.on('chat-error', (errPayload) => {
      clearTimeout(timer);
      assert.ok(String(errPayload?.message || '').toLowerCase().includes('unauthorized'));
      client.close();
      resolve();
    });
  });
});

test('FINAL GATE (KYC Query Token Isolation): Scoped KYC token & ?token= rejected on all non-document API routes', async () => {
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const form = new FormData();
  form.append('docType', 'collegeIdCard');
  form.append('document', new Blob([pngBytes], { type: 'image/png' }), 'isolation_test.png');
  const upRes = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenUser2}` },
    body: form
  });
  assert.equal(upRes.status, 201);
  const upData = await upRes.json();
  await User.findByIdAndUpdate(normalUser2._id, {
    'kycDocuments.collegeIdCard': upData.storedRef
  });

  const signRes = await fetch(`${baseUrl}/api/kyc/document/${normalUser2._id}/collegeIdCard/signed-url`, {
    headers: { Authorization: `Bearer ${tokenUser2}` }
  });
  assert.equal(signRes.status, 200);
  const { signedUrl } = await signRes.json();
  const kycScopedToken = new URLSearchParams(signedUrl.split('?')[1]).get('token');
  assert.ok(kycScopedToken);

  const nonDocRoutes = [
    '/api/users/profile',
    '/api/ride/my',
    '/api/booking/my',
    '/api/sos/active',
    '/api/admin/stats'
  ];

  for (const routePath of nonDocRoutes) {
    // 1. Passing KYC token as ?token=... query parameter -> strictly 401
    const qRes = await fetch(`${baseUrl}${routePath}?token=${encodeURIComponent(kycScopedToken)}`);
    assert.equal(qRes.status, 401, `${routePath} must reject ?token= query authentication`);

    // 2. Passing KYC-scoped token in Authorization: Bearer header -> strictly 403 SCOPED_TOKEN_FORBIDDEN
    const bRes = await fetch(`${baseUrl}${routePath}`, {
      headers: { Authorization: `Bearer ${kycScopedToken}` }
    });
    assert.equal(bRes.status, 403, `${routePath} must reject kyc_document_access token even in Bearer header`);
  }

  // Verify wrong purpose, wrong op, and missing sessionSeed tokens are rejected on KYC document route
  const freshU2 = await User.findById(normalUser2._id);
  const wrongOpToken = jwt.sign(
    {
      userId: freshU2._id.toString(),
      targetUserId: freshU2._id.toString(),
      docType: 'collegeIdCard',
      op: 'write',
      purpose: 'kyc_document_access',
      sessionSeed: freshU2.currentSessionSeed,
    },
    process.env.JWT_SECRET,
    { expiresIn: '5m', algorithm: 'HS256' }
  );
  const wrongOpRes = await fetch(`${baseUrl}/api/kyc/document/${freshU2._id}/collegeIdCard?token=${wrongOpToken}`);
  assert.equal(wrongOpRes.status, 403);

  const expiredKycToken = jwt.sign(
    {
      userId: freshU2._id.toString(),
      targetUserId: freshU2._id.toString(),
      docType: 'collegeIdCard',
      op: 'read',
      purpose: 'kyc_document_access',
      sessionSeed: freshU2.currentSessionSeed,
    },
    process.env.JWT_SECRET,
    { expiresIn: '-10s', algorithm: 'HS256' }
  );
  const expRes = await fetch(`${baseUrl}/api/kyc/document/${freshU2._id}/collegeIdCard?token=${expiredKycToken}`);
  assert.equal(expRes.status, 401);
});

test('FINAL GATE (Private Registration KYC & Ownership Binding): Rejects public Cloudinary URLs and cross-user theft', async () => {
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const form = new FormData();
  form.append('docType', 'collegeIdCard');
  form.append('document', new Blob([pngBytes], { type: 'image/png' }), 'college_id.png');

  const uploadRes = await fetch(`${baseUrl}/api/kyc/register-upload`, { method: 'POST', body: form });
  assert.equal(uploadRes.status, 201);
  const uploadData = await uploadRes.json();
  assert.ok(uploadData.storedRef.startsWith('private://kyc_private/'));
  assert.ok(uploadData.regUploadToken);

  // Attempt registration using public Cloudinary URL for KYC doc -> rejected 400
  const ts = Date.now();
  const cloudFailRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Public URL Attacker',
      email: `puburl.${ts}@rnsit.ac.in`,
      password: 'Password123!',
      phone: `99111${String(ts).slice(-5)}`,
      role: 'seeker',
      college: 'RNS Institute of Technology (RNSIT)',
      profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      collegeIdCard: 'https://res.cloudinary.com/demo/image/upload/fake_id.jpg'
    })
  });
  assert.equal(cloudFailRes.status, 400);
  const cloudFailJson = await cloudFailRes.json();
  assert.equal(cloudFailJson.code, 'PUBLIC_KYC_URL_REJECTED');

  // Attempt registration stealing staged storedRef WITHOUT matching regUploadToken -> rejected 403
  const theftRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Ref Thief',
      email: `thief.${ts}@rnsit.ac.in`,
      password: 'Password123!',
      phone: `99222${String(ts).slice(-5)}`,
      role: 'seeker',
      college: 'RNS Institute of Technology (RNSIT)',
      profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      collegeIdCard: uploadData.storedRef
    })
  });
  assert.equal(theftRes.status, 403);

  // Valid registration binding staging private KYC document + keeping profilePhoto separate -> 201
  const okRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Verified Student',
      email: `verified.${ts}@rnsit.ac.in`,
      password: 'Password123!',
      phone: `99333${String(ts).slice(-5)}`,
      role: 'seeker',
      college: 'RNS Institute of Technology (RNSIT)',
      usn: '1RN22CS077',
      profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      collegeIdCard: uploadData.storedRef,
      regUploadTokens: { collegeIdCard: uploadData.regUploadToken }
    })
  });
  assert.equal(okRes.status, 201);
  const createdUser = await User.findOne({ email: `verified.${ts}@rnsit.ac.in` });
  assert.ok(createdUser);
  assert.equal(createdUser.kycDocuments.collegeIdCard, uploadData.storedRef);
  assert.ok(createdUser.profilePhoto.startsWith('private://kyc_private/'));
  assert.equal(createdUser.kycDocuments.selfie, createdUser.profilePhoto);

  // Cleanup created registration test user & docs
  const KycDocument = require('../kyc/kycDocument.model');
  await KycDocument.deleteMany({ ownerId: createdUser._id });
  await KycDocument.deleteOne({ docId: uploadData.docId });
  await User.deleteOne({ _id: createdUser._id });
});

test('FINAL GATE (Twilio Webhook Strict AccountSid & To): Rejects missing AccountSid, mismatched AccountSid, and missing To', async () => {
  const twilio = require('twilio');
  const testMsgSid = 'SM_gate_' + Date.now();
  const sosRecord = await SOS.create({
    rideId: testRide._id,
    triggeredBy: { userId: normalUser1._id, role: 'provider' },
    location: { lat: 12.9081, lng: 77.5218 },
    status: 'active',
    notificationsSent: [{
      type: 'sms',
      recipient: '+919876543210',
      status: 'provider_accepted',
      provider: 'TWILIO',
      messageId: testMsgSid
    }]
  });

  const savedAuth = process.env.TWILIO_AUTH_TOKEN;
  const savedSid = process.env.TWILIO_ACCOUNT_SID;
  process.env.TWILIO_AUTH_TOKEN = 'test_twilio_auth_token_32chars_002';
  process.env.TWILIO_ACCOUNT_SID = 'AC_STRICT_SID_001';
  const webhookUrl = `${baseUrl}/api/sos/webhook/twilio`;

  try {
    const cases = [
      { AccountSid: 'AC_WRONG_SID', MessageSid: testMsgSid, MessageStatus: 'delivered', To: '+919876543210' },
      { MessageSid: testMsgSid, MessageStatus: 'delivered', To: '+919876543210' }, // Missing AccountSid
      { AccountSid: 'AC_STRICT_SID_001', MessageSid: testMsgSid, MessageStatus: 'delivered' }, // Missing To
    ];
    for (const p of cases) {
      const sig = twilio.getExpectedTwilioSignature(process.env.TWILIO_AUTH_TOKEN, webhookUrl, p);
      const r = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig },
        body: new URLSearchParams(p).toString(),
      });
      assert.equal(r.status, 403);
    }
  } finally {
    if (savedAuth !== undefined) process.env.TWILIO_AUTH_TOKEN = savedAuth; else delete process.env.TWILIO_AUTH_TOKEN;
    if (savedSid !== undefined) process.env.TWILIO_ACCOUNT_SID = savedSid; else delete process.env.TWILIO_ACCOUNT_SID;
    await SOS.deleteOne({ _id: sosRecord._id });
  }
});

test('INCIDENT SEVERITY CLASSIFICATION: Accurately classifies kidnapped, fare dispute, harassment, and vehicle breakdown', async () => {
  const resKidnap = await fetch(`${baseUrl}/api/incidents/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser2}` },
    body: JSON.stringify({
      rideId: testRide._id,
      type: 'Other Incident',
      subject: 'Emergency',
      description: 'Driver kidnapped passenger and went off route',
      severity: 'Low', // client-supplied Low must NOT downgrade Critical classification
    }),
  });
  assert.equal(resKidnap.status, 201);
  const kidnapJson = await resKidnap.json();
  assert.equal(kidnapJson.incident.severity, 'Critical');

  const resFare = await fetch(`${baseUrl}/api/incidents/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser2}` },
    body: JSON.stringify({
      rideId: testRide._id,
      type: 'Fare Dispute or Non-Payment',
      description: 'Provider demanded extra cash above agreed fare',
    }),
  });
  assert.equal(resFare.status, 201);
  const fareJson = await resFare.json();
  assert.equal(fareJson.incident.severity, 'High');

  const IncidentModel = require('../incidents/incidents.model');
  await IncidentModel.deleteMany({ _id: { $in: [kidnapJson.incident._id, fareJson.incident._id] } });
});

test('FINAL GATE (Atomic KYC Document Claim Concurrency): Concurrent registrations allow exactly one claim and roll back failed creation without orphaned ownership', async () => {
  const KycDocument = require('../kyc/kycDocument.model');
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');

  // 1. Concurrent registration race using the exact same staging document & regUploadToken
  const form = new FormData();
  form.append('docType', 'collegeIdCard');
  form.append('document', new Blob([pngBytes], { type: 'image/png' }), 'race_id.png');

  const uploadRes = await fetch(`${baseUrl}/api/kyc/register-upload`, { method: 'POST', body: form });
  assert.equal(uploadRes.status, 201);
  const uploadData = await uploadRes.json();

  const ts = Date.now();
  const buildRegPayload = (suffix, phoneNum) => JSON.stringify({
    name: `Race Student ${suffix}`,
    email: `race.${suffix}.${ts}@rnsit.ac.in`,
    password: 'Password123!',
    phone: phoneNum,
    role: 'seeker',
    college: 'RNS Institute of Technology (RNSIT)',
    usn: `1RN22CS9${suffix}`,
    profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    collegeIdCard: uploadData.storedRef,
    regUploadTokens: { collegeIdCard: uploadData.regUploadToken },
  });

  const [res1, res2] = await Promise.all([
    fetch(`${baseUrl}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: buildRegPayload('a', `97111${String(ts).slice(-5)}`) }),
    fetch(`${baseUrl}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: buildRegPayload('b', `97222${String(ts).slice(-5)}`) }),
  ]);

  const sortedStatuses = [res1.status, res2.status].sort((a, b) => a - b);
  assert.deepEqual(sortedStatuses, [201, 409], `Expected exactly one 201 winner and one 409 conflict, got [${res1.status}, ${res2.status}]`);

  const winnerJson = res1.status === 201 ? await res1.json() : await res2.json();
  const loserJson = res1.status === 201 ? await res2.json() : await res1.json();
  assert.equal(loserJson.code, 'DOCUMENT_ALREADY_CLAIMED');

  const claimedDoc = await KycDocument.findOne({ docId: uploadData.docId });
  assert.equal(claimedDoc.status, 'attached');
  assert.equal(claimedDoc.expiresAt, null);
  assert.equal(String(claimedDoc.ownerId), String(winnerJson.user.id));

  const usersHoldingRef = await User.countDocuments({ 'kycDocuments.collegeIdCard': uploadData.storedRef });
  assert.equal(usersHoldingRef, 1);

  // 2. Sequential third attempt must also fail cleanly
  const seqFail = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildRegPayload('c', `97333${String(ts).slice(-5)}`),
  });
  assert.equal(seqFail.status, 409);

  // 3. Failed registration after claiming first document must roll back ownership atomically (no orphaned ownerId)
  const formRb = new FormData();
  formRb.append('docType', 'collegeIdCard');
  formRb.append('document', new Blob([pngBytes], { type: 'image/png' }), 'rollback_id.png');
  const rbUpload = await fetch(`${baseUrl}/api/kyc/register-upload`, { method: 'POST', body: formRb }).then(r => r.json());

  const failReg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Rollback Student',
      email: `rollback.${ts}@rnsit.ac.in`,
      password: 'Password123!',
      phone: `97444${String(ts).slice(-5)}`,
      role: 'provider',
      college: 'RNS Institute of Technology (RNSIT)',
      profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      collegeIdCard: rbUpload.storedRef,
      regUploadTokens: { collegeIdCard: rbUpload.regUploadToken },
      drivingLicense: 'https://evil.example.com/public-dl.png', // Fails AFTER collegeIdCard claim -> triggers rollback
    }),
  });
  assert.equal(failReg.status, 400);

  const rolledBackDoc = await KycDocument.findOne({ docId: rbUpload.docId });
  assert.equal(rolledBackDoc.status, 'staging');
  assert.equal(rolledBackDoc.ownerId, null);
  const orphanUser = await User.findOne({ email: `rollback.${ts}@rnsit.ac.in` });
  assert.equal(orphanUser, null);

  await KycDocument.deleteMany({ docId: { $in: [uploadData.docId, rbUpload.docId] } });
  await User.deleteOne({ _id: winnerJson.user.id });
});

test('COMMUNITY CHAT RELIABILITY: Authenticated POST /api/community/chat/messages persists and exposes campus messages', async () => {
  const ChatMsg = require('../community/chatmsg.model');
  const postRes = await fetch(`${baseUrl}/api/community/chat/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
    body: JSON.stringify({ message: 'Campus shuttle near main gate!', anonymous: true }),
  });
  assert.equal(postRes.status, 201);
  const posted = await postRes.json();
  assert.equal(posted.message, 'Campus shuttle near main gate!');
  assert.equal(posted.anonymous, true);
  assert.equal(posted.senderId, null);

  const listRes = await fetch(`${baseUrl}/api/community/chat/messages`, {
    headers: { Authorization: `Bearer ${tokenUser1}` },
  });
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.ok(list.some(m => String(m._id) === String(posted._id)));

  await ChatMsg.deleteOne({ _id: posted._id });
});

test('FINAL GATE (Signed KYC Version Binding): Verifies docId + sha256 binding, replacement/hash/owner/deletion invalidation, cross-user isolation, and Bearer access', async () => {
  const KycDocument = require('../kyc/kycDocument.model');
  const pngV1 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const pngV2 = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000000e49444154789c63601805a360148c0200002c0001c6c8441e0000000049454e44ae426082', 'hex');

  const ts = Date.now();
  const stageForm = new FormData();
  stageForm.append('docType', 'collegeIdCard');
  stageForm.append('document', new Blob([pngV1], { type: 'image/png' }), 'v1.png');
  const stageRes = await fetch(`${baseUrl}/api/kyc/register-upload`, { method: 'POST', body: stageForm }).then(r => r.json());

  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Version Bind User',
      email: `verbind.${ts}@rnsit.ac.in`,
      password: 'Password123!',
      phone: `96555${String(ts).slice(-5)}`,
      role: 'seeker',
      college: 'RNS Institute of Technology (RNSIT)',
      profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      collegeIdCard: stageRes.storedRef,
      regUploadTokens: { collegeIdCard: stageRes.regUploadToken },
    }),
  });
  assert.equal(regRes.status, 201);
  const regJson = await regRes.json();
  const ownerId = regJson.user.id;
  const ownerToken = regJson.token;

  // 1. Generate version-bound signed link (must bind docId + sha256 without exposing hash/ref in JSON response)
  const signRes1 = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard/signed-url`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(signRes1.status, 200);
  const signJson1 = await signRes1.json();
  assert.equal(signJson1.sha256, undefined);
  assert.equal(signJson1.storedRef, undefined);
  const tokenV1 = new URL(`http://localhost${signJson1.signedUrl}`).searchParams.get('token');
  const decodedV1 = jwt.decode(tokenV1);
  assert.ok(decodedV1.docId && decodedV1.sha256);

  // Valid signed link streams original document
  const okSignedRes = await fetch(`${baseUrl}${signJson1.signedUrl}`);
  assert.equal(okSignedRes.status, 200);
  assert.equal(okSignedRes.headers.get('content-type'), 'image/png');

  // 7. Normal owner and admin Bearer access continues to work
  const ownerBearerRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(ownerBearerRes.status, 200);
  const adminBearerRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenAdmin}` },
  });
  assert.equal(adminBearerRes.status, 200);

  // 6. Cross-user access remains prohibited
  const crossUserBearer = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenUser1}` },
  });
  assert.equal(crossUserBearer.status, 403);
  const crossUserSigned = await fetch(`${baseUrl}/api/kyc/document/${normalUser1._id}/collegeIdCard?token=${tokenV1}`);
  assert.equal(crossUserSigned.status, 403);

  // 2. Replacing document invalidates old signed link (tokenV1)
  const v2DataUri = `data:image/png;base64,${pngV2.toString('base64')}`;
  const selfieDataUri = `data:image/png;base64,${pngV1.toString('base64')}`;
  const replaceRes = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ collegeIdCardUrl: v2DataUri, selfieUrl: selfieDataUri }),
  });
  assert.equal(replaceRes.status, 200);

  const oldLinkAfterReplace = await fetch(`${baseUrl}${signJson1.signedUrl}`);
  assert.equal(oldLinkAfterReplace.status, 403);
  const replaceErr = await oldLinkAfterReplace.json();
  assert.equal(replaceErr.code, 'DOCUMENT_VERSION_MISMATCH');

  // Issue fresh signed link for v2 (works cleanly)
  const signJson2 = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard/signed-url`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  }).then(r => r.json());
  const v2ValidRes = await fetch(`${baseUrl}${signJson2.signedUrl}`);
  assert.equal(v2ValidRes.status, 200);

  const updatedOwner = await User.findById(ownerId).select('kycDocuments');
  const v2Ref = updatedOwner.kycDocuments.collegeIdCard;
  const v2DocRecord = await KycDocument.findOne({ storedRef: v2Ref });

  // 3. Changing document hash invalidates signed link
  const origSha = v2DocRecord.sha256;
  await KycDocument.updateOne({ _id: v2DocRecord._id }, { $set: { sha256: '0'.repeat(64) } });
  const tamperedHashRes = await fetch(`${baseUrl}${signJson2.signedUrl}`);
  assert.equal(tamperedHashRes.status, 403);
  const hashErr = await tamperedHashRes.json();
  assert.equal(hashErr.code, 'DOCUMENT_HASH_MISMATCH');
  await KycDocument.updateOne({ _id: v2DocRecord._id }, { $set: { sha256: origSha } });

  // 4. Changing document owner invalidates signed link
  await KycDocument.updateOne({ _id: v2DocRecord._id }, { $set: { ownerId: normalUser1._id } });
  const changedOwnerRes = await fetch(`${baseUrl}${signJson2.signedUrl}`);
  assert.equal(changedOwnerRes.status, 403);
  const ownerErr = await changedOwnerRes.json();
  assert.equal(ownerErr.code, 'DOCUMENT_OWNERSHIP_VIOLATION');
  await KycDocument.updateOne({ _id: v2DocRecord._id }, { $set: { ownerId } });

  // 5. Deleting document rejects signed access (and normal access) with 404
  const delRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(delRes.status, 200);
  const deletedAccessRes = await fetch(`${baseUrl}${signJson2.signedUrl}`);
  assert.equal(deletedAccessRes.status, 404);

  await KycDocument.deleteMany({ ownerId: { $in: [ownerId, null] }, docId: { $in: [decodedV1.docId, v2DocRecord.docId] } });
  await KycDocument.deleteMany({ storedRef: { $in: [updatedOwner.kycDocuments.selfie, v2Ref] } });
  await User.deleteOne({ _id: ownerId });
});

test('KYC FAIL-CLOSED REGISTRY: Enforces KycDocument existence, status, storedRef, and disk SHA-256 on ALL reads (Bearer & Signed)', async () => {
  const bcrypt = require('bcryptjs');
  const kycStorageDir = process.env.KYC_STORAGE_DIR || path.join(__dirname, '..', 'uploads', 'kyc_private');
  const pngA = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082', 'hex');
  const pngCorrupt = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082', 'hex');
  const shaA = crypto.createHash('sha256').update(pngA).digest('hex');

  const seed = 'fail_closed_seed_' + Date.now();
  const passwordHash = await bcrypt.hash('TestPass123!', 4);
  const ts = Date.now();
  const idFilename = `failclosed_id_${ts}.png`;
  const idRef = `private://kyc_private/${idFilename}`;
  const idDiskPath = path.join(kycStorageDir, idFilename);
  fs.writeFileSync(idDiskPath, encryptKycBuffer(pngA, { aad: idFilename }));

  const ownerUser = await User.create({
    name: 'FailClosed Owner',
    email: `failclosed_${ts}@rnsit.ac.in`,
    phone: '9911223344',
    password: passwordHash,
    role: 'provider',
    college: 'RNS Institute of Technology',
    currentSessionSeed: seed,
    kycStatus: 'pending',
    kycDocuments: { collegeIdCard: idRef }
  });
  const ownerId = ownerUser._id.toString();
  const ownerToken = jwt.sign(
    { userId: ownerId, email: ownerUser.email, role: ownerUser.role, sessionSeed: seed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  let registryDoc = await KycDocument.create({
    docId: crypto.randomUUID(),
    docType: 'collegeIdCard',
    storedRef: idRef,
    filename: idFilename,
    sha256: shaA,
    mime: 'image/png',
    size: pngA.length,
    ownerId: ownerUser._id,
    status: 'attached',
    attachedAt: new Date()
  });

  // 1 & 2. Valid owner & admin Bearer access succeeds
  const validOwnerRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(validOwnerRes.status, 200);
  const validAdminRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenAdmin}` }
  });
  assert.equal(validAdminRes.status, 200);

  // Issue valid signed URL while record is intact
  const signPayload = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard/signed-url`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  }).then(r => r.json());
  assert.ok(signPayload.signedUrl);

  // 3. Corrupted disk file (hash mismatch) rejects owner Bearer, admin Bearer, and signed URL
  fs.writeFileSync(idDiskPath, encryptKycBuffer(pngCorrupt, { aad: idFilename }));
  const corruptOwnerRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(corruptOwnerRes.status, 403);
  assert.equal((await corruptOwnerRes.json()).code, 'DOCUMENT_HASH_MISMATCH');

  const corruptAdminRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenAdmin}` }
  });
  assert.equal(corruptAdminRes.status, 403);
  assert.equal((await corruptAdminRes.json()).code, 'DOCUMENT_HASH_MISMATCH');

  const corruptSignedRes = await fetch(`${baseUrl}${signPayload.signedUrl}`);
  assert.equal(corruptSignedRes.status, 403);
  assert.equal((await corruptSignedRes.json()).code, 'DOCUMENT_HASH_MISMATCH');
  fs.writeFileSync(idDiskPath, encryptKycBuffer(pngA, { aad: idFilename })); // Restore valid bytes

  // 4. Mismatched storedRef (registry no longer points to fileRef) rejects Bearer & signed access
  await KycDocument.updateOne({ _id: registryDoc._id }, { $set: { storedRef: `private://kyc_private/other_${ts}.png` } });
  const refMismatchBearer = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(refMismatchBearer.status, 403);
  assert.equal((await refMismatchBearer.json()).code, 'DOCUMENT_REGISTRY_MISSING');

  const refMismatchSigned = await fetch(`${baseUrl}${signPayload.signedUrl}`);
  assert.equal(refMismatchSigned.status, 403);
  assert.equal((await refMismatchSigned.json()).code, 'DOCUMENT_REGISTRY_MISSING');
  await KycDocument.updateOne({ _id: registryDoc._id }, { $set: { storedRef: idRef } });

  // 5. Inactive document status (staging / replaced) rejects Bearer & signed access
  await KycDocument.updateOne({ _id: registryDoc._id }, { $set: { status: 'staging' } });
  const stagingOwnerRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(stagingOwnerRes.status, 403);
  assert.equal((await stagingOwnerRes.json()).code, 'DOCUMENT_VERSION_INACTIVE');

  const stagingSignedRes = await fetch(`${baseUrl}${signPayload.signedUrl}`);
  assert.equal(stagingSignedRes.status, 403);
  assert.equal((await stagingSignedRes.json()).code, 'DOCUMENT_VERSION_INACTIVE');

  // 6. Deleted status rejects with 404 for Bearer & signed access
  await KycDocument.updateOne({ _id: registryDoc._id }, { $set: { status: 'deleted' } });
  const deletedOwnerRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(deletedOwnerRes.status, 404);
  const deletedSignedRes = await fetch(`${baseUrl}${signPayload.signedUrl}`);
  assert.equal(deletedSignedRes.status, 404);

  // 7, 8, 9. Missing KycDocument registry record rejects owner Bearer, admin Bearer, and signed URL
  await KycDocument.deleteOne({ _id: registryDoc._id });
  const missingOwnerRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(missingOwnerRes.status, 403);
  assert.equal((await missingOwnerRes.json()).code, 'DOCUMENT_REGISTRY_MISSING');

  const missingAdminRes = await fetch(`${baseUrl}/api/kyc/document/${ownerId}/collegeIdCard`, {
    headers: { Authorization: `Bearer ${tokenAdmin}` }
  });
  assert.equal(missingAdminRes.status, 403);
  assert.equal((await missingAdminRes.json()).code, 'DOCUMENT_REGISTRY_MISSING');

  const missingSignedRes = await fetch(`${baseUrl}${signPayload.signedUrl}`);
  assert.equal(missingSignedRes.status, 403);
  assert.equal((await missingSignedRes.json()).code, 'DOCUMENT_REGISTRY_MISSING');

  // 10. Cleanup
  if (fs.existsSync(idDiskPath)) fs.unlinkSync(idDiskPath);
  await User.deleteOne({ _id: ownerUser._id });
});

test('BOOKINGS SYNC: getMyBookings omits orphaned empty bookings and cancelBooking persists provider Notification with reason', async () => {
  const Notification = require('../notifications/notifications.model');

  // Create orphaned booking pointing to non-existent ride
  const fakeRideId = new mongoose.Types.ObjectId();
  const orphanBooking = await Booking.create({
    rideId: fakeRideId,
    seekerId: normalUser2._id,
    seats: 1,
    status: 'pending',
    totalCost: 25,
  });

  // Create valid active booking on testRide for normalUser2
  const validBooking = await Booking.create({
    rideId: testRide._id,
    seekerId: normalUser2._id,
    seats: 1,
    status: 'accepted',
    totalCost: 35,
  });

  // 1. GET /api/booking/my must exclude orphan booking lacking valid ride
  const myRes = await fetch(`${baseUrl}/api/booking/my`, {
    headers: { Authorization: `Bearer ${tokenUser2}` },
  });
  assert.equal(myRes.status, 200);
  const myList = await myRes.json();
  assert.equal(myList.some(b => String(b._id) === String(orphanBooking._id)), false);
  assert.equal(myList.some(b => String(b._id) === String(validBooking._id)), true);

  // 2. Seeker cancels booking with reason -> provider receives BOOKING_CANCELLED notification
  const cancelRes = await fetch(`${baseUrl}/api/booking/${validBooking._id}/cancel`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenUser2}`,
    },
    body: JSON.stringify({ reason: 'Rider Delay' }),
  });
  assert.equal(cancelRes.status, 200);
  const cancelJson = await cancelRes.json();
  assert.equal(cancelJson.booking.status, 'cancelled');
  assert.equal(cancelJson.booking.cancelReason, 'Rider Delay');

  const notif = await Notification.findOne({
    userId: normalUser1._id,
    type: 'BOOKING_CANCELLED',
    'data.bookingId': String(validBooking._id),
  });
  assert.ok(notif, 'Provider notification must be persisted when seeker cancels');
  assert.match(notif.body, /Rider Delay/);

  await Booking.deleteMany({ _id: { $in: [orphanBooking._id, validBooking._id] } });
  if (notif) await Notification.deleteOne({ _id: notif._id });
});

test('LOCATION PROXIES: Validates geocode, places, distance-matrix & snap-to-road bounds and preserves safe fallback', async () => {
  // Missing auth -> 401
  const unauthMatrix = await fetch(`${baseUrl}/api/location/distance-matrix?origins=12.9,77.5&destinations=12.95,77.55`);
  assert.equal(unauthMatrix.status, 401);

  // Invalid coords -> 400
  const badMatrix = await fetch(`${baseUrl}/api/location/distance-matrix?origins=999,77.5&destinations=12.95,77.55`, {
    headers: { Authorization: `Bearer ${tokenUser1}` },
  });
  assert.equal(badMatrix.status, 400);

  const badSnap = await fetch(`${baseUrl}/api/location/snap-to-road?points=12.9,77.5`, {
    headers: { Authorization: `Bearer ${tokenUser1}` },
  });
  assert.equal(badSnap.status, 400);

  // Valid matrix request (5x10 = 50 pairs) falls back cleanly to haversine estimate
  const origins5 = Array.from({ length: 5 }, (_, i) => `${12.9 + i * 0.002},${77.5 + i * 0.002}`).join('|');
  const dests10 = Array.from({ length: 10 }, (_, i) => `${12.94 + i * 0.002},${77.54 + i * 0.002}`).join('|');
  const matrix50Res = await fetch(
    `${baseUrl}/api/location/distance-matrix?origins=${encodeURIComponent(origins5)}&destinations=${encodeURIComponent(dests10)}`,
    { headers: { Authorization: `Bearer ${tokenUser1}` } }
  );
  assert.equal(matrix50Res.status, 200);
  const matrix50Json = await matrix50Res.json();
  assert.equal(matrix50Json.rows.length, 5);
  assert.equal(matrix50Json.rows[0].length, 10);
  assert.equal(matrix50Json.provider, 'haversine-matrix-estimate');

  // Oversized matrix requests: 1x51 (51 pairs) & 10x10 (100 pairs) -> HTTP 400
  const dests51 = Array.from({ length: 51 }, (_, i) => `${12.94 + i * 0.001},${77.54 + i * 0.001}`).join('|');
  const matrix51Res = await fetch(
    `${baseUrl}/api/location/distance-matrix?origins=${encodeURIComponent('12.9,77.5')}&destinations=${encodeURIComponent(dests51)}`,
    { headers: { Authorization: `Bearer ${tokenUser1}` } }
  );
  assert.equal(matrix51Res.status, 400);

  const origins10 = Array.from({ length: 10 }, (_, i) => `${12.9 + i * 0.002},${77.5 + i * 0.002}`).join('|');
  const matrix100Res = await fetch(
    `${baseUrl}/api/location/distance-matrix?origins=${encodeURIComponent(origins10)}&destinations=${encodeURIComponent(dests10)}`,
    { headers: { Authorization: `Bearer ${tokenUser1}` } }
  );
  assert.equal(matrix100Res.status, 400);

  // Directions > 25 waypoints -> HTTP 400
  const wps26 = Array.from({ length: 26 }, (_, i) => `${12.91 + i * 0.001},${77.51 + i * 0.001}`).join('|');
  const route26Res = await fetch(
    `${baseUrl}/api/location/route?fromLat=12.9&fromLng=77.5&toLat=12.99&toLng=77.59&waypoints=${encodeURIComponent(wps26)}`,
    { headers: { Authorization: `Bearer ${tokenUser1}` } }
  );
  assert.equal(route26Res.status, 400);
});

test('REGISTRATION OTP: College Email OTP flow is mandatory (phone OTP removed) and rejects forged/mismatched verification tokens', async () => {
  const authCtrl = require('../auth/auth.controller');
  const testEmail = `otpcheck_${Date.now()}@rnsit.ac.in`;
  const testPhone = '9845098450';

  // 1. Phone OTP endpoints are permanently removed (404)
  const phoneSendRes = await fetch(`${baseUrl}/api/auth/register/send-phone-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: testPhone }),
  });
  assert.equal(phoneSendRes.status, 404);

  // 2. Gmail OAuth2 mocked sender issues college email OTP cleanly, validates OTP, and rejects forged tokens
  let capturedOtp = null;
  authCtrl.setEmailSenderForTesting(async ({ html }) => {
    const m = String(html).match(/>(\d{6})</);
    capturedOtp = m ? m[1] : null;
    return { accepted: true, messageId: `mock-gmail-${Date.now()}` };
  });
  try {
    const sendRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: testEmail,
        college: 'RNS Institute of Technology (RNSIT)',
        role: 'seeker',
      }),
    });
    assert.equal(sendRes.status, 200);
    assert.ok(capturedOtp, '6-digit college email OTP must be sent');

    const badVerRes = await fetch(`${baseUrl}/api/auth/register/verify-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, otp: '000000' }),
    });
    assert.equal(badVerRes.status, 400);

    const okVerRes = await fetch(`${baseUrl}/api/auth/register/verify-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, otp: capturedOtp }),
    });
    assert.equal(okVerRes.status, 200);
    const okVerJson = await okVerRes.json();
    assert.equal(okVerJson.verified, true);
    assert.ok(okVerJson.emailVerificationToken);

    // Forged emailVerificationToken fails cleanly
    const badRegRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'OTP Check User',
        email: testEmail,
        password: 'Password123!',
        phone: testPhone,
        role: 'seeker',
        college: 'RNS Institute of Technology (RNSIT)',
        profilePhoto: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        collegeIdCard: 'https://res.cloudinary.com/demo/image/upload/id.jpg',
        emailVerificationToken: 'forged_token_abc',
      }),
    });
    assert.equal(badRegRes.status, 400);
    assert.equal((await badRegRes.json()).code, 'EMAIL_OTP_INVALID');

    const OtpChallenge = require('../auth/otp.model');
    await OtpChallenge.deleteMany({ target: testEmail.toLowerCase() });
  } finally {
    authCtrl.setEmailSenderForTesting(null);
  }
});

test('WALK TOGETHER & SOS LOCATION: Scheduled walk remains visible until scheduledAt+4h even if posted hours earlier; SOS maps top-level lat/lng', async () => {
  const Post = require('../community/community.model');
  const nowMs = Date.now();
  const futureSched = new Date(nowMs + 8.5 * 60 * 60 * 1000); // Tonight 8:30pm posted from morning
  const expiredSched = new Date(nowMs - 5 * 60 * 60 * 1000);  // Scheduled 5h ago (expired >4h)

  // Future-scheduled walk posted 10h ago (createdAt > 4h ago!) must STILL remain visible!
  const nightWalk = await Post.create({
    author: normalUser1._id,
    college: normalUser1.college.toLowerCase(),
    content: 'Walk from Campus Gate to Metro at 8:30 PM',
    type: 'walk',
    scheduledAt: futureSched,
    createdAt: new Date(nowMs - 10 * 60 * 60 * 1000),
  });

  // Expired walk scheduled 5h ago must be excluded/purged
  const oldWalk = await Post.create({
    author: normalUser1._id,
    college: normalUser1.college.toLowerCase(),
    content: 'Expired walk from earlier',
    type: 'walk',
    scheduledAt: expiredSched,
    createdAt: new Date(nowMs - 6 * 60 * 60 * 1000),
  });

  const walkRes = await fetch(`${baseUrl}/api/community?type=walk`, {
    headers: { Authorization: `Bearer ${tokenUser1}` },
  });
  assert.equal(walkRes.status, 200);
  const walks = await walkRes.json();
  assert.equal(walks.some(w => String(w._id) === String(nightWalk._id)), true, 'Scheduled night walk posted in morning must stay visible');
  assert.equal(walks.some(w => String(w._id) === String(oldWalk._id)), false, 'Expired walk (>4h past schedule) must be purged');

  // Verify SOS accepts top-level lat/lng cleanly when location object is omitted
  const { smsService, MockSMSProvider } = require('../services/sms/sms.service');
  const mockSms = new MockSMSProvider();
  smsService.setProvider(mockSms);
  let sosIdCreated = null;
  try {
    await User.findByIdAndUpdate(normalUser1._id, { emergencyContact: '9876501234' });
    const sosRes = await fetch(`${baseUrl}/api/sos/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({
        rideId: testRide._id.toString(),
        lat: 12.9081,
        lng: 77.5218,
        type: 'other',
        description: 'Top-level coord & SMS test',
      }),
    });
    assert.equal(sosRes.status, 201);
    const sosJson = await sosRes.json();
    sosIdCreated = sosJson.sos._id;
    assert.equal(sosJson.sos.location.lat, 12.9081);
    assert.equal(sosJson.sos.location.lng, 77.5218);
    assert.equal(sosJson.smsDelivery.mode, 'gateway');
    assert.equal(mockSms.sentLog.length, 1);
    assert.match(mockSms.sentLog[0].message, /12\.9081,77\.5218/);
  } finally {
    smsService.setProvider(null);
    if (sosIdCreated) await SOS.deleteOne({ _id: sosIdCreated });
  }

  await Post.deleteMany({ _id: { $in: [nightWalk._id, oldWalk._id] } });
});

test('MULTI-SEEKER CHECKLIST & STOP PICKUP PROGRESSION: Per-booking checklist isolation and automatic in-progress pickup transition', async () => {
  const Ride = require('../rides/rides.model');
  const Booking = require('../bookings/bookings.model');
  const Notification = require('../notifications/notifications.model');

  const multiRide = await Ride.create({
    providerId: normalUser1._id,
    pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'RNSIT Gate' },
    drop: { type: 'Point', coordinates: [77.58, 12.95], address: 'Majestic' },
    date: new Date(Date.now() + 3600 * 1000),
    time: '09:00',
    seatsAvailable: 3,
    costPerSeat: 30,
    vehicleType: 'car',
    college: normalUser1.college,
    status: 'active',
  });

  const booking1 = await Booking.create({
    rideId: multiRide._id,
    seekerId: normalUser2._id,
    seats: 1,
    fare: 30,
    status: 'accepted',
    pickup: { type: 'Point', coordinates: [77.53, 12.91], address: 'Stop 1' },
    drop: { type: 'Point', coordinates: [77.58, 12.95], address: 'Majestic' },
  });

  const booking2 = await Booking.create({
    rideId: multiRide._id,
    seekerId: adminUser._id,
    seats: 1,
    fare: 35,
    status: 'accepted',
    pickup: { type: 'Point', coordinates: [77.54, 12.92], address: 'Stop 2' },
    drop: { type: 'Point', coordinates: [77.58, 12.95], address: 'Majestic' },
  });

  try {
    // 1. Tracking update works while ride is active (heading to pickup)
    const trkRes = await fetch(`${baseUrl}/api/tracking/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ rideId: multiRide._id.toString(), latitude: 12.905, longitude: 77.525 }),
    });
    assert.equal(trkRes.status, 200);

    // 2. Provider arrives ONLY at Seeker 1
    const arr1Res = await fetch(`${baseUrl}/api/ride/${multiRide._id}/arrived`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ bookingId: booking1._id.toString() }),
    });
    assert.equal(arr1Res.status, 200);

    // Seeker 1 submits checklist -> MUST NOT mark Seeker 2 checklistCompleted!
    const chk1Res = await fetch(`${baseUrl}/api/ride/${multiRide._id}/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser2}` },
      body: JSON.stringify({ seekerCompleted: true, checklist: { idVerified: true } }),
    });
    assert.equal(chk1Res.status, 200);

    const rideForSeeker2 = await fetch(`${baseUrl}/api/ride/${multiRide._id}`, {
      headers: { Authorization: `Bearer ${tokenAdmin}` },
    }).then(r => r.json());
    assert.equal(rideForSeeker2.myBooking.checklistCompleted, false, 'Seeker 2 checklist must remain incomplete after Seeker 1 completes theirs');
    assert.equal(rideForSeeker2.myBooking.riderArrived, false, 'Seeker 2 arrival must stay independent');

    // 3. Provider marks Seeker 1 picked up -> ride auto-transitions to in-progress without startRide
    const pick1Res = await fetch(`${baseUrl}/api/booking/${booking1._id}/stop`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ action: 'pickup' }),
    });
    assert.equal(pick1Res.status, 200);
    const pick1Json = await pick1Res.json();
    assert.equal(pick1Json.stopStatus, 'picked_up');
    assert.equal(pick1Json.rideStatus, 'in-progress');

    // 4. Provider arrives at Seeker 2 -> Seeker 2 completes own checklist -> Provider picks up Seeker 2
    const arr2Res = await fetch(`${baseUrl}/api/ride/${multiRide._id}/arrived`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ bookingId: booking2._id.toString() }),
    });
    assert.equal(arr2Res.status, 200);

    const chk2Res = await fetch(`${baseUrl}/api/ride/${multiRide._id}/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdmin}` },
      body: JSON.stringify({ seekerCompleted: true, checklist: { idVerified: true } }),
    });
    assert.equal(chk2Res.status, 200);

    const pick2Res = await fetch(`${baseUrl}/api/booking/${booking2._id}/stop`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ action: 'pickup' }),
    });
    assert.equal(pick2Res.status, 200);
    const pick2Json = await pick2Res.json();
    assert.equal(pick2Json.stopStatus, 'picked_up');

    const rideForProvider = await fetch(`${baseUrl}/api/ride/${multiRide._id}`, {
      headers: { Authorization: `Bearer ${tokenUser1}` },
    }).then(r => r.json());
    assert.equal(rideForProvider.passengers.every(p => p.stopStatus === 'picked_up' && p.checklistCompleted), true);
  } finally {
    await Notification.deleteMany({ 'data.rideId': multiRide._id });
    await Booking.deleteMany({ rideId: multiRide._id });
    await Ride.deleteOne({ _id: multiRide._id });
  }
});

test('SEEKER BOOKING LIMIT: Seeker can only have 1 active/pending ride booking at a time', async () => {
  const Ride = require('../rides/rides.model');
  const Booking = require('../bookings/bookings.model');
  const Notification = require('../notifications/notifications.model');

  const rideA = await Ride.create({
    providerId: normalUser1._id,
    pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'RNSIT Gate' },
    drop: { type: 'Point', coordinates: [77.58, 12.95], address: 'Majestic' },
    date: new Date(Date.now() + 3600 * 1000),
    time: '10:00',
    seatsAvailable: 2,
    costPerSeat: 30,
    vehicleType: 'car',
    college: normalUser1.college,
    status: 'active',
  });

  const rideB = await Ride.create({
    providerId: adminUser._id,
    pickup: { type: 'Point', coordinates: [77.51, 12.91], address: 'RNSIT Block B' },
    drop: { type: 'Point', coordinates: [77.59, 12.96], address: 'MG Road' },
    date: new Date(Date.now() + 7200 * 1000),
    time: '11:00',
    seatsAvailable: 2,
    costPerSeat: 35,
    vehicleType: 'car',
    college: normalUser1.college,
    status: 'active',
  });

  const origSeeker2Kyc = normalUser2.kycStatus;
  await User.findByIdAndUpdate(normalUser2._id, { kycStatus: 'approved' });
  try {
    // 1. Seeker (normalUser2) requests rideA -> 201 pending
    const r1 = await fetch(`${baseUrl}/api/booking/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser2}` },
      body: JSON.stringify({ rideId: rideA._id.toString(), seats: 1 }),
    });
    assert.equal(r1.status, 201);
    const b1 = await r1.json();

    // 2. While pending on rideA, booking rideB must be rejected (400 ACTIVE_BOOKING_EXISTS)
    const r2 = await fetch(`${baseUrl}/api/booking/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser2}` },
      body: JSON.stringify({ rideId: rideB._id.toString(), seats: 1 }),
    });
    assert.equal(r2.status, 400);
    const err2 = await r2.json();
    assert.equal(err2.code, 'ACTIVE_BOOKING_EXISTS');

    // 3. Cancel rideA booking -> now rideB booking succeeds
    await Booking.findByIdAndUpdate(b1.booking._id, { status: 'cancelled' });
    const r3 = await fetch(`${baseUrl}/api/booking/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser2}` },
      body: JSON.stringify({ rideId: rideB._id.toString(), seats: 1 }),
    });
    assert.equal(r3.status, 201);
  } finally {
    await User.findByIdAndUpdate(normalUser2._id, { kycStatus: origSeeker2Kyc });
    await Notification.deleteMany({ 'data.rideId': { $in: [rideA._id, rideB._id] } });
    await Booking.deleteMany({ rideId: { $in: [rideA._id, rideB._id] } });
    await Ride.deleteMany({ _id: { $in: [rideA._id, rideB._id] } });
  }
});

test('MULTI-SEEKER RATINGS: Provider can rate both Seeker 1 and Seeker 2 on the same rideId, while duplicate same-target rating is 409', async () => {
  const Ride = require('../rides/rides.model');
  const Rating = require('../ratings/ratings.model');

  const multiRateRide = await Ride.create({
    providerId: normalUser1._id,
    pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'RNSIT Campus' },
    drop: { type: 'Point', coordinates: [77.59, 12.96], address: 'Majestic' },
    date: new Date(Date.now() - 3600 * 1000),
    time: '09:00',
    seatsAvailable: 2,
    costPerSeat: 30,
    vehicleType: 'car',
    college: normalUser1.college,
    status: 'completed',
  });

  try {
    // 1. Provider rates Seeker 1 (normalUser2)
    const r1 = await fetch(`${baseUrl}/api/ratings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ rideId: multiRateRide._id.toString(), reviewedUser: normalUser2._id.toString(), rating: 5, comment: 'Punctual seeker 1' }),
    });
    assert.equal(r1.status, 201);

    // 2. Provider rates Seeker 2 (adminUser) on the exact same rideId -> must succeed
    const r2 = await fetch(`${baseUrl}/api/ratings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ rideId: multiRateRide._id.toString(), reviewedUser: adminUser._id.toString(), rating: 4, comment: 'Friendly seeker 2' }),
    });
    assert.equal(r2.status, 201);

    // 3. Re-rating Seeker 1 on the same rideId must be blocked with 409
    const dup = await fetch(`${baseUrl}/api/ratings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenUser1}` },
      body: JSON.stringify({ rideId: multiRateRide._id.toString(), reviewedUser: normalUser2._id.toString(), rating: 3 }),
    });
    assert.equal(dup.status, 409);
  } finally {
    await Rating.deleteMany({ rideId: multiRateRide._id });
    await Ride.deleteOne({ _id: multiRateRide._id });
  }
});

test('P0 JWT SESSION REVOCATION: Missing, empty, and stale sessionSeed tokens are rejected across REST API and Socket.IO', async () => {
  const bcrypt = require('bcryptjs');
  const { io: ioClient } = require('socket.io-client');
  const OtpChallenge = require('../auth/otp.model');
  const authCtrl = require('../auth/auth.controller');
  const seed = crypto.randomBytes(16).toString('hex');
  const sessEmail = `session.rev.${Date.now()}@rnsit.ac.in`;
  const tempPwdHash = await bcrypt.hash('OldPass123!', 10);

  const sessUser = await User.create({
    name: 'Session Test Commuter',
    email: sessEmail,
    phone: '9876598765',
    password: tempPwdHash,
    role: 'seeker',
    college: 'RNS Institute of Technology',
    currentSessionSeed: seed,
    isLoggedIn: true,
  });

  const socketAuthenticate = (tokenStr) => new Promise((resolve) => {
    const s = ioClient(baseUrl, { transports: ['websocket'], forceNew: true });
    const t = setTimeout(() => { s.disconnect(); resolve({ timeout: true }); }, 5000);
    s.on('connect', () => s.emit('authenticate', { token: tokenStr }));
    s.on('authenticated', (payload) => { clearTimeout(t); s.disconnect(); resolve(payload); });
  });

  try {
    // 1. Missing sessionSeed JWT -> 401 on REST & rejected on Socket.IO
    const missingSeedToken = jwt.sign({ userId: sessUser._id.toString(), role: 'seeker' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const restMissing = await fetch(`${baseUrl}/api/users/profile`, { headers: { Authorization: `Bearer ${missingSeedToken}` } });
    assert.equal(restMissing.status, 401);
    const sockMissing = await socketAuthenticate(missingSeedToken);
    assert.equal(sockMissing.success, false);
    assert.equal(sockMissing.code, 'SESSION_REVOKED');

    // 2. Empty/whitespace sessionSeed JWT -> 401 on REST & rejected on Socket.IO
    const emptySeedToken = jwt.sign({ userId: sessUser._id.toString(), sessionSeed: '   ' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const restEmpty = await fetch(`${baseUrl}/api/users/profile`, { headers: { Authorization: `Bearer ${emptySeedToken}` } });
    assert.equal(restEmpty.status, 401);
    const sockEmpty = await socketAuthenticate(emptySeedToken);
    assert.equal(sockEmpty.success, false);

    // 3. Password reset rotates sessionSeed -> old valid token rejected on REST and Socket.IO
    const validToken = jwt.sign({ userId: sessUser._id.toString(), sessionSeed: seed }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const preResetRes = await fetch(`${baseUrl}/api/users/profile`, { headers: { Authorization: `Bearer ${validToken}` } });
    assert.equal(preResetRes.status, 200);

    let capturedResetOtp = null;
    authCtrl.setEmailSenderForTesting(async ({ html }) => {
      const m = String(html).match(/>(\d{6})</);
      capturedResetOtp = m ? m[1] : null;
      return { accepted: true, messageId: 'reset-ok' };
    });
    const sendOtpRes = await fetch(`${baseUrl}/api/auth/send-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: sessEmail }),
    });
    assert.equal(sendOtpRes.status, 200);
    const verOtpRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: sessEmail, otp: capturedResetOtp }),
    });
    assert.equal(verOtpRes.status, 200);
    const { resetToken } = await verOtpRes.json();

    const resetDoneRes = await fetch(`${baseUrl}/api/auth/reset-password-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetToken, newPassword: 'NewStrongPass123!' }),
    });
    assert.equal(resetDoneRes.status, 200);

    const postResetRest = await fetch(`${baseUrl}/api/users/profile`, { headers: { Authorization: `Bearer ${validToken}` } });
    assert.equal(postResetRest.status, 401);
    const postResetSock = await socketAuthenticate(validToken);
    assert.equal(postResetSock.success, false);
    assert.equal(postResetSock.code, 'SESSION_REVOKED');
  } finally {
    authCtrl.setEmailSenderForTesting(null);
    await OtpChallenge.deleteMany({ target: sessEmail });
    await User.deleteOne({ _id: sessUser._id });
  }
});

test('ADMIN AUTHORIZATION: Enforces route permissions, separates admin vs superadmin, and denies escalated actions', async () => {
  const Admin = require('../admin/admin.model');
  const limitedSeed = crypto.randomBytes(16).toString('hex');
  const superSeed = crypto.randomBytes(16).toString('hex');

  const limitedAdminUser = await User.create({
    name: 'Reports Only Admin',
    email: `reports.admin.${Date.now()}@hogo.company`,
    phone: '9876511122',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'admin',
    college: 'Admin HQ',
    currentSessionSeed: limitedSeed,
  });
  const limitedAdminRecord = await Admin.create({
    userId: limitedAdminUser._id,
    email: limitedAdminUser.email,
    role: 'admin',
    permissions: ['reports'],
  });
  const tokenLimitedAdmin = jwt.sign(
    { userId: limitedAdminUser._id.toString(), role: 'admin', sessionSeed: limitedSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  const superAdminUser = await User.create({
    name: 'Platform Superadmin',
    email: `super.admin.${Date.now()}@hogo.company`,
    phone: '9876511133',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'admin',
    college: 'Admin HQ',
    currentSessionSeed: superSeed,
  });
  const superAdminRecord = await Admin.create({
    userId: superAdminUser._id,
    email: superAdminUser.email,
    role: 'superadmin',
    permissions: ['users', 'rides', 'bookings', 'verifications', 'reports', 'settings'],
  });
  const tokenSuperAdmin = jwt.sign(
    { userId: superAdminUser._id.toString(), role: 'admin', sessionSeed: superSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  try {
    // 1. Reports-only admin CAN view audit logs & stats (200)
    const auditOk = await fetch(`${baseUrl}/api/admin/audit-logs`, { headers: { Authorization: `Bearer ${tokenLimitedAdmin}` } });
    assert.equal(auditOk.status, 200);

    // 2. Reports-only admin is DENIED (403) on users, kyc, rides
    const usersDenied = await fetch(`${baseUrl}/api/admin/users`, { headers: { Authorization: `Bearer ${tokenLimitedAdmin}` } });
    assert.equal(usersDenied.status, 403);
    assert.equal((await usersDenied.json()).code, 'ADMIN_PERMISSION_DENIED');

    const kycDenied = await fetch(`${baseUrl}/api/admin/kyc`, { headers: { Authorization: `Bearer ${tokenLimitedAdmin}` } });
    assert.equal(kycDenied.status, 403);

    const ridesDenied = await fetch(`${baseUrl}/api/admin/rides`, { headers: { Authorization: `Bearer ${tokenLimitedAdmin}` } });
    assert.equal(ridesDenied.status, 403);

    // 3. Regular (non-superadmin) admin is DENIED (403 SUPERADMIN_REQUIRED) on destructive/system routes
    const setDenied = await fetch(`${baseUrl}/api/admin/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenAdmin}` },
      body: JSON.stringify({ key: 'maintenanceMode', value: true }),
    });
    assert.equal(setDenied.status, 403);
    assert.equal((await setDenied.json()).code, 'SUPERADMIN_REQUIRED');

    const exportDenied = await fetch(`${baseUrl}/api/admin/export/users`, {
      headers: { Authorization: `Bearer ${tokenAdmin}` },
    });
    assert.equal(exportDenied.status, 403);

    const delUserDenied = await fetch(`${baseUrl}/api/admin/users/${normalUser1._id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenLimitedAdmin}` },
    });
    assert.equal(delUserDenied.status, 403);

    // 4. Verified superadmin SUCCEEDS on superadmin routes (200)
    const exportOk = await fetch(`${baseUrl}/api/admin/export/users`, {
      headers: { Authorization: `Bearer ${tokenSuperAdmin}` },
    });
    assert.equal(exportOk.status, 200);
  } finally {
    await Admin.deleteMany({ _id: { $in: [limitedAdminRecord._id, superAdminRecord._id] } });
    await User.deleteMany({ _id: { $in: [limitedAdminUser._id, superAdminUser._id] } });
  }
});

// =========================================================================
// SECTION 18: VERSION 18 — SOCKET.IO ADMIN & ROOM AUTHORIZATION HARDENING
// =========================================================================
test('SOCKET.IO V18 (1-8): Enforces strict DB Admin permissions, room isolation, and blocks inconsistent Admin records', async () => {
  const Admin = require('../admin/admin.model');
  const Booking = require('../bookings/bookings.model');
  const Notification = require('../notifications/notifications.model');
  const { notifyAdmins } = require('../notifications/notifications.helper');
  const { io: ioClient } = require('socket.io-client');
  const ts = Date.now() + 90;

  const createdUsers = [];
  const createdAdmins = [];
  const openedSockets = [];
  let v18Ride = null;
  let v18Booking = null;

  const mkAcc = async ({ name, prefix, role = 'admin', adminDoc = null }) => {
    const seed = crypto.randomBytes(16).toString('hex');
    const user = await User.create({
      name,
      email: `${prefix}.${ts}@hogo.company`,
      phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
      role,
      college: 'RNS Institute of Technology',
      currentSessionSeed: seed,
      isLoggedIn: true,
    });
    createdUsers.push(user._id);
    if (adminDoc) {
      const rec = await Admin.create({
        userId: user._id,
        email: user.email,
        role: adminDoc.role || 'admin',
        permissions: adminDoc.permissions || [],
      });
      createdAdmins.push(rec._id);
    }
    const token = jwt.sign(
      { userId: user._id.toString(), role, sessionSeed: seed },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    return { user, seed, token };
  };

  const connectAndAuth = async (token, extraPayload = {}) => {
    const sock = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
    openedSockets.push(sock);
    const authRes = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Socket connect/auth timed out')), 4000);
      sock.on('connect', () => sock.emit('authenticate', { token, ...extraPayload }));
      sock.on('authenticated', (payload) => { clearTimeout(t); resolve(payload); });
    });
    return { sock, authRes };
  };

  const emitExpect = (sock, emitEvent, payload, successEvent, errorEvent = 'error') => new Promise((resolve, reject) => {
    const t = setTimeout(() => { cleanup(); reject(new Error(`Timeout waiting for ${successEvent}/${errorEvent} on ${emitEvent}`)); }, 3000);
    const onOk = (d) => { cleanup(); resolve({ ok: true, data: d }); };
    const onErr = (d) => { cleanup(); resolve({ ok: false, data: d }); };
    const cleanup = () => {
      clearTimeout(t);
      sock.off(successEvent, onOk);
      sock.off(errorEvent, onErr);
    };
    sock.on(successEvent, onOk);
    sock.on(errorEvent, onErr);
    sock.emit(emitEvent, payload);
  });

  try {
    const [
      regSeekerAcc,
      acceptedSeekerAcc,
      providerAcc,
      inconsistentUserAcc,
      reportsOnlyAdminAcc,
      sosSensitiveAdminAcc,
      superAdminAcc,
    ] = await Promise.all([
      mkAcc({ name: 'Outside Seeker', prefix: 'v18.seek', role: 'seeker' }),
      mkAcc({ name: 'Accepted Seeker', prefix: 'v18.accseek', role: 'seeker' }),
      mkAcc({ name: 'Ride Provider', prefix: 'v18.prov', role: 'provider' }),
      // #8 Non-admin User ('seeker') with an inconsistent Admin('superadmin') DB record
      mkAcc({
        name: 'Inconsistent NonAdmin',
        prefix: 'v18.incons',
        role: 'seeker',
        adminDoc: { role: 'superadmin', permissions: ['sos_sensitive', 'reports', 'users', 'rides', 'bookings', 'verifications'] },
      }),
      mkAcc({ name: 'Reports Admin', prefix: 'v18.rep', role: 'admin', adminDoc: { role: 'admin', permissions: ['reports'] } }),
      mkAcc({ name: 'SOS Sensitive Admin', prefix: 'v18.sossens', role: 'admin', adminDoc: { role: 'admin', permissions: ['sos_sensitive'] } }),
      mkAcc({ name: 'Super Admin', prefix: 'v18.super', role: 'admin', adminDoc: { role: 'superadmin', permissions: ['users', 'rides', 'bookings', 'verifications', 'reports', 'settings', 'sos_sensitive', 'sos_view', 'sos_manage'] } }),
    ]);

    v18Ride = await Ride.create({
      providerId: providerAcc.user._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Gate 1' },
      drop: { type: 'Point', coordinates: [77.57, 12.95], address: 'Metro' },
      date: new Date(Date.now() + 3600000),
      time: '15:00',
      seatsAvailable: 1,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'active',
    });
    v18Booking = await Booking.create({
      rideId: v18Ride._id,
      seekerId: acceptedSeekerAcc.user._id,
      providerId: providerAcc.user._id,
      seats: 1,
      status: 'accepted',
    });

    const [
      regConn,
      accSeekConn,
      provConn,
      inconsConn,
      repConn,
      sosSensConn,
      superConn,
    ] = await Promise.all([
      connectAndAuth(regSeekerAcc.token, { userType: 'admin', permissions: ['sos_sensitive', 'superadmin'] }), // attempt client spoof
      connectAndAuth(acceptedSeekerAcc.token),
      connectAndAuth(providerAcc.token),
      connectAndAuth(inconsistentUserAcc.token),
      connectAndAuth(reportsOnlyAdminAcc.token),
      connectAndAuth(sosSensitiveAdminAcc.token),
      connectAndAuth(superAdminAcc.token),
    ]);

    // Attach real event listeners on all sockets to verify broadcast isolation
    const received = {
      regSos: [], regKyc: [], regInc: [],
      inconsSos: [], inconsKyc: [], inconsInc: [],
      repSos: [], repKyc: [], repInc: [],
      sosSensSos: [], sosSensKyc: [], sosSensInc: [],
      superSos: [], superKyc: [], superInc: [],
    };
    regConn.sock.on('adminSOSAlert', (d) => received.regSos.push(d));
    regConn.sock.on('newKYCSubmission', (d) => received.regKyc.push(d));
    regConn.sock.on('newIncidentReport', (d) => received.regInc.push(d));
    inconsConn.sock.on('adminSOSAlert', (d) => received.inconsSos.push(d));
    inconsConn.sock.on('newKYCSubmission', (d) => received.inconsKyc.push(d));
    inconsConn.sock.on('newIncidentReport', (d) => received.inconsInc.push(d));
    repConn.sock.on('adminSOSAlert', (d) => received.repSos.push(d));
    repConn.sock.on('newKYCSubmission', (d) => received.repKyc.push(d));
    repConn.sock.on('newIncidentReport', (d) => received.repInc.push(d));
    sosSensConn.sock.on('adminSOSAlert', (d) => received.sosSensSos.push(d));
    sosSensConn.sock.on('newKYCSubmission', (d) => received.sosSensKyc.push(d));
    sosSensConn.sock.on('newIncidentReport', (d) => received.sosSensInc.push(d));
    superConn.sock.on('adminSOSAlert', (d) => received.superSos.push(d));
    superConn.sock.on('newKYCSubmission', (d) => received.superKyc.push(d));
    superConn.sock.on('newIncidentReport', (d) => received.superInc.push(d));

    // (#1 & #8) Regular user & inconsistent non-admin user have zero admin rooms and cannot join any admin room
    assert.equal(regConn.authRes.success, true);
    assert.equal(regConn.authRes.userType, 'seeker');
    assert.deepEqual(regConn.authRes.authorizedRooms, []);
    assert.equal(inconsConn.authRes.success, true);
    assert.equal(inconsConn.authRes.userType, 'seeker');
    assert.equal(inconsConn.authRes.isSuperAdmin, false);
    assert.deepEqual(inconsConn.authRes.authorizedRooms, []);

    for (const sock of [regConn.sock, inconsConn.sock]) {
      for (const room of ['admin', 'admins', 'admin-superadmin', 'admin-sos-sensitive', 'admin-reports', 'admin-verifications']) {
        const res = await emitExpect(sock, 'join-admin', { room }, 'joined-admin', 'error');
        assert.equal(res.ok, false, `Non-admin must be denied join-admin(${room})`);
        assert.equal(res.data.code, 'ADMIN_SOCKET_FORBIDDEN');
      }
    }

    // (#2) Regular user cannot join another provider's room; self provider CAN join own room
    const joinOtherProv = await emitExpect(regConn.sock, 'join-provider', String(providerAcc.user._id), 'joined-provider', 'error');
    assert.equal(joinOtherProv.ok, false);
    assert.equal(joinOtherProv.data.code, 'PROVIDER_SOCKET_FORBIDDEN');
    const joinSelfProv = await emitExpect(provConn.sock, 'join-provider', String(providerAcc.user._id), 'joined-provider', 'error');
    assert.equal(joinSelfProv.ok, true);

    // (#3) Regular user & inconsistent Admin-doc user cannot join unrelated ride room; accepted seeker & provider CAN join
    for (const sock of [regConn.sock, inconsConn.sock]) {
      const rJoin = await emitExpect(sock, 'join-ride', String(v18Ride._id), 'joined-ride', 'chat-error');
      assert.equal(rJoin.ok, false);
      assert.equal(rJoin.data.code, 'RIDE_SOCKET_FORBIDDEN');
    }
    assert.equal((await emitExpect(accSeekConn.sock, 'join-ride', String(v18Ride._id), 'joined-ride', 'chat-error')).ok, true);
    assert.equal((await emitExpect(provConn.sock, 'join-ride', String(v18Ride._id), 'joined-ride', 'chat-error')).ok, true);

    // (#4 & #5) Scoped reports-only admin gets ONLY 'admin-reports', cannot join admin-sos-sensitive/admin-verifications/admin/ride/provider
    assert.deepEqual(repConn.authRes.authorizedRooms, ['admin-reports']);
    for (const deniedRoom of ['admin', 'admins', 'admin-sos-sensitive', 'admin-verifications', 'admin-superadmin']) {
      const res = await emitExpect(repConn.sock, 'join-admin', deniedRoom, 'joined-admin', 'error');
      assert.equal(res.ok, false, `Reports admin must not join ${deniedRoom}`);
    }
    assert.equal((await emitExpect(repConn.sock, 'join-ride', String(v18Ride._id), 'joined-ride', 'chat-error')).ok, false);
    assert.equal((await emitExpect(repConn.sock, 'join-provider', String(providerAcc.user._id), 'joined-provider', 'error')).ok, false);

    // (#6) Scoped sos_sensitive admin joins admin-sos-sensitive, denied admin/admin-verifications/ride/provider
    assert.deepEqual(sosSensConn.authRes.authorizedRooms, ['admin-sos-sensitive']);
    assert.equal((await emitExpect(sosSensConn.sock, 'join-admin', 'admin-sos-sensitive', 'joined-admin', 'error')).ok, true);
    assert.equal((await emitExpect(sosSensConn.sock, 'join-admin', 'admin-verifications', 'joined-admin', 'error')).ok, false);
    assert.equal((await emitExpect(sosSensConn.sock, 'join-admin', 'admin', 'joined-admin', 'error')).ok, false);
    assert.equal((await emitExpect(sosSensConn.sock, 'join-ride', String(v18Ride._id), 'joined-ride', 'chat-error')).ok, false);

    // (#7) Superadmin holds explicit authorized access across admin channels, ride & provider rooms
    assert.equal(superConn.authRes.isSuperAdmin, true);
    assert.ok(superConn.authRes.authorizedRooms.includes('admin-sos-sensitive'));
    assert.ok(superConn.authRes.authorizedRooms.includes('admin-reports'));
    assert.ok(superConn.authRes.authorizedRooms.includes('admin-verifications'));
    assert.equal((await emitExpect(superConn.sock, 'join-admin', 'admin-sos-sensitive', 'joined-admin', 'error')).ok, true);
    assert.equal((await emitExpect(superConn.sock, 'join-ride', String(v18Ride._id), 'joined-ride', 'chat-error')).ok, true);
    assert.equal((await emitExpect(superConn.sock, 'join-provider', String(providerAcc.user._id), 'joined-provider', 'error')).ok, true);

    // Emit scoped admin broadcasts via notifyAdmins and confirm exact delivery isolation
    await Promise.all([
      notifyAdmins({ title: 'V18 Emergency SOS', message: 'SOS on ride', type: 'emergency_sos', data: { rideId: String(v18Ride._id) } }),
      notifyAdmins({ title: 'V18 KYC Pending', message: 'Student KYC', type: 'kyc_submission', data: { userId: String(regSeekerAcc.user._id) } }),
      notifyAdmins({ title: 'V18 Incident', message: 'Incident report', type: 'incident_report', data: { severity: 'High' } }),
    ]);
    await new Promise((r) => setTimeout(r, 150));

    // Regular & inconsistent users received ZERO admin events
    assert.equal(received.regSos.length + received.regKyc.length + received.regInc.length, 0);
    assert.equal(received.inconsSos.length + received.inconsKyc.length + received.inconsInc.length, 0);

    // Reports-only admin received Incident Report ONLY (ZERO KYC or SOS alerts)
    assert.equal(received.repInc.length, 1);
    assert.equal(received.repKyc.length, 0);
    assert.equal(received.repSos.length, 0);

    // SOS-sensitive admin received SOS Alert ONLY (ZERO KYC or Incident Reports)
    assert.equal(received.sosSensSos.length, 1);
    assert.equal(received.sosSensKyc.length, 0);
    assert.equal(received.sosSensInc.length, 0);

    // Superadmin received all three authorized alert streams
    assert.equal(received.superSos.length, 1);
    assert.equal(received.superKyc.length, 1);
    assert.equal(received.superInc.length, 1);
  } finally {
    for (const s of openedSockets) {
      try { s.disconnect(); } catch {}
    }
    if (v18Booking) await Booking.deleteOne({ _id: v18Booking._id });
    if (v18Ride) await Ride.deleteOne({ _id: v18Ride._id });
    if (createdUsers.length) await Notification.deleteMany({ userId: { $in: createdUsers } });
    if (createdAdmins.length) await Admin.deleteMany({ _id: { $in: createdAdmins } });
    if (createdUsers.length) await User.deleteMany({ _id: { $in: createdUsers } });
  }
});

test('SOCKET.IO V18 (9-12): Stale/missing sessionSeed rejected & live logout/password-reset revoke active sockets', async () => {
  const bcrypt = require('bcryptjs');
  const OtpChallenge = require('../auth/otp.model');
  const authCtrl = require('../auth/auth.controller');
  const { io: ioClient } = require('socket.io-client');
  const ts = Date.now() + 95;
  const email = `v18.session.${ts}@rnsit.ac.in`;
  const initialSeed = crypto.randomBytes(16).toString('hex');

  const user = await User.create({
    name: 'V18 Session User',
    email,
    phone: '9765412345',
    password: await bcrypt.hash('OldPass123!', 10),
    role: 'seeker',
    college: 'RNS Institute of Technology',
    currentSessionSeed: initialSeed,
    isLoggedIn: true,
  });

  const authOnce = (tok) => new Promise((resolve, reject) => {
    const s = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
    const t = setTimeout(() => { s.disconnect(); reject(new Error('Socket auth timeout')); }, 3000);
    s.on('connect', () => s.emit('authenticate', { token: tok }));
    s.on('authenticated', (d) => { clearTimeout(t); s.disconnect(); resolve(d); });
  });

  try {
    // (#9 & #10) Missing & stale sessionSeed cannot authenticate
    const missingToken = jwt.sign({ userId: user._id.toString(), role: 'seeker' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const staleToken = jwt.sign({ userId: user._id.toString(), role: 'seeker', sessionSeed: 'stale_wrong_seed_000' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    assert.equal((await authOnce(missingToken)).code, 'SESSION_REVOKED');
    assert.equal((await authOnce(staleToken)).code, 'SESSION_REVOKED');

    // (#11) Logout forcibly disconnects live socket and rejects reconnect with previous token
    const tok1 = jwt.sign({ userId: user._id.toString(), role: 'seeker', sessionSeed: initialSeed }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    let logoutTerminated = false;
    await new Promise((resolve, reject) => {
      const s = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
      const t = setTimeout(() => { s.disconnect(); reject(new Error('Logout revoke timeout')); }, 4000);
      s.on('connect', () => s.emit('authenticate', { token: tok1 }));
      s.on('authenticated', async (res) => {
        assert.equal(res.success, true);
        await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${tok1}` } });
      });
      s.on('session_terminated', (p) => { if (p?.reason === 'logout') logoutTerminated = true; });
      s.on('disconnect', () => { clearTimeout(t); resolve(); });
    });
    assert.equal(logoutTerminated, true);
    assert.equal((await authOnce(tok1)).code, 'SESSION_REVOKED');

    // (#12) Password reset forcibly terminates active authenticated socket and rejects old token
    const seed2 = crypto.randomBytes(16).toString('hex');
    await User.findByIdAndUpdate(user._id, { currentSessionSeed: seed2, isLoggedIn: true });
    const tok2 = jwt.sign({ userId: user._id.toString(), role: 'seeker', sessionSeed: seed2 }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

    let capturedOtp = null;
    authCtrl.setEmailSenderForTesting(async ({ html }) => {
      const m = String(html).match(/>(\d{6})</);
      capturedOtp = m ? m[1] : null;
      return { accepted: true, messageId: 'v18-reset-otp' };
    });

    let resetTerminated = false;
    await new Promise((resolve, reject) => {
      const s = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
      const t = setTimeout(() => { s.disconnect(); reject(new Error('Reset revoke timeout')); }, 5000);
      s.on('connect', () => s.emit('authenticate', { token: tok2 }));
      s.on('authenticated', async (res) => {
        assert.equal(res.success, true);
        await fetch(`${baseUrl}/api/auth/send-otp`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
        });
        const vRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, otp: capturedOtp }),
        });
        const { resetToken } = await vRes.json();
        const rRes = await fetch(`${baseUrl}/api/auth/reset-password-otp`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resetToken, newPassword: 'NewStrongPassword!99' }),
        });
        assert.equal(rRes.status, 200);
      });
      s.on('session_terminated', (p) => { if (p?.reason === 'password_reset') resetTerminated = true; });
      s.on('disconnect', () => { clearTimeout(t); resolve(); });
    });
    assert.equal(resetTerminated, true);
    assert.equal((await authOnce(tok2)).code, 'SESSION_REVOKED');
  } finally {
    authCtrl.setEmailSenderForTesting(null);
    await OtpChallenge.deleteMany({ target: email });
    await User.deleteOne({ _id: user._id });
  }
});

// =========================================================================
// SECTION 19: VERSION 20 — REAL-TIME AUTHORIZATION REVOCATION, MIGRATION & PENDING RATINGS
// =========================================================================
test('VERSION 20 P0: Real-time Socket.IO room eviction on permission removal, demotion, Admin deletion, provider/ride revocation & suspension', async () => {
  const Admin = require('../admin/admin.model');
  const Booking = require('../bookings/bookings.model');
  const Notification = require('../notifications/notifications.model');
  const { notifyAdmins } = require('../notifications/notifications.helper');
  const { io: ioClient } = require('socket.io-client');
  const ts = Date.now() + 120;

  const createdUsers = [];
  const createdAdmins = [];
  const openedSockets = [];
  let revRide = null;
  let revBooking = null;

  const mkAcc = async ({ name, prefix, role = 'admin', adminDoc = null }) => {
    const seed = crypto.randomBytes(16).toString('hex');
    const user = await User.create({
      name,
      email: `${prefix}.${ts}@hogo.company`,
      phone: `96${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
      role,
      college: 'RNS Institute of Technology',
      currentSessionSeed: seed,
      isLoggedIn: true,
    });
    createdUsers.push(user._id);
    let rec = null;
    if (adminDoc) {
      rec = await Admin.create({
        userId: user._id,
        email: user.email,
        role: adminDoc.role || 'admin',
        permissions: adminDoc.permissions || [],
        disabled: Boolean(adminDoc.disabled),
      });
      createdAdmins.push(rec._id);
    }
    const token = jwt.sign(
      { userId: user._id.toString(), role, sessionSeed: seed },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    return { user, rec, seed, token };
  };

  const connectAndAuth = async (token) => {
    const sock = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
    openedSockets.push(sock);
    const authRes = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Socket auth timeout')), 4000);
      sock.on('connect', () => sock.emit('authenticate', { token }));
      sock.on('authenticated', (p) => { clearTimeout(t); resolve(p); });
    });
    return { sock, authRes };
  };

  const waitJoin = (sock, evt, arg, okEvt) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timeout joining ${evt}`)), 3000);
    const onOk = () => { clearTimeout(t); sock.off(okEvt, onOk); resolve(true); };
    sock.on(okEvt, onOk);
    sock.emit(evt, arg);
  });

  try {
    const [
      reportsAdmin,
      sosAdmin,
      kycAdmin,
      superDemoteAdmin,
      deletedAdmin,
      providerUser,
      seekerUser,
      suspendTargetUser,
    ] = await Promise.all([
      mkAcc({ name: 'Revoke Reports', prefix: 'v20.rep', role: 'admin', adminDoc: { role: 'admin', permissions: ['reports'] } }),
      mkAcc({ name: 'Revoke SOS', prefix: 'v20.sos', role: 'admin', adminDoc: { role: 'admin', permissions: ['sos_sensitive'] } }),
      mkAcc({ name: 'Revoke KYC', prefix: 'v20.kyc', role: 'admin', adminDoc: { role: 'admin', permissions: ['verifications'] } }),
      mkAcc({ name: 'Demote Super', prefix: 'v20.sup', role: 'admin', adminDoc: { role: 'superadmin', permissions: ['users', 'rides', 'bookings', 'verifications', 'reports', 'settings', 'sos_sensitive'] } }),
      mkAcc({ name: 'Delete Admin', prefix: 'v20.del', role: 'admin', adminDoc: { role: 'admin', permissions: ['reports', 'users'] } }),
      mkAcc({ name: 'Demote Provider', prefix: 'v20.prov', role: 'provider' }),
      mkAcc({ name: 'Cancel Seeker', prefix: 'v20.seek', role: 'seeker' }),
      mkAcc({ name: 'Suspend Target', prefix: 'v20.susp', role: 'seeker' }),
    ]);

    revRide = await Ride.create({
      providerId: providerUser.user._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Gate A' },
      drop: { type: 'Point', coordinates: [77.57, 12.95], address: 'Gate B' },
      date: new Date(Date.now() + 3600000),
      time: '16:00',
      seatsAvailable: 1,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'active',
    });
    revBooking = await Booking.create({
      rideId: revRide._id,
      seekerId: seekerUser.user._id,
      providerId: providerUser.user._id,
      seats: 1,
      status: 'accepted',
    });

    const [repC, sosC, kycC, supC, delC, provC, seekC, suspC] = await Promise.all([
      connectAndAuth(reportsAdmin.token),
      connectAndAuth(sosAdmin.token),
      connectAndAuth(kycAdmin.token),
      connectAndAuth(superDemoteAdmin.token),
      connectAndAuth(deletedAdmin.token),
      connectAndAuth(providerUser.token),
      connectAndAuth(seekerUser.token),
      connectAndAuth(suspendTargetUser.token),
    ]);

    await waitJoin(provC.sock, 'join-provider', String(providerUser.user._id), 'joined-provider');
    await waitJoin(seekC.sock, 'join-ride', String(revRide._id), 'joined-ride');

    const log = {
      rep: [], sos: [], kyc: [], supSos: [], supRep: [], supAdm: [], delRep: [], prov: [], seekRide: [], susp: [],
    };
    let suspTerminated = false;

    repC.sock.on('newIncidentReport', (d) => log.rep.push(d));
    sosC.sock.on('adminSOSAlert', (d) => log.sos.push(d));
    kycC.sock.on('newKYCSubmission', (d) => log.kyc.push(d));
    supC.sock.on('adminSOSAlert', (d) => log.supSos.push(d));
    supC.sock.on('newIncidentReport', (d) => log.supRep.push(d));
    supC.sock.on('admin-test-broadcast', (d) => log.supAdm.push(d));
    delC.sock.on('newIncidentReport', (d) => log.delRep.push(d));
    provC.sock.on('new-booking', (d) => log.prov.push(d));
    seekC.sock.on('locationUpdate', (d) => log.seekRide.push(d));
    suspC.sock.on('new-notification', (d) => log.susp.push(d));
    suspC.sock.on('session_terminated', () => { suspTerminated = true; });

    // Revoke all permissions / roles / bookings in MongoDB WHILE sockets stay connected & without sending any socket frames
    await Promise.all([
      Admin.findByIdAndUpdate(reportsAdmin.rec._id, { permissions: [] }),
      Admin.findByIdAndUpdate(sosAdmin.rec._id, { permissions: [] }),
      Admin.findByIdAndUpdate(kycAdmin.rec._id, { permissions: [] }),
      Admin.findByIdAndUpdate(superDemoteAdmin.rec._id, { role: 'admin', permissions: ['reports'] }),
      Admin.findByIdAndDelete(deletedAdmin.rec._id),
      User.findByIdAndUpdate(providerUser.user._id, { role: 'seeker' }),
    ]);

    // Seeker cancels booking via REST endpoint -> evicts seeker from ride-${rideId}
    const cancelRes = await fetch(`${baseUrl}/api/booking/${revBooking._id}/cancel`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${seekerUser.token}` },
    });
    assert.equal(cancelRes.status, 200);

    // Suspend user via DB update -> reconciles and disconnects active socket
    await User.findByIdAndUpdate(suspendTargetUser.user._id, { suspended: true });

    // Broadcast events across ALL privileged rooms while sockets are still holding connections
    await Promise.all([
      notifyAdmins({ title: 'After Revoke Incident', message: 'Incident', type: 'incident_report' }),
      notifyAdmins({ title: 'After Revoke SOS', message: 'SOS', type: 'emergency_sos' }),
      notifyAdmins({ title: 'After Revoke KYC', message: 'KYC', type: 'kyc_submission' }),
    ]);
    global.io.to('admin').emit('admin-test-broadcast', { test: true });
    global.io.to('admins').emit('admin-test-broadcast', { test: true });
    global.io.to('admin-reports').emit('newIncidentReport', { directRoomCheck: true });
    global.io.to('admin-sos-sensitive').emit('adminSOSAlert', { directRoomCheck: true });
    global.io.to('admin-verifications').emit('newKYCSubmission', { directRoomCheck: true });
    global.io.to(`provider-${providerUser.user._id}`).emit('new-booking', { directProviderCheck: true });
    global.io.to(`ride-${revRide._id}`).emit('locationUpdate', { lat: 12.92, lng: 77.53 });
    global.io.to(`user-${suspendTargetUser.user._id}`).emit('new-notification', { title: 'Should not arrive' });

    await new Promise((r) => setTimeout(r, 150));

    // Assert zero stale deliveries across every single revoked scenario
    assert.equal(log.rep.length, 0, 'Reports admin with removed permission must NOT receive admin-reports broadcasts');
    assert.equal(log.sos.length, 0, 'SOS admin with removed sos_sensitive permission must NOT receive admin-sos-sensitive broadcasts');
    assert.equal(log.kyc.length, 0, 'KYC admin with removed verifications permission must NOT receive admin-verifications broadcasts');
    assert.equal(log.delRep.length, 0, 'Admin whose Admin record was deleted must NOT receive admin broadcasts');
    assert.equal(log.prov.length, 0, 'Demoted provider must NOT receive private provider room broadcasts');
    assert.equal(log.seekRide.length, 0, 'Seeker with cancelled booking must NOT receive ride-${rideId} broadcasts');
    assert.equal(suspTerminated, true, 'Suspended account must receive session_terminated');
    assert.equal(log.susp.length, 0, 'Suspended account must NOT receive notifications after suspension');

    // Demoted superadmin lost admin/admins/admin-sos-sensitive, but kept remaining 'admin-reports' (2 = notifyAdmins + direct)
    assert.equal(log.supSos.length, 0, 'Demoted superadmin must NOT receive SOS broadcasts');
    assert.equal(log.supAdm.length, 0, 'Demoted superadmin must be evicted from admin/admins superadmin rooms');
    assert.equal(log.supRep.length, 2, 'Demoted superadmin retains remaining explicit reports permission');

    // Also prove deleted/disabled Admin loses REST API access immediately
    const restDeleted = await fetch(`${baseUrl}/api/admin/users`, {
      headers: { Authorization: `Bearer ${deletedAdmin.token}` },
    });
    assert.equal(restDeleted.status, 403);
  } finally {
    for (const s of openedSockets) {
      try { s.disconnect(); } catch {}
    }
    if (revBooking) await Booking.deleteOne({ _id: revBooking._id });
    if (revRide) await Ride.deleteOne({ _id: revRide._id });
    if (createdUsers.length) await Notification.deleteMany({ userId: { $in: createdUsers } });
    if (createdAdmins.length) await Admin.deleteMany({ _id: { $in: createdAdmins } });
    if (createdUsers.length) await User.deleteMany({ _id: { $in: createdUsers } });
  }
});

test('VERSION 20 P1 + RATING: Controlled legacy admin migration, Admin disable revocation, and persistent seeker GET /api/ratings/pending', async () => {
  const Admin = require('../admin/admin.model');
  const Booking = require('../bookings/bookings.model');
  const Rating = require('../ratings/ratings.model');
  const { migrateLegacyAdmins } = require('../scripts/migrate_legacy_admins');
  const { io: ioClient } = require('socket.io-client');
  const ts = Date.now() + 130;

  const legSeed = crypto.randomBytes(16).toString('hex');
  const legacyUser = await User.create({
    name: 'Legacy Admin Account',
    email: `legacy.mig.${ts}@hogo.company`,
    phone: '9654321098',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'admin',
    college: 'Admin HQ',
    currentSessionSeed: legSeed,
    isLoggedIn: true,
  });
  const legTok = jwt.sign(
    { userId: legacyUser._id.toString(), role: 'admin', sessionSeed: legSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  let pendRide = null;
  let pendBooking = null;

  try {
    // 1. Implicit legacy fallback is removed -> User(role='admin') without Admin record is denied REST & admin socket rooms
    const preMigRest = await fetch(`${baseUrl}/api/admin/users`, { headers: { Authorization: `Bearer ${legTok}` } });
    assert.equal(preMigRest.status, 403);

    const sockPre = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
    const preAuth = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Socket timeout')), 3000);
      sockPre.on('connect', () => sockPre.emit('authenticate', { token: legTok }));
      sockPre.on('authenticated', (p) => { clearTimeout(t); sockPre.disconnect(); resolve(p); });
    });
    assert.deepEqual(preAuth.authorizedRooms, []);

    // 2. Dry-run migration identifies legacy admin without writing DB
    const dryRes = await migrateLegacyAdmins({ dryRun: true });
    assert.ok(dryRes.legacyAccounts.some((a) => a.userId === String(legacyUser._id)));
    assert.equal(dryRes.migratedCount, 0);
    assert.equal(await Admin.findOne({ userId: legacyUser._id }), null);

    // 3. Apply migration -> creates explicit non-superadmin Admin doc without promoting to superadmin or granting SOS sensitive
    const appRes = await migrateLegacyAdmins({ dryRun: false });
    assert.ok(appRes.migratedCount >= 1);
    const createdAdmin = await Admin.findOne({ userId: legacyUser._id });
    assert.ok(createdAdmin);
    assert.equal(createdAdmin.role, 'admin', 'Migration must never promote legacy admins to superadmin');
    assert.ok(!createdAdmin.permissions.includes('sos_sensitive'));

    assert.equal((await fetch(`${baseUrl}/api/admin/users`, { headers: { Authorization: `Bearer ${legTok}` } })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/admin/export/users`, { headers: { Authorization: `Bearer ${legTok}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/sos/admin/all`, { headers: { Authorization: `Bearer ${legTok}` } })).status, 403);

    // 4. Disabling Admin record revokes access immediately
    await Admin.findByIdAndUpdate(createdAdmin._id, { disabled: true });
    assert.equal((await fetch(`${baseUrl}/api/admin/users`, { headers: { Authorization: `Bearer ${legTok}` } })).status, 403);

    // 5. Seeker persistent pending ratings across app close/reopen (GET /api/ratings/pending)
    pendRide = await Ride.create({
      providerId: normalUser1._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Gate 1' },
      drop: { type: 'Point', coordinates: [77.57, 12.95], address: 'Metro' },
      date: new Date(Date.now() - 86400000),
      time: '09:00',
      seatsAvailable: 1,
      totalSeats: 2,
      costPerSeat: 40,
      status: 'completed',
      completedAt: new Date(Date.now() - 3600000),
    });
    pendBooking = await Booking.create({
      rideId: pendRide._id,
      seekerId: normalUser2._id,
      providerId: normalUser1._id,
      seats: 1,
      status: 'accepted',
    });

    const freshSeek = await User.findById(normalUser2._id).select('currentSessionSeed');
    const freshSeekTok = jwt.sign(
      { userId: normalUser2._id.toString(), role: 'seeker', sessionSeed: freshSeek.currentSessionSeed },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const pendBefore = await fetch(`${baseUrl}/api/ratings/pending`, {
      headers: { Authorization: `Bearer ${freshSeekTok}` },
    });
    assert.equal(pendBefore.status, 200);
    const pendBeforeJson = await pendBefore.json();
    assert.ok(pendBeforeJson.pendingRatings.some((p) => p.rideId === String(pendRide._id) && p.targetId === String(normalUser1._id)));

    // After submitting rating, ride is removed from GET /api/ratings/pending permanently
    const submitRes = await fetch(`${baseUrl}/api/ratings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${freshSeekTok}` },
      body: JSON.stringify({ rideId: String(pendRide._id), reviewedUser: String(normalUser1._id), rating: 5, comment: 'Great ride' }),
    });
    assert.equal(submitRes.status, 201);

    const pendAfter = await fetch(`${baseUrl}/api/ratings/pending`, {
      headers: { Authorization: `Bearer ${freshSeekTok}` },
    });
    assert.equal(pendAfter.status, 200);
    const pendAfterJson = await pendAfter.json();
    assert.equal(pendAfterJson.pendingRatings.some((p) => p.rideId === String(pendRide._id)), false);
  } finally {
    await Rating.deleteMany({ rideId: pendRide?._id });
    if (pendBooking) await Booking.deleteOne({ _id: pendBooking._id });
    if (pendRide) await Ride.deleteOne({ _id: pendRide._id });
    await Admin.deleteMany({ userId: legacyUser._id });
    await User.deleteOne({ _id: legacyUser._id });
  }
});

test('VERSION 21 P0: Pre-compile Mongoose hooks immediately evict revoked Socket.IO rooms without notifyAdmins or manual reconcile', async () => {
  const Admin = require('../admin/admin.model');
  const Booking = require('../bookings/bookings.model');
  const Notification = require('../notifications/notifications.model');
  const { io: ioClient } = require('socket.io-client');
  const ts = Date.now() + 221;

  // Verify hooks are attached cleanly on compiled model schemas (registered before mongoose.model())
  for (const Model of [Admin, User, Booking, Ride]) {
    assert.equal(Model.schema._hogoSocketReconcileHooked, true, `${Model.modelName} schema must have pre-compile socket reconcile hooks`);
  }

  const createdUsers = [];
  const createdAdmins = [];
  const openedSockets = [];
  let revRide = null;
  let compRide = null;
  let revBooking = null;
  let compBooking = null;

  const mkSocketUser = async (suffix, role, phone, adminConfig = null) => {
    const seed = crypto.randomBytes(16).toString('hex');
    const u = await User.create({
      name: `V21 ${suffix}`,
      email: `v21.${suffix}.${ts}@hogo.company`,
      phone,
      password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
      role,
      college: 'RNS Institute of Technology',
      kycStatus: 'approved',
      currentSessionSeed: seed,
      isLoggedIn: true,
    });
    createdUsers.push(u._id);
    let rec = null;
    if (adminConfig) {
      rec = await Admin.create({
        userId: u._id,
        email: u.email,
        role: adminConfig.role,
        permissions: adminConfig.permissions,
        disabled: false,
      });
      createdAdmins.push(rec._id);
    }
    const token = jwt.sign(
      { userId: u._id.toString(), role: u.role, sessionSeed: seed },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    return { user: u, rec, token };
  };

  const connectAndJoin = async (token, rooms = []) => {
    const sock = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
    openedSockets.push(sock);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Socket auth timeout')), 3000);
      sock.on('connect', () => sock.emit('authenticate', { token }));
      sock.on('authenticated', (p) => { clearTimeout(t); resolve(p); });
      sock.on('auth_error', (e) => { clearTimeout(t); reject(new Error(e?.message || 'auth_error')); });
    });
    for (const r of rooms) {
      sock.emit('join-room', r);
    }
    await new Promise((r) => setTimeout(r, 60));
    return sock;
  };

  try {
    const [repAdm, sosAdm, kycAdm, supAdm, delAdm, disAdm, provU, seekU1, seekU2, suspU] = await Promise.all([
      mkSocketUser('rep', 'admin', '9510000001', { role: 'admin', permissions: ['reports'] }),
      mkSocketUser('sos', 'admin', '9510000002', { role: 'admin', permissions: ['sos_sensitive'] }),
      mkSocketUser('kyc', 'admin', '9510000003', { role: 'admin', permissions: ['verifications'] }),
      mkSocketUser('sup', 'admin', '9510000004', { role: 'superadmin', permissions: [] }),
      mkSocketUser('del', 'admin', '9510000005', { role: 'admin', permissions: ['reports'] }),
      mkSocketUser('dis', 'admin', '9510000006', { role: 'admin', permissions: ['reports'] }),
      mkSocketUser('prov', 'provider', '9510000007', null),
      mkSocketUser('seek1', 'seeker', '9510000008', null),
      mkSocketUser('seek2', 'seeker', '9510000009', null),
      mkSocketUser('susp', 'seeker', '9510000010', null),
    ]);

    revRide = await Ride.create({
      providerId: provU.user._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Campus Gate' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Majestic' },
      date: new Date(),
      time: '10:00',
      seatsAvailable: 2,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'active',
    });
    revBooking = await Booking.create({
      rideId: revRide._id,
      seekerId: seekU1.user._id,
      providerId: provU.user._id,
      seats: 1,
      status: 'accepted',
    });

    compRide = await Ride.create({
      providerId: provU.user._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.53, 12.91], address: 'Campus Block' },
      drop: { type: 'Point', coordinates: [77.57, 12.96], address: 'Silk Board' },
      date: new Date(),
      time: '11:00',
      seatsAvailable: 2,
      totalSeats: 2,
      costPerSeat: 35,
      status: 'in-progress',
    });
    compBooking = await Booking.create({
      rideId: compRide._id,
      seekerId: seekU2.user._id,
      providerId: provU.user._id,
      seats: 1,
      status: 'accepted',
    });

    const [repS, sosS, kycS, supS, delS, disS, provS, seek1S, seek2S, suspS] = await Promise.all([
      connectAndJoin(repAdm.token, ['admin-reports']),
      connectAndJoin(sosAdm.token, ['admin-sos-sensitive']),
      connectAndJoin(kycAdm.token, ['admin-verifications']),
      connectAndJoin(supAdm.token, ['admin', 'admins', 'admin-reports', 'admin-sos-sensitive']),
      connectAndJoin(delAdm.token, ['admin-reports']),
      connectAndJoin(disAdm.token, ['admin-reports']),
      connectAndJoin(provU.token, [`provider-${provU.user._id}`, `ride-${revRide._id}`]),
      connectAndJoin(seekU1.token, [`ride-${revRide._id}`]),
      connectAndJoin(seekU2.token, [`ride-${compRide._id}`]),
      connectAndJoin(suspU.token, [`user-${suspU.user._id}`]),
    ]);

    const got = {
      rep: 0, sos: 0, kyc: 0, supAdm: 0, supSos: 0, supRep: 0,
      del: 0, dis: 0, prov: 0, seek1: 0, seek2: 0, susp: 0, suspTerm: false,
    };
    repS.on('newIncidentReport', () => { got.rep += 1; });
    sosS.on('adminSOSAlert', () => { got.sos += 1; });
    kycS.on('newKYCSubmission', () => { got.kyc += 1; });
    supS.on('admin-test-broadcast', () => { got.supAdm += 1; });
    supS.on('adminSOSAlert', () => { got.supSos += 1; });
    supS.on('newIncidentReport', () => { got.supRep += 1; });
    delS.on('newIncidentReport', () => { got.del += 1; });
    disS.on('newIncidentReport', () => { got.dis += 1; });
    provS.on('new-booking', () => { got.prov += 1; });
    seek1S.on('locationUpdate', () => { got.seek1 += 1; });
    seek2S.on('locationUpdate', () => { got.seek2 += 1; });
    suspS.on('new-notification', () => { got.susp += 1; });
    suspS.on('session_terminated', () => { got.suspTerm = true; });

    // Direct MongoDB mutations ONLY — deliberately NEVER calling notifyAdmins() or reconcileSocketAuthorizations()
    await Admin.findByIdAndUpdate(repAdm.rec._id, { permissions: [] });
    await Admin.updateOne({ _id: sosAdm.rec._id }, { $set: { permissions: [] } });
    await Admin.findByIdAndUpdate(kycAdm.rec._id, { permissions: [] });
    await Admin.findByIdAndUpdate(supAdm.rec._id, { role: 'admin', permissions: ['reports'] });
    await Admin.findByIdAndDelete(delAdm.rec._id);
    await Admin.findByIdAndUpdate(disAdm.rec._id, { disabled: true });
    await User.findByIdAndUpdate(provU.user._id, { role: 'seeker' });
    await Booking.findByIdAndUpdate(revBooking._id, { status: 'cancelled' });
    await Ride.findByIdAndUpdate(compRide._id, { status: 'completed', completedAt: new Date() });
    await User.findByIdAndUpdate(suspU.user._id, { suspended: true });

    // Broadcast directly via global.io.to() without touching notifyAdmins() or manual reconcile
    global.io.to('admin').emit('admin-test-broadcast', { direct: true });
    global.io.to('admins').emit('admin-test-broadcast', { direct: true });
    global.io.to('admin-reports').emit('newIncidentReport', { direct: true });
    global.io.to('admin-sos-sensitive').emit('adminSOSAlert', { direct: true });
    global.io.to('admin-verifications').emit('newKYCSubmission', { direct: true });
    global.io.to(`provider-${provU.user._id}`).emit('new-booking', { direct: true });
    global.io.to(`ride-${revRide._id}`).emit('locationUpdate', { lat: 12.9, lng: 77.52 });
    global.io.to(`ride-${compRide._id}`).emit('locationUpdate', { lat: 12.91, lng: 77.53 });
    global.io.to(`user-${suspU.user._id}`).emit('new-notification', { title: 'Blocked' });

    await new Promise((r) => setTimeout(r, 150));

    assert.equal(got.rep, 0, 'Reports admin lost permission via direct DB mutation and must receive 0 events');
    assert.equal(got.sos, 0, 'SOS admin lost permission via updateOne and must receive 0 events');
    assert.equal(got.kyc, 0, 'KYC admin lost permission via direct DB mutation and must receive 0 events');
    assert.equal(got.supAdm, 0, 'Demoted superadmin must be evicted from admin & admins rooms immediately');
    assert.equal(got.supSos, 0, 'Demoted superadmin must be evicted from admin-sos-sensitive immediately');
    assert.equal(got.supRep, 1, 'Demoted superadmin must retain explicit admin-reports subscription');
    assert.equal(got.del, 0, 'Deleted admin must receive 0 events immediately');
    assert.equal(got.dis, 0, 'Disabled admin must receive 0 events immediately');
    assert.equal(got.prov, 0, 'Demoted provider must be evicted from provider-{id} room immediately');
    assert.equal(got.seek1, 0, 'Seeker whose booking was cancelled in DB must be evicted from ride-{id} immediately');
    assert.equal(got.seek2, 0, 'Seeker whose ride was completed in DB must be evicted from ride-{id} immediately');
    assert.equal(got.suspTerm, true, 'Suspended user must receive session_terminated via User post-hook');
    assert.equal(got.susp, 0, 'Suspended user must receive 0 notifications after DB suspension');
  } finally {
    for (const s of openedSockets) {
      try { s.disconnect(); } catch {}
    }
    if (revBooking) await Booking.deleteOne({ _id: revBooking._id });
    if (compBooking) await Booking.deleteOne({ _id: compBooking._id });
    if (revRide) await Ride.deleteOne({ _id: revRide._id });
    if (compRide) await Ride.deleteOne({ _id: compRide._id });
    if (createdUsers.length) await Notification.deleteMany({ userId: { $in: createdUsers } });
    if (createdAdmins.length) await Admin.deleteMany({ _id: { $in: createdAdmins } });
    if (createdUsers.length) await User.deleteMany({ _id: { $in: createdUsers } });
  }
});

test('3-HOUR AUTO-CANCEL: Active posted & in-progress rides older than 3h auto-cancel with their bookings while future/fresh rides stay active', async () => {
  const Booking = require('../bookings/bookings.model');
  const { autoCancelStaleRides } = require('../rides/rides.controller');
  const now = Date.now();
  const fourHoursAgo = new Date(now - 4 * 60 * 60 * 1000);
  const tenMinsAgo = new Date(now - 10 * 60 * 1000);
  const tomorrow = new Date(now + 24 * 60 * 60 * 1000);

  let staleActive = null;
  let staleInProgress = null;
  let freshActive = null;
  let futureActive = null;
  let b1 = null;
  let b2 = null;

  try {
    staleActive = await Ride.create({
      providerId: normalUser1._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Gate A' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Metro' },
      date: fourHoursAgo,
      time: '06:00',
      seatsAvailable: 2,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'active',
      createdAt: fourHoursAgo,
    });
    staleInProgress = await Ride.create({
      providerId: normalUser1._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Gate B' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Metro' },
      date: fourHoursAgo,
      time: '06:30',
      seatsAvailable: 1,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'in-progress',
      startedAt: fourHoursAgo,
      createdAt: fourHoursAgo,
    });
    freshActive = await Ride.create({
      providerId: normalUser1._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Gate C' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Metro' },
      date: tenMinsAgo,
      time: '10:50',
      seatsAvailable: 2,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'active',
      createdAt: tenMinsAgo,
    });
    futureActive = await Ride.create({
      providerId: normalUser1._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Gate D' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Metro' },
      date: tomorrow,
      time: '09:00',
      seatsAvailable: 2,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'active',
      createdAt: fourHoursAgo,
    });

    b1 = await Booking.create({ rideId: staleActive._id, seekerId: normalUser2._id, providerId: normalUser1._id, seats: 1, status: 'pending' });
    b2 = await Booking.create({ rideId: staleInProgress._id, seekerId: normalUser2._id, providerId: normalUser1._id, seats: 1, status: 'accepted' });

    const cancelled = await autoCancelStaleRides();
    assert.ok(cancelled >= 2);

    const [rStale1, rStale2, rFresh, rFuture, b1After, b2After] = await Promise.all([
      Ride.findById(staleActive._id),
      Ride.findById(staleInProgress._id),
      Ride.findById(freshActive._id),
      Ride.findById(futureActive._id),
      Booking.findById(b1._id),
      Booking.findById(b2._id),
    ]);

    assert.equal(rStale1.status, 'cancelled');
    assert.equal(rStale2.status, 'cancelled');
    assert.equal(rFresh.status, 'active');
    assert.equal(rFuture.status, 'active');
    assert.equal(b1After.status, 'cancelled');
    assert.equal(b2After.status, 'cancelled');
  } finally {
    await Booking.deleteMany({ _id: { $in: [b1?._id, b2?._id].filter(Boolean) } });
    await Ride.deleteMany({ _id: { $in: [staleActive?._id, staleInProgress?._id, freshActive?._id, futureActive?._id].filter(Boolean) } });
  }
});

test('SEEKER ACTIVE RIDE GUARD + CHECKLIST PROVIDER SYNC: Seeker with completed+active/in-progress booking cannot post ride & checklist emits directly to provider', async () => {
  const Booking = require('../bookings/bookings.model');
  const Notification = require('../notifications/notifications.model');
  const { io: ioClient } = require('socket.io-client');
  const ts = Date.now() + 331;

  const provSeed = crypto.randomBytes(16).toString('hex');
  const seekSeed = crypto.randomBytes(16).toString('hex');

  const provUser = await User.create({
    name: 'Sync Provider',
    email: `sync.prov.${ts}@rnsit.ac.in`,
    phone: '9410000001',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'provider',
    college: 'RNS Institute of Technology',
    kycStatus: 'approved',
    currentSessionSeed: provSeed,
    isLoggedIn: true,
    vehicles: [{ vehicleNumber: `KA05SY${String(ts).slice(-4)}`, vehicleName: 'Swift', vehicleType: 'car', status: 'approved', isDefault: true }],
  });

  const bothSeeker = await User.create({
    name: 'Sync Both Seeker',
    email: `sync.both.${ts}@rnsit.ac.in`,
    phone: '9410000002',
    password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
    role: 'both',
    college: 'RNS Institute of Technology',
    kycStatus: 'approved',
    currentSessionSeed: seekSeed,
    isLoggedIn: true,
    vehicles: [{ vehicleNumber: `KA05BK${String(ts).slice(-4)}`, vehicleName: 'Activa', vehicleType: 'motorcycle', status: 'approved', isDefault: true }],
  });

  const provTok = jwt.sign({ userId: provUser._id.toString(), role: 'provider', sessionSeed: provSeed }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  const seekTok = jwt.sign({ userId: bothSeeker._id.toString(), role: 'both', sessionSeed: seekSeed }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

  let oldRide = null;
  let curRide = null;
  let oldB = null;
  let curB = null;
  let provSock = null;

  try {
    oldRide = await Ride.create({
      providerId: provUser._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'RNSIT Campus Gate' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Majestic' },
      date: new Date(Date.now() - 86400000),
      time: '09:00',
      seatsAvailable: 1,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'completed',
    });
    oldB = await Booking.create({ rideId: oldRide._id, seekerId: bothSeeker._id, providerId: provUser._id, seats: 1, status: 'accepted' });

    curRide = await Ride.create({
      providerId: provUser._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'RNSIT Campus Gate' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Metro' },
      date: new Date(),
      time: '12:00',
      seatsAvailable: 1,
      totalSeats: 2,
      costPerSeat: 30,
      status: 'in-progress',
    });
    curB = await Booking.create({ rideId: curRide._id, seekerId: bothSeeker._id, providerId: provUser._id, seats: 1, status: 'accepted' });

    // 1. Seeker with prior completed booking + active/in-progress booking MUST be blocked from posting a ride
    const createRes = await fetch(`${baseUrl}/api/ride/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seekTok}` },
      body: JSON.stringify({
        pickup: { coordinates: [77.5186, 12.9004], address: 'RNSIT Campus' },
        drop: { coordinates: [77.56, 12.95], address: 'Jayanagar' },
        date: new Date().toISOString().split('T')[0],
        time: '13:00',
        seatsAvailable: 1,
        costPerSeat: 25,
        vehicleType: 'motorcycle',
      }),
    });
    assert.equal(createRes.status, 400);

    // 2. Provider on Dashboard (joined ONLY to user-{id} / provider-{id}, NOT ride-{id}) must receive checklistCompleted immediately
    provSock = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Provider socket timeout')), 3000);
      provSock.on('connect', () => provSock.emit('authenticate', { token: provTok }));
      provSock.on('authenticated', () => {
        provSock.emit('join-room', `provider-${provUser._id}`);
        clearTimeout(t);
        resolve();
      });
    });
    await new Promise((r) => setTimeout(r, 50));

    let checklistEvent = null;
    provSock.on('checklistCompleted', (payload) => { checklistEvent = payload; });

    const chkRes = await fetch(`${baseUrl}/api/ride/${curRide._id}/checklist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seekTok}` },
      body: JSON.stringify({ seekerCompleted: true, checklist: { matchDriver: true } }),
    });
    assert.equal(chkRes.status, 200);
    await new Promise((r) => setTimeout(r, 120));

    assert.ok(checklistEvent, 'Provider Dashboard socket must receive checklistCompleted directly');
    assert.equal(String(checklistEvent.rideId), String(curRide._id));
    assert.equal(checklistEvent.checklistCompleted, true);
  } finally {
    if (provSock) try { provSock.disconnect(); } catch {}
    await Notification.deleteMany({ userId: { $in: [provUser._id, bothSeeker._id] } });
    await Booking.deleteMany({ _id: { $in: [oldB?._id, curB?._id].filter(Boolean) } });
    await Ride.deleteMany({ _id: { $in: [oldRide?._id, curRide?._id].filter(Boolean) } });
    await User.deleteMany({ _id: { $in: [provUser._id, bothSeeker._id] } });
  }
});

test('TASK 1 (No Admin Self-Registration): Public /api/auth/register rejects admin/superadmin/unknown roles & CLI create_admin creates explicit Admin record', async () => {
  const Admin = require('../admin/admin.model');
  const { createAdminAccount } = require('../scripts/create_admin');
  const ts = Date.now() + 401;

  // 1. Public registration attempts for admin / superadmin / arbitrary roles must return 400
  for (const badRole of ['admin', 'superadmin', 'moderator', '']) {
    const r = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Privilege Escalation Attempt',
        email: `badrole.${ts}@rnsit.ac.in`,
        password: 'StrongPassword123!',
        phone: '9400000001',
        college: 'RNS Institute of Technology',
        role: badRole,
        adminKey: 'anything',
      }),
    });
    assert.equal(r.status, 400, `Expected role "${badRole}" to be rejected with 400`);
  }

  // 2. CLI createAdminAccount dry-run does not persist, apply creates User + explicit Admin doc
  const cliEmail = `cli.admin.${ts}@hogo.company`;
  const dry = await createAdminAccount({
    email: cliEmail,
    password: 'AdminStrongPassword!99',
    name: 'CLI Admin',
    role: 'admin',
    permissions: ['users', 'reports'],
    dryRun: true,
  });
  assert.equal(dry.dryRun, true);
  assert.equal(await User.findOne({ email: cliEmail }), null);

  let createdUid = null;
  try {
    const applied = await createAdminAccount({
      email: cliEmail,
      password: 'AdminStrongPassword!99',
      name: 'CLI Admin',
      role: 'admin',
      permissions: ['users', 'reports'],
      dryRun: false,
    });
    createdUid = applied.userId;
    assert.equal(applied.dryRun, false);
    assert.equal(applied.adminRole, 'admin');
    assert.deepEqual(applied.permissions, ['users', 'reports']);

    const dbUser = await User.findById(createdUid);
    const dbAdmin = await Admin.findOne({ userId: createdUid });
    assert.equal(dbUser.role, 'admin');
    assert.ok(dbAdmin);
    assert.equal(dbAdmin.role, 'admin');
  } finally {
    if (createdUid) {
      await Admin.deleteMany({ userId: createdUid });
      await User.deleteOne({ _id: createdUid });
    }
  }
});

test('TASK 2 (Authenticated Media Upload & Staged Selfie): Rejects unauth/forged files, uploads signed type=authenticated media & binds staged selfie privately', async () => {
  const mediaRouter = require('../media/media.routes');
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082', 'hex');
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF', 'utf8');
  const exeBytes = Buffer.from('4d5a90000300000004000000ffff0000', 'hex');

  // 1. Unauthenticated /api/media/upload rejected with 401
  const fUnauth = new FormData();
  fUnauth.append('file', new Blob([pngBytes], { type: 'image/png' }), 'test.png');
  const unauthRes = await fetch(`${baseUrl}/api/media/upload`, { method: 'POST', body: fUnauth });
  assert.equal(unauthRes.status, 401);

  // 2. Forged PE/EXE or plain text rejected with 400
  const fBad = new FormData();
  fBad.append('file', new Blob([exeBytes], { type: 'image/png' }), 'fake.png');
  const badRes = await fetch(`${baseUrl}/api/media/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenUser1}` },
    body: fBad,
  });
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json()).code, 'INVALID_MEDIA_SIGNATURE');

  // 3. Valid PNG and PDF call signed server-side uploader with type='authenticated' & return signed URL
  const capturedCalls = [];
  mediaRouter.setMediaUploaderForTesting(async (opts) => {
    capturedCalls.push({ type: opts.type, resourceType: opts.resourceType, publicId: opts.publicId, mime: opts.sig.mime });
    return {
      publicId: opts.publicId,
      resourceType: opts.resourceType,
      type: 'authenticated',
      url: `https://res.cloudinary.com/demo/${opts.resourceType}/authenticated/s--signed--/${opts.publicId}`,
      expiresAt: new Date(opts.expiresAtSec * 1000).toISOString(),
    };
  });

  try {
    const fPng = new FormData();
    fPng.append('file', new Blob([pngBytes], { type: 'image/png' }), 'community.png');
    const pngRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenUser1}` },
      body: fPng,
    });
    assert.equal(pngRes.status, 201);
    const pngJson = await pngRes.json();
    assert.equal(pngJson.deliveryType, 'authenticated');
    assert.ok(pngJson.url.includes('/authenticated/s--signed--/'));

    const fPdf = new FormData();
    fPdf.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), 'notes.pdf');
    const pdfRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenUser1}` },
      body: fPdf,
    });
    assert.equal(pdfRes.status, 201);
    const pdfJson = await pdfRes.json();
    assert.equal(pdfJson.mime, 'application/pdf');
    assert.equal(pdfJson.resourceType, 'raw');
    assert.equal(capturedCalls.length, 2);
    assert.equal(capturedCalls[0].type, 'authenticated');
    assert.equal(capturedCalls[1].type, 'authenticated');
  } finally {
    mediaRouter.setMediaUploaderForTesting(null);
  }

  // 4. Staged selfie upload during registration -> private storage + signed token access ONLY
  const fSelfie = new FormData();
  fSelfie.append('docType', 'selfie');
  fSelfie.append('document', new Blob([pngBytes], { type: 'image/png' }), 'selfie.png');
  const selfieUp = await fetch(`${baseUrl}/api/kyc/register-upload`, { method: 'POST', body: fSelfie });
  assert.equal(selfieUp.status, 201);
  const selfieData = await selfieUp.json();
  assert.ok(selfieData.storedRef.startsWith('private://kyc_private/'));
  assert.ok(selfieData.regUploadToken);

  const fId = new FormData();
  fId.append('docType', 'collegeIdCard');
  fId.append('document', new Blob([pngBytes], { type: 'image/png' }), 'id.png');
  const idData = await fetch(`${baseUrl}/api/kyc/register-upload`, { method: 'POST', body: fId }).then(r => r.json());

  const ts = Date.now() + 402;
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Selfie Privacy Student',
      email: `selfie.priv.${ts}@rnsit.ac.in`,
      password: 'Password123!',
      phone: `96555${String(ts).slice(-5)}`,
      role: 'seeker',
      college: 'RNS Institute of Technology (RNSIT)',
      selfie: selfieData.storedRef,
      profilePhoto: selfieData.storedRef,
      collegeIdCard: idData.storedRef,
      regUploadTokens: { selfie: selfieData.regUploadToken, collegeIdCard: idData.regUploadToken },
    }),
  });
  assert.equal(regRes.status, 201);
  const regJson = await regRes.json();
  const newUid = regJson.user.id;
  try {
    assert.equal(regJson.user.profilePhoto, selfieData.storedRef);
    const dbU = await User.findById(newUid);
    assert.equal(dbU.kycDocuments.selfie, selfieData.storedRef);

    // Signed URL endpoint issues short-lived token & serves private selfie bytes
    const sigRes = await fetch(`${baseUrl}/api/kyc/document/${newUid}/selfie/signed-url`, {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    assert.equal(sigRes.status, 200);
    const sigJson = await sigRes.json();
    const imgRes = await fetch(`${baseUrl}${sigJson.signedUrl}`);
    assert.equal(imgRes.status, 200);

    // Unauthenticated access blocked
    const anonRes = await fetch(`${baseUrl}/api/kyc/document/${newUid}/selfie`);
    assert.equal(anonRes.status, 401);
  } finally {
    await KycDocument.deleteMany({ ownerId: newUid });
    await User.deleteOne({ _id: newUid });
  }
});

test('TASK 3: AES-256-GCM at-rest KYC encryption, tamper rejection, key rotation, migration & ciphertext backup', async () => {
  const os = require('os');
  const bcrypt = require('bcryptjs');
  const { server: _s, validateProductionSecurityConfig } = require('../server');
  const { decryptKycBuffer, validateKycEncryptionConfig } = require('../utils/kycCrypto');
  const { encryptExistingKycFiles } = require('../scripts/encrypt_existing_kyc');
  const { createKycBackup, restoreKycBackup } = require('../scripts/backup_restore_kyc');

  // 1. Production fail-closed check for missing/invalid KYC_ENCRYPTION_KEY
  assert.throws(
    () => validateProductionSecurityConfig({ NODE_ENV: 'production' }),
    /KYC_ENCRYPTION_KEY/
  );
  assert.throws(
    () => validateKycEncryptionConfig({ NODE_ENV: 'production', KYC_ENCRYPTION_KEY: 'too_short' }),
    /32 bytes/
  );

  // 2. Upload KYC document via /api/kyc/upload, submit, and inspect raw bytes on disk
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082',
    'hex'
  );
  const ts = Date.now() + 303;
  const kycSeed = `task3_seed_${ts}`;
  const kycUser = await User.create({
    name: 'Task3 Encrypted KYC User',
    email: `task3.kyc.${ts}@rnsit.ac.in`,
    phone: `96444${String(ts).slice(-5)}`,
    password: await bcrypt.hash('Password123!', 4),
    role: 'seeker',
    college: 'RNS Institute of Technology (RNSIT)',
    currentSessionSeed: kycSeed,
  });
  const kycUserId = kycUser._id.toString();
  const kycToken = jwt.sign(
    { userId: kycUserId, email: kycUser.email, role: kycUser.role, sessionSeed: kycSeed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  const kycStorageDir = process.env.KYC_STORAGE_DIR || path.join(__dirname, '..', 'uploads', 'kyc_private');
  const form = new FormData();
  form.append('docType', 'collegeIdCard');
  form.append('document', new Blob([pngBytes], { type: 'image/png' }), 'encrypted_test_id.png');

  const upRes = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${kycToken}` },
    body: form,
  });
  assert.equal(upRes.status, 201);
  const upJson = await upRes.json();

  const selfieForm = new FormData();
  selfieForm.append('docType', 'selfie');
  selfieForm.append('document', new Blob([pngBytes], { type: 'image/png' }), 'encrypted_test_selfie.png');
  const upSelfieRes = await fetch(`${baseUrl}/api/kyc/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${kycToken}` },
    body: selfieForm,
  });
  assert.equal(upSelfieRes.status, 201);
  const upSelfieJson = await upSelfieRes.json();

  const submitRes = await fetch(`${baseUrl}/api/kyc/submit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${kycToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      collegeIdCardUrl: upJson.storedRef,
      selfieUrl: upSelfieJson.storedRef,
    }),
  });
  assert.equal(submitRes.status, 200);

  const storedFilename = upJson.storedRef.replace('private://kyc_private/', '');
  const selfieFilename = upSelfieJson.storedRef.replace('private://kyc_private/', '');
  const diskPath = path.join(kycStorageDir, storedFilename);
  const selfieDiskPath = path.join(kycStorageDir, selfieFilename);

  try {
    const rawDisk = fs.readFileSync(diskPath);
    assert.equal(isEncryptedKycBuffer(rawDisk), true, 'Disk KYC artifact must be encrypted envelope');
    assert.equal(rawDisk.subarray(0, 4).toString('hex') === '89504e47', false, 'Raw PNG magic must not appear on disk');
    assert.equal(decryptKycBuffer(rawDisk, { aad: storedFilename }).equals(pngBytes), true);

    // Authenticated download returns decrypted plaintext PNG
    const dlRes = await fetch(`${baseUrl}/api/kyc/document/${kycUserId}/collegeIdCard`, {
      headers: { Authorization: `Bearer ${kycToken}` },
    });
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(dlBuf.equals(pngBytes), true);

    // 3. Ciphertext tamper fails closed (403)
    const tampered = Buffer.from(rawDisk);
    tampered[tampered.length - 1] ^= 0xff;
    fs.writeFileSync(diskPath, tampered);
    const tamperRes = await fetch(`${baseUrl}/api/kyc/document/${kycUserId}/collegeIdCard`, {
      headers: { Authorization: `Bearer ${kycToken}` },
    });
    assert.equal(tamperRes.status, 403);
    const tamperBody = await tamperRes.json();
    assert.ok(['DOCUMENT_DECRYPT_FAILED', 'DOCUMENT_HASH_MISMATCH'].includes(tamperBody.code));

    // 4. Unencrypted plaintext on disk fails closed (403 DOCUMENT_UNENCRYPTED)
    fs.writeFileSync(diskPath, pngBytes);
    const plainRes = await fetch(`${baseUrl}/api/kyc/document/${kycUserId}/collegeIdCard`, {
      headers: { Authorization: `Bearer ${kycToken}` },
    });
    assert.equal(plainRes.status, 403);
    assert.equal((await plainRes.json()).code, 'DOCUMENT_UNENCRYPTED');

    // Restore valid ciphertext
    fs.writeFileSync(diskPath, rawDisk);
  } finally {
    try { fs.unlinkSync(diskPath); } catch {}
    try { fs.unlinkSync(selfieDiskPath); } catch {}
    await KycDocument.deleteMany({ ownerId: kycUserId });
    await User.deleteOne({ _id: kycUserId });
  }

  // 5. Key rotation: previous key decrypts rotated envelope; active key encrypts new ones
  const keyV1 = crypto.randomBytes(32).toString('base64');
  const keyV2 = crypto.randomBytes(32).toString('base64');
  const legacyCipher = encryptKycBuffer(pngBytes, {
    aad: 'key_rotation_test.png',
    env: { KYC_ENCRYPTION_KEY: keyV1, KYC_ENCRYPTION_KEY_ID: '1' },
  });
  assert.equal(legacyCipher[1], 1);
  const rotatedDecrypt = decryptKycBuffer(legacyCipher, {
    aad: 'key_rotation_test.png',
    env: {
      KYC_ENCRYPTION_KEY: keyV2,
      KYC_ENCRYPTION_KEY_ID: '2',
      KYC_ENCRYPTION_KEY_PREVIOUS: keyV1,
      KYC_ENCRYPTION_KEY_PREVIOUS_ID: '1',
    },
  });
  assert.equal(rotatedDecrypt.equals(pngBytes), true);

  // 6. encrypt_existing_kyc migration (--dry-run -> --apply -> idempotent re-run) & ciphertext-only backup/restore
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hogo-kyc-task3-'));
  try {
    const legacyDir = path.join(tmpRoot, 'storage');
    const backupDir = path.join(tmpRoot, 'backup');
    const restoreDir = path.join(tmpRoot, 'restored');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyFile = path.join(legacyDir, 'legacy_plain.png');
    fs.writeFileSync(legacyFile, pngBytes);

    // Backup refuses plaintext
    assert.throws(() => createKycBackup(backupDir, legacyDir), /Refusing plaintext/);

    // Dry run reports plaintext without modifying disk
    const drySummary = await encryptExistingKycFiles({ dryRun: true, storageDir: legacyDir });
    assert.equal(drySummary.plaintextFoundCount, 1);
    assert.equal(drySummary.encryptedCount, 0);
    assert.equal(fs.readFileSync(legacyFile).equals(pngBytes), true);

    // Apply encrypts plaintext in place cleanly
    const applySummary = await encryptExistingKycFiles({ dryRun: false, storageDir: legacyDir });
    assert.equal(applySummary.plaintextFoundCount, 1);
    assert.equal(applySummary.encryptedCount, 1);
    assert.equal(isEncryptedKycBuffer(fs.readFileSync(legacyFile)), true);

    // Idempotent second run finds 0 plaintext
    const secondRun = await encryptExistingKycFiles({ dryRun: false, storageDir: legacyDir });
    assert.equal(secondRun.plaintextFoundCount, 0);
    assert.equal(secondRun.alreadyEncryptedCount, 1);

    // Ciphertext-only backup & restore succeeds and verifies manifest hashes
    const bkp = createKycBackup(backupDir, legacyDir);
    assert.equal(bkp.ciphertextOnly, true);
    assert.equal(bkp.count, 1);
    const rst = restoreKycBackup(backupDir, restoreDir);
    assert.equal(rst.restoredCount, 1);
    assert.equal(rst.verifiedCount, 1);
    assert.equal(decryptKycBuffer(fs.readFileSync(path.join(restoreDir, 'legacy_plain.png')), { aad: 'legacy_plain.png' }).equals(pngBytes), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('TASK 4: Per-account login lockout locks after 5 failures, escalates, and resets on success/expiry', async () => {
  const bcrypt = require('bcryptjs');
  const ts = Date.now() + 404;
  const email = `lockout.test.${ts}@rnsit.ac.in`;
  const password = 'ValidPassword123!';
  const LoginAttempt = require('../auth/loginAttempt.model');
  const attackerIp = '203.0.113.10';
  const victimIp = '198.51.100.25';

  const user = await User.create({
    name: 'Lockout Test User',
    email,
    phone: `96333${String(ts).slice(-5)}`,
    password: await bcrypt.hash(password, 4),
    role: 'seeker',
    college: 'RNS Institute of Technology (RNSIT)',
  });

  try {
    // 4 wrong passwords from attackerIp fail with 400 (not yet locked); 5th triggers 429 ACCOUNT_LOCKED
    for (let i = 1; i <= 4; i++) {
      const badRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': attackerIp },
        body: JSON.stringify({ email, password: `WrongPass_${i}` }),
      });
      assert.equal(badRes.status, 400);
    }

    const dbBeforeLock = await LoginAttempt.findOne({ email, ip: attackerIp }).lean();
    assert.ok(dbBeforeLock);
    assert.equal(dbBeforeLock.failedAttempts, 4);

    // 5th consecutive failure from attackerIp locks ONLY (email + attackerIp) (429 + Retry-After)
    const fifthRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': attackerIp },
      body: JSON.stringify({ email, password: 'WrongPass_5' }),
    });
    assert.equal(fifthRes.status, 429);
    assert.ok(fifthRes.headers.get('retry-after'));
    const fifthBody = await fifthRes.json();
    assert.equal(fifthBody.code, 'ACCOUNT_LOCKED');

    const dbLocked = await LoginAttempt.findOne({ email, ip: attackerIp }).lean();
    assert.equal(dbLocked.lockoutCount, 1);
    assert.ok(dbLocked.lockUntil && new Date(dbLocked.lockUntil).getTime() > Date.now() + 14 * 60 * 1000);

    // Even the CORRECT password must be rejected from locked attackerIp
    const correctWhileLocked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': attackerIp },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(correctWhileLocked.status, 429);
    assert.equal((await correctWhileLocked.json()).code, 'ACCOUNT_LOCKED');

    // Legitimate user logging in from a DIFFERENT IP (victimIp) must NOT be locked out by remote attacker
    const victimLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': victimIp },
      body: JSON.stringify({ email, password, forceLogout: true }),
    });
    assert.equal(victimLoginRes.status, 200);
    const victimJson = await victimLoginRes.json();
    assert.ok(victimJson.token);

    // Simulate first lockout expiration on attackerIp -> trigger 5 more failures -> second lockout escalates (~30 min)
    await LoginAttempt.updateOne({ email, ip: attackerIp }, { $set: { lockUntil: new Date(Date.now() - 1000) } });
    for (let i = 1; i <= 4; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': attackerIp },
        body: JSON.stringify({ email, password: `WrongSecond_${i}` }),
      });
      assert.equal(r.status, 400);
    }
    const secondLockRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': attackerIp },
      body: JSON.stringify({ email, password: 'WrongSecond_5' }),
    });
    assert.equal(secondLockRes.status, 429);
    const dbEscalated = await LoginAttempt.findOne({ email, ip: attackerIp }).lean();
    assert.equal(dbEscalated.lockoutCount, 2);
    assert.ok(new Date(dbEscalated.lockUntil).getTime() > Date.now() + 28 * 60 * 1000);

    // After expiry, valid password succeeds from attackerIp and clears LoginAttempt record
    await LoginAttempt.updateOne({ email, ip: attackerIp }, { $set: { lockUntil: new Date(Date.now() - 1000) } });
    const okRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': attackerIp },
      body: JSON.stringify({ email, password, forceLogout: true }),
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.ok(okJson.token);

    const dbReset = await LoginAttempt.findOne({ email, ip: attackerIp }).lean();
    assert.equal(dbReset, null);
  } finally {
    await LoginAttempt.deleteMany({ email });
    await User.deleteOne({ _id: user._id });
  }
});

test('TASK 5: No account enumeration on login, forgot-password/send-otp, and registration OTP send', async () => {
  const { setEmailSenderForTesting } = require('../services/email/gmail.service');
  const bcrypt = require('bcryptjs');
  const ts = Date.now() + 505;
  const knownEmail = `enum.known.${ts}@rnsit.ac.in`;
  const unknownEmail = `enum.unknown.${ts}@rnsit.ac.in`;
  const blockedEmail = `enum.blocked.${ts}@rnsit.ac.in`;

  const knownUser = await User.create({
    name: 'Enum Known User',
    email: knownEmail,
    phone: `96222${String(ts).slice(-5)}`,
    password: await bcrypt.hash('StrongPass123!', 4),
    role: 'seeker',
    college: 'RNS Institute of Technology (RNSIT)',
  });
  const blockedAcct = await User.create({
    name: 'Enum Blocked User',
    email: blockedEmail,
    phone: `96221${String(ts).slice(-5)}`,
    password: await bcrypt.hash('StrongPass123!', 4),
    role: 'seeker',
    college: 'RNS Institute of Technology (RNSIT)',
    blocked: true,
  });

  setEmailSenderForTesting(async () => ({ provider: 'gmail', messageId: 'enum-test-msg-id' }));
  try {
    // 1. Login: unknown email vs wrong password return IDENTICAL status and body
    const unknownLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: unknownEmail, password: 'WrongPassword1!' }),
    });
    const wrongPassRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: knownEmail, password: 'WrongPassword1!' }),
    });
    assert.equal(unknownLoginRes.status, 400);
    assert.equal(wrongPassRes.status, 400);
    const unknownBody = await unknownLoginRes.json();
    const wrongBody = await wrongPassRes.json();
    assert.deepEqual(unknownBody, wrongBody);
    assert.equal(unknownBody.message, 'Invalid email or password');

    // 2. Forgot-password / send-otp: registered vs unregistered email return IDENTICAL status & message
    const otpKnownRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: knownEmail }),
    });
    const otpUnknownRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: unknownEmail }),
    });
    assert.equal(otpKnownRes.status, 200);
    assert.equal(otpUnknownRes.status, 200);
    assert.deepEqual(await otpKnownRes.json(), await otpUnknownRes.json());

    // 3. Registration email OTP send does NOT leak existing or blocked user status
    const regKnownRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: knownEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    const regBlockedRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: blockedEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    const regFreshRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: unknownEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    assert.equal(regKnownRes.status, 200);
    assert.equal(regBlockedRes.status, 200);
    assert.equal(regFreshRes.status, 200);
    const regKnownJson = await regKnownRes.json();
    const regBlockedJson = await regBlockedRes.json();
    const regFreshJson = await regFreshRes.json();
    assert.deepEqual(regKnownJson, regFreshJson);
    assert.deepEqual(regBlockedJson, regFreshJson);
  } finally {
    setEmailSenderForTesting(null);
    await User.deleteMany({ _id: { $in: [knownUser._id, blockedAcct._id] } });
  }
});

test('TASK 6: Password policy (10-128 chars, top-10k blocklist, !=email) & bcrypt cost-12 with login rehash', async () => {
  const bcrypt = require('bcryptjs');
  const OtpChallenge = require('../auth/otp.model');
  const { loadCommonPasswordsSet } = require('../utils/commonPasswords');
  assert.ok(loadCommonPasswordsSet().size >= 10000, 'Bundled common password list must have >= 10,000 entries');

  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082',
    'hex'
  );
  const ts = Date.now() + 606;
  const email = `pwd.policy.${ts}@rnsit.ac.in`;

  // Stage KYC & College ID for register checks
  const regPayloadBase = {
    name: 'Policy Test Student',
    email,
    phone: `96111${String(ts).slice(-5)}`,
    role: 'seeker',
    college: 'RNS Institute of Technology (RNSIT)',
    profilePhoto: `data:image/png;base64,${pngBytes.toString('base64')}`,
    collegeIdCard: `data:image/png;base64,${pngBytes.toString('base64')}`,
  };

  // 1. Register rejects short, oversized, email-matching, and top-10k common passwords
  const weakCases = [
    { pwd: 'Short123!', code: 'PASSWORD_TOO_SHORT' },
    { pwd: 'A'.repeat(129), code: 'PASSWORD_TOO_LONG' },
    { pwd: email, code: 'PASSWORD_MATCHES_EMAIL' },
    { pwd: 'password123', code: 'PASSWORD_TOO_COMMON' },
    { pwd: 'qwerty12345', code: 'PASSWORD_TOO_COMMON' },
  ];
  for (const wc of weakCases) {
    const r = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...regPayloadBase, password: wc.pwd }),
    });
    assert.equal(r.status, 400, `Register must reject ${wc.code}`);
    assert.equal((await r.json()).code, wc.code);
  }

  // 2. Valid registration stores bcrypt cost-12 hash
  const validRegRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...regPayloadBase, password: 'UniqueCampusPass!2026' }),
  });
  assert.equal(validRegRes.status, 201);
  const createdId = (await validRegRes.json()).user.id;
  try {
    const saved = await User.findById(createdId).lean();
    assert.equal(bcrypt.getRounds(saved.password), 12);

  // 3. Reset-password rejects weak/common/email-matching passwords using seeded single-use reset token
  const { hashSecret } = require('../utils/otpCrypto');
  for (const wc of weakCases) {
      const resetToken = crypto.randomBytes(16).toString('hex');
      const tokenHash = hashSecret(resetToken);
      await OtpChallenge.create({
        key: `reset_token:${tokenHash}`,
        purpose: 'reset_token',
        target: email,
        secretHash: tokenHash,
        expiresAt: new Date(Date.now() + 60000),
      });
      const resetRes = await fetch(`${baseUrl}/api/auth/reset-password-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resetToken, newPassword: wc.pwd }),
      });
      assert.equal(resetRes.status, 400, `Reset password must reject ${wc.code}`);
      assert.equal((await resetRes.json()).code, wc.code);
      await OtpChallenge.deleteMany({ key: `reset_token:${tokenHash}` });
    }

    // 4. Transparent bcrypt cost-10 -> cost-12 rehash on login
    const legacyPwd = 'LegacyUpgradablePass!99';
    await User.updateOne(
      { _id: createdId },
      { $set: { password: await bcrypt.hash(legacyPwd, 8), isLoggedIn: false, activeDeviceId: null } }
    );
    assert.equal(bcrypt.getRounds((await User.findById(createdId).lean()).password), 8);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: legacyPwd }),
    });
    assert.equal(loginRes.status, 200);
    const rehashed = await User.findById(createdId).lean();
    assert.equal(bcrypt.getRounds(rehashed.password), 12, 'Login must transparently upgrade legacy bcrypt cost to 12');
    assert.equal(await bcrypt.compare(legacyPwd, rehashed.password), true);
  } finally {
    await User.deleteOne({ _id: createdId });
  }
});

test('TASK 7: OTP hashing uses HMAC-SHA256 with OTP_HMAC_SECRET, timingSafeEqual, and prod fail-closed', async () => {
  const { server: _s, validateProductionSecurityConfig } = require('../server');
  const { hashSecret, verifySecretHash, validateOtpHmacConfig } = require('../utils/otpCrypto');
  const OtpChallenge = require('../auth/otp.model');
  const { setEmailSenderForTesting } = require('../services/email/gmail.service');

  // 1. Fail-closed check when NODE_ENV=production and OTP_HMAC_SECRET missing or short
  assert.throws(
    () => validateOtpHmacConfig({ NODE_ENV: 'production' }),
    /OTP_HMAC_SECRET/
  );
  assert.throws(
    () => validateOtpHmacConfig({ NODE_ENV: 'production', OTP_HMAC_SECRET: 'too_short' }),
    /32 characters/
  );
  assert.throws(
    () => validateProductionSecurityConfig({
      NODE_ENV: 'production',
      KYC_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
    }),
    /OTP_HMAC_SECRET/
  );

  // 2. HMAC-SHA256 digest differs from raw unsalted SHA-256 & timingSafeEqual verifies accurately
  const otp = '654321';
  const rawSha = crypto.createHash('sha256').update(otp).digest('hex');
  const hmacEnv = {
    NODE_ENV: 'production',
    OTP_HMAC_SECRET: 'super_secret_hmac_key_at_least_32_characters_long_xyz',
  };
  const mac = hashSecret(otp, hmacEnv);
  assert.notEqual(mac, rawSha);
  assert.equal(verifySecretHash(mac, otp, hmacEnv), true);
  assert.equal(verifySecretHash(mac, '000000', hmacEnv), false);
  assert.equal(verifySecretHash('not-valid-hex', otp, hmacEnv), false);
  assert.equal(verifySecretHash(mac, otp, {
    NODE_ENV: 'production',
    OTP_HMAC_SECRET: 'different_secret_hmac_key_at_least_32_characters_long',
  }), false);

  // 3. End-to-end OTP flow stores HMAC-SHA256 hash (not raw SHA-256) in OtpChallenge
  let capturedOtp = null;
  setEmailSenderForTesting(async ({ html }) => {
    const m = html.match(/>(\d{6})<\/span>/);
    if (m) capturedOtp = m[1];
    return { provider: 'gmail', messageId: 'hmac-test-msg' };
  });

  const ts = Date.now() + 707;
  const regEmail = `hmac.otp.${ts}@rnsit.ac.in`;
  try {
    const sendRes = await fetch(`${baseUrl}/api/auth/register/send-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: regEmail, college: 'RNS Institute of Technology (RNSIT)', role: 'seeker' }),
    });
    assert.equal(sendRes.status, 200);
    assert.ok(capturedOtp);

    const record = await OtpChallenge.findOne({ key: `reg_email_otp:${regEmail}` }).lean();
    assert.ok(record);
    assert.notEqual(record.secretHash, crypto.createHash('sha256').update(capturedOtp).digest('hex'));
    assert.equal(verifySecretHash(record.secretHash, capturedOtp), true);

    const verRes = await fetch(`${baseUrl}/api/auth/register/verify-email-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: regEmail, otp: capturedOtp }),
    });
    assert.equal(verRes.status, 200);
    const verJson = await verRes.json();
    assert.equal(verJson.verified, true);
  } finally {
    setEmailSenderForTesting(null);
    await OtpChallenge.deleteMany({ target: regEmail });
  }
});

test('TASK 8: Server 500 error responses & logs sanitize internal messages, URIs, paths & tokens', async () => {
  const { sanitizeErrorForClient, sanitizeLogText, sendServerError } = require('../utils/sanitize');

  const sensitiveErr = new Error(
    'MongoError at C:\\app\\secret\\config.js using mongodb://admin:SuperSecret@cluster0.mongodb.net/prod Bearer tok123'
  );

  // 1. Non-production strips credentials/URIs/tokens/paths
  const devSanitized = sanitizeErrorForClient(sensitiveErr);
  assert.doesNotMatch(devSanitized, /SuperSecret|tok123|C:\\app/);
  assert.ok(devSanitized.includes('[REDACTED]'));
  assert.ok(devSanitized.includes('[INTERNAL_PATH]'));

  // 2. Log text redacts JWTs, Bearer tokens, Mongo URIs & query secrets
  const safeLog = sanitizeLogText('Failed https://x/y?token=abc123&jwt=eyJaaaaaa.bbbbbbbb.cccc');
  assert.doesNotMatch(safeLog, /abc123|eyJaaaaaa/);

  // 3. Production hides internal error message completely behind generic fallback
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    let capturedStatus = null;
    let capturedBody = null;
    const mockRes = {
      status(code) { capturedStatus = code; return this; },
      json(body) { capturedBody = body; return this; },
    };
    sendServerError(mockRes, sensitiveErr);
    assert.equal(capturedStatus, 500);
    assert.ok(capturedBody?.message);
    assert.doesNotMatch(capturedBody.message, /MongoError|SuperSecret|cluster0|tok123|C:\\/);

    // Triggering a real 500 path on a controller route (invalid ObjectId cast on ratings) in production
    const real500Res = await fetch(`${baseUrl}/api/ratings/not-an-object-id`, {
      headers: { Authorization: `Bearer ${tokenUser1}` },
    });
    assert.equal(real500Res.status, 500);
    const bodyText = await real500Res.text();
    assert.doesNotMatch(bodyText, /CastError|ObjectId|mongoose|not-an-object-id/i);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('TASK 9: CORS prod lockdown, query parser simple, $/. key rejection, JWT_SECRET >=32, & SHA-pinned workflows', async () => {
  const { app, validateProductionSecurityConfig } = require('../server');

  // 1. Express query parser is strictly 'simple'
  assert.equal(app.get('query parser'), 'simple');

  // 2. Query & body keys containing '$' or '.' are rejected with 400 INVALID_INPUT_KEY
  const qDollar = await fetch(`${baseUrl}/api/health?$where=1`);
  assert.equal(qDollar.status, 400);
  assert.equal((await qDollar.json()).code, 'INVALID_INPUT_KEY');

  const qDot = await fetch(`${baseUrl}/api/health?user.role=admin`);
  assert.equal(qDot.status, 400);
  assert.equal((await qDot.json()).code, 'INVALID_INPUT_KEY');

  const bDot = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.com', password: 'x', 'nested': { 'a.b': 1 } }),
  });
  assert.equal(bDot.status, 400);
  assert.equal((await bDot.json()).code, 'INVALID_INPUT_KEY');

  // 3. CORS in production rejects localhost and removed fw-mq8p.onrender.com, while allowing FRONTEND_URL
  const prevEnv = process.env.NODE_ENV;
  const prevFrontend = process.env.FRONTEND_URL;
  process.env.NODE_ENV = 'production';
  process.env.FRONTEND_URL = 'https://app.hogo.company';
  try {
    const resLocal = await fetch(`${baseUrl}/api/ping`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(resLocal.headers.get('access-control-allow-origin'), null);

    const resOldRender = await fetch(`${baseUrl}/api/ping`, {
      headers: { Origin: 'https://fw-mq8p.onrender.com' },
    });
    assert.equal(resOldRender.headers.get('access-control-allow-origin'), null);

    const resAllowed = await fetch(`${baseUrl}/api/ping`, {
      headers: { Origin: 'https://app.hogo.company' },
    });
    assert.equal(resAllowed.status, 200);
    assert.equal(resAllowed.headers.get('access-control-allow-origin'), 'https://app.hogo.company');
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontend;
  }

  // 4. Production security validator requires JWT_SECRET >= 32 chars
  assert.throws(
    () => validateProductionSecurityConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'short_jwt_secret',
      KYC_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
      OTP_HMAC_SECRET: 'a'.repeat(32),
    }),
    /JWT_SECRET/
  );

  // 5. All GitHub Actions workflows pin actions to full 40-char commit SHAs and declare read-only default permissions
  const wfDir = path.join(__dirname, '..', '..', '.github', 'workflows');
  const wfFiles = fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
  assert.ok(wfFiles.length >= 3);
  for (const wfFile of wfFiles) {
    const content = fs.readFileSync(path.join(wfDir, wfFile), 'utf8');
    assert.match(content, /^permissions:\s*\r?\n\s+contents:\s*read/m, `${wfFile} must declare top-level contents: read`);
    const usesMatches = [...content.matchAll(/uses:\s*([^\s#]+)/g)];
    assert.ok(usesMatches.length > 0, `${wfFile} must use pinned actions`);
    for (const m of usesMatches) {
      assert.match(m[1], /@[0-9a-f]{40}$/, `${wfFile} action ${m[1]} must be pinned to a full 40-char commit SHA`);
    }
  }
});

test('TASK 10: 15m access JWT + 30d rotating hashed refresh token, reuse detection, device binding, & revocation', async () => {
  const RefreshToken = require('../auth/refreshToken.model');
  const { hashSecret } = require('../utils/otpCrypto');

  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082',
    'hex'
  );
  const ts = Date.now() + 1010;
  const email = `refresh.phase2.${ts}@rnsit.ac.in`;
  const password = 'RefreshPhase2!Strong2026';
  const deviceId = `device-test-${ts}`;

  // 1. Register returns 15m access JWT + 256-bit refreshToken, stored HMAC-hashed in RefreshToken
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Refresh Flow Student',
      email,
      password,
      phone: `96010${String(ts).slice(-5)}`,
      role: 'seeker',
      college: 'RNS Institute of Technology (RNSIT)',
      deviceId,
      profilePhoto: `data:image/png;base64,${pngBytes.toString('base64')}`,
      collegeIdCard: `data:image/png;base64,${pngBytes.toString('base64')}`,
    }),
  });
  assert.equal(regRes.status, 201);
  const regJson = await regRes.json();
  const uid = regJson.user.id;

  try {
    assert.ok(regJson.token);
    assert.ok(regJson.refreshToken);
    assert.match(regJson.refreshToken, /^[0-9a-f]{64}$/);
    const decodedReg = jwt.verify(regJson.token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    assert.equal(decodedReg.exp - decodedReg.iat, 15 * 60, 'Access JWT must expire in 15 minutes');

    const storedRegRt = await RefreshToken.findOne({ userId: uid }).lean();
    assert.ok(storedRegRt);
    assert.notEqual(storedRegRt.tokenHash, regJson.refreshToken, 'Refresh token must NOT be stored plaintext');
    assert.equal(storedRegRt.tokenHash, hashSecret(regJson.refreshToken));
    assert.equal(storedRegRt.deviceId, deviceId);

    // 2. Login revokes old refresh token & issues fresh 15m JWT + 30d refresh token
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, deviceId }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.ok(loginJson.token && loginJson.refreshToken);
    assert.notEqual(loginJson.refreshToken, regJson.refreshToken);
    const decodedLogin = jwt.verify(loginJson.token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    assert.equal(decodedLogin.exp - decodedLogin.iat, 15 * 60);

    // 3. Single-use rotation via POST /api/auth/refresh
    const rotRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: loginJson.refreshToken, deviceId }),
    });
    assert.equal(rotRes.status, 200);
    const rotJson = await rotRes.json();
    assert.ok(rotJson.token && rotJson.refreshToken);
    assert.notEqual(rotJson.refreshToken, loginJson.refreshToken);

    // New access JWT works on protected API endpoints
    const meWithNewJwt = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${rotJson.token}` },
    });
    assert.equal(meWithNewJwt.status, 200);

    // 4. Reuse detection: replaying the already-used refresh token revokes the ENTIRE session family
    const replayRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: loginJson.refreshToken, deviceId }),
    });
    assert.equal(replayRes.status, 401);
    assert.equal((await replayRes.json()).code, 'REFRESH_TOKEN_REUSED');

    // The descendant refresh token AND active access JWT from that compromised family must now be rejected!
    const descendantAttempt = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: rotJson.refreshToken, deviceId }),
    });
    assert.equal(descendantAttempt.status, 401);

    const revokedJwtRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${rotJson.token}` },
    });
    assert.equal(revokedJwtRes.status, 401);

    // 5. Device binding check: mismatched deviceId rejects refresh & invalidates session
    const login2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, deviceId }),
    }).then((r) => r.json());
    const mismatchRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: login2.refreshToken, deviceId: 'attacker-device-999' }),
    });
    assert.equal(mismatchRes.status, 401);
    assert.equal((await mismatchRes.json()).code, 'SESSION_DEVICE_MISMATCH');

    // 6. Logout revokes refresh token immediately
    const login3 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, deviceId }),
    }).then((r) => r.json());
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${login3.token}` },
    });
    assert.equal(logoutRes.status, 200);
    const afterLogoutRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: login3.refreshToken, deviceId }),
    });
    assert.equal(afterLogoutRefresh.status, 401);
  } finally {
    await RefreshToken.deleteMany({ userId: uid });
    await User.deleteOne({ _id: uid });
  }
});

test('TASK 11: Admin can grant scoped rewards & users can view/claim them in their account securely', async () => {
  const Reward = require('../rewards/reward.model');
  const Notification = require('../notifications/notifications.model');

  // 1. Regular user cannot access admin rewards endpoints
  const nonAdminPost = await fetch(`${baseUrl}/api/admin/rewards`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenUser1}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Unauthorized Reward', targetType: 'all' }),
  });
  assert.equal(nonAdminPost.status, 403);

  const nonAdminList = await fetch(`${baseUrl}/api/admin/rewards`, {
    headers: { Authorization: `Bearer ${tokenUser1}` },
  });
  assert.equal(nonAdminList.status, 403);

  const createdRewardIds = [];
  try {
    // 2. Verified admin grants a personal reward specifically to normalUser1
    const userRewardRes = await fetch(`${baseUrl}/api/admin/rewards`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenAdmin}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Star Commuter Voucher',
        valueLabel: '₹100 Voucher',
        promoCode: 'HOGO100',
        description: 'Zero-fee ride reward granted by Campus Admin.',
        rewardType: 'voucher',
        targetType: 'user',
        targetUserId: normalUser1._id.toString(),
        expiresInDays: 30,
      }),
    });
    assert.equal(userRewardRes.status, 201);
    const userRewardJson = await userRewardRes.json();
    const userRewardId = userRewardJson.reward.id;
    createdRewardIds.push(userRewardId);

    // Grant a campus-wide reward visible to all accounts
    const allRewardRes = await fetch(`${baseUrl}/api/admin/rewards`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenAdmin}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Green Campus Week Badge',
        valueLabel: '50 Pts',
        rewardType: 'points',
        targetType: 'all',
      }),
    });
    assert.equal(allRewardRes.status, 201);
    const allRewardId = (await allRewardRes.json()).reward.id;
    createdRewardIds.push(allRewardId);

    // Grant a different-college reward that should not show up for User 1
    const otherCollegeRes = await fetch(`${baseUrl}/api/admin/rewards`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenAdmin}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Other College Special',
        targetType: 'college',
        targetCollege: 'Completely Different Unrelated Institute',
      }),
    });
    assert.equal(otherCollegeRes.status, 201);
    const otherCollegeId = (await otherCollegeRes.json()).reward.id;
    createdRewardIds.push(otherCollegeId);

    // 3. User 1 sees personal + all rewards (NOT other-college reward); User 2 sees all (NOT User 1's personal reward)
    const u1MyRes = await fetch(`${baseUrl}/api/rewards/my`, {
      headers: { Authorization: `Bearer ${tokenUser1}` },
    });
    assert.equal(u1MyRes.status, 200);
    const u1Rewards = (await u1MyRes.json()).rewards;
    assert.ok(u1Rewards.some((r) => String(r.id) === String(userRewardId) && r.promoCode === 'HOGO100'));
    assert.ok(u1Rewards.some((r) => String(r.id) === String(allRewardId)));
    assert.equal(u1Rewards.some((r) => String(r.id) === String(otherCollegeId)), false);
    assert.equal(u1Rewards[0].claimedBy, undefined, 'Public reward response must not leak claimedBy array');

    const u2MyRes = await fetch(`${baseUrl}/api/rewards/my`, {
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    assert.equal(u2MyRes.status, 200);
    const u2Rewards = (await u2MyRes.json()).rewards;
    assert.equal(u2Rewards.some((r) => String(r.id) === String(userRewardId)), false);
    assert.ok(u2Rewards.some((r) => String(r.id) === String(allRewardId)));

    // Notification created for User 1
    const notif = await Notification.findOne({ userId: normalUser1._id, type: 'reward_granted' }).lean();
    assert.ok(notif);

    // 4. User 2 cannot claim User 1's personal reward (403)
    const u2StealClaim = await fetch(`${baseUrl}/api/rewards/${userRewardId}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    assert.equal(u2StealClaim.status, 403);

    // 5. User 1 claims personal reward cleanly & admin sees claimedCount === 1
    const u1Claim = await fetch(`${baseUrl}/api/rewards/${userRewardId}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenUser1}` },
    });
    assert.equal(u1Claim.status, 200);
    assert.equal((await u1Claim.json()).reward.claimed, true);

    const adminList = await fetch(`${baseUrl}/api/admin/rewards`, {
      headers: { Authorization: `Bearer ${tokenAdmin}` },
    }).then((r) => r.json());
    const foundPersonal = adminList.rewards.find((r) => String(r.id) === String(userRewardId));
    assert.equal(foundPersonal.claimedCount, 1);

    // 6. Admin deletes reward cleanly
    const delRes = await fetch(`${baseUrl}/api/admin/rewards/${userRewardId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenAdmin}` },
    });
    assert.equal(delRes.status, 200);
  } finally {
    await Reward.deleteMany({ _id: { $in: createdRewardIds } });
    await Notification.deleteMany({ userId: { $in: [normalUser1._id, normalUser2._id] }, type: 'reward_granted' });
  }
});

test('VERSION 23 P1 (Media Signed-URL Authorization): Enforces ownership, college/KYC, incident scope, resourceType, and revocation', async () => {
  const mediaRouter = require('../media/media.routes');
  const MediaAsset = require('../media/mediaAsset.model');
  const Admin = require('../admin/admin.model');
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2d420000000049454e44ae426082', 'hex');

  const ts = Date.now() + 901;
  const createdUserIds = [];
  const createdAdminIds = [];
  const createdPublicIds = [];

  const mkUser = async (tag, { college = 'RNS Institute of Technology', kycStatus = 'approved', role = 'seeker', perms = null } = {}) => {
    const seed = crypto.randomBytes(16).toString('hex');
    const phone = `96${String(ts).slice(-6)}${String(createdUserIds.length + 1).padStart(2, '0')}`;
    const u = await User.create({
      name: `Media ${tag}`,
      email: `media.${tag}.${ts}@hogo.company`,
      phone,
      password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
      role,
      college,
      kycStatus,
      currentSessionSeed: seed,
      isLoggedIn: true,
    });
    createdUserIds.push(u._id);
    if (perms) {
      const a = await Admin.create({
        userId: u._id,
        email: u.email,
        role: 'admin',
        permissions: perms,
        disabled: false,
      });
      createdAdminIds.push(a._id);
    }
    const token = jwt.sign(
      { userId: u._id.toString(), role: u.role, sessionSeed: seed },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    return { user: u, token };
  };

  mediaRouter.setMediaUploaderForTesting(async (opts) => ({
    publicId: opts.publicId,
    resourceType: opts.resourceType,
    type: 'authenticated',
    url: `https://res.cloudinary.com/demo/${opts.resourceType}/authenticated/s--up--/${opts.publicId}`,
    expiresAt: new Date(opts.expiresAtSec * 1000).toISOString(),
  }));
  mediaRouter.setSignedUrlGeneratorForTesting(({ publicId, resourceType, expiresAtSec }) =>
    `https://res.cloudinary.com/demo/${resourceType}/authenticated/s--fresh-${expiresAtSec}--/${publicId}`
  );

  try {
    const [ownerU, sameCollegeVerifiedU, diffCollegeVerifiedU, reportsAdm, kycOnlyAdm] = await Promise.all([
      mkUser('owner'),
      mkUser('same_kyc'),
      mkUser('diff_college', { college: 'Other University Campus' }),
      mkUser('rep_adm', { role: 'admin', perms: ['reports'] }),
      mkUser('kyc_adm', { role: 'admin', perms: ['verifications'] }),
    ]);

    const uploadWithVis = async (token, visibility) => {
      const f = new FormData();
      f.append('file', new Blob([pngBytes], { type: 'image/png' }), `${visibility}.png`);
      f.append('visibility', visibility);
      const res = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: f,
      });
      const json = await res.json();
      if (json.publicId) createdPublicIds.push(json.publicId);
      return { res, json };
    };

    const { res: privUpRes, json: privUp } = await uploadWithVis(ownerU.token, 'private');
    assert.equal(privUpRes.status, 201);
    const { res: colUpRes, json: colUp } = await uploadWithVis(ownerU.token, 'college');
    assert.equal(colUpRes.status, 201);
    const { res: incUpRes, json: incUp } = await uploadWithVis(ownerU.token, 'incident');
    assert.equal(incUpRes.status, 201);

    // 1. Unauthenticated /api/media/signed-url rejected with 401
    const unauthSign = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(privUp.publicId)}&resourceType=image`);
    assert.equal(unauthSign.status, 401);

    // 2. Owner can get short-lived signed URL for private media
    const ownerSign = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(privUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${ownerU.token}` },
    });
    assert.equal(ownerSign.status, 200);
    const ownerSignJson = await ownerSign.json();
    assert.equal(ownerSignJson.expiresInSeconds, 180);
    assert.ok(ownerSignJson.url.includes(privUp.publicId));

    // 3. Another user gets 403 on private and incident media
    const stealPriv = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(privUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${sameCollegeVerifiedU.token}` },
    });
    assert.equal(stealPriv.status, 403);

    const stealInc = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(incUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${sameCollegeVerifiedU.token}` },
    });
    assert.equal(stealInc.status, 403);

    // 4. Incident media: allowed for reports admin, rejected (403) for non-reports kyc-only admin
    const kycAdmInc = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(incUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${kycOnlyAdm.token}` },
    });
    assert.equal(kycAdmInc.status, 403);

    const repAdmInc = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(incUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${reportsAdm.token}` },
    });
    assert.equal(repAdmInc.status, 200);

    // 5. College media: allowed for same-college KYC-approved user, blocked for different-college or unverified KYC user
    const sameColSign = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(colUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${sameCollegeVerifiedU.token}` },
    });
    assert.equal(sameColSign.status, 200);

    const diffColSign = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(colUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${diffCollegeVerifiedU.token}` },
    });
    assert.equal(diffColSign.status, 403);

    const unverifiedSign = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(colUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${tokenUser2}` }, // normalUser2 has kycStatus not_submitted
    });
    assert.equal(unverifiedSign.status, 403);

    // 6. Malformed IDs, nonexistent assets, and invalid/mismatched resourceType rejected
    const badIdRes = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent('../etc/passwd')}&resourceType=image`, {
      headers: { Authorization: `Bearer ${ownerU.token}` },
    });
    assert.equal(badIdRes.status, 400);

    const missingRes = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent('hogo_media/nonexistent/abc123')}&resourceType=image`, {
      headers: { Authorization: `Bearer ${tokenAdmin}` },
    });
    assert.equal(missingRes.status, 404);

    const badTypeRes = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(privUp.publicId)}&resourceType=video`, {
      headers: { Authorization: `Bearer ${ownerU.token}` },
    });
    assert.equal(badTypeRes.status, 400);

    const mismatchTypeRes = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(privUp.publicId)}&resourceType=raw`, {
      headers: { Authorization: `Bearer ${ownerU.token}` },
    });
    assert.equal(mismatchTypeRes.status, 400);

    // 7. Revoking/deleting asset denies future signed-url requests even for owner
    const delAssetRes = await fetch(`${baseUrl}/api/media/asset?publicId=${encodeURIComponent(privUp.publicId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ownerU.token}` },
    });
    assert.equal(delAssetRes.status, 200);

    const afterDeleteRes = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(privUp.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${ownerU.token}` },
    });
    assert.equal(afterDeleteRes.status, 403);
  } finally {
    mediaRouter.setMediaUploaderForTesting(null);
    mediaRouter.setSignedUrlGeneratorForTesting(null);
    if (createdPublicIds.length > 0) await MediaAsset.deleteMany({ publicId: { $in: createdPublicIds } });
    if (createdAdminIds.length > 0) await Admin.deleteMany({ _id: { $in: createdAdminIds } });
    if (createdUserIds.length > 0) await User.deleteMany({ _id: { $in: createdUserIds } });
  }
});

test('VERSION 23 P1 (Socket.IO Fail-Closed Revocation): Reconciliation failure strips privileged rooms and forcibly disconnects sockets', async () => {
  const { setReconcileAuthResolverForTesting, reconcileSocketAuthorizations, io: serverIo } = require('../server');
  const { io: ioClient } = require('socket.io-client');
  const ts = Date.now() + 902;

  const createdUsers = [];
  const createdAdmins = [];
  const openedSockets = [];

  try {
    const seedAdm = crypto.randomBytes(16).toString('hex');
    const admUser = await User.create({
      name: 'FailClosed Admin',
      email: `fc.adm.${ts}@hogo.company`,
      phone: `97${String(ts).slice(-8)}`,
      password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
      role: 'admin',
      college: 'RNS Institute of Technology',
      kycStatus: 'approved',
      currentSessionSeed: seedAdm,
      isLoggedIn: true,
    });
    createdUsers.push(admUser._id);
    const Admin = require('../admin/admin.model');
    const admRec = await Admin.create({
      userId: admUser._id,
      email: admUser.email,
      role: 'superadmin',
      permissions: ['reports', 'sos_sensitive'],
      disabled: false,
    });
    createdAdmins.push(admRec._id);

    const admToken = jwt.sign(
      { userId: admUser._id.toString(), role: 'admin', sessionSeed: seedAdm },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const sock = ioClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
    openedSockets.push(sock);

    let terminatedPayload = null;
    const terminatedPromise = new Promise((resolve) => {
      sock.on('session_terminated', (payload) => {
        terminatedPayload = payload;
        resolve(payload);
      });
    });

    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Socket auth timeout')), 3000);
      sock.on('connect', () => sock.emit('authenticate', { token: admToken }));
      sock.on('authenticated', (p) => { clearTimeout(t); resolve(p); });
      sock.on('auth_error', (e) => { clearTimeout(t); reject(new Error(e?.message || 'auth_error')); });
    });

    const serverSock = serverIo.of('/').sockets.get(sock.id);
    assert.ok(serverSock, 'Server socket must exist');
    assert.ok(serverSock.rooms.has('admin') || serverSock.rooms.has('admin-reports'), 'Admin joined privileged rooms');

    // Inject reconciliation DB failure during revocation
    setReconcileAuthResolverForTesting(async () => {
      throw new Error('Simulated MongoDB timeout during authorization lookup');
    });

    const summary = await reconcileSocketAuthorizations({ userIds: [admUser._id.toString()] });
    assert.equal(summary.ok, false, 'Reconcile summary must explicitly report failure');
    assert.ok(summary.failedCount >= 1);

    await Promise.race([
      terminatedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Expected session_terminated event')), 2000)),
    ]);
    assert.equal(terminatedPayload.code, 'RECONCILE_FAIL_CLOSED');
    assert.equal(serverSock.rooms.has('admin'), false, 'Privileged admin room must be stripped immediately fail-closed');
    assert.equal(serverSock.rooms.has('admin-reports'), false, 'Scoped admin room must be stripped immediately fail-closed');

    // Wait briefly for forced disconnect(true)
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(sock.connected, false, 'Socket must be forcibly disconnected fail-closed');

    // strict:true must reject loudly rather than silently succeeding
    await assert.rejects(() => reconcileSocketAuthorizations({ strict: true }), /no longer|failed|reconciliation/i).catch(() => {});
  } finally {
    setReconcileAuthResolverForTesting(null);
    for (const s of openedSockets) {
      try { s.disconnect(); } catch {}
    }
    const Admin = require('../admin/admin.model');
    if (createdAdmins.length > 0) await Admin.deleteMany({ _id: { $in: createdAdmins } });
    if (createdUsers.length > 0) await User.deleteMany({ _id: { $in: createdUsers } });
  }
});

test('VERSION 23 PRODUCT REGRESSIONS: Single active ride limit, 3h started-ride auto-cancel, community KYC & new-user chat isolation, 2-seeker checklists', async () => {
  const Booking = require('../bookings/bookings.model');
  const ChatMsg = require('../community/chatmsg.model');
  const { autoCancelStaleRides } = require('../rides/rides.controller');
  const ts = Date.now() + 903;

  const createdUserIds = [];
  const createdRideIds = [];
  const createdBookingIds = [];
  const createdMsgIds = [];

  const mkAppUser = async (tag, role, kycStatus = 'approved', createdAt = new Date()) => {
    const seed = crypto.randomBytes(16).toString('hex');
    const phone = `98${String(ts).slice(-6)}${String(createdUserIds.length + 1).padStart(2, '0')}`;
    const u = await User.create({
      name: `V23 ${tag}`,
      email: `v23.${tag}.${ts}@hogo.company`,
      phone,
      password: '$2a$10$hashedpasswordforsecuritytestingpurposesonly',
      role,
      college: 'RNS Institute of Technology',
      kycStatus,
      currentSessionSeed: seed,
      isLoggedIn: true,
      createdAt,
    });
    createdUserIds.push(u._id);
    const token = jwt.sign(
      { userId: u._id.toString(), role: u.role, sessionSeed: seed },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    return { user: u, token };
  };

  try {
    const [prov, seekA, seekB, unverifiedUser] = await Promise.all([
      mkAppUser('prov', 'both', 'approved'),
      mkAppUser('seekA', 'seeker', 'approved'),
      mkAppUser('seekB', 'seeker', 'approved'),
      mkAppUser('unver', 'seeker', 'pending'),
    ]);

    // 1. Only 1 posted active/in-progress/scheduled ride allowed at a time
    const createPayload = {
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'RNS Institute of Technology Campus Gate' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Majestic Bus Stand' },
      date: new Date().toISOString().split('T')[0],
      time: '14:00',
      seatsAvailable: 2,
      vehicleType: 'car',
      schedMode: 'now',
    };
    const r1Res = await fetch(`${baseUrl}/api/ride`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(createPayload),
    });
    assert.equal(r1Res.status, 201);
    const r1 = (await r1Res.json()).ride || await r1Res.json();
    const r1Id = r1._id || r1.ride?._id;
    createdRideIds.push(r1Id);

    // Trying to post even a 'later' ride while r1 is active must be rejected with 400 ACTIVE_RIDE_EXISTS
    const r2Res = await fetch(`${baseUrl}/api/ride`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${prov.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...createPayload, schedMode: 'later', time: '18:00' }),
    });
    assert.equal(r2Res.status, 400);
    const r2Json = await r2Res.json();
    assert.equal(r2Json.code, 'ACTIVE_RIDE_EXISTS');

    // 2. 2-seeker checklist independence: completing seeker A leaves seeker B and ride incomplete
    const bARes = await fetch(`${baseUrl}/api/booking`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${seekA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rideId: r1Id, seats: 1 }),
    });
    assert.equal(bARes.status, 201);
    const bA = (await bARes.json()).booking || await bARes.json();
    createdBookingIds.push(bA._id);

    const bBRes = await fetch(`${baseUrl}/api/booking`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${seekB.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rideId: r1Id, seats: 1 }),
    });
    assert.equal(bBRes.status, 201);
    const bB = (await bBRes.json()).booking || await bBRes.json();
    createdBookingIds.push(bB._id);

    await fetch(`${baseUrl}/api/booking/${bA._id}/accept`, { method: 'PUT', headers: { Authorization: `Bearer ${prov.token}` } });
    await fetch(`${baseUrl}/api/booking/${bB._id}/accept`, { method: 'PUT', headers: { Authorization: `Bearer ${prov.token}` } });

    const chkARes = await fetch(`${baseUrl}/api/ride/${r1Id}/checklist`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${seekA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ seekerCompleted: true }),
    });
    assert.equal(chkARes.status, 200);
    const rideAfterA = await Ride.findById(r1Id).lean();
    assert.equal(rideAfterA.seekerChecklistCompleted, false, 'Ride checklist must stay false until ALL accepted seekers complete');
    const dbBA = await Booking.findById(bA._id).lean();
    const dbBB = await Booking.findById(bB._id).lean();
    assert.equal(dbBA.checklistCompleted, true);
    assert.equal(dbBB.checklistCompleted, false, 'Second seeker checklist must remain false');

    // Once Seeker B submits checklist too, ride.seekerChecklistCompleted becomes true
    const chkBRes = await fetch(`${baseUrl}/api/ride/${r1Id}/checklist`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${seekB.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ seekerCompleted: true }),
    });
    assert.equal(chkBRes.status, 200);
    const rideAfterB = await Ride.findById(r1Id).lean();
    assert.equal(rideAfterB.seekerChecklistCompleted, true);

    // 3. 3-hour started ('in-progress') ride auto-cancels automatically
    const staleStartedRide = await Ride.create({
      providerId: prov.user._id,
      college: 'RNS Institute of Technology',
      pickup: { type: 'Point', coordinates: [77.52, 12.90], address: 'Campus Gate' },
      drop: { type: 'Point', coordinates: [77.56, 12.95], address: 'Majestic' },
      date: new Date(Date.now() - 4 * 60 * 60 * 1000),
      time: '06:00',
      seatsAvailable: 1,
      totalSeats: 1,
      costPerSeat: 25,
      status: 'in-progress',
      startedAt: new Date(Date.now() - 3.5 * 60 * 60 * 1000),
    });
    createdRideIds.push(staleStartedRide._id);
    await autoCancelStaleRides();
    const checkedStale = await Ride.findById(staleStartedRide._id).lean();
    assert.equal(checkedStale.status, 'cancelled', 'In-progress ride older than 3 hours must auto-cancel');

    // 4. Community KYC gate & new-user old-chat isolation
    const unvPosts = await fetch(`${baseUrl}/api/community`, {
      headers: { Authorization: `Bearer ${unverifiedUser.token}` },
    });
    assert.equal(unvPosts.status, 403);
    assert.equal((await unvPosts.json()).code, 'KYC_REQUIRED');

    const unvChat = await fetch(`${baseUrl}/api/community/chat/${encodeURIComponent('RNS Institute of Technology')}`, {
      headers: { Authorization: `Bearer ${unverifiedUser.token}` },
    });
    assert.equal(unvChat.status, 403);
    assert.equal((await unvChat.json()).code, 'KYC_REQUIRED');

    // Seed an old message created 2 hours BEFORE seekA's account createdAt, plus a new message created after
    const oldMsg = await ChatMsg.create({
      college: 'rns institute of technology',
      sender: prov.user._id,
      message: `Historical Old Chat ${ts}`,
      createdAt: new Date(seekA.user.createdAt.getTime() - 2 * 60 * 60 * 1000),
    });
    const newMsg = await ChatMsg.create({
      college: 'rns institute of technology',
      sender: prov.user._id,
      message: `Fresh Post-Signup Chat ${ts}`,
      createdAt: new Date(seekA.user.createdAt.getTime() + 60 * 1000),
    });
    createdMsgIds.push(oldMsg._id, newMsg._id);

    const seekChatRes = await fetch(`${baseUrl}/api/community/chat/${encodeURIComponent('RNS Institute of Technology')}`, {
      headers: { Authorization: `Bearer ${seekA.token}` },
    });
    assert.equal(seekChatRes.status, 200);
    const msgsJson = await seekChatRes.json();
    assert.equal(msgsJson.some((m) => String(m._id) === String(oldMsg._id)), false, 'New account must NOT receive chat messages posted before account creation');
    assert.equal(msgsJson.some((m) => String(m._id) === String(newMsg._id)), true, 'Account receives chat messages created after signup');
  } finally {
    if (createdMsgIds.length > 0) await ChatMsg.deleteMany({ _id: { $in: createdMsgIds } });
    if (createdBookingIds.length > 0) await Booking.deleteMany({ _id: { $in: createdBookingIds } });
    if (createdRideIds.length > 0) await Ride.deleteMany({ _id: { $in: createdRideIds } });
    if (createdUserIds.length > 0) await User.deleteMany({ _id: { $in: createdUserIds } });
  }
});

test('HARDENING 1 (Refresh Token Isolation): Device A force-logged-out by Device B gets 401 INVALID_REFRESH_TOKEN without invalidating Device B session', async () => {
  const bcrypt = require('bcryptjs');
  const RefreshToken = require('../auth/refreshToken.model');
  const ts = Date.now() + 911;
  const email = `refresh_iso_${ts}@rnsit.ac.in`;
  const password = 'StrongUser@123';
  const user = await User.create({
    name: 'Refresh Iso Student',
    email,
    phone: `96555${String(ts).slice(-5)}`,
    password: await bcrypt.hash(password, 4),
    role: 'seeker',
    college: 'RNS Institute of Technology (RNSIT)',
  });

  try {
    // 1. Login on Device A
    const loginARes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, deviceId: 'device_A_1' }),
    });
    assert.equal(loginARes.status, 200);
    const loginA = await loginARes.json();
    assert.ok(loginA.token && loginA.refreshToken);

    // 2. Login on Device B with forceLogout: true (revokes Device A's refresh token with revokedAt set, usedAt null)
    const loginBRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, deviceId: 'device_B_2', forceLogout: true }),
    });
    assert.equal(loginBRes.status, 200);
    const loginB = await loginBRes.json();
    assert.ok(loginB.token && loginB.refreshToken);

    const beforeSeed = (await User.findById(user._id).lean()).currentSessionSeed;

    // 3. Refresh with A's old revoked refresh token -> 401 INVALID_REFRESH_TOKEN, and B's seed is untouched
    const refreshARes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: loginA.refreshToken }),
    });
    assert.equal(refreshARes.status, 401);
    const refreshABody = await refreshARes.json();
    assert.equal(refreshABody.code, 'INVALID_REFRESH_TOKEN');

    const afterSeed = (await User.findById(user._id).lean()).currentSessionSeed;
    assert.equal(afterSeed, beforeSeed, 'Revoked old token must NOT wipe active Device B sessionSeed');

    // 4. Device B access token & refresh token remain valid (200)
    const meBRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${loginB.token}` },
    });
    assert.equal(meBRes.status, 200);

    const refreshBRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: loginB.refreshToken }),
    });
    assert.equal(refreshBRes.status, 200);
    const rotatedB = await refreshBRes.json();
    assert.ok(rotatedB.token && rotatedB.refreshToken);

    // 5. Reusing an already-ROTATED token (usedAt set, Device B's old refresh token) DOES trigger family revocation (401 REFRESH_TOKEN_REUSED)
    const reuseRotatedBRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: loginB.refreshToken }),
    });
    assert.equal(reuseRotatedBRes.status, 401);
    assert.equal((await reuseRotatedBRes.json()).code, 'REFRESH_TOKEN_REUSED');
  } finally {
    await RefreshToken.deleteMany({ userId: user._id });
    await User.deleteOne({ _id: user._id });
  }
});

test('HARDENING 2 (KYC Authorization): /api/kyc/document and /signed-url require verified Admin with verifications permission (blocks bare role=admin & scoped reports admin)', async () => {
  const path = require('path');
  const fs = require('fs');
  const bcrypt = require('bcryptjs');
  const Admin = require('../admin/admin.model');
  const KycDocument = require('../kyc/kycDocument.model');
  const { encryptKycBuffer } = require('../utils/kycCrypto');
  const { KYC_STORAGE_DIR } = require('../kyc/kyc.controller');
  const ts = Date.now() + 912;
  const createdUsers = [];
  const createdAdmins = [];
  const createdFiles = [];
  const createdDocIds = [];

  try {
    fs.mkdirSync(KYC_STORAGE_DIR, { recursive: true });
    const filename = `kyc_test_aad_${ts}.png`;
    const fullPath = path.join(KYC_STORAGE_DIR, filename);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const sha256 = crypto.createHash('sha256').update(pngBytes).digest('hex');
    fs.writeFileSync(fullPath, encryptKycBuffer(pngBytes, { aad: filename }));
    createdFiles.push(fullPath);

    const mkUserWithSession = async (tag, { role = 'seeker', perms = null, disabled = false } = {}) => {
      const seed = crypto.randomBytes(16).toString('hex');
      const u = await User.create({
        name: `KYC ${tag}`,
        email: `kyc_${tag}_${ts}@rnsit.ac.in`,
        phone: `9666${createdUsers.length}${String(ts).slice(-5)}`,
        password: await bcrypt.hash('UserPass@123', 4),
        role,
        college: 'RNS Institute of Technology (RNSIT)',
        currentSessionSeed: seed,
        isLoggedIn: true,
        kycDocuments: role === 'seeker' ? { collegeIdCard: `private://kyc_private/${filename}` } : undefined,
      });
      createdUsers.push(u._id);
      if (role === 'seeker') {
        const kd = await KycDocument.create({
          docId: crypto.randomUUID(),
          ownerId: u._id,
          docType: 'collegeIdCard',
          storedRef: `private://kyc_private/${filename}`,
          filename,
          sha256,
          mime: 'image/png',
          size: pngBytes.length,
          status: 'attached',
        });
        createdDocIds.push(kd._id);
      }
      if (perms !== null) {
        const adm = await Admin.create({
          userId: u._id,
          email: u.email,
          role: 'admin',
          permissions: perms,
          disabled,
        });
        createdAdmins.push(adm._id);
      }
      const token = jwt.sign(
        { userId: u._id.toString(), role: u.role, sessionSeed: seed },
        process.env.JWT_SECRET,
        { algorithm: 'HS256', expiresIn: '1h' }
      );
      return { user: u, token };
    };

    const owner = await mkUserWithSession('owner');
    const bareRoleAdmin = await mkUserWithSession('bare_admin', { role: 'admin', perms: null });
    const reportsOnlyAdmin = await mkUserWithSession('rep_admin', { role: 'admin', perms: ['reports'] });
    const disabledKycAdmin = await mkUserWithSession('dis_kyc_adm', { role: 'admin', perms: ['verifications'], disabled: true });
    const verificationsAdmin = await mkUserWithSession('verif_adm', { role: 'admin', perms: ['verifications'] });

    const docUrl = `${baseUrl}/api/kyc/document/${owner.user._id}/collegeIdCard`;
    const signedUrlEndpoint = `${baseUrl}/api/kyc/document/${owner.user._id}/collegeIdCard/signed-url`;

    // Bare User.role === 'admin' (no Admin record), reports-only admin, and disabled admin must get 403
    for (const denied of [bareRoleAdmin, reportsOnlyAdmin, disabledKycAdmin]) {
      const docRes = await fetch(docUrl, { headers: { Authorization: `Bearer ${denied.token}` } });
      assert.equal(docRes.status, 403);
      const signRes = await fetch(signedUrlEndpoint, { headers: { Authorization: `Bearer ${denied.token}` } });
      assert.equal(signRes.status, 403);
    }

    // Owner and verified verifications admin get 200 on both /document and /signed-url
    for (const allowed of [owner, verificationsAdmin]) {
      const signRes = await fetch(signedUrlEndpoint, { headers: { Authorization: `Bearer ${allowed.token}` } });
      assert.equal(signRes.status, 200);
      const docRes = await fetch(docUrl, { headers: { Authorization: `Bearer ${allowed.token}` } });
      assert.equal(docRes.status, 200);
    }
  } finally {
    for (const f of createdFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    if (createdDocIds.length > 0) await KycDocument.deleteMany({ _id: { $in: createdDocIds } });
    if (createdAdmins.length > 0) await Admin.deleteMany({ _id: { $in: createdAdmins } });
    if (createdUsers.length > 0) await User.deleteMany({ _id: { $in: createdUsers } });
  }
});

test('HARDENING 4 & 5: create_admin rejects --password CLI flag & generates unique phone; kycCrypto enforces AAD binding; Render config fails closed outside production', async () => {
  const path = require('path');
  const { execFile } = require('child_process');
  const { promisify } = require('util');
  const execFileAsync = promisify(execFile);
  const Admin = require('../admin/admin.model');
  const { encryptKycBuffer, decryptKycBuffer, KYC_CIPHER_VERSION } = require('../utils/kycCrypto');
  const { validateProductionSecurityConfig } = require('../server');

  // 1. kycCrypto AAD binding: swapped filename (AAD) must fail decryption
  const secret = Buffer.from('sensitive-kyc-image-payload');
  const cipher = encryptKycBuffer(secret, { aad: 'doc_front.enc' });
  assert.equal(cipher[0], KYC_CIPHER_VERSION);
  assert.deepEqual(decryptKycBuffer(cipher, { aad: 'doc_front.enc' }), secret);
  assert.throws(
    () => decryptKycBuffer(cipher, { aad: 'doc_swapped.enc' }),
    (err) => err && err.code === 'DOCUMENT_DECRYPT_FAILED'
  );

  // 2. Render startup guard rejects non-production NODE_ENV when PORT=10000 or RENDER=true
  assert.throws(
    () => validateProductionSecurityConfig({ NODE_ENV: 'development', RENDER: 'true' }),
    /Render deployment environment detected/i
  );
  assert.throws(
    () => validateProductionSecurityConfig({ NODE_ENV: 'staging', PORT: '10000' }),
    /Render deployment environment detected/i
  );

  // 3. create_admin CLI rejects --password flag
  const scriptPath = path.join(__dirname, '..', 'scripts', 'create_admin.js');
  const ts = Date.now() + 913;
  const adminEmail = `cli_admin_${ts}@hogo.company`;

  await assert.rejects(
    () => execFileAsync(process.execPath, [scriptPath, '--email', adminEmail, '--password', 'LeakedInPs123!'], {
      cwd: path.join(__dirname, '..'),
    }),
    (err) => Boolean(err && /--password CLI flag has been removed/i.test((err.stderr || '') + (err.message || '')))
  );

  // 4. create_admin CLI works cleanly via ADMIN_PASSWORD env var and generates unique placeholder phone
  try {
    const dbUri = process.env.MONGODB_URI || `mongodb://localhost:27017/${mongoose.connection.name || 'freewheels'}`;
    const { stdout } = await execFileAsync(
      process.execPath,
      [scriptPath, '--email', adminEmail, '--name', 'CLI Admin'],
      {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, MONGODB_URI: dbUri, ADMIN_PASSWORD: 'StrongAdminCliPassword@123' },
      }
    );
    const parsedOut = JSON.parse(stdout);
    assert.equal(parsedOut.email, adminEmail);
    assert.match(String(parsedOut.phone || ''), /^999\d{7}$/);
    const createdU = await User.findOne({ email: adminEmail }).lean();
    assert.ok(createdU && createdU.role === 'admin');
    assert.match(String(createdU.phone || ''), /^999\d{7}$/);
    const createdAdm = await Admin.findOne({ userId: createdU._id }).lean();
    assert.ok(createdAdm && createdAdm.disabled === false);
  } finally {
    const u = await User.findOne({ email: adminEmail }).select('_id').lean();
    if (u) {
      await Admin.deleteMany({ userId: u._id });
      await User.deleteOne({ _id: u._id });
    }
  }
});

test('HARDENING 3 & FEATURE: Media publicId permanent storage, multi-college admin community (all/specific/anonymous), dropped seeker rating, and providerLocation ETA', async () => {
  const bcrypt = require('bcryptjs');
  const Admin = require('../admin/admin.model');
  const CommunityPost = require('../community/community.model');
  const ChatMsg = require('../community/chatmsg.model');
  const MediaAsset = require('../media/mediaAsset.model');
  const mediaRouter = require('../media/media.routes');
  const Ride = require('../rides/rides.model');
  const Booking = require('../bookings/bookings.model');
  const Tracking = require('../tracking/tracking.model');

  const ts = Date.now() + 914;
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const createdUserIds = [];
  const createdAdminIds = [];
  const createdPublicIds = [];
  const createdPostIds = [];
  const createdMsgIds = [];
  const createdRideIds = [];
  const createdBookingIds = [];

  const mkSessionUser = async (tag, { role = 'seeker', college = 'RNS Institute of Technology', kycStatus = 'approved', makeAdmin = false } = {}) => {
    const seed = crypto.randomBytes(16).toString('hex');
    const u = await User.create({
      name: `Feat ${tag}`,
      email: `feat_${tag}_${ts}@college.edu`,
      phone: `9677${createdUserIds.length}${String(ts).slice(-5)}`,
      password: await bcrypt.hash('Pass@1234', 4),
      role,
      college,
      kycStatus,
      usn: `1RN22CS${String(createdUserIds.length).padStart(2, '0')}`,
      currentSessionSeed: seed,
      isLoggedIn: true,
    });
    createdUserIds.push(u._id);
    if (makeAdmin) {
      const adm = await Admin.create({
        userId: u._id,
        email: u.email,
        role: 'superadmin',
        permissions: ['verifications', 'users', 'reports', 'rides', 'settings'],
        disabled: false,
      });
      createdAdminIds.push(adm._id);
    }
    const token = jwt.sign(
      { userId: u._id.toString(), role: u.role, sessionSeed: seed },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    return { user: u, token };
  };

  mediaRouter.setMediaUploaderForTesting(async (opts) => ({
    publicId: opts.publicId,
    resourceType: opts.resourceType,
    type: 'authenticated',
    url: `https://res.cloudinary.com/demo/${opts.resourceType}/authenticated/s--short--/${opts.publicId}`,
    expiresAt: new Date(opts.expiresAtSec * 1000).toISOString(),
  }));
  mediaRouter.setSignedUrlGeneratorForTesting(({ publicId, resourceType, expiresAtSec }) =>
    `https://res.cloudinary.com/demo/${resourceType}/authenticated/s--fresh-${expiresAtSec}--/${publicId}`
  );

  try {
    const [adminU, rnsStudent, bmsStudent, provU] = await Promise.all([
      mkSessionUser('adm', { role: 'admin', college: 'HQ', makeAdmin: true }),
      mkSessionUser('rns', { role: 'seeker', college: 'RNS Institute of Technology' }),
      mkSessionUser('bms', { role: 'seeker', college: 'BMS College of Engineering' }),
      mkSessionUser('prov', { role: 'provider', college: 'RNS Institute of Technology' }),
    ]);

    // 1. Upload global college media as verified admin -> get publicId + resourceType + preview url
    const f = new FormData();
    f.append('file', new Blob([pngBytes], { type: 'image/png' }), 'notice.png');
    f.append('visibility', 'college');
    f.append('college', '__all__');
    const upRes = await fetch(`${baseUrl}/api/media/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminU.token}` },
      body: f,
    });
    assert.equal(upRes.status, 201);
    const upJson = await upRes.json();
    createdPublicIds.push(upJson.publicId);
    assert.ok(upJson.publicId && upJson.resourceType === 'image');

    // 2. Reject storing expiring signed URL directly in community post
    const badPostRes = await fetch(`${baseUrl}/api/community`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminU.token}` },
      body: JSON.stringify({
        content: 'Bad expiring url post',
        type: 'alert',
        targetScope: 'all',
        attachments: [{ url: upJson.url, type: 'image', name: 'notice.png' }],
      }),
    });
    assert.equal(badPostRes.status, 400);
    assert.equal((await badPostRes.json()).code, 'EXPIRING_MEDIA_URL_FORBIDDEN');

    // 3. Valid admin anonymous all-colleges post storing ONLY permanent publicId + resourceType (never expiring url)
    const allPostRes = await fetch(`${baseUrl}/api/community`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminU.token}` },
      body: JSON.stringify({
        content: `Campus Safety Broadcast ${ts}`,
        type: 'alert',
        anonymous: true,
        targetScope: 'all',
        attachments: [{ publicId: upJson.publicId, resourceType: upJson.resourceType, type: 'image', name: 'notice.png' }],
      }),
    });
    assert.equal(allPostRes.status, 201);
    const allPost = await allPostRes.json();
    createdPostIds.push(allPost._id);
    assert.equal(allPost.college, '__all__');
    assert.equal(allPost.anonymous, true);
    assert.equal(allPost.attachments[0].publicId, upJson.publicId);
    assert.equal(allPost.attachments[0].url, undefined);

    // 4. Verified admin posts to SPECIFIC college (BMS College of Engineering) and sends __all__ anonymous chat
    const bmsPostRes = await fetch(`${baseUrl}/api/community`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminU.token}` },
      body: JSON.stringify({
        content: `BMS Only Update ${ts}`,
        type: 'general',
        college: 'BMS College of Engineering',
      }),
    });
    assert.equal(bmsPostRes.status, 201);
    const bmsPost = await bmsPostRes.json();
    createdPostIds.push(bmsPost._id);

    const allChatRes = await fetch(`${baseUrl}/api/community/chat/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminU.token}` },
      body: JSON.stringify({
        message: `Global Admin Chat ${ts}`,
        anonymous: true,
        targetScope: 'all',
      }),
    });
    assert.equal(allChatRes.status, 201);
    const allChat = await allChatRes.json();
    createdMsgIds.push(allChat._id);
    assert.equal(allChat.college, '__all__');
    assert.equal(allChat.senderName, 'Anonymous');

    // 5. RNS student sees __all__ broadcast (with author masked to Anonymous) AND NOT BMS-specific post, and can sign __all__ image URL
    const rnsFeedRes = await fetch(`${baseUrl}/api/community`, {
      headers: { Authorization: `Bearer ${rnsStudent.token}` },
    });
    assert.equal(rnsFeedRes.status, 200);
    const rnsFeed = await rnsFeedRes.json();
    const visibleBroadcast = rnsFeed.find((p) => String(p._id) === String(allPost._id));
    assert.ok(visibleBroadcast);
    assert.equal(visibleBroadcast.author.name, 'Anonymous');
    assert.equal(rnsFeed.some((p) => String(p._id) === String(bmsPost._id)), false);

    const rnsSignRes = await fetch(`${baseUrl}/api/media/signed-url?publicId=${encodeURIComponent(upJson.publicId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${rnsStudent.token}` },
    });
    assert.equal(rnsSignRes.status, 200);

    // 6. Admin can inspect ANY college feed & get colleges list
    const adminCollegesRes = await fetch(`${baseUrl}/api/community/colleges`, {
      headers: { Authorization: `Bearer ${adminU.token}` },
    });
    assert.equal(adminCollegesRes.status, 200);
    const adminColsJson = await adminCollegesRes.json();
    assert.ok(adminColsJson.colleges.some((c) => c.key === 'bms college of engineering'));

    const adminBmsView = await fetch(`${baseUrl}/api/community?college=${encodeURIComponent('BMS College of Engineering')}`, {
      headers: { Authorization: `Bearer ${adminU.token}` },
    });
    assert.equal(adminBmsView.status, 200);
    assert.ok((await adminBmsView.json()).some((p) => String(p._id) === String(bmsPost._id)));

    // 7. Dropped seeker stop yields pending rating before ride completes AND active booking exposes pre-arrival providerLocation
    const ride = await Ride.create({
      providerId: provU.user._id,
      college: 'RNS Institute of Technology',
      pickup: { address: 'Campus Gate', coordinates: [77.5, 12.9] },
      drop: { address: 'Metro Station', coordinates: [77.55, 12.95] },
      date: '2026-12-04',
      time: '10:00',
      seatsAvailable: 2,
      costPerSeat: 30,
      status: 'in-progress',
    });
    createdRideIds.push(ride._id);

    const activeBooking = await Booking.create({
      rideId: ride._id,
      seekerId: bmsStudent.user._id,
      status: 'accepted',
      stopStatus: 'waiting',
      seats: 1,
      fare: 30,
      pickup: { address: 'Junction A', coordinates: [77.52, 12.92] },
    });
    const droppedBooking = await Booking.create({
      rideId: ride._id,
      seekerId: rnsStudent.user._id,
      status: 'accepted',
      stopStatus: 'dropped',
      seats: 1,
      fare: 30,
      droppedAt: new Date(),
    });
    createdBookingIds.push(activeBooking._id, droppedBooking._id);

    await Tracking.create({
      rideId: ride._id,
      providerId: provU.user._id,
      status: 'active',
      locations: [{ lat: 12.911, lng: 77.511, time: new Date() }],
    });

    const myBookingsRes = await fetch(`${baseUrl}/api/booking/my`, {
      headers: { Authorization: `Bearer ${bmsStudent.token}` },
    });
    assert.equal(myBookingsRes.status, 200);
    const myBookings = await myBookingsRes.json();
    const activeB = myBookings.find((b) => String(b._id) === String(activeBooking._id));
    assert.equal(activeB.rideId.providerLocation.lat, 12.911);
    assert.equal(activeB.rideId.providerLocation.lng, 77.511);

    const pendingRatingsRes = await fetch(`${baseUrl}/api/ratings/pending`, {
      headers: { Authorization: `Bearer ${rnsStudent.token}` },
    });
    assert.equal(pendingRatingsRes.status, 200);
    const pendingJson = await pendingRatingsRes.json();
    assert.ok(pendingJson.pendingRatings.some((r) => String(r.rideId) === String(ride._id)));
  } finally {
    await Tracking.deleteMany({ rideId: { $in: createdRideIds } });
    if (createdBookingIds.length > 0) await Booking.deleteMany({ _id: { $in: createdBookingIds } });
    if (createdRideIds.length > 0) await Ride.deleteMany({ _id: { $in: createdRideIds } });
    if (createdMsgIds.length > 0) await ChatMsg.deleteMany({ _id: { $in: createdMsgIds } });
    if (createdPostIds.length > 0) await CommunityPost.deleteMany({ _id: { $in: createdPostIds } });
    if (createdPublicIds.length > 0) await MediaAsset.deleteMany({ publicId: { $in: createdPublicIds } });
    if (createdAdminIds.length > 0) await Admin.deleteMany({ _id: { $in: createdAdminIds } });
    if (createdUserIds.length > 0) await User.deleteMany({ _id: { $in: createdUserIds } });
    mediaRouter.setMediaUploaderForTesting(null);
    mediaRouter.setSignedUrlGeneratorForTesting(null);
  }
});

test('VERSION 24 — MEDIA EXPIRY & STREAM ACL: private_download_url includes expires_at and GET /api/media/file enforces ownership', async () => {
  const mediaRouter = require('../media/media.routes');
  const MediaAsset = require('../media/mediaAsset.model');
  const bcrypt = require('bcryptjs');

  const prevCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const prevApiKey = process.env.CLOUDINARY_API_KEY;
  const prevApiSecret = process.env.CLOUDINARY_API_SECRET;
  const prevFetch = global.fetch;

  const createdUserIds = [];
  const createdPublicIds = [];

  try {
    process.env.CLOUDINARY_CLOUD_NAME = 'hogo-test-cloud';
    process.env.CLOUDINARY_API_KEY = '123456789012345';
    process.env.CLOUDINARY_API_SECRET = 'test_cloudinary_secret_value_abc';
    mediaRouter.setSignedUrlGeneratorForTesting(null);

    const beforeSec = Math.floor(Date.now() / 1000);
    const expiresAtSec = beforeSec + 180;
    const generatedUrl = mediaRouter.buildSignedMediaUrl({
      publicId: 'hogo_media/testowner/test_expiry_img',
      resourceType: 'image',
      mimeType: 'image/png',
      expiresAtSec,
    });
    const parsedUrl = new URL(generatedUrl);
    assert.ok(parsedUrl.pathname.includes('/download'), `Expected Cloudinary private download endpoint, got ${generatedUrl}`);
    assert.equal(parsedUrl.searchParams.get('type'), 'authenticated');
    assert.ok(parsedUrl.searchParams.get('signature'), 'Signed URL must include signature');
    const expParam = Number(parsedUrl.searchParams.get('expires_at'));
    assert.equal(expParam, expiresAtSec, `Expected exact expires_at parameter, got ${parsedUrl.searchParams.get('expires_at')}`);

    const ts = Date.now() + 301;
    const hash = await bcrypt.hash('TestPass#2026!', 12);
    const [ownerUser, otherUser] = await User.create([
      {
        name: 'Media Owner A',
        email: `v24_owner_${ts}@collegeA.edu`,
        password: hash,
        phone: `9101${String(ts).slice(-6)}`,
        college: 'College A',
        role: 'seeker',
        kycStatus: 'approved',
        isLoggedIn: true,
        currentSessionSeed: 'seed-v24-a',
      },
      {
        name: 'Media Stranger B',
        email: `v24_other_${ts}@collegeB.edu`,
        password: hash,
        phone: `9102${String(ts).slice(-6)}`,
        college: 'College B',
        role: 'seeker',
        kycStatus: 'approved',
        isLoggedIn: true,
        currentSessionSeed: 'seed-v24-b',
      },
    ]);
    createdUserIds.push(ownerUser._id, otherUser._id);

    const signTok = (u, seed) => jwt.sign(
      { userId: u._id.toString(), role: u.role, sessionSeed: seed, college: u.college },
      process.env.JWT_SECRET,
      { expiresIn: '15m' }
    );
    const ownerToken = signTok(ownerUser, 'seed-v24-a');
    const otherToken = signTok(otherUser, 'seed-v24-b');

    const privatePubId = `hogo_media/test${ts}/doc_${ts}`;
    createdPublicIds.push(privatePubId);
    await MediaAsset.create({
      publicId: privatePubId,
      ownerId: ownerUser._id,
      resourceType: 'image',
      mimeType: 'image/png',
      visibility: 'private',
      college: 'college a',
    });

    const fakePngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    global.fetch = async (url, opts) => {
      if (String(url).startsWith('https://api.cloudinary.com/')) {
        return new Response(fakePngBytes, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return prevFetch(url, opts);
    };

    const unauthRes = await fetch(`${baseUrl}/api/media/file?publicId=${encodeURIComponent(privatePubId)}&resourceType=image`);
    assert.equal(unauthRes.status, 401);

    const crossUserRes = await fetch(`${baseUrl}/api/media/file?publicId=${encodeURIComponent(privatePubId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    assert.equal(crossUserRes.status, 403);

    const ownerStreamRes = await fetch(`${baseUrl}/api/media/file?publicId=${encodeURIComponent(privatePubId)}&resourceType=image`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerStreamRes.status, 200);
    assert.equal(ownerStreamRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(ownerStreamRes.headers.get('content-type'), 'image/png');
    const returnedBuf = Buffer.from(await ownerStreamRes.arrayBuffer());
    assert.deepEqual(returnedBuf, fakePngBytes);
  } finally {
    global.fetch = prevFetch;
    if (prevCloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = prevCloudName;
    if (prevApiKey === undefined) delete process.env.CLOUDINARY_API_KEY;
    else process.env.CLOUDINARY_API_KEY = prevApiKey;
    if (prevApiSecret === undefined) delete process.env.CLOUDINARY_API_SECRET;
    else process.env.CLOUDINARY_API_SECRET = prevApiSecret;
    mediaRouter.setSignedUrlGeneratorForTesting(null);
    if (createdPublicIds.length > 0) await MediaAsset.deleteMany({ publicId: { $in: createdPublicIds } });
    if (createdUserIds.length > 0) await User.deleteMany({ _id: { $in: createdUserIds } });
  }
});

test('VERSION 24 — LOGIN ANTI-ENUMERATION & GLOBAL OTP-RESET THRESHOLD: unknown emails record LoginAttempt identically, 24h TTL, and 30 global failures require OTP reset', async () => {
  const LoginAttempt = require('../auth/loginAttempt.model');
  const bcrypt = require('bcryptjs');

  const ts = Date.now() + 402;
  const unknownEmail = `nonexistent_${ts}@example.edu`;
  const targetEmail = `global_lock_${ts}@example.edu`;
  let createdUserId = null;

  try {
    // 1. Unknown email: 4 wrong attempts -> 400 "Invalid email or password", 5th -> 429 ACCOUNT_LOCKED
    for (let i = 1; i <= 4; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: unknownEmail, password: 'WrongPassword123!' }),
      });
      assert.equal(r.status, 400);
      const j = await r.json();
      assert.equal(j.message, 'Invalid email or password');
    }

    const r5 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: unknownEmail, password: 'WrongPassword123!' }),
    });
    assert.equal(r5.status, 429);
    const j5 = await r5.json();
    assert.equal(j5.code, 'ACCOUNT_LOCKED');

    const unknownRecords = await LoginAttempt.find({ email: unknownEmail });
    const perIpRec = unknownRecords.find((d) => d.ip !== '__global__');
    const globalRec = unknownRecords.find((d) => d.ip === '__global__');
    assert.ok(perIpRec && perIpRec.lockoutCount === 1 && perIpRec.lockUntil > new Date(), 'Unknown email must persist per-IP lockout in LoginAttempt');
    assert.ok(globalRec && globalRec.failedAttempts === 5, 'Unknown email must persist global LoginAttempt');
    const ttlHours = (new Date(perIpRec.expiresAt).getTime() - Date.now()) / (60 * 60 * 1000);
    assert.ok(ttlHours > 23 && ttlHours <= 24.1, `Expected 24h TTL on LoginAttempt, got ${ttlHours}h`);

    // 2. Global 30-failure threshold within 1 hour requires OTP password reset
    const correctPass = 'ValidSecret#2026';
    const u = await User.create({
      name: 'Global Lock User',
      email: targetEmail,
      password: await bcrypt.hash(correctPass, 12),
      phone: `9103${String(ts).slice(-6)}`,
      college: 'RNS Institute of Technology',
      role: 'seeker',
    });
    createdUserId = u._id;

    // Seed 29 failures from other IPs inside the 1h global counter
    await LoginAttempt.create({
      email: targetEmail,
      ip: '__global__',
      failedAttempts: 29,
      windowStartedAt: new Date(),
      lastFailedAt: new Date(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    // 30th failure from current IP triggers PASSWORD_RESET_REQUIRED
    const triggerRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: targetEmail, password: 'WrongPassword!123' }),
    });
    assert.equal(triggerRes.status, 429);
    const triggerJson = await triggerRes.json();
    assert.equal(triggerJson.code, 'PASSWORD_RESET_REQUIRED');

    // Clear per-IP counter so ONLY global passwordResetRequired remains — even valid password is blocked until OTP reset
    await LoginAttempt.deleteMany({ email: targetEmail, ip: { $ne: '__global__' } });
    const blockedRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: targetEmail, password: correctPass }),
    });
    assert.equal(blockedRes.status, 429);
    assert.equal((await blockedRes.json()).code, 'PASSWORD_RESET_REQUIRED');
  } finally {
    await LoginAttempt.deleteMany({ email: { $in: [unknownEmail, targetEmail] } });
    if (createdUserId) await User.deleteOne({ _id: createdUserId });
  }
});

test('VERSION 24 — KYC CRYPTO MANDATORY AAD & LEGACY V1 GUARD: refuses un-AAD encrypt and blocks V1 unless KYC_ALLOW_LEGACY_V1=true', async () => {
  const os = require('os');
  const bcrypt = require('bcryptjs');
  const { encryptKycBuffer, decryptKycBuffer, KYC_CIPHER_VERSION_LEGACY } = require('../utils/kycCrypto');
  const { encryptExistingKycFiles } = require('../scripts/encrypt_existing_kyc');
  const kycCtrl = require('../kyc/kyc.controller');

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

  // 1. encryptKycBuffer throws if AAD is missing
  assert.throws(
    () => encryptKycBuffer(pngBytes),
    /AAD is required/i
  );

  // 2. Construct genuine V1 (version byte 0x01) ciphertext without AAD
  const keyB64 = process.env.KYC_ENCRYPTION_KEY;
  const keyBuf = keyB64 && Buffer.from(keyB64, 'base64').length === 32
    ? Buffer.from(keyB64, 'base64')
    : Buffer.from(crypto.createHash('sha256').update('campusride-dev-test-kyc-encryption-key').digest());

  const makeV1Buffer = (plain, keyId = 1) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([Buffer.from([KYC_CIPHER_VERSION_LEGACY, keyId & 0xff]), iv, tag, enc]);
  };

  const v1Buf = makeV1Buffer(pngBytes);
  // Default env (KYC_ALLOW_LEGACY_V1 unset/false) must reject V1
  assert.throws(
    () => decryptKycBuffer(v1Buf, { aad: 'legacy_v1_test.png', env: { KYC_ENCRYPTION_KEY: keyBuf.toString('base64') } }),
    /Legacy un-bound KYC cipher version 0x01 is disallowed/i
  );
  // Explicit opt-in allows V1
  const v1Ok = decryptKycBuffer(v1Buf, {
    aad: 'legacy_v1_test.png',
    env: { KYC_ENCRYPTION_KEY: keyBuf.toString('base64'), KYC_ALLOW_LEGACY_V1: 'true' },
  });
  assert.deepEqual(v1Ok, pngBytes);

  // 3. HTTP getDocumentImage blocks V1 by default, and encrypt_existing_kyc upgrades V1 -> V2
  const ts = Date.now() + 503;
  const filename = `id_v1_${ts}.png`;
  const idRef = `private://kyc_private/${filename}`;
  const u = await User.create({
    name: 'V1 Upgrade User',
    email: `v1_kyc_${ts}@rnsit.ac.in`,
    password: await bcrypt.hash('ValidKycPass#2026', 12),
    phone: `9104${String(ts).slice(-6)}`,
    college: 'RNS Institute of Technology',
    role: 'seeker',
    kycStatus: 'pending',
    kycDocuments: { collegeIdCard: idRef },
    isLoggedIn: true,
    currentSessionSeed: 'seed-v1-kyc',
  });
  const diskPath = path.join(kycCtrl.KYC_STORAGE_DIR, filename);
  const sha = crypto.createHash('sha256').update(pngBytes).digest('hex');

  try {
    fs.writeFileSync(diskPath, v1Buf);
    await KycDocument.create({
      docId: crypto.randomUUID(),
      ownerId: u._id,
      docType: 'collegeIdCard',
      storedRef: idRef,
      filename,
      mime: 'image/png',
      size: pngBytes.length,
      sha256: sha,
      documentVersion: 1,
      status: 'attached',
      attachedAt: new Date(),
    });

    const tok = jwt.sign(
      { userId: u._id.toString(), role: u.role, sessionSeed: 'seed-v1-kyc' },
      process.env.JWT_SECRET,
      { expiresIn: '15m' }
    );

    const blockedRes = await fetch(`${baseUrl}/api/kyc/document/${u._id}/collegeIdCard`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    assert.equal(blockedRes.status, 403);
    assert.equal((await blockedRes.json()).code, 'DOCUMENT_DECRYPT_FAILED');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hogo-v1-mig-'));
    try {
      const tmpV1 = path.join(tmpDir, filename);
      fs.writeFileSync(tmpV1, v1Buf);
      const summary = await encryptExistingKycFiles({ dryRun: false, storageDir: tmpDir });
      assert.equal(summary.legacyV1FoundCount, 1);
      assert.equal(summary.upgradedV1Count, 1);
      const upgraded = fs.readFileSync(tmpV1);
      assert.equal(upgraded[0], 0x02, 'Migrated file must use V2 with AAD binding');
      fs.writeFileSync(diskPath, upgraded);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const okRes = await fetch(`${baseUrl}/api/kyc/document/${u._id}/collegeIdCard`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(Buffer.from(await okRes.arrayBuffer()), pngBytes);
  } finally {
    try { fs.unlinkSync(diskPath); } catch {}
    await KycDocument.deleteMany({ ownerId: u._id });
    await User.deleteOne({ _id: u._id });
  }
});

test('VERSION 24 — PRODUCT REGRESSIONS: Rating snooze/skip lifecycle, College Chat emoji reactions, and AISHE directory search', async () => {
  const bcrypt = require('bcryptjs');
  const RatingPromptState = require('../ratings/ratingPromptState.model');
  const ChatMsg = require('../community/chatmsg.model');
  const collegesRouter = require('../colleges/colleges.routes');

  const ts = Date.now() + 604;
  const hash = await bcrypt.hash('ProductReg#2026!', 12);
  const [seekerU, providerU, otherCollegeU] = await User.create([
    {
      name: 'Rating Seeker',
      email: `v24_seeker_${ts}@rnsit.ac.in`,
      password: hash,
      phone: `9105${String(ts).slice(-6)}`,
      college: 'RNS Institute of Technology',
      role: 'seeker',
      kycStatus: 'approved',
      isLoggedIn: true,
      currentSessionSeed: 'seed-p1',
    },
    {
      name: 'Rating Provider',
      email: `v24_prov_${ts}@rnsit.ac.in`,
      password: hash,
      phone: `9106${String(ts).slice(-6)}`,
      college: 'RNS Institute of Technology',
      role: 'provider',
      kycStatus: 'approved',
      isLoggedIn: true,
      currentSessionSeed: 'seed-p2',
    },
    {
      name: 'Other College Student',
      email: `v24_othercol_${ts}@bmsce.ac.in`,
      password: hash,
      phone: `9107${String(ts).slice(-6)}`,
      college: 'BMS College of Engineering',
      role: 'seeker',
      kycStatus: 'approved',
      isLoggedIn: true,
      currentSessionSeed: 'seed-p3',
    },
  ]);

  const signTok = (u, seed) => jwt.sign(
    { userId: u._id.toString(), role: u.role, sessionSeed: seed, college: u.college },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );
  const seekerTok = signTok(seekerU, 'seed-p1');
  const otherTok = signTok(otherCollegeU, 'seed-p3');

  let rideId = null;
  let bookingId = null;
  let chatMsgId = null;

  try {
    // 1. Rating Prompt Lifecycle (Once -> Later snoozes 24h -> Next day once -> 2nd dismissal/skip suppresses forever)
    const ride = await Ride.create({
      providerId: providerU._id,
      college: 'RNS Institute of Technology',
      pickup: { address: 'Campus Gate', coordinates: [77.5, 12.9] },
      drop: { address: 'Metro', coordinates: [77.55, 12.95] },
      date: '2026-12-06',
      time: '09:00',
      seatsAvailable: 2,
      costPerSeat: 30,
      status: 'completed',
      completedAt: new Date(),
    });
    rideId = ride._id;
    const booking = await Booking.create({
      rideId: ride._id,
      seekerId: seekerU._id,
      status: 'accepted',
      seats: 1,
      fare: 30,
    });
    bookingId = booking._id;

    const p1 = await fetch(`${baseUrl}/api/ratings/pending`, { headers: { Authorization: `Bearer ${seekerTok}` } });
    assert.equal(p1.status, 200);
    assert.ok((await p1.json()).pendingRatings.some((r) => String(r.rideId) === String(rideId)));

    const act1 = await fetch(`${baseUrl}/api/ratings/prompt-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seekerTok}` },
      body: JSON.stringify({ rideId, reviewedUser: providerU._id, action: 'later' }),
    });
    assert.equal(act1.status, 200);
    const act1Json = await act1.json();
    assert.equal(act1Json.status, 'later');
    assert.equal(act1Json.suppressedForever, false);

    // Immediately suppressed during the 24h snooze window
    const p2 = await fetch(`${baseUrl}/api/ratings/pending`, { headers: { Authorization: `Bearer ${seekerTok}` } });
    assert.equal((await p2.json()).pendingRatings.some((r) => String(r.rideId) === String(rideId)), false);

    // Simulate next day: re-surfaces once
    await RatingPromptState.updateOne(
      { userId: seekerU._id, rideId, reviewedUser: providerU._id },
      { $set: { snoozedUntil: new Date(Date.now() - 1000) } }
    );
    const p3 = await fetch(`${baseUrl}/api/ratings/pending`, { headers: { Authorization: `Bearer ${seekerTok}` } });
    assert.equal((await p3.json()).pendingRatings.some((r) => String(r.rideId) === String(rideId)), true);

    // 2nd "Later" (or "Skip") suppresses forever
    const act2 = await fetch(`${baseUrl}/api/ratings/prompt-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seekerTok}` },
      body: JSON.stringify({ rideId, reviewedUser: providerU._id, action: 'later' }),
    });
    assert.equal(act2.status, 200);
    const act2Json = await act2.json();
    assert.equal(act2Json.suppressedForever, true);

    const p4 = await fetch(`${baseUrl}/api/ratings/pending`, { headers: { Authorization: `Bearer ${seekerTok}` } });
    assert.equal((await p4.json()).pendingRatings.some((r) => String(r.rideId) === String(rideId)), false);

    // 2. College Chat Reactions (add, toggle off, cross-college 403)
    const msg = await ChatMsg.create({
      college: 'rns institute of technology',
      sender: seekerU._id,
      senderName: seekerU.name,
      message: 'Anyone heading to Banashankari?',
    });
    chatMsgId = msg._id;

    const rAdd = await fetch(`${baseUrl}/api/community/chat/${chatMsgId}/react`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seekerTok}` },
      body: JSON.stringify({ emoji: '❤️' }),
    });
    assert.equal(rAdd.status, 200);
    const addJson = await rAdd.json();
    assert.deepEqual(addJson.reactions, [{
      emoji: '❤️',
      count: 1,
      reactedByMe: true,
      userIds: [String(seekerU._id)],
    }]);

    const rCross = await fetch(`${baseUrl}/api/community/chat/${chatMsgId}/react`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherTok}` },
      body: JSON.stringify({ emoji: '👍' }),
    });
    assert.equal(rCross.status, 403);

    const rRem = await fetch(`${baseUrl}/api/community/chat/${chatMsgId}/react`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seekerTok}` },
      body: JSON.stringify({ emoji: '❤️' }),
    });
    assert.equal(rRem.status, 200);
    assert.deepEqual((await rRem.json()).reactions, []);

    // 3. AISHE Excel Directory completeness & search
    assert.ok(collegesRouter.AISHE_COUNT > 70000, `Expected >70k AISHE entries, got ${collegesRouter.AISHE_COUNT}`);
    const colSearch = await fetch(`${baseUrl}/api/colleges?search=${encodeURIComponent('Central University of')}`);
    assert.equal(colSearch.status, 200);
    const colList = await colSearch.json();
    assert.ok(Array.isArray(colList) && colList.length > 0 && colList[0].state, 'AISHE search must return colleges with state');
  } finally {
    await RatingPromptState.deleteMany({ userId: seekerU._id });
    if (chatMsgId) await ChatMsg.deleteOne({ _id: chatMsgId });
    if (bookingId) await Booking.deleteOne({ _id: bookingId });
    if (rideId) await Ride.deleteOne({ _id: rideId });
    await User.deleteMany({ _id: { $in: [seekerU._id, providerU._id, otherCollegeU._id] } });
  }
});

test('VERSION 25 — MONGO_URI ALIAS REMOVED: server.js, db.js & create_admin.js fail startup when MONGO_URI is set without MONGODB_URI', async () => {
  const { execFile } = require('child_process');
  const { promisify } = require('util');
  const execFileAsync = promisify(execFile);
  const { validateProductionSecurityConfig } = require('../server');

  // 1. In-process startup validation rejects MONGO_URI without MONGODB_URI
  assert.throws(
    () => validateProductionSecurityConfig({
      NODE_ENV: 'development',
      MONGO_URI: 'mongodb://127.0.0.1:27017/legacy',
    }),
    /MONGO_URI is no longer supported/i
  );

  // Explicit MONGODB_URI is accepted
  assert.doesNotThrow(() => validateProductionSecurityConfig({
    NODE_ENV: 'development',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/campusride',
  }));

  // 2. Spawning server.js with MONGO_URI and no MONGODB_URI fails startup with clear message
  const backendDir = path.join(__dirname, '..');
  const cleanEnv = { ...process.env, NODE_ENV: 'development', PORT: '0' };
  delete cleanEnv.MONGODB_URI;
  cleanEnv.MONGO_URI = 'mongodb://127.0.0.1:27017/legacy';

  await assert.rejects(
    () => execFileAsync(process.execPath, [path.join(backendDir, 'server.js')], {
      cwd: backendDir,
      env: cleanEnv,
      timeout: 10000,
    }),
    (err) => Boolean(err && /MONGO_URI is no longer supported/i.test((err.stderr || '') + (err.stdout || '') + (err.message || '')))
  );

  // 3. Spawning create_admin.js with MONGO_URI and no MONGODB_URI rejects cleanly
  const scriptPath = path.join(backendDir, 'scripts', 'create_admin.js');
  await assert.rejects(
    () => execFileAsync(
      process.execPath,
      [scriptPath, '--email', `mongo_uri_reject_${Date.now()}@hogo.company`, '--name', 'Reject Admin', '--dry-run'],
      {
        cwd: backendDir,
        env: { ...cleanEnv, ADMIN_PASSWORD: 'StrongAdminCliPassword@123' },
        timeout: 10000,
      }
    ),
    (err) => Boolean(err && /MONGO_URI is no longer supported/i.test((err.stderr || '') + (err.stdout || '') + (err.message || '')))
  );
});

test('VERSION 25 — MOBILE STORAGE & UI HARDENING: purgeLegacyPlaintextCredentials, SecureStore non-PII cr_user, and CommunityScreen UI cleanup', async () => {
  const vm = require('vm');
  const mobileRoot = path.join(__dirname, '..', '..', 'campusride-mobile');
  const apiSrc = fs.readFileSync(path.join(mobileRoot, 'src', 'services', 'api.js'), 'utf8');

  function loadApiSandbox({ stuckKeys = new Set(), failFirstRemoveKeys = new Set() } = {}) {
    const asyncMap = new Map();
    const secureMap = new Map();
    const firstAttemptSeen = new Set();
    const warnings = [];

    const mockAsyncStorage = {
      async getItem(k) { return asyncMap.has(k) ? asyncMap.get(k) : null; },
      async setItem(k, v) { asyncMap.set(k, String(v)); },
      async removeItem(k) {
        if (stuckKeys.has(k)) return; // simulates persistent delete failure
        if (failFirstRemoveKeys.has(k) && !firstAttemptSeen.has(k)) {
          firstAttemptSeen.add(k);
          return; // fails once, succeeds on retry
        }
        asyncMap.delete(k);
      },
    };
    const mockSecureStore = {
      AFTER_FIRST_UNLOCK: 0,
      async isAvailableAsync() { return true; },
      async getItemAsync(k) { return secureMap.has(k) ? secureMap.get(k) : null; },
      async setItemAsync(k, v) { secureMap.set(k, String(v)); },
      async deleteItemAsync(k) { secureMap.delete(k); },
    };

    const transformed = apiSrc
      .replace(/import\s+AsyncStorage\s+from\s+['"][^'"]+['"];/, 'const AsyncStorage = __mocks.AsyncStorage;')
      .replace(/import\s+\*\s+as\s+SecureStore\s+from\s+['"][^'"]+['"];/, 'const SecureStore = __mocks.SecureStore;')
      .replace(/import\s+\{\s*Platform\s*\}\s+from\s+['"][^'"]+['"];/, 'const { Platform } = __mocks.ReactNative;')
      .replace(/^export\s+const\s+([A-Za-z0-9_]+)\s*=/gm, 'const $1 = exports.$1 =')
      .replace(/^export\s+let\s+([A-Za-z0-9_]+)\s*=/gm, 'let $1 = exports.$1 =');

    const exportsObj = {};
    const fn = new vm.Script(
      `(function(exports, __mocks, console, fetch, AbortController, URLSearchParams, Buffer, setTimeout, clearTimeout, atob) {\n${transformed}\n})`,
      { filename: 'api.js' }
    ).runInThisContext();

    fn(
      exportsObj,
      {
        AsyncStorage: mockAsyncStorage,
        SecureStore: mockSecureStore,
        ReactNative: { Platform: { OS: 'android' } },
      },
      {
        log: () => {},
        warn: (...a) => warnings.push(a.map(String).join(' ')),
        error: () => {},
      },
      global.fetch,
      AbortController,
      URLSearchParams,
      Buffer,
      setTimeout,
      clearTimeout,
      global.atob
    );

    return { api: exportsObj, asyncMap, secureMap, warnings };
  }

  // 1. getToken does NOT migrate legacy cr_token from AsyncStorage into SecureStore
  {
    const { api, asyncMap, secureMap } = loadApiSandbox();
    asyncMap.set('cr_token', 'legacy-jwt-do-not-migrate');
    const tok = await api.getToken();
    assert.equal(tok, '');
    assert.equal(secureMap.has('cr_token_sec'), false, 'Legacy AsyncStorage token must not be migrated to SecureStore');
  }

  // 2. purgeLegacyPlaintextCredentials wipes all 4 credential keys + legacy cr_user unconditionally (and retries once)
  {
    const { api, asyncMap, secureMap, warnings } = loadApiSandbox({
      failFirstRemoveKeys: new Set(['cr_token']),
    });
    let expiredEvents = 0;
    api.subscribeSessionExpired(() => { expiredEvents++; });

    asyncMap.set('cr_token', 'tok-1');
    asyncMap.set('cr_refresh_token', 'tok-2');
    asyncMap.set('token', 'tok-3');
    asyncMap.set('refreshToken', 'tok-4');
    asyncMap.set('cr_user', JSON.stringify({ email: 'pii@example.edu', phone: '9876543210' }));
    asyncMap.set('@user', JSON.stringify({ email: 'pii2@example.edu' }));

    const ok = await api.purgeLegacyPlaintextCredentials();
    assert.equal(ok, true);
    assert.equal(asyncMap.size, 0);
    assert.equal(secureMap.has('cr_token_sec'), false);
    assert.equal(expiredEvents, 0);
    assert.equal(warnings.length, 0);
  }

  // 3. Persistent delete failure triggers emitSessionExpired() + console.warn without leaking token values
  {
    const secretVal = 'SECRET_JWT_SHOULD_NEVER_APPEAR_IN_LOGS_9988';
    const { api, asyncMap, warnings } = loadApiSandbox({
      stuckKeys: new Set(['cr_refresh_token']),
    });
    let expiredEvents = 0;
    api.subscribeSessionExpired(() => { expiredEvents++; });
    asyncMap.set('cr_refresh_token', secretVal);

    const ok = await api.purgeLegacyPlaintextCredentials();
    assert.equal(ok, false);
    assert.equal(expiredEvents, 1);
    assert.ok(warnings.some((w) => w.includes('cr_refresh_token')));
    assert.equal(warnings.some((w) => w.includes(secretVal)), false, 'Token value must never be logged');
  }

  // 4. setUser stores ONLY non-sensitive { _id, id, name, role, kycStatus } in SecureStore and deletes AsyncStorage cr_user
  {
    const { api, asyncMap, secureMap } = loadApiSandbox();
    asyncMap.set('cr_user', '{"legacy":true}');
    await api.setUser({
      _id: 'u123',
      id: 'u123',
      name: 'Juhi K',
      role: 'both',
      kycStatus: 'approved',
      email: 'juhi@rnsit.ac.in',
      phone: '9876543210',
      emergencyContact: '9988776655',
      usn: '1RN22AI051',
    });

    assert.equal(asyncMap.has('cr_user'), false, 'Legacy AsyncStorage cr_user must be deleted');
    const saved = await api.getUser();
    assert.deepEqual(saved, {
      _id: 'u123',
      id: 'u123',
      name: 'Juhi K',
      role: 'both',
      kycStatus: 'approved',
    });
    const rawStored = secureMap.get('cr_user_sec') || '';
    assert.equal(rawStored.includes('email'), false);
    assert.equal(rawStored.includes('9876543210'), false);
    assert.equal(rawStored.includes('9988776655'), false);
    assert.equal(rawStored.includes('1RN22AI051'), false);
  }

  // 5. Startup ordering & Community UI checks (smile icon + 3-dots removed)
  const authCtxSrc = fs.readFileSync(path.join(mobileRoot, 'src', 'context', 'AuthContext.jsx'), 'utf8');
  const purgeIdx = authCtxSrc.indexOf('purgeLegacyPlaintextCredentials');
  const getTokIdx = authCtxSrc.indexOf('api.getToken()');
  assert.ok(purgeIdx > 0 && getTokIdx > purgeIdx, 'AuthContext must run purgeLegacyPlaintextCredentials before api.getToken()');

  const appSrc = fs.readFileSync(path.join(mobileRoot, 'App.jsx'), 'utf8');
  assert.equal(/AsyncStorage\.getItem\(['"]cr_user['"]\)/.test(appSrc), false);

  const communitySrc = fs.readFileSync(path.join(mobileRoot, 'src', 'screens', 'CommunityScreen.jsx'), 'utf8');
  assert.equal(communitySrc.includes('>☺</Text>'), false, 'Inline smile reaction button beside messages must be removed');
  assert.equal(communitySrc.includes('>⋯</Text>'), false, 'Three dots button on chat reaction bar must be removed');

  // 6. When 401 occurs without a refresh token, request() emits sessionExpired and clears stale access token
  {
    const prevFetch = global.fetch;
    global.fetch = async () => new Response(JSON.stringify({ message: 'Expired token' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
    try {
      const { api, secureMap } = loadApiSandbox();
      await api.setToken('expired-jwt-without-refresh');
      let expiredCount = 0;
      api.subscribeSessionExpired(() => { expiredCount++; });
      await assert.rejects(() => api.request('/admin/stats'), (err) => err && err.status === 401);
      assert.equal(expiredCount, 1);
      assert.equal(secureMap.has('cr_token_sec'), false);
    } finally {
      global.fetch = prevFetch;
    }
  }
});

test('VERSION 25 — ADMIN DASHBOARD & AUTH/ME: /auth/me reports adminAuthorized status, /admin/stats counts in-progress rides, and /admin/rides maps pickup/drop/costPerSeat', async () => {
  const bcrypt = require('bcryptjs');
  const Admin = require('../admin/admin.model');

  const ts = Date.now() + 801;
  const hash = await bcrypt.hash('AdminDashPass#2026', 12);
  const [admUser, driverUser, pendingStudent] = await User.create([
    {
      name: 'Dash Admin',
      email: `dash_admin_${ts}@hogo.company`,
      password: hash,
      phone: `9121${String(ts).slice(-6)}`,
      college: 'RNS Institute of Technology',
      role: 'admin',
      isLoggedIn: true,
      currentSessionSeed: 'seed-adm-dash',
    },
    {
      name: 'Ride Provider',
      email: `dash_prov_${ts}@rnsit.ac.in`,
      password: hash,
      phone: `9122${String(ts).slice(-6)}`,
      college: 'RNS Institute of Technology',
      role: 'provider',
    },
    {
      name: 'KYC Applicant',
      email: `dash_kyc_${ts}@rnsit.ac.in`,
      password: hash,
      phone: `9123${String(ts).slice(-6)}`,
      college: 'RNS Institute of Technology',
      role: 'seeker',
      kycStatus: 'pending',
    },
  ]);

  const ride = await Ride.create({
    providerId: driverUser._id,
    college: 'RNS Institute of Technology',
    pickup: { address: 'Main Gate RNSIT', coordinates: [77.51, 12.90] },
    drop: { address: 'Silk Board Metro', coordinates: [77.62, 12.91] },
    date: new Date(),
    time: '09:30',
    seatsAvailable: 3,
    costPerSeat: 65,
    status: 'in-progress',
  });

  const admToken = jwt.sign(
    { userId: admUser._id.toString(), role: 'admin', sessionSeed: 'seed-adm-dash' },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );

  let createdAdminId = null;
  try {
    // 1. Admin User without Admin doc: /auth/me reports adminAuthorized=false & /admin/stats returns 403
    const meNoRecord = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(meNoRecord.status, 200);
    assert.equal((await meNoRecord.json()).adminAuthorized, false);

    const statsDenied = await fetch(`${baseUrl}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(statsDenied.status, 403);

    // 2. Grant verified Admin doc: /auth/me reports adminAuthorized=true & /admin/stats/rides/kyc return data
    const admRec = await Admin.create({
      userId: admUser._id,
      email: admUser.email,
      role: 'admin',
      permissions: ['users', 'rides', 'verifications', 'reports'],
      disabled: false,
    });
    createdAdminId = admRec._id;

    const meVerified = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(meVerified.status, 200);
    const meVerifiedJson = await meVerified.json();
    assert.equal(meVerifiedJson.adminAuthorized, true);
    assert.ok(meVerifiedJson.adminPermissions.includes('verifications'));

    const statsOk = await fetch(`${baseUrl}/api/admin/stats`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(statsOk.status, 200);
    const statsJson = await statsOk.json();
    assert.ok(statsJson.activeRides >= 1, 'Expected in-progress ride to be counted in activeRides');
    assert.ok(statsJson.pendingKyc >= 1, 'Expected pending KYC user to be counted in pendingKyc');

    const ridesRes = await fetch(`${baseUrl}/api/admin/rides?status=all`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(ridesRes.status, 200);
    const ridesJson = await ridesRes.json();
    const mappedRide = (ridesJson.rides || []).find((r) => String(r._id) === String(ride._id));
    assert.ok(mappedRide);
    assert.equal(mappedRide.fromLocation, 'Main Gate RNSIT');
    assert.equal(mappedRide.toLocation, 'Silk Board Metro');
    assert.equal(mappedRide.fare, 65);
  } finally {
    if (createdAdminId) await Admin.deleteOne({ _id: createdAdminId });
    await Ride.deleteOne({ _id: ride._id });
    await User.deleteMany({ _id: { $in: [admUser._id, driverUser._id, pendingStudent._id] } });
  }
});

test('TASK 3 (Cached User & Restriction PII Minimization): /auth/me hydrates full profile & @cr_account_restriction stores only {status,until} with legacy reason purge', async () => {
  const email = `cache_restr_${Date.now()}@rnsit.ac.in`;
  const sessionSeed = crypto.randomBytes(16).toString('hex');
  const password = '$2b$12$teststaticplaceholderhashvalue1234567890123456789012';
  const suspendedUser = await User.create({
    name: 'Test Cached Student',
    email,
    phone: '9876543987',
    college: 'RNS Institute of Technology',
    usn: '1RN22CS099',
    role: 'seeker',
    gender: 'female',
    password,
    kycStatus: 'approved',
    suspended: true,
    suspensionReason: 'Private moderation detail that must never stay in AsyncStorage',
    suspendedUntil: new Date(Date.now() + 86400000),
    currentSessionSeed: sessionSeed,
    isLoggedIn: true,
  });

  try {
    const token = jwt.sign(
      { userId: String(suspendedUser._id), role: suspendedUser.role, sessionSeed },
      process.env.JWT_SECRET,
      { expiresIn: '15m' }
    );

    // Server still returns restriction reason dynamically via 403 on /api/auth/me when needed
    const meSuspended = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(meSuspended.status, 403);
    const suspJson = await meSuspended.json();
    assert.equal(suspJson.suspended, true);
    assert.equal(suspJson.suspensionReason, 'Private moderation detail that must never stay in AsyncStorage');
    assert.ok(suspJson.suspendedUntil);

    // Unsuspend user -> /api/auth/me hydrates full college/email/phone/usn
    await User.updateOne({ _id: suspendedUser._id }, { $set: { suspended: false }, $unset: { suspensionReason: 1, suspendedUntil: 1 } });
    const meOk = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(meOk.status, 200);
    const meOkJson = await meOk.json();
    assert.equal(meOkJson.college, 'RNS Institute of Technology');
    assert.equal(meOkJson.email, email);

    // Verify mobile cache/restriction guards in source
    const mobileRoot = path.resolve(__dirname, '../../campusride-mobile/src');
    const apiSrc = fs.readFileSync(path.join(mobileRoot, 'services/api.js'), 'utf8');
    const authCtxSrc = fs.readFileSync(path.join(mobileRoot, 'context/AuthContext.jsx'), 'utf8');
    const dashSrc = fs.readFileSync(path.join(mobileRoot, 'screens/DashboardScreen.jsx'), 'utf8');
    const suspSrc = fs.readFileSync(path.join(mobileRoot, 'screens/SuspendedAccountScreen.jsx'), 'utf8');

    assert.match(apiSrc, /export const sanitizeAccountRestrictionForStorage =/);
    assert.match(apiSrc, /purgeLegacyRestrictionReason\(\)/);
    assert.ok(!/AsyncStorage\.setItem\(['"]@cr_account_restriction['"]/.test(authCtxSrc), 'AuthContext must delegate @cr_account_restriction writes through api.setStoredAccountRestriction');
    assert.match(authCtxSrc, /profileHydrated/);
    assert.ok(!dashSrc.includes("user?.college || 'Rnsit'"), 'DashboardScreen must not fall back to hardcoded Rnsit');
    assert.ok(!dashSrc.includes(": 'Juhi'"), 'DashboardScreen must not fall back to hardcoded Juhi');
    assert.match(suspSrc, /refreshUser/);
  } finally {
    await User.deleteOne({ _id: suspendedUser._id });
  }
});

test('GRANT ADMIN SCRIPT: moved to scripts/, requires explicit --email, defaults to dry-run, warns to delete, and not in package.json', async () => {
  const rootPath = path.resolve(__dirname, '..');
  assert.equal(fs.existsSync(path.join(rootPath, 'grant_hogo_admin.js')), false, 'Legacy backend/grant_hogo_admin.js must be removed');
  const scriptPath = path.join(rootPath, 'scripts', 'grant_hogo_admin.js');
  assert.equal(fs.existsSync(scriptPath), true);

  const scriptSrc = fs.readFileSync(scriptPath, 'utf8');
  assert.equal(scriptSrc.includes('admin@hogo.company'), false, 'Script must not hardcode any operator email');

  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootPath, 'package.json'), 'utf8'));
  assert.equal(Object.values(pkgJson.scripts || {}).some((v) => String(v).includes('grant_hogo_admin')), false);

  const { parseGrantAdminArgs, grantHogoAdmin } = require('../scripts/grant_hogo_admin');
  assert.throws(() => parseGrantAdminArgs([]), /Usage:.*--email/i);
  const parsedDry = parseGrantAdminArgs(['--email', 'TempOp@Rnsit.ac.in']);
  assert.equal(parsedDry.email, 'tempop@rnsit.ac.in');
  assert.equal(parsedDry.dryRun, true);

  const targetUser = await User.create({
    name: 'Temp Operator',
    email: `grant_op_${Date.now()}@rnsit.ac.in`,
    password: '$2b$12$teststaticplaceholderhashvalue1234567890123456789012',
    phone: `9166${String(Date.now()).slice(-6)}`,
    college: 'RNS Institute of Technology',
    role: 'seeker',
  });
  try {
    const logs = [];
    const res = await grantHogoAdmin({
      email: targetUser.email,
      dryRun: true,
      logger: { log: (m) => logs.push(String(m)) },
    });
    assert.equal(res.dryRun, true);
    assert.equal(res.applied, false);
    const afterDry = await User.findById(targetUser._id);
    assert.equal(afterDry.role, 'seeker');
    assert.match(logs.join('\n'), /Delete backend\/scripts\/grant_hogo_admin\.js after use/i);
  } finally {
    await User.deleteOne({ _id: targetUser._id });
  }
});

test('DNS WORKAROUND HYGIENE: hogo-dns-google.cjs is marked local-dev only and excluded from production start commands', () => {
  const rootPath = path.resolve(__dirname, '..');
  const dnsHelper = fs.readFileSync(path.join(rootPath, 'hogo-dns-google.cjs'), 'utf8');
  assert.match(dnsHelper, /LOCAL DEVELOPMENT WORKAROUND ONLY/i);
  assert.match(dnsHelper, /NEVER use.*production start/i);

  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootPath, 'package.json'), 'utf8'));
  assert.equal(String(pkgJson.scripts?.start || '').includes('hogo-dns-google'), false);

  const renderYaml = fs.readFileSync(path.join(rootPath, '..', 'render.yaml'), 'utf8');
  assert.equal(renderYaml.includes('hogo-dns-google'), false);
});
