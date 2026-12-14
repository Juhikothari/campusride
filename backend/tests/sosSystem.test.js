// backend/tests/sosSystem.test.js
// Comprehensive Automated SOS Emergency System & Verified Emergency Contacts Test Suite
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'campusride_test_jwt_secret_secure_key_12345';

const { server } = require('../server');
const connectDB = require('../config/db');
const User = require('../users/users.model');
const Admin = require('../admin/admin.model');
const Ride = require('../rides/rides.model');
const Booking = require('../bookings/bookings.model');
const SOS = require('../sos/sos.model');
const OtpChallenge = require('../auth/otp.model');
const { smsService, MockSMSProvider, MSG91SMSProvider } = require('../services/sms/sms.service');

let baseUrl;
let testServer;
let user1;
let user2;
let token1;
let token2;
let activeRide;
const createdSosIds = [];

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

  const ts = Date.now();
  const seed1 = crypto.randomBytes(16).toString('hex');
  const seed2 = crypto.randomBytes(16).toString('hex');

  user1 = await User.create({
    name: 'SOS Student One',
    email: `sos.u1.${ts}@rnsit.ac.in`,
    password: 'hashed_password_placeholder',
    phone: `98451${String(ts).slice(-5)}`,
    role: 'both',
    college: 'rns institute of technology (rnsit)',
    currentSessionSeed: seed1,
    isLoggedIn: true,
    emergencyContacts: [
      {
        name: 'Mom Primary',
        phone: '9845011111',
        relation: 'Mother',
        isPrimary: true,
        verified: true,
        verifiedAt: new Date(),
        consentGiven: true,
        consentGivenAt: new Date(),
      },
      {
        name: 'Dad Backup',
        phone: '9845022222',
        relation: 'Father',
        isPrimary: false,
        verified: true,
        verifiedAt: new Date(),
        consentGiven: true,
        consentGivenAt: new Date(),
      },
      {
        name: 'Unverified Friend',
        phone: '9845033333',
        relation: 'Friend',
        isPrimary: false,
        verified: false,
        consentGiven: true,
      },
      {
        name: 'No Consent Contact',
        phone: '9845044444',
        relation: 'Sibling',
        isPrimary: false,
        verified: true,
        consentGiven: false,
      },
    ],
  });

  user2 = await User.create({
    name: 'SOS Outsider',
    email: `sos.u2.${ts}@rnsit.ac.in`,
    password: 'hashed_password_placeholder',
    phone: `98452${String(ts).slice(-5)}`,
    role: 'seeker',
    college: 'rns institute of technology (rnsit)',
    currentSessionSeed: seed2,
    isLoggedIn: true,
  });

  token1 = jwt.sign({ userId: user1._id, sessionSeed: seed1 }, process.env.JWT_SECRET, { expiresIn: '1d' });
  token2 = jwt.sign({ userId: user2._id, sessionSeed: seed2 }, process.env.JWT_SECRET, { expiresIn: '1d' });

  activeRide = await Ride.create({
    providerId: user1._id,
    college: 'rns institute of technology (rnsit)',
    pickup: { address: 'RNSIT Gate', coordinates: [77.5218, 12.9081] },
    drop: { address: 'Majestic', coordinates: [77.5713, 12.9767] },
    date: new Date(),
    time: '10:00',
    seatsAvailable: 2,
    totalSeats: 2,
    costPerSeat: 35,
    status: 'in-progress',
  });
});

after(async () => {
  smsService.setProvider(null);
  if (createdSosIds.length > 0) await SOS.deleteMany({ _id: { $in: createdSosIds } });
  if (activeRide) await Ride.deleteOne({ _id: activeRide._id });
  if (user1) await OtpChallenge.deleteMany({ userId: user1._id });
  if (user1 || user2) await User.deleteMany({ _id: { $in: [user1?._id, user2?._id].filter(Boolean) } });
  await new Promise((resolve) => {
    if (testServer) testServer.close(() => resolve());
    else resolve();
  });
  await mongoose.connection.close();
});

