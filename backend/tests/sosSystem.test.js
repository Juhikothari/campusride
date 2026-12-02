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