test('1,3,4,7,8,9: Active ride SOS sends SMS strictly to verified+consented contacts, supports idempotency, location updates, IDOR, and resolution', async () => {
  const mockSms = new MockSMSProvider();
  smsService.setProvider(mockSms);
  try {
    const idemKey = `sos-ride-${Date.now()}`;
    const actRes = await fetch(`${baseUrl}/api/sos/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        rideId: String(activeRide._id),
        lat: 12.9123,
        lng: 77.5299,
        type: 'harassment',
        description: 'Active ride emergency',
        idempotencyKey: idemKey,
        userId: String(user2._id), // Spoofed userId must be ignored; derived from JWT
      }),
    });
    assert.equal(actRes.status, 201);
    const actData = await actRes.json();
    const sosId = actData.sos._id;
    createdSosIds.push(sosId);

    // Strictly derived from req.user.userId
    assert.equal(String(actData.sos.triggeredBy.userId), String(user1._id));

    // Only the 2 verified + consented contacts received SMS (unverified & no-consent skipped)
    assert.equal(mockSms.sentLog.length, 2);
    assert.deepEqual(mockSms.sentLog.map(m => m.to), ['9845011111', '9845022222']);
    assert.match(mockSms.sentLog[0].message, /maps\.google\.com\/\?q=12\.9123,77\.5299/);
    assert.match(mockSms.sentLog[0].message, /112/);

    // Never prematurely marks 'delivered' on 'sent'/'provider_accepted' unless confirmed
    assert.equal(actData.smsDelivery.confirmedDeliveredCount, 0);
    assert.equal(actData.smsDelivery.sentOrAcceptedCount, 2);

    const skippedStatuses = actData.emergencyContactsStatus.filter(c => c.deliveryStatus === 'skipped_unverified');
    assert.equal(skippedStatuses.length, 2);

    // Repeated activation with same idempotencyKey replays without resending SMS
    const replayRes = await fetch(`${baseUrl}/api/sos/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ rideId: String(activeRide._id), lat: 12.9123, lng: 77.5299, idempotencyKey: idemKey }),
    });
    assert.equal(replayRes.status, 200);
    assert.equal((await replayRes.json()).idempotentReplay, true);
    assert.equal(mockSms.sentLog.length, 2);

    // Duplicate non-idempotent activation on same active ride rejected cleanly
    const dupRes = await fetch(`${baseUrl}/api/sos/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ rideId: String(activeRide._id), lat: 12.9123, lng: 77.5299, idempotencyKey: `${idemKey}-new` }),
    });
    assert.equal(dupRes.status, 400);
    assert.equal((await dupRes.json()).code, 'SOS_ALREADY_ACTIVE');

    // Non-participant outsider cannot access status, update location, or resolve SOS (403 IDOR)
    const idorStatus = await fetch(`${baseUrl}/api/sos/${sosId}/status`, { headers: { Authorization: `Bearer ${token2}` } });
    assert.equal(idorStatus.status, 403);
    const idorLoc = await fetch(`${baseUrl}/api/sos/${sosId}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ lat: 12.92, lng: 77.53 }),
    });
    assert.equal(idorLoc.status, 403);

    // Owner updates location cleanly while active; small delta or within 120s skips extra SMS spam
    const locRes = await fetch(`${baseUrl}/api/sos/${sosId}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ lat: 12.9124, lng: 77.5300 }),
    });
    assert.equal(locRes.status, 200);
    assert.equal((await locRes.json()).smsThrottled, true);

    // Status endpoint returns live details cleanly
    const statusRes = await fetch(`${baseUrl}/api/sos/${sosId}/status`, { headers: { Authorization: `Bearer ${token1}` } });
    assert.equal(statusRes.status, 200);
    assert.equal((await statusRes.json()).status, 'active');

    // Owner resolves incident -> subsequent location sharing stops cleanly
    const resolveRes = await fetch(`${baseUrl}/api/sos/${sosId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ resolutionNotes: 'Reached safe campus gate' }),
    });
    assert.equal(resolveRes.status, 200);
    assert.equal((await resolveRes.json()).sos.status, 'resolved');

    const postResolveLoc = await fetch(`${baseUrl}/api/sos/${sosId}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({ lat: 12.95, lng: 77.55 }),
    });
    assert.equal(postResolveLoc.status, 400);
    assert.equal((await postResolveLoc.json()).code, 'SOS_NOT_ACTIVE');
  } finally {
    smsService.setProvider(null);
  }
});

test('2,5,6,12: Non-ride SOS, SMS gateway failure honesty, GPS unavailable/lastKnown preservation, and retry behavior', async () => {
  const failingMock = new MockSMSProvider(true); // always fails -> SMSService retries with backoff
  smsService.setProvider(failingMock);
  try {
    // (2,5,6,12) Outside active ride + lastKnownLocation fallback when live GPS unavailable + failing gateway
    const res = await fetch(`${baseUrl}/api/sos/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        lastKnownLocation: { lat: 12.9311, lng: 77.5511 },
        type: 'other',
        idempotencyKey: `sos-noride-${Date.now()}`,
      }),
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    createdSosIds.push(data.sos._id);

    assert.equal(data.sos.rideId, null);
    assert.equal(data.sos.location.source, 'last_known');
    assert.equal(data.sos.location.lat, 12.9311);
    // Max retries = 2 => 3 total attempts per verified contact (2 contacts * 3 = 6 attempts logged on mock)
    assert.equal(failingMock.sentLog.length, 6);
    // Must honestly report failure and client_action_required instead of faking success
    assert.equal(data.emergencyContactsNotified, 0);
    assert.equal(data.smsDelivery.clientActionRequired, true);
    assert.equal(data.smsDelivery.sentOrAcceptedCount, 0);

    // Resolve non-ride SOS cleanly
    const resResolve = await fetch(`${baseUrl}/api/sos/${data.sos._id}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({}),
    });
    assert.equal(resResolve.status, 200);
  } finally {
    smsService.setProvider(null);
  }
});

test('B & MSG91: Verified emergency contacts OTP workflow rejects invalid/unconsented numbers and verifies MSG91 v5 flow dispatch', async () => {
  // Invalid number & missing consent rejected
  const noConsent = await fetch(`${baseUrl}/api/sos/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
    body: JSON.stringify({ name: 'Sibling', phone: '9876512345', consentGiven: false }),
  });
  assert.equal(noConsent.status, 400);

  const badPhone = await fetch(`${baseUrl}/api/sos/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
    body: JSON.stringify({ name: 'Bad', phone: '12345', consentGiven: true }),
  });
  assert.equal(badPhone.status, 400);

  const addRes = await fetch(`${baseUrl}/api/sos/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
    body: JSON.stringify({ name: 'Trusted Buddy', phone: '9876543210', relation: 'Friend', consentGiven: true }),
  });
  assert.equal(addRes.status, 201);
  const { contact } = await addRes.json();
  assert.equal(contact.verified, false);

  const mockSms = new MockSMSProvider();
  smsService.setProvider(mockSms);
  try {
    const sendOtpRes = await fetch(`${baseUrl}/api/sos/contacts/${contact._id}/send-otp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token2}` },
    });
    assert.equal(sendOtpRes.status, 200);
    const otp = mockSms.sentLog[0]?.message.match(/\b(\d{6})\b/)?.[1];
    assert.ok(otp);

    const verRes = await fetch(`${baseUrl}/api/sos/contacts/${contact._id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token2}` },
      body: JSON.stringify({ otp }),
    });
    assert.equal(verRes.status, 200);
    assert.equal((await verRes.json()).contact.verified, true);
  } finally {
    smsService.setProvider(null);
  }

  // Test MSG91 Flow v5 exact HTTP contract using ephemeral local stub server
  let capturedHeaders = null;
  let capturedBody = null;
  const msg91Stub = http.createServer((req, res) => {
    capturedHeaders = req.headers;
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      capturedBody = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ type: 'success', request_id: 'msg91-req-123' }));
    });
  });
  await new Promise(r => msg91Stub.listen(0, '127.0.0.1', r));
  const stubPort = msg91Stub.address().port;
  process.env.MSG91_FLOW_URL = `http://127.0.0.1:${stubPort}/api/v5/flow`;
  try {
    const msg91Provider = new MSG91SMSProvider('test_auth_key_xyz', 'tpl_hogo_sos_1', 'HOGOSM');
    const out = await msg91Provider.sendSMS({
      to: '9876543210',
      message: '[HOGO EMERGENCY SOS] Help needed',
      variables: { name: 'Student A', locationUrl: 'https://maps.google.com/?q=12.9,77.5' },
    });
    assert.equal(out.success, true);
    assert.equal(out.status, 'provider_accepted'); // Not prematurely marked delivered
    assert.equal(out.provider, 'MSG91');
    assert.equal(out.messageId, 'msg91-req-123');
    assert.equal(capturedHeaders.authkey, 'test_auth_key_xyz');
    assert.equal(capturedBody.template_id, 'tpl_hogo_sos_1');
    assert.equal(capturedBody.sender, 'HOGOSM');
    assert.equal(capturedBody.recipients[0].mobiles, '919876543210');
  } finally {
    delete process.env.MSG91_FLOW_URL;
    await new Promise(r => msg91Stub.close(r));
  }
});

test('P0 SOS CONTACT PRIVACY: Ride co-participants cannot read emergencyContacts, phones, or notificationsSent on getSOS/getSOSStatus/acknowledge/resolve/active', async () => {
  const coSeekerSeed = crypto.randomBytes(16).toString('hex');
  const coSeeker = await User.create({
    name: 'Accepted Seeker Co-Participant',
    email: `sos.coseeker.${Date.now()}@rnsit.ac.in`,
    password: 'hashed_password_placeholder',
    phone: '9845099887',
    role: 'seeker',
    college: 'rns institute of technology (rnsit)',
    currentSessionSeed: coSeekerSeed,
    isLoggedIn: true,
  });
  const tokenCoSeeker = jwt.sign({ userId: coSeeker._id, sessionSeed: coSeekerSeed }, process.env.JWT_SECRET, { expiresIn: '1h' });

  const seekerRide = await Ride.create({
    providerId: coSeeker._id,
    college: 'rns institute of technology (rnsit)',
    pickup: { address: 'Gate A', coordinates: [77.52, 12.90] },
    drop: { address: 'Gate B', coordinates: [77.57, 12.95] },
    date: new Date(),
    time: '12:00',
    seatsAvailable: 2,
    totalSeats: 2,
    costPerSeat: 30,
    status: 'in-progress',
  });
  const booking = await Booking.create({
    rideId: seekerRide._id,
    seekerId: user1._id,
    providerId: coSeeker._id,
    seats: 1,
    status: 'accepted',
  });

  const mockSms = new MockSMSProvider();
  smsService.setProvider(mockSms);
  let privSosId = null;
  try {
    // Triggerer = user1 (accepted seeker); coSeeker = provider on same ride
    const trigRes = await fetch(`${baseUrl}/api/sos/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        rideId: String(seekerRide._id),
        lat: 12.91,
        lng: 77.52,
        type: 'other',
        idempotencyKey: `sos-privacy-${Date.now()}`,
      }),
    });
    assert.equal(trigRes.status, 201);
    privSosId = (await trigRes.json()).sos._id;
    createdSosIds.push(privSosId);

    const assertNoContactLeak = (payloadText, label) => {
      assert.doesNotMatch(payloadText, /9845011111|9845022222|9845033333|Mom Primary|Dad Backup|emergencyContacts|notificationsSent/, `${label} must NOT leak emergency contacts or phones`);
    };

    // 1. GET /api/sos/:sosId as non-owner provider co-participant
    const getRes = await fetch(`${baseUrl}/api/sos/${privSosId}`, { headers: { Authorization: `Bearer ${tokenCoSeeker}` } });
    assert.equal(getRes.status, 200);
    const getJson = await getRes.json();
    assert.equal(getJson.status, 'active');
    assert.ok(getJson.location);
    assertNoContactLeak(JSON.stringify(getJson), 'GET /api/sos/:sosId');

    // 2. GET /api/sos/:sosId/status as non-owner provider co-participant
    const stRes = await fetch(`${baseUrl}/api/sos/${privSosId}/status`, { headers: { Authorization: `Bearer ${tokenCoSeeker}` } });
    assert.equal(stRes.status, 200);
    assertNoContactLeak(JSON.stringify(await stRes.json()), 'GET /api/sos/:sosId/status');

    // 3. GET /api/sos/ride/:rideId/active as non-owner provider co-participant
    const actRideRes = await fetch(`${baseUrl}/api/sos/ride/${seekerRide._id}/active`, { headers: { Authorization: `Bearer ${tokenCoSeeker}` } });
    assert.equal(actRideRes.status, 200);
    assertNoContactLeak(JSON.stringify(await actRideRes.json()), 'GET /api/sos/ride/:rideId/active');

    // 4. POST /api/sos/:sosId/acknowledge as provider co-participant succeeds without returning contacts
    const ackRes = await fetch(`${baseUrl}/api/sos/${privSosId}/acknowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenCoSeeker}` },
      body: JSON.stringify({}),
    });
    assert.equal(ackRes.status, 200);
    assertNoContactLeak(JSON.stringify(await ackRes.json()), 'POST /api/sos/:sosId/acknowledge');

    // 5. POST /api/sos/:sosId/resolve as provider co-participant succeeds without returning contacts
    const resRes = await fetch(`${baseUrl}/api/sos/${privSosId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenCoSeeker}` },
      body: JSON.stringify({ resolutionNotes: 'Checked safe' }),
    });
    assert.equal(resRes.status, 200);
    assertNoContactLeak(JSON.stringify(await resRes.json()), 'POST /api/sos/:sosId/resolve');

    // 6. Owner STILL sees their own emergencyContacts on GET /api/sos/:sosId and /status
    const ownerRes = await fetch(`${baseUrl}/api/sos/${privSosId}`, { headers: { Authorization: `Bearer ${token1}` } });
    assert.equal(ownerRes.status, 200);
    const ownerJson = await ownerRes.json();
    assert.ok(Array.isArray(ownerJson.emergencyContacts) && ownerJson.emergencyContacts.length > 0);
  } finally {
    smsService.setProvider(null);
    await Booking.deleteOne({ _id: booking._id });
    await Ride.deleteOne({ _id: seekerRide._id });
    await User.deleteOne({ _id: coSeeker._id });
  }
});

test('5. SOS Administrator Permission Boundaries: legacy admin, scoped admins, superadmin, owner, provider & accepted seeker', async () => {
  const ts = Date.now() + 50;
  const mkSeed = () => crypto.randomBytes(16).toString('hex');
  const mkToken = (u, seed, role = u.role) => jwt.sign(
    { userId: u._id, role, sessionSeed: seed },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );

  const cleanupUserIds = [];
  const cleanupAdminIds = [];
  let permRide = null;
  const cleanupBookingIds = [];

  const mockSms = new MockSMSProvider();
  smsService.setProvider(mockSms);

  try {
    const createAccount = async ({ name, prefix, role = 'admin', permissions = null, adminRole = 'admin' }) => {
      const seed = mkSeed();
      const user = await User.create({
        name,
        email: `${prefix}.${ts}@hogo.company`,
        password: 'hashed_password_placeholder',
        phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        role,
        college: 'rns institute of technology (rnsit)',
        currentSessionSeed: seed,
        isLoggedIn: true,
      });
      cleanupUserIds.push(user._id);
      if (permissions !== null) {
        const adm = await Admin.create({
          userId: user._id,
          email: user.email,
          role: adminRole,
          permissions,
        });
        cleanupAdminIds.push(adm._id);
      }
      return { user, token: mkToken(user, seed, role) };
    };

    const [
      providerAcc,
      acceptedSeekerAcc,
      legacyAdminAcc,
      reportsOnlyAdminAcc,
      sosViewAdminAcc,
      sosManageAdminAcc,
      sosSensitiveAdminAcc,
      superAdminAcc,
    ] = await Promise.all([
      createAccount({ name: 'Ride Provider', prefix: 'sos.prov', role: 'provider' }),
      createAccount({ name: 'Accepted Seeker Two', prefix: 'sos.seek2', role: 'seeker' }),
      createAccount({ name: 'Legacy Admin No Record', prefix: 'sos.legacy' }),
      createAccount({ name: 'Reports Only Admin', prefix: 'sos.rep', permissions: ['reports', 'users'] }),
      createAccount({ name: 'SOS View Admin', prefix: 'sos.view', permissions: ['sos_view'] }),
      createAccount({ name: 'SOS Manage Admin', prefix: 'sos.mgr', permissions: ['sos_manage'] }),
      createAccount({ name: 'SOS Sensitive Admin', prefix: 'sos.sens', permissions: ['sos_sensitive'] }),
      createAccount({ name: 'SOS Superadmin', prefix: 'sos.super', permissions: ['users'], adminRole: 'superadmin' }),
    ]);

    permRide = await Ride.create({
      providerId: providerAcc.user._id,
      college: 'rns institute of technology (rnsit)',
      pickup: { address: 'Gate 1', coordinates: [77.52, 12.90] },
      drop: { address: 'Metro', coordinates: [77.57, 12.95] },
      date: new Date(),
      time: '14:00',
      seatsAvailable: 1,
      totalSeats: 3,
      costPerSeat: 30,
      status: 'in-progress',
    });

    const [bOwner, bOtherSeeker] = await Promise.all([
      Booking.create({ rideId: permRide._id, seekerId: user1._id, providerId: providerAcc.user._id, seats: 1, status: 'accepted' }),
      Booking.create({ rideId: permRide._id, seekerId: acceptedSeekerAcc.user._id, providerId: providerAcc.user._id, seats: 1, status: 'accepted' }),
    ]);
    cleanupBookingIds.push(bOwner._id, bOtherSeeker._id);

    // Owner (user1) triggers SOS with sensitive verified contacts
    const trigRes = await fetch(`${baseUrl}/api/sos/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        rideId: String(permRide._id),
        lat: 12.91,
        lng: 77.52,
        type: 'medical',
        idempotencyKey: `sos-perm-${ts}`,
      }),
    });
    assert.equal(trigRes.status, 201);
    const trigData = await trigRes.json();
    const sosId = trigData.sos._id;
    createdSosIds.push(sosId);

    const assertNoPrivateFields = (jsonObj, label) => {
      const txt = JSON.stringify(jsonObj);
      assert.doesNotMatch(txt, /9845011111|9845022222|Mom Primary|Dad Backup|emergencyContacts|notificationsSent|auditLog|idempotencyKey|processedCallbacks/, `${label} must not leak sensitive/raw fields`);
    };
    const assertHasSensitiveNoRawDb = (jsonObj, label) => {
      const txt = JSON.stringify(jsonObj);
      assert.match(txt, /9845011111/, `${label} should include authorized contact info`);
      assert.doesNotMatch(txt, /idempotencyKey|processedCallbacks|"__v"/, `${label} must never expose raw MongoDB internal fields`);
    };

    // 1. Legacy admin (user.role === 'admin' with NO Admin doc) -> denied on all SOS routes
    for (const ep of [
      { path: '/api/sos/admin/all', method: 'GET' },
      { path: `/api/sos/${sosId}`, method: 'GET' },
      { path: `/api/sos/${sosId}/status`, method: 'GET' },
      { path: `/api/sos/ride/${permRide._id}/active`, method: 'GET' },
      { path: `/api/sos/${sosId}/acknowledge`, method: 'POST' },
      { path: `/api/sos/${sosId}/resolve`, method: 'POST' },
      { path: `/api/sos/${sosId}/cancel`, method: 'POST' },
    ]) {
      const r = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${legacyAdminAcc.token}` },
        ...(ep.method === 'POST' ? { body: JSON.stringify({}) } : {}),
      });
      assert.equal(r.status, 403, `Legacy admin must be denied on ${ep.method} ${ep.path}`);
    }

    // 2. Scoped admin without SOS permissions (reports/users only) -> denied everywhere including /admin/all
    for (const ep of ['/api/sos/admin/all', `/api/sos/${sosId}`, `/api/sos/${sosId}/status`, `/api/sos/ride/${permRide._id}/active`]) {
      const r = await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${reportsOnlyAdminAcc.token}` } });
      assert.equal(r.status, 403, `Non-SOS admin must be denied on ${ep}`);
    }
    const repAck = await fetch(`${baseUrl}/api/sos/${sosId}/acknowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reportsOnlyAdminAcc.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(repAck.status, 403);

    // 3. Scoped sos_view admin -> can read summary/status/active WITHOUT private contacts or notifications; blocked from /admin/all & manage actions
    for (const ep of [`/api/sos/${sosId}`, `/api/sos/${sosId}/status`, `/api/sos/ride/${permRide._id}/active`]) {
      const r = await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${sosViewAdminAcc.token}` } });
      assert.equal(r.status, 200, `sos_view admin should read ${ep}`);
      assertNoPrivateFields(await r.json(), `sos_view ${ep}`);
    }
    assert.equal((await fetch(`${baseUrl}/api/sos/admin/all`, { headers: { Authorization: `Bearer ${sosViewAdminAcc.token}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/sos/${sosId}/acknowledge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sosViewAdminAcc.token}` }, body: JSON.stringify({}),
    })).status, 403);

    // 4. Ride participants: Accepted seeker & Provider receive basic SOS info only, never private contacts/phones
    for (const [label, acc] of [['acceptedSeeker', acceptedSeekerAcc], ['provider', providerAcc]]) {
      for (const ep of [`/api/sos/${sosId}`, `/api/sos/${sosId}/status`, `/api/sos/ride/${permRide._id}/active`]) {
        const r = await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${acc.token}` } });
        assert.equal(r.status, 200, `${label} should view ${ep}`);
        assertNoPrivateFields(await r.json(), `${label} ${ep}`);
      }
    }
    // Accepted seeker cannot acknowledge/resolve/cancel another participant's SOS
    for (const action of ['acknowledge', 'resolve', 'cancel']) {
      const r = await fetch(`${baseUrl}/api/sos/${sosId}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acceptedSeekerAcc.token}` },
        body: JSON.stringify({}),
      });
      assert.equal(r.status, 403, `Accepted non-owner seeker must not ${action}`);
    }

    // 5. Scoped sos_sensitive admin -> can access /admin/all and view sensitive fields on single SOS, NOT raw MongoDB internals, and cannot manage without sos_manage
    const allSens = await fetch(`${baseUrl}/api/sos/admin/all`, { headers: { Authorization: `Bearer ${sosSensitiveAdminAcc.token}` } });
    assert.equal(allSens.status, 200);
    const allSensJson = await allSens.json();
    assert.ok(Array.isArray(allSensJson.sosList) && allSensJson.sosList.some(s => String(s._id) === String(sosId)));
    assertHasSensitiveNoRawDb(allSensJson, 'sos_sensitive /admin/all');

    const getSens = await fetch(`${baseUrl}/api/sos/${sosId}`, { headers: { Authorization: `Bearer ${sosSensitiveAdminAcc.token}` } });
    assert.equal(getSens.status, 200);
    assertHasSensitiveNoRawDb(await getSens.json(), 'sos_sensitive /sos/:id');

    const sensAck = await fetch(`${baseUrl}/api/sos/${sosId}/acknowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sosSensitiveAdminAcc.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(sensAck.status, 403);

    // 6. Scoped sos_manage admin -> can acknowledge without receiving private contact numbers/notificationsSent; blocked from /admin/all
    assert.equal((await fetch(`${baseUrl}/api/sos/admin/all`, { headers: { Authorization: `Bearer ${sosManageAdminAcc.token}` } })).status, 403);
    const mgrAck = await fetch(`${baseUrl}/api/sos/${sosId}/acknowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sosManageAdminAcc.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(mgrAck.status, 200);
    const mgrAckJson = await mgrAck.json();
    assert.equal(mgrAckJson.sos.status, 'acknowledged');
    assertNoPrivateFields(mgrAckJson, 'sos_manage /acknowledge');

    // 7. Superadmin -> authorized on /admin/all and resolveSOS with full sensitive DTOs (never raw DB internals)
    const superAll = await fetch(`${baseUrl}/api/sos/admin/all`, { headers: { Authorization: `Bearer ${superAdminAcc.token}` } });
    assert.equal(superAll.status, 200);
    assertHasSensitiveNoRawDb(await superAll.json(), 'superadmin /admin/all');

    const superResolve = await fetch(`${baseUrl}/api/sos/${sosId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${superAdminAcc.token}` },
      body: JSON.stringify({ resolutionNotes: 'Resolved by verified superadmin' }),
    });
    assert.equal(superResolve.status, 200);
    const superResolveJson = await superResolve.json();
    assert.equal(superResolveJson.sos.status, 'resolved');
    assertHasSensitiveNoRawDb(superResolveJson, 'superadmin /resolve');

    // 8. Owner -> still sees own sensitive contacts cleanly
    const ownerGet = await fetch(`${baseUrl}/api/sos/${sosId}`, { headers: { Authorization: `Bearer ${token1}` } });
    assert.equal(ownerGet.status, 200);
    assertHasSensitiveNoRawDb(await ownerGet.json(), 'owner /sos/:id');
  } finally {
    smsService.setProvider(null);
    if (cleanupBookingIds.length) await Booking.deleteMany({ _id: { $in: cleanupBookingIds } });
    if (permRide) await Ride.deleteOne({ _id: permRide._id });
    if (cleanupAdminIds.length) await Admin.deleteMany({ _id: { $in: cleanupAdminIds } });
    if (cleanupUserIds.length) await User.deleteMany({ _id: { $in: cleanupUserIds } });
  }
});

test('EMERGENCY CONTACT SYNC: updating emergencyContact in profile prioritizes new number on /sos/trigger and resolves live in sms.js', async () => {
  const fs = require('fs');
  const path = require('path');
  const bcrypt = require('bcryptjs');
  const ts = Date.now() + 33;
  const seed = 'ec_sync_seed';
  const ecUser = await User.create({
    name: 'EC Sync Tester',
    email: `ec_sync_${ts}@rnsit.ac.in`,
    password: await bcrypt.hash('TestPass#2026', 12),
    phone: `9155${String(ts).slice(-6)}`,
    college: 'RNS Institute of Technology',
    role: 'provider',
    kycStatus: 'approved',
    isLoggedIn: true,
    currentSessionSeed: seed,
    emergencyContact: '9845000001',
    emergencyContacts: [
      {
        name: 'Old Contact',
        phone: '9845000001',
        relation: 'Parent',
        isPrimary: true,
        verified: true,
        consentGiven: true,
      },
    ],
  });
  const ecToken = jwt.sign(
    { userId: ecUser._id.toString(), role: ecUser.role, sessionSeed: seed },
    process.env.JWT_SECRET,
    { expiresIn: '15m' }
  );

  const mockSms = new MockSMSProvider();
  smsService.setProvider(mockSms);

  let ecRide = null;
  let ecSosId = null;
  try {
    ecRide = await Ride.create({
      providerId: ecUser._id,
      pickup: { type: 'Point', coordinates: [77.5186, 12.9004], address: 'RNSIT' },
      drop: { type: 'Point', coordinates: [77.5300, 12.9200], address: 'RR Nagar' },
      date: new Date(),
      time: '10:00',
      seatsAvailable: 2,
      costPerSeat: 30,
      status: 'in-progress',
      college: 'RNS Institute of Technology',
    });

    // 1. User edits emergencyContact in Profile -> 9845000099
    const putRes = await fetch(`${baseUrl}/api/users/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ecToken}` },
      body: JSON.stringify({ emergencyContact: '9845000099' }),
    });
    assert.equal(putRes.status, 200);
    const putJson = await putRes.json();
    assert.equal(putJson.emergencyContact, '9845000099');
    assert.equal(putJson.emergencyContacts[0].isPrimary, false, 'Old contact should no longer remain primary');

    // 2. Trigger SOS -> SMS dispatch MUST include & prioritize the newly edited number 9845000099
    const trigRes = await fetch(`${baseUrl}/api/sos/trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ecToken}` },
      body: JSON.stringify({ rideId: ecRide._id.toString(), lat: 12.91, lng: 77.52 }),
    });
    assert.equal(trigRes.status, 201);
    const trigJson = await trigRes.json();
    ecSosId = trigJson.sos?._id;
    assert.ok(trigJson.emergencyContactsStatus.length >= 1);
    assert.equal(trigJson.emergencyContactsStatus[0].phone, '9845000099');
    assert.equal(mockSms.sentLog[0].to, '9845000099');

    // 3. Verify mobile sms.js queries api.getProfile() BEFORE falling back to cached user.emergencyContact
    const smsSrc = fs.readFileSync(path.resolve(__dirname, '../../campusride-mobile/src/utils/sms.js'), 'utf8');
    const getProfIdx = smsSrc.indexOf('api.getProfile()');
    const userEcFallbackIdx = smsSrc.indexOf('user?.emergencyContact');
    assert.ok(getProfIdx > 0 && userEcFallbackIdx > getProfIdx, 'sms.js must fetch live profile before cached fallback');
  } finally {
    smsService.setProvider(null);
    if (ecSosId) await SOS.deleteOne({ _id: ecSosId });
    if (ecRide) await Ride.deleteOne({ _id: ecRide._id });
    await User.deleteOne({ _id: ecUser._id });
  }
});
