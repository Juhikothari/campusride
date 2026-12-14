// backend/sos/sos.controller.js - Hardened Emergency SOS & Verified Contacts Controller
const crypto = require('crypto');
const twilio = require('twilio');
const { notifyAdmins } = require('../notifications/notifications.helper');
const { sendPushToUser } = require('../notifications/push.helper');
const { smsService } = require('../services/sms/sms.service');
const SOS = require('./sos.model');
const Ride = require('../rides/rides.model');
const User = require('../users/users.model');
const Admin = require('../admin/admin.model');
const Booking = require('../bookings/bookings.model');
const OtpChallenge = require('../auth/otp.model');
const { sendServerError } = require('../utils/sanitize');

const SOS_ADMIN_PERMISSIONS = Object.freeze({
  VIEW: 'sos_view',
  SENSITIVE: 'sos_sensitive',
  MANAGE: 'sos_manage',
});

/**
 * Verifies administrator status against BOTH User and Admin collections.
 * Legacy user.role === 'admin' accounts without an explicit Admin record are rejected.
 */
async function resolveVerifiedSosAdmin(userId) {
  if (!userId) {
    return {
      user: null,
      adminRecord: null,
      isRestricted: false,
      isVerifiedAdmin: false,
      isSuperAdmin: false,
      permissions: [],
    };
  }

  const [user, adminRecord] = await Promise.all([
    User.findById(userId).select('role blocked isBlocked suspended'),
    Admin.findOne({ userId }).select('role permissions'),
  ]);

  const isRestricted = Boolean(!user || user.blocked || user.isBlocked || user.suspended);
  const isVerifiedAdmin = Boolean(
    !isRestricted &&
    user &&
    user.role === 'admin' &&
    adminRecord &&
    ['admin', 'superadmin'].includes(adminRecord.role)
  );
  const isSuperAdmin = Boolean(isVerifiedAdmin && adminRecord.role === 'superadmin');
  const permissions = isVerifiedAdmin && Array.isArray(adminRecord.permissions)
    ? adminRecord.permissions
    : [];

  return { user, adminRecord, isRestricted, isVerifiedAdmin, isSuperAdmin, permissions };
}

function hasSosPermission(adminCtx, ...requiredPerms) {
  if (!adminCtx || !adminCtx.isVerifiedAdmin) return false;
  if (adminCtx.isSuperAdmin) return true;
  return requiredPerms.some((perm) => adminCtx.permissions.includes(perm));
}

function sanitizeEmergencyContactsList(contacts) {
  if (!Array.isArray(contacts)) return [];
  return contacts.map((c) => ({
    name: c.name || 'Emergency Contact',
    phone: c.phone || '',
    relation: c.relation || 'Emergency',
    deliveryStatus: c.deliveryStatus || 'pending',
    provider: c.provider || null,
    notifiedAt: c.notifiedAt || null,
  }));
}

function sanitizeNotificationsSentList(notifications) {
  if (!Array.isArray(notifications)) return [];
  return notifications.map((n) => ({
    type: n.type || null,
    recipient: n.recipient || '',
    status: n.status || 'pending',
    provider: n.provider || null,
    attempts: n.attempts || 1,
    error: n.error || null,
    notes: n.notes || null,
    sentAt: n.sentAt || n.createdAt || null,
  }));
}

const { hashSecret, verifySecretHash } = require('../utils/otpCrypto');

const ALLOWED_DELIVERY_TRANSITIONS = {
  pending:                new Set(['queued', 'provider_accepted', 'sent', 'delivered', 'failed']),
  queued:                 new Set(['provider_accepted', 'sent', 'delivered', 'failed']),
  provider_accepted:      new Set(['sent', 'delivered', 'failed']),
  sent:                   new Set(['delivered', 'failed']),
  delivered:              new Set([]),
  failed:                 new Set([]),
  client_action_required: new Set([]),
  skipped_unverified:     new Set([])
};

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizePhoneTail(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function parseSOSLocation(req) {
  const { location, lastKnownLocation } = req.body || {};
  const candidate =
    location && typeof location === 'object' && location.lat != null && location.lng != null
      ? location
      : req.body?.lat != null && req.body?.lng != null
      ? { lat: req.body.lat, lng: req.body.lng, address: req.body.address, source: req.body.locationSource }
      : lastKnownLocation && typeof lastKnownLocation === 'object' && lastKnownLocation.lat != null && lastKnownLocation.lng != null
      ? { ...lastKnownLocation, source: 'last_known' }
      : null;

  if (!candidate) {
    return { lat: 0, lng: 0, source: 'unavailable' };
  }
  const lat = Number(candidate.lat);
  const lng = Number(candidate.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { lat: 0, lng: 0, source: 'unavailable' };
  }
  const source =
    lat === 0 && lng === 0
      ? 'unavailable'
      : ['live_gps', 'last_known', 'unavailable'].includes(candidate.source)
      ? candidate.source
      : 'live_gps';
  return {
    lat,
    lng,
    ...(candidate.address ? { address: String(candidate.address).slice(0, 200) } : {}),
    source,
  };
}

function buildSOSMessage({ userName, lat, lng, activatedAt, rideId, isLocationUpdate = false }) {
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
  const coordsText = hasCoords ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : 'GPS unavailable';
  const mapUrl = hasCoords ? `https://maps.google.com/?q=${lat},${lng}` : 'GPS unavailable';
  const timeText = new Date(activatedAt || Date.now()).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour12: true,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: 'short',
  });
  const rideTag = rideId ? ` Ride #${String(rideId).slice(-6)}.` : '';
  const prefix = isLocationUpdate ? '[Hogo SOS LOCATION UPDATE]' : '[Hogo EMERGENCY SOS]';
  return `${prefix} From Hogo (admin@hogo.company) — Alert from ${userName || 'Campus Commuter'} at ${timeText}.${rideTag} Coords: ${coordsText}. Map: ${mapUrl}. Contact immediately & dial 112 if needed.`;
}

/**
 * Resolves the authoritative external Twilio webhook URL from trusted deployment configuration.
 * Never trusts client-spoofable X-Forwarded-Host or X-Forwarded-Proto headers.
 */
function resolveTrustedTwilioWebhookUrl(req) {
  if (process.env.TWILIO_WEBHOOK_URL) {
    return process.env.TWILIO_WEBHOOK_URL.trim();
  }
  const baseUrl = (process.env.WEBHOOK_BASE_URL || process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').trim();
  const pathWithBase = `${req.baseUrl || ''}${req.path || ''}` || '/api/sos/webhook/twilio';
  if (baseUrl) {
    return `${baseUrl.replace(/\/$/, '')}${pathWithBase}`;
  }
  // Local/test environment fallback using direct socket protocol & host header (without forwarded headers)
  const host = req.headers.host || `127.0.0.1:${process.env.PORT || 5000}`;
  const proto = req.socket && req.socket.encrypted ? 'https' : 'http';
  return `${proto}://${host}${pathWithBase}`;
}

// Shared core for POST /api/sos/activate and legacy POST /api/sos/trigger
async function handleSOSActivation(req, res, { allowNoRide = false, enforceVerifiedContacts = false } = {}) {
  try {
    const { rideId, type, description, idempotencyKey } = req.body;
    const userId = req.user.userId;

    // 1. Idempotency check (scoped to authenticated user)
    const key = idempotencyKey || req.headers['idempotency-key'];
    if (key) {
      const existingKeySOS = await SOS.findOne({ idempotencyKey: key, 'triggeredBy.userId': userId });
      if (existingKeySOS) {
        return res.status(200).json({
          message: 'SOS alert already processed for this idempotency key',
          sos: serializeSosForViewer(existingKeySOS, { isOwner: true, canViewSensitive: true }),
          emergencyContactsNotified: existingKeySOS.emergencyContacts.filter(c => c.deliveryStatus === 'delivered').length,
          idempotentReplay: true,
        });
      }
    }

    let ride = null;
    let isProvider = false;
    let isSeeker = false;

    if (rideId) {
      ride = await Ride.findById(rideId);
      if (!ride) return res.status(404).json({ message: 'Ride not found' });

      isProvider = ride.providerId.toString() === userId;
      if (!isProvider) {
        const booking = await Booking.findOne({
          rideId,
          seekerId: userId,
          status: 'accepted',
        });
        isSeeker = !!booking;
      }

      if (!isProvider && !isSeeker) {
        return res.status(403).json({ message: 'Not authorized for this ride' });
      }

      const existingSOS = await SOS.findOne({
        rideId,
        status: { $in: ['active', 'acknowledged'] },
      });
      if (existingSOS) {
        return res.status(400).json({
          message: 'Active SOS already exists for this ride',
          sosId: existingSOS._id,
          code: 'SOS_ALREADY_ACTIVE',
        });
      }
    } else if (!allowNoRide) {
      return res.status(400).json({ message: 'rideId is required for /trigger (use /activate for non-ride SOS)' });
    } else {
      const existingUserSOS = await SOS.findOne({
        'triggeredBy.userId': userId,
        rideId: null,
        status: { $in: ['active', 'acknowledged'] },
      });
      if (existingUserSOS) {
        return res.status(400).json({
          message: 'Active SOS incident already exists',
          sosId: existingUserSOS._id,
          code: 'SOS_ALREADY_ACTIVE',
        });
      }
    }

    const user = await User.findById(userId);
    if (!user || user.blocked || user.suspended) {
      return res.status(403).json({ message: 'Account is restricted from triggering SOS' });
    }

    const parsedLocation = parseSOSLocation(req);
    const activatedAt = new Date();
    const initiatorRole = rideId ? (isProvider ? 'provider' : 'seeker') : 'user';

    const sos = new SOS({
      rideId: rideId || null,
      idempotencyKey: key || undefined,
      triggeredBy: {
        userId,
        role: initiatorRole,
      },
      location: parsedLocation,
      activatedAt,
      locationHistory: parsedLocation.source !== 'unavailable'
        ? [{ lat: parsedLocation.lat, lng: parsedLocation.lng, ...(parsedLocation.address ? { address: parsedLocation.address } : {}), updatedAt: activatedAt }]
        : [],
      type: type || 'other',
      description,
      status: 'active',
      auditLog: [{
        action: 'triggered',
        performedBy: userId,
        timestamp: activatedAt,
        notes: `SOS triggered by ${user.name || 'User'} (${initiatorRole})${rideId ? '' : ' [outside ride]'}`,
      }],
    });

    // Dispatch Push notifications to ride participants (only when inside an active ride)
    if (ride) {
      try {
        if (isProvider) {
          const bookings = await Booking.find({ rideId, status: 'accepted' });
          for (const b of bookings) {
            const pushRes = await sendPushToUser(b.seekerId, {
              title: '🚨 EMERGENCY ALERT ON YOUR RIDE',
              body: `Emergency SOS triggered by ride provider. Please remain safe.`,
              data: { type: 'sos_alert', rideId, sosId: String(sos._id) },
              sosId: sos._id,
              notificationType: 'sos_alert',
            });
            sos.notificationsSent.push({
              type: 'push',
              recipient: String(b.seekerId),
              status: pushRes?.status === 'provider_accepted' ? 'provider_accepted' : (pushRes?.status || 'failed'),
              provider: pushRes?.provider || 'EXPO',
              messageId: pushRes?.messageId || null,
              attempts: pushRes?.attempts || 1,
              error: pushRes?.error || null,
            });
          }
        } else {
          const pushRes = await sendPushToUser(ride.providerId, {
            title: '🚨 PASSENGER EMERGENCY SOS TRIGGERED',
            body: `Emergency SOS triggered by your passenger. Immediate assistance required.`,
            data: { type: 'sos_alert', rideId, sosId: String(sos._id) },
            sosId: sos._id,
            notificationType: 'sos_alert',
          });
          sos.notificationsSent.push({
            type: 'push',
            recipient: String(ride.providerId),
            status: pushRes?.status === 'provider_accepted' ? 'provider_accepted' : (pushRes?.status || 'failed'),
            provider: pushRes?.provider || 'EXPO',
            messageId: pushRes?.messageId || null,
            attempts: pushRes?.attempts || 1,
            error: pushRes?.error || null,
          });
        }
      } catch (pushErr) {
        console.warn('[SOS] Participant push notification warning:', pushErr.message);
      }
    }

    // Build authorized emergency contact list (primary verified contacts first)
    const structuredContacts = Array.isArray(user.emergencyContacts) ? user.emergencyContacts : [];
    const sortedStructured = [...structuredContacts].sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0));

    let confirmedNotifiedCount = 0;
    const contactTargets = [];

    if (sortedStructured.length > 0) {
      for (const contact of sortedStructured) {
        const cleanPhone = normalizePhoneTail(contact.phone);
        if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
          sos.emergencyContacts.push({
            name: contact.name || 'Emergency Contact',
            phone: contact.phone || '',
            relation: contact.relation || 'Emergency',
            deliveryStatus: 'failed',
            provider: 'VALIDATION',
            notes: 'Invalid 10-digit Indian phone number',
          });
          continue;
        }
        // Strictly refuse automated SMS to unverified or non-consented contacts when enforced (/activate)
        if (!contact.verified || !contact.consentGiven) {
          sos.emergencyContacts.push({
            name: contact.name || 'Emergency Contact',
            phone: cleanPhone,
            relation: contact.relation || 'Emergency',
            deliveryStatus: 'skipped_unverified',
            provider: 'CONSENT_GUARD',
          });
          continue;
        }
        contactTargets.push({ name: contact.name || 'Emergency Contact', phone: cleanPhone, relation: contact.relation || 'Emergency' });
      }
    }
    if (!enforceVerifiedContacts && user.emergencyContact) {
      // Ensure updated profile emergencyContact is always prioritized for /api/sos/trigger
      const cleanLegacy = normalizePhoneTail(user.emergencyContact);
      if (/^[6-9]\d{9}$/.test(cleanLegacy)) {
        const existingIdx = contactTargets.findIndex(c => c.phone === cleanLegacy);
        if (existingIdx > 0) {
          const [matched] = contactTargets.splice(existingIdx, 1);
          contactTargets.unshift(matched);
        } else if (existingIdx === -1) {
          contactTargets.unshift({ name: 'Primary Contact', phone: cleanLegacy, relation: 'Emergency' });
        }
      }
    }

    const emergencyMessage = buildSOSMessage({
      userName: user.name,
      lat: sos.location.lat,
      lng: sos.location.lng,
      activatedAt,
      rideId: ride ? ride._id : null,
    });
    const mapUrl = (sos.location.lat !== 0 || sos.location.lng !== 0)
      ? `https://maps.google.com/?q=${sos.location.lat},${sos.location.lng}`
      : 'GPS unavailable';

    for (const contact of contactTargets) {
      const smsRes = await smsService.sendSMS({
        to: contact.phone,
        message: emergencyMessage,
        variables: { name: user.name || 'Campus Commuter', locationUrl: mapUrl },
        idempotencyKey: `sos-${sos._id}-${contact.phone}`,
      });

      sos.notificationsSent.push({
        type: 'sms',
        recipient: contact.phone,
        status: smsRes.status,
        provider: smsRes.provider,
        messageId: smsRes.messageId || null,
        attempts: smsRes.attempts || 1,
        error: smsRes.error || null,
        notes: smsRes.notes || null,
      });

      const isConfirmed = smsRes.status === 'delivered';
      if (isConfirmed) confirmedNotifiedCount++;

      sos.emergencyContacts.push({
        name: contact.name,
        phone: contact.phone,
        relation: contact.relation,
        deliveryStatus: smsRes.status,
        provider: smsRes.provider,
        messageId: smsRes.messageId || null,
        notifiedAt: isConfirmed ? new Date() : null,
      });
    }

    await sos.save();

    const io = req.app.get('io');
    if (io) {
      if (typeof global.reconcileSocketAuthorizations === 'function') {
        await global.reconcileSocketAuthorizations();
      }
      if (ride) {
        io.to(`ride-${rideId}`).emit('sosTriggered', {
          sosId: sos._id,
          rideId,
          triggeredBy: { userId, role: initiatorRole, name: user.name },
          location: sos.location,
          type: sos.type,
          timestamp: sos.createdAt,
        });
      }
      io.to('admin-sos-sensitive').emit('adminSOSAlert', {
        sosId: sos._id,
        rideId: rideId || null,
        userId,
        type: sos.type,
        timestamp: sos.createdAt,
      });
    }

    notifyAdmins({
      title: '🚨 CRITICAL: EMERGENCY SOS ALERT TRIGGERED!',
      message: `Emergency SOS triggered by ${user.name || 'User'}${rideId ? ` on ride #${rideId}` : ''}! Immediate assistance required!`,
      type: 'emergency_sos',
      data: { sosId: sos._id, rideId: rideId || null, userId, location: sos.location },
      priority: 'critical',
    }).catch(e => console.log('Admin SOS notif error:', e));

    const sentOrAcceptedCount = sos.emergencyContacts.filter(c =>
      ['delivered', 'sent', 'provider_accepted', 'queued'].includes(c.deliveryStatus)
    ).length;
    const anyClientRequired =
      contactTargets.length === 0 ||
      sos.emergencyContacts.some(c => ['client_action_required', 'failed'].includes(c.deliveryStatus));

    res.status(201).json({
      message: 'SOS activated cleanly',
      sos: serializeSosForViewer(sos, { isOwner: true, canViewSensitive: true }),
      emergencyContactsNotified: confirmedNotifiedCount,
      smsDelivery: {
        mode: sentOrAcceptedCount > 0 ? 'gateway' : 'client_action_required',
        sentOrAcceptedCount,
        confirmedDeliveredCount: confirmedNotifiedCount,
        verifiedContactsCount: contactTargets.length,
        clientActionRequired: anyClientRequired,
        targetPhone: contactTargets[0]?.phone || normalizePhoneTail(user.emergencyContact) || null,
      },
      emergencyContactsStatus: sos.emergencyContacts.map(c => ({
        name: c.name,
        phone: c.phone,
        deliveryStatus: c.deliveryStatus,
        provider: c.provider,
        notes:
          c.deliveryStatus === 'client_action_required'
            ? 'Native client SMS composer required on device'
            : c.deliveryStatus === 'skipped_unverified'
            ? 'Contact not verified or missing SMS consent'
            : c.deliveryStatus,
      })),
    });
  } catch (error) {
    sendServerError(res, error);
  }
}

exports.triggerSOS = (req, res) => handleSOSActivation(req, res, { allowNoRide: false, enforceVerifiedContacts: false });
exports.activateSOS = (req, res) => handleSOSActivation(req, res, { allowNoRide: true, enforceVerifiedContacts: true });

/**
 * Explicit allowlist serializer for SOS incident responses.
 * Only the SOS owner and administrators with explicit sos_sensitive (or superadmin)
 * authorization may receive emergencyContacts, phone numbers, notificationsSent, or audit trails.
 * Never returns raw Mongoose documents or internal deduplication/webhook keys.
 */
function serializeSosForViewer(sosDoc, { isOwner = false, isAdmin = false, canViewSensitive } = {}) {
  if (!sosDoc) return null;
  const obj = typeof sosDoc.toObject === 'function' ? sosDoc.toObject() : sosDoc;
  const allowSensitive = typeof canViewSensitive === 'boolean'
    ? Boolean(isOwner || canViewSensitive)
    : Boolean(isOwner || isAdmin);

  const rawTriggerer = obj.triggeredBy && typeof obj.triggeredBy === 'object' ? obj.triggeredBy : {};
  const candidateUser = rawTriggerer.userId;
  const isPopulatedTriggerer = Boolean(
    candidateUser &&
    typeof candidateUser === 'object' &&
    !candidateUser._bsontype &&
    typeof candidateUser.toHexString !== 'function' &&
    (candidateUser._id != null || candidateUser.name != null)
  );
  const triggererUser = isPopulatedTriggerer ? candidateUser : null;
  const sanitizedTriggeredBy = {
    userId: triggererUser ? {
      _id: triggererUser._id,
      name: triggererUser.name || rawTriggerer.name || 'Commuter',
      ...(allowSensitive && triggererUser.phone ? { phone: triggererUser.phone } : {}),
    } : (candidateUser || null),
    role: rawTriggerer.role || null,
    name: rawTriggerer.name || triggererUser?.name || 'Commuter',
  };

  const baseDto = {
    _id: obj._id,
    sosId: obj._id,
    status: obj.status,
    type: obj.type,
    severity: obj.severity,
    description: obj.description || '',
    rideId: obj.rideId || null,
    location: obj.location || null,
    triggeredBy: sanitizedTriggeredBy,
    activatedAt: obj.activatedAt || obj.createdAt || null,
    acknowledgedBy: obj.acknowledgedBy || null,
    acknowledgedAt: obj.acknowledgedAt || null,
    resolvedAt: obj.resolvedAt || null,
    cancelledAt: obj.cancelledAt || null,
    lastLocationSmsAt: obj.lastLocationSmsAt || null,
    createdAt: obj.createdAt || null,
    updatedAt: obj.updatedAt || null,
  };

  if (!allowSensitive) {
    return baseDto;
  }

  return {
    ...baseDto,
    emergencyContacts: sanitizeEmergencyContactsList(obj.emergencyContacts),
    notificationsSent: sanitizeNotificationsSentList(obj.notificationsSent),
    resolutionNotes: obj.resolutionNotes || '',
    cancellationReason: obj.cancellationReason || '',
    auditLog: Array.isArray(obj.auditLog)
      ? obj.auditLog.map((entry) => ({
          action: entry.action,
          performedBy: entry.performedBy || null,
          timestamp: entry.timestamp || null,
          notes: entry.notes || '',
        }))
      : [],
  };
}

// Acknowledge SOS (verified sos_manage admin or ride provider only)
exports.acknowledgeSOS = async (req, res) => {
  try {
    const { sosId } = req.params;
    const userId = req.user.userId;
    
    const sos = await SOS.findById(sosId);
    if (!sos) return res.status(404).json({ message: 'SOS alert not found' });
    
    if (sos.status !== 'active') {
      return res.status(400).json({ message: `Cannot acknowledge SOS: current status is ${sos.status}` });
    }

    const [adminCtx, ride] = await Promise.all([
      resolveVerifiedSosAdmin(userId),
      Ride.findById(sos.rideId).select('providerId')
    ]);

    if (adminCtx.isRestricted) {
      return res.status(403).json({ message: 'Account is restricted' });
    }

    const isManageAdmin = hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.MANAGE);
    const isProvider = ride && ride.providerId.toString() === userId.toString();

    if (!isManageAdmin && !isProvider) {
      return res.status(403).json({
        message: 'Access denied: Only authorized SOS administrators or the ride provider can acknowledge this alert.',
        code: 'SOS_MANAGE_FORBIDDEN',
      });
    }
    
    sos.status = 'acknowledged';
    sos.acknowledgedBy = userId;
    sos.acknowledgedAt = new Date();
    sos.auditLog.push({
      action: 'acknowledged',
      performedBy: userId,
      timestamp: new Date(),
      notes: `SOS acknowledged by ${isManageAdmin ? 'Administrator' : 'Provider'}`
    });
    await sos.save();
    
    // Notify ride participants (when linked to a ride)
    const io = req.app.get('io');
    if (io && sos.rideId) {
      io.to(`ride-${sos.rideId}`).emit('sosAcknowledged', {
        sosId: sos._id,
        acknowledgedBy: userId,
        timestamp: sos.acknowledgedAt
      });
    }

    const isOwner = String(sos.triggeredBy?.userId) === String(userId);
    const canViewSensitive = isOwner || hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.SENSITIVE);
    res.json({ message: 'SOS acknowledged', sos: serializeSosForViewer(sos, { isOwner, canViewSensitive }) });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Resolve SOS (verified sos_manage admin, ride provider, or triggerer)
exports.resolveSOS = async (req, res) => {
  try {
    const { sosId } = req.params;
    const { resolutionNotes, isFalseAlarm } = req.body;
    const userId = req.user.userId;
    
    const sos = await SOS.findById(sosId);
    if (!sos) return res.status(404).json({ message: 'SOS alert not found' });

    if (!['active', 'acknowledged'].includes(sos.status)) {
      return res.status(400).json({ message: `Cannot resolve SOS: current status is ${sos.status}` });
    }

    const [adminCtx, ride] = await Promise.all([
      resolveVerifiedSosAdmin(userId),
      Ride.findById(sos.rideId).select('providerId')
    ]);

    if (adminCtx.isRestricted) {
      return res.status(403).json({ message: 'Account is restricted' });
    }

    const isManageAdmin = hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.MANAGE);
    const isProvider = ride && ride.providerId.toString() === userId.toString();
    const isTriggerer = sos.triggeredBy?.userId?.toString() === userId.toString();

    if (!isManageAdmin && !isProvider && !isTriggerer) {
      return res.status(403).json({
        message: 'Access denied: Only authorized SOS administrators, the provider, or the triggerer can resolve this alert.',
        code: 'SOS_MANAGE_FORBIDDEN',
      });
    }
    
    sos.status = isFalseAlarm ? 'false_alarm' : 'resolved';
    sos.resolvedAt = new Date();
    sos.resolutionNotes = resolutionNotes || '';
    sos.auditLog.push({
      action: sos.status,
      performedBy: userId,
      timestamp: new Date(),
      notes: resolutionNotes || `Marked as ${sos.status}`
    });
    await sos.save();

    if (typeof global.reconcileSocketAuthorizations === 'function') {
      await global.reconcileSocketAuthorizations();
    }
    
    // Notify ride participants
    const io = req.app.get('io');
    if (io && sos.rideId) {
      io.to(`ride-${sos.rideId}`).emit('sosResolved', {
        sosId: sos._id,
        status: sos.status,
        timestamp: sos.resolvedAt
      });
    }

    const canViewSensitive = isTriggerer || hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.SENSITIVE);
    res.json({ message: 'SOS resolved', sos: serializeSosForViewer(sos, { isOwner: isTriggerer, canViewSensitive }) });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Cancel SOS (triggerer or verified sos_manage admin only)
exports.cancelSOS = async (req, res) => {
  try {
    const { sosId } = req.params;
    const { cancellationReason } = req.body;
    const userId = req.user.userId;

    const sos = await SOS.findById(sosId);
    if (!sos) return res.status(404).json({ message: 'SOS alert not found' });

    if (sos.status !== 'active') {
      return res.status(400).json({ message: `Cannot cancel SOS: current status is ${sos.status}` });
    }

    const adminCtx = await resolveVerifiedSosAdmin(userId);
    if (adminCtx.isRestricted) {
      return res.status(403).json({ message: 'Account is restricted' });
    }

    const isManageAdmin = hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.MANAGE);
    const isTriggerer = sos.triggeredBy?.userId?.toString() === userId.toString();

    if (!isManageAdmin && !isTriggerer) {
      return res.status(403).json({
        message: 'Access denied: Only the user who triggered the SOS or an authorized SOS administrator can cancel it.',
        code: 'SOS_MANAGE_FORBIDDEN',
      });
    }

    sos.status = 'cancelled';
    sos.cancelledAt = new Date();
    sos.cancellationReason = cancellationReason || 'Cancelled by user';
    sos.auditLog.push({
      action: 'cancelled',
      performedBy: userId,
      timestamp: new Date(),
      notes: cancellationReason || 'Cancelled by user'
    });
    await sos.save();

    if (typeof global.reconcileSocketAuthorizations === 'function') {
      await global.reconcileSocketAuthorizations();
    }

    const io = req.app.get('io');
    if (io && sos.rideId) {
      io.to(`ride-${sos.rideId}`).emit('sosCancelled', {
        sosId: sos._id,
        cancelledBy: userId,
        timestamp: sos.cancelledAt
      });
    }

    const canViewSensitive = isTriggerer || hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.SENSITIVE);
    res.json({ message: 'SOS cancelled successfully', sos: serializeSosForViewer(sos, { isOwner: isTriggerer, canViewSensitive }) });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Get SOS details (strict IDOR & scoped SOS admin permission enforcement)
exports.getSOS = async (req, res) => {
  try {
    const { sosId } = req.params;
    
    const sos = await SOS.findById(sosId)
      .populate('triggeredBy.userId', 'name phone')
      .populate('acknowledgedBy', 'name')
      .populate('rideId', '_id pickup drop date status providerId');
    
    if (!sos) return res.status(404).json({ message: 'SOS not found' });
    
    const adminCtx = await resolveVerifiedSosAdmin(req.user.userId);
    if (adminCtx.isRestricted) {
      return res.status(403).json({ message: 'Account is restricted' });
    }

    const isViewAdmin = hasSosPermission(
      adminCtx,
      SOS_ADMIN_PERMISSIONS.VIEW,
      SOS_ADMIN_PERMISSIONS.SENSITIVE,
      SOS_ADMIN_PERMISSIONS.MANAGE
    );
    const isTriggerer = String(sos.triggeredBy?.userId?._id || sos.triggeredBy?.userId) === String(req.user.userId);
    
    if (!isViewAdmin && !isTriggerer) {
      let isProvider = false;
      let isSeeker = false;
      if (sos.rideId) {
        const rideIdObj = sos.rideId?._id || sos.rideId;
        const ride = await Ride.findById(rideIdObj).select('providerId');
        isProvider = ride && ride.providerId.toString() === req.user.userId;
        isSeeker = await Booking.exists({
          rideId: rideIdObj,
          seekerId: req.user.userId,
          status: 'accepted'
        });
      }
      if (!isProvider && !isSeeker) {
        return res.status(403).json({ message: 'Not authorized to view this SOS record' });
      }
    }
    
    const canViewSensitive = isTriggerer || hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.SENSITIVE);
    res.json(serializeSosForViewer(sos, { isOwner: isTriggerer, canViewSensitive }));
  } catch (error) {
    sendServerError(res, error);
  }
};

// GET /api/sos/:sosId/status — Status summary (sensitive contacts strictly owner or sos_sensitive admin)
exports.getSOSStatus = async (req, res) => {
  try {
    const { sosId } = req.params;
    const sos = await SOS.findById(sosId);
    if (!sos) return res.status(404).json({ message: 'SOS not found' });

    const adminCtx = await resolveVerifiedSosAdmin(req.user.userId);
    if (adminCtx.isRestricted) {
      return res.status(403).json({ message: 'Account is restricted' });
    }

    const isViewAdmin = hasSosPermission(
      adminCtx,
      SOS_ADMIN_PERMISSIONS.VIEW,
      SOS_ADMIN_PERMISSIONS.SENSITIVE,
      SOS_ADMIN_PERMISSIONS.MANAGE
    );
    const isTriggerer = String(sos.triggeredBy?.userId) === String(req.user.userId);

    if (!isViewAdmin && !isTriggerer) {
      let isParticipant = false;
      if (sos.rideId) {
        const ride = await Ride.findById(sos.rideId).select('providerId');
        const isProvider = ride && ride.providerId.toString() === String(req.user.userId);
        const isSeeker = await Booking.exists({ rideId: sos.rideId, seekerId: req.user.userId, status: 'accepted' });
        isParticipant = Boolean(isProvider || isSeeker);
      }
      if (!isParticipant) {
        return res.status(403).json({ message: 'Not authorized to access this SOS status' });
      }
    }

    const baseStatus = {
      sosId: sos._id,
      status: sos.status,
      activatedAt: sos.activatedAt || sos.createdAt,
      resolvedAt: sos.resolvedAt || null,
      rideId: sos.rideId || null,
      location: sos.location,
      lastLocationSmsAt: sos.lastLocationSmsAt || null,
    };

    const canViewSensitive = isTriggerer || hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.SENSITIVE);
    if (canViewSensitive) {
      baseStatus.emergencyContactsStatus = sanitizeEmergencyContactsList(sos.emergencyContacts);
      baseStatus.notificationsSent = sanitizeNotificationsSentList(sos.notificationsSent);
    }

    res.json(baseStatus);
  } catch (error) {
    sendServerError(res, error);
  }
};

// POST /api/sos/:sosId/location — Active SOS live GPS updates (stops on resolution, anti-SMS-spam throttle)
exports.updateSOSLocation = async (req, res) => {
  try {
    const { sosId } = req.params;
    const userId = req.user.userId;
    const sos = await SOS.findById(sosId);
    if (!sos) return res.status(404).json({ message: 'SOS not found' });

    if (String(sos.triggeredBy?.userId) !== String(userId)) {
      return res.status(403).json({ message: 'Only the user who activated this SOS can share location updates.' });
    }

    if (!['active', 'acknowledged'].includes(sos.status)) {
      return res.status(400).json({ message: `Location sharing stopped: SOS is ${sos.status}`, code: 'SOS_NOT_ACTIVE' });
    }

    const lat = Number(req.body?.lat ?? req.body?.location?.lat);
    const lng = Number(req.body?.lng ?? req.body?.location?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ message: 'Valid lat and lng coordinates are required' });
    }

    const prevLat = sos.location?.lat || 0;
    const prevLng = sos.location?.lng || 0;
    const hasPrevCoords = prevLat !== 0 || prevLng !== 0;
    const movedMeters = hasPrevCoords ? haversineMeters(prevLat, prevLng, lat, lng) : Infinity;

    const now = new Date();
    sos.location = { lat, lng, ...(req.body?.address ? { address: String(req.body.address).slice(0, 200) } : {}), source: 'live_gps' };
    if (!Array.isArray(sos.locationHistory)) sos.locationHistory = [];
    sos.locationHistory.push({ lat, lng, updatedAt: now });
    if (sos.locationHistory.length > 50) {
      sos.locationHistory = sos.locationHistory.slice(-50);
    }

    // Throttle location-change SMS to avoid excessive alerts (>= 150m movement AND >= 120s since last SMS)
    const minSmsIntervalMs = 120 * 1000;
    const lastSmsMs = sos.lastLocationSmsAt ? new Date(sos.lastLocationSmsAt).getTime() : 0;
    const shouldSendSms = movedMeters >= 150 && (now.getTime() - lastSmsMs >= minSmsIntervalMs);
    let smsUpdatesDispatched = 0;

    if (shouldSendSms) {
      const user = await User.findById(userId).select('name emergencyContacts');
      const verifiedContacts = (Array.isArray(user?.emergencyContacts) ? user.emergencyContacts : [])
        .filter(c => c.verified && c.consentGiven && /^[6-9]\d{9}$/.test(normalizePhoneTail(c.phone)));

      if (verifiedContacts.length > 0) {
        const updateMsg = buildSOSMessage({
          userName: user.name,
          lat,
          lng,
          activatedAt: now,
          rideId: sos.rideId,
          isLocationUpdate: true,
        });
        for (const c of verifiedContacts) {
          const phone = normalizePhoneTail(c.phone);
          const smsRes = await smsService.sendSMS({
            to: phone,
            message: updateMsg,
            variables: { name: user.name || 'Campus Commuter', locationUrl: `https://maps.google.com/?q=${lat},${lng}` },
            idempotencyKey: `sos-loc-${sos._id}-${Math.floor(now.getTime() / minSmsIntervalMs)}-${phone}`,
          });
          sos.notificationsSent.push({
            type: 'sms',
            recipient: phone,
            status: smsRes.status,
            provider: smsRes.provider,
            messageId: smsRes.messageId || null,
            attempts: smsRes.attempts || 1,
            error: smsRes.error || null,
          });
          if (['provider_accepted', 'sent', 'delivered', 'queued'].includes(smsRes.status)) {
            smsUpdatesDispatched++;
          }
        }
        sos.lastLocationSmsAt = now;
      }
    }

    sos.auditLog.push({
      action: 'location_updated',
      performedBy: userId,
      timestamp: now,
      notes: `Updated SOS location (${lat.toFixed(5)}, ${lng.toFixed(5)}), smsDispatched=${smsUpdatesDispatched}`,
    });
    await sos.save();

    const io = req.app.get('io');
    if (io) {
      if (typeof global.reconcileSocketAuthorizations === 'function') {
        await global.reconcileSocketAuthorizations();
      }
      if (sos.rideId) {
        io.to(`ride-${sos.rideId}`).emit('sosLocationUpdated', { sosId: sos._id, location: sos.location, updatedAt: now });
      }
      io.to('admin-sos-sensitive').emit('sosLocationUpdated', { sosId: sos._id, location: sos.location, updatedAt: now });
    }

    res.json({
      ok: true,
      sosId: sos._id,
      location: sos.location,
      smsUpdatesDispatched,
      smsThrottled: !shouldSendSms,
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Get active SOS for a ride (participants or verified SOS admin only)
exports.getActiveSOSForRide = async (req, res) => {
  try {
    const { rideId } = req.params;
    const userId = req.user.userId;

    const adminCtx = await resolveVerifiedSosAdmin(userId);
    if (adminCtx.isRestricted) {
      return res.status(403).json({ message: 'Account is restricted' });
    }

    const isViewAdmin = hasSosPermission(
      adminCtx,
      SOS_ADMIN_PERMISSIONS.VIEW,
      SOS_ADMIN_PERMISSIONS.SENSITIVE,
      SOS_ADMIN_PERMISSIONS.MANAGE
    );

    if (!isViewAdmin) {
      const ride = await Ride.findById(rideId).select('providerId');
      const isProvider = ride && ride.providerId.toString() === userId.toString();
      const isSeeker = await Booking.exists({
        rideId,
        seekerId: userId,
        status: { $in: ['accepted', 'completed'] }
      });

      if (!isProvider && !isSeeker) {
        return res.status(403).json({ message: 'Access denied: You are not a participant of this ride.' });
      }
    }
    
    const sos = await SOS.findOne({ 
      rideId, 
      status: { $in: ['active', 'acknowledged'] } 
    }).populate('triggeredBy.userId', 'name phone');

    const isOwner = sos
      ? String(sos.triggeredBy?.userId?._id || sos.triggeredBy?.userId) === String(userId)
      : false;
    const canViewSensitive = isOwner || hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.SENSITIVE);
    res.json({
      hasActiveSOS: !!sos,
      sos: sos ? serializeSosForViewer(sos, { isOwner, canViewSensitive }) : null,
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Get all SOS alerts (strictly verified sos_sensitive / superadmin only; returns sanitized DTOs)
exports.getAllSOS = async (req, res) => {
  try {
    const adminCtx = await resolveVerifiedSosAdmin(req.user.userId);
    if (!hasSosPermission(adminCtx, SOS_ADMIN_PERMISSIONS.SENSITIVE)) {
      return res.status(403).json({
        message: 'Access denied: Sensitive SOS permission (sos_sensitive) is required.',
        code: 'SOS_SENSITIVE_FORBIDDEN',
      });
    }

    const { status } = req.query;
    const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    
    const query = {};
    if (status) query.status = String(status);
    
    const rawList = await SOS.find(query)
      .populate('triggeredBy.userId', 'name phone')
      .populate('rideId', '_id pickup drop date status providerId')
      .sort({ createdAt: -1 })
      .limit(limitNum)
      .skip((pageNum - 1) * limitNum);
    
    const count = await SOS.countDocuments(query);
    const sosList = rawList.map((doc) => serializeSosForViewer(doc, { isOwner: false, canViewSensitive: true }));
    
    res.json({
      sosList,
      totalPages: Math.ceil(count / limitNum),
      currentPage: pageNum,
      total: count
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Emergency Contacts Management (Add, Verify OTP, Consent, Primary, Delete)
exports.getEmergencyContacts = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select('emergencyContact emergencyContacts');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({
      emergencyContact: user.emergencyContact || '',
      emergencyContacts: user.emergencyContacts || [],
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

exports.addEmergencyContact = async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const rawPhone = normalizePhoneTail(req.body?.phone);
    const relation = String(req.body?.relation || 'Emergency').trim() || 'Emergency';
    const consentGiven = req.body?.consentGiven === true;
    const isPrimary = req.body?.isPrimary === true;

    if (!name) return res.status(400).json({ message: 'Contact name is required' });
    if (!/^[6-9]\d{9}$/.test(rawPhone)) {
      return res.status(400).json({ message: 'Valid 10-digit Indian phone number is required' });
    }
    if (!consentGiven) {
      return res.status(400).json({ message: 'Explicit consent for automated SOS SMS alerts is required' });
    }

    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });

    if (!Array.isArray(user.emergencyContacts)) user.emergencyContacts = [];
    if (user.emergencyContacts.length >= 5) {
      return res.status(400).json({ message: 'Maximum 5 emergency contacts allowed' });
    }
    if (user.emergencyContacts.some(c => normalizePhoneTail(c.phone) === rawPhone)) {
      return res.status(400).json({ message: 'This phone number is already in your emergency contacts' });
    }

    const makePrimary = isPrimary || user.emergencyContacts.length === 0;
    if (makePrimary) {
      user.emergencyContacts.forEach(c => { c.isPrimary = false; });
    }

    user.emergencyContacts.push({
      name,
      phone: rawPhone,
      relation,
      isPrimary: makePrimary,
      verified: false,
      consentGiven: true,
      consentGivenAt: new Date(),
    });
    await user.save();

    const added = user.emergencyContacts[user.emergencyContacts.length - 1];
    res.status(201).json({
      message: 'Emergency contact added. Please verify with OTP before SOS alerts can be sent.',
      contact: added,
      emergencyContacts: user.emergencyContacts,
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

exports.sendEmergencyContactOtp = async (req, res) => {
  const userId = req.user.userId;
  const { contactId } = req.params;
  const storeKey = `sos_contact_otp:${userId}:${contactId}`;

  try {
    const user = await User.findById(userId).select('name emergencyContacts');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const contact = user.emergencyContacts?.id(contactId);
    if (!contact) return res.status(404).json({ message: 'Emergency contact not found' });

    const phone = normalizePhoneTail(contact.phone);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({ message: 'Invalid phone number on emergency contact' });
    }

    const existing = await OtpChallenge.findOne({ key: storeKey, purpose: 'sos_contact_otp', consumedAt: null });
    if (existing && existing.requestedAt && (Date.now() - existing.requestedAt.getTime() < 60000)) {
      const remainingSec = Math.ceil((60000 - (Date.now() - existing.requestedAt.getTime())) / 1000);
      return res.status(429).json({ message: `Please wait ${remainingSec} second(s) before requesting another OTP.` });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    await OtpChallenge.findOneAndUpdate(
      { key: storeKey },
      {
        $set: {
          key: storeKey,
          purpose: 'sos_contact_otp',
          target: phone,
          userId,
          secretHash: hashSecret(otp),
          attempts: 0,
          requestedAt: new Date(),
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
          consumedAt: null,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    const smsRes = await smsService.sendSMS({
      to: phone,
      message: `[HOGO] ${user.name || 'A commuter'} added you as an Emergency Contact. Verification OTP: ${otp}. Valid 10 min.`,
      variables: { name: user.name || 'Commuter', otp },
      idempotencyKey: `sos-contact-otp-${contactId}-${Date.now()}`,
    });

    if (!smsRes.success) {
      await OtpChallenge.deleteOne({ key: storeKey }).catch(() => {});
      return res.status(503).json({
        message: smsRes.error || 'SMS gateway unavailable for emergency contact verification.',
        code: smsRes.status === 'client_action_required' ? 'SMS_GATEWAY_NOT_CONFIGURED' : 'SMS_DELIVERY_FAILED',
      });
    }

    res.json({ message: 'Verification OTP sent to emergency contact.', cooldownSec: 60 });
  } catch (error) {
    await OtpChallenge.deleteOne({ key: storeKey }).catch(() => {});
    sendServerError(res, error);
  }
};

exports.verifyEmergencyContactOtp = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { contactId } = req.params;
    const otp = String(req.body?.otp || '').trim();
    if (!otp) return res.status(400).json({ message: 'OTP is required' });

    const storeKey = `sos_contact_otp:${userId}:${contactId}`;
    const existing = await OtpChallenge.findOne({ key: storeKey, purpose: 'sos_contact_otp', consumedAt: null });
    if (!existing) return res.status(400).json({ message: 'No active OTP for this contact. Send OTP first.' });
    if (existing.expiresAt <= new Date()) {
      await OtpChallenge.deleteOne({ _id: existing._id });
      return res.status(400).json({ message: 'OTP expired. Request a new one.' });
    }

    const updated = await OtpChallenge.findOneAndUpdate(
      { _id: existing._id, consumedAt: null, expiresAt: { $gt: new Date() } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    );
    if (!updated) return res.status(400).json({ message: 'No active OTP found' });
    if (updated.attempts > 5) {
      await OtpChallenge.deleteOne({ _id: updated._id });
      return res.status(429).json({ message: 'Too many incorrect attempts. Request a new OTP.' });
    }
    if (!verifySecretHash(updated.secretHash, otp)) {
      return res.status(400).json({ message: `Incorrect OTP. ${Math.max(0, 5 - updated.attempts)} attempt(s) left.` });
    }

    await OtpChallenge.findOneAndUpdate({ _id: updated._id, consumedAt: null }, { $set: { consumedAt: new Date() } });

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    const contact = user.emergencyContacts?.id(contactId);
    if (!contact) return res.status(404).json({ message: 'Emergency contact not found' });

    contact.verified = true;
    contact.verifiedAt = new Date();
    if (contact.isPrimary || !user.emergencyContact) {
      user.emergencyContact = contact.phone;
    }
    await user.save();

    res.json({ verified: true, message: 'Emergency contact verified successfully', contact, emergencyContacts: user.emergencyContacts });
  } catch (error) {
    sendServerError(res, error);
  }
};

exports.setPrimaryEmergencyContact = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    const contact = user.emergencyContacts?.id(req.params.contactId);
    if (!contact) return res.status(404).json({ message: 'Emergency contact not found' });

    user.emergencyContacts.forEach(c => { c.isPrimary = String(c._id) === String(contact._id); });
    if (contact.verified) {
      user.emergencyContact = contact.phone;
    }
    await user.save();
    res.json({ message: 'Primary emergency contact updated', emergencyContacts: user.emergencyContacts });
  } catch (error) {
    sendServerError(res, error);
  }
};

exports.deleteEmergencyContact = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });
    const contact = user.emergencyContacts?.id(req.params.contactId);
    if (!contact) return res.status(404).json({ message: 'Emergency contact not found' });

    const wasPrimary = contact.isPrimary;
    user.emergencyContacts.pull({ _id: contact._id });
    if (wasPrimary && user.emergencyContacts.length > 0) {
      user.emergencyContacts[0].isPrimary = true;
    }
    const nextPrimaryVerified = user.emergencyContacts.find(c => c.isPrimary && c.verified) || user.emergencyContacts.find(c => c.verified);
    user.emergencyContact = nextPrimaryVerified ? nextPrimaryVerified.phone : '';
    await user.save();
    res.json({ message: 'Emergency contact removed', emergencyContacts: user.emergencyContacts, emergencyContact: user.emergencyContact });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Update user's emergency contacts (legacy PUT compatibility)
exports.updateEmergencyContacts = async (req, res) => {
  try {
    const { emergencyContacts } = req.body;
    if (!Array.isArray(emergencyContacts)) {
      return res.status(400).json({ message: 'emergencyContacts array is required' });
    }
    const sanitized = emergencyContacts
      .slice(0, 5)
      .filter(c => c && c.name && /^[6-9]\d{9}$/.test(normalizePhoneTail(c.phone)))
      .map((c, idx) => ({
        name: String(c.name).trim(),
        phone: normalizePhoneTail(c.phone),
        relation: String(c.relation || 'Emergency').trim(),
        isPrimary: Boolean(c.isPrimary || idx === 0),
        consentGiven: c.consentGiven === true,
        consentGivenAt: c.consentGiven === true ? new Date() : null,
        verified: false,
      }));
    const user = await User.findByIdAndUpdate(
      req.user.userId,
      { emergencyContacts: sanitized },
      { returnDocument: 'after' }
    ).select('-password');
    res.json({ message: 'Emergency contacts updated (OTP verification required before SOS dispatch)', user });
  } catch (error) {
    sendServerError(res, error);
  }
};

// Handle Twilio Delivery Status Callbacks / Webhooks with Official Signature Verification
exports.handleTwilioWebhook = async (req, res) => {
  try {
    // 1. Verify Twilio is configured on server (never skip signature checks)
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    if (!authToken) {
      return res.status(503).json({
        error: 'Twilio webhook verification is NOT CONFIGURED',
        code: 'TWILIO_NOT_CONFIGURED'
      });
    }

    // 2. Validate X-Twilio-Signature header using official twilio.validateRequest
    const signature = req.get('X-Twilio-Signature');
    if (!signature) {
      return res.status(401).json({
        error: 'Missing X-Twilio-Signature header',
        code: 'MISSING_TWILIO_SIGNATURE'
      });
    }

    const trustedUrl = resolveTrustedTwilioWebhookUrl(req);
    const params = req.body && typeof req.body === 'object' ? req.body : {};
    const isSignatureValid = twilio.validateRequest(authToken, signature, trustedUrl, params);

    if (!isSignatureValid) {
      return res.status(403).json({
        error: 'Invalid Twilio request signature',
        code: 'INVALID_TWILIO_SIGNATURE'
      });
    }

    // 3. Strictly validate AccountSid when TWILIO_ACCOUNT_SID is configured (reject both missing & mismatched)
    const { MessageSid, MessageStatus, ErrorCode, ErrorMessage, AccountSid, To } = params;
    if (process.env.TWILIO_ACCOUNT_SID && AccountSid !== process.env.TWILIO_ACCOUNT_SID) {
      return res.status(403).json({
        error: AccountSid ? 'Twilio AccountSid mismatch' : 'Twilio AccountSid is required',
        code: 'ACCOUNT_SID_MISMATCH'
      });
    }

    if (!MessageSid || !MessageStatus) {
      return res.status(400).json({
        error: 'MessageSid and MessageStatus are required',
        code: 'MISSING_CALLBACK_PARAMS'
      });
    }

    // Map Twilio status to internal delivery state
    let normalizedStatus;
    if (MessageStatus === 'delivered') {
      normalizedStatus = 'delivered';
    } else if (['failed', 'undelivered'].includes(MessageStatus)) {
      normalizedStatus = 'failed';
    } else if (MessageStatus === 'sent') {
      normalizedStatus = 'sent';
    } else if (MessageStatus === 'queued') {
      normalizedStatus = 'queued';
    } else {
      normalizedStatus = 'provider_accepted';
    }

    // 4. Verify MessageSid matches an existing SOS notification record
    const sos = await SOS.findOne({
      $or: [
        { 'notificationsSent.messageId': MessageSid },
        { 'emergencyContacts.messageId': MessageSid }
      ]
    });

    if (!sos) {
      return res.status(404).json({
        error: 'Unknown provider message ID',
        code: 'UNKNOWN_NOTIFICATION'
      });
    }

    // 5. Verify notification belongs to TWILIO provider & recipient matches (if 'To' supplied or required)
    const matchedNotif = sos.notificationsSent.find(n => n.messageId === MessageSid);
    const matchedContact = sos.emergencyContacts.find(c => c.messageId === MessageSid);

    if ((matchedNotif && matchedNotif.provider && matchedNotif.provider !== 'TWILIO') ||
        (matchedContact && matchedContact.provider && matchedContact.provider !== 'TWILIO')) {
      return res.status(403).json({
        error: 'Provider mismatch for notification callback',
        code: 'PROVIDER_MISMATCH'
      });
    }

    const expectedRecipient = matchedContact?.phone || matchedNotif?.recipient || '';
    if (expectedRecipient) {
      if (!To || normalizePhoneTail(To) !== normalizePhoneTail(expectedRecipient)) {
        if (!sos.auditLog) sos.auditLog = [];
        sos.auditLog.push({
          action: 'webhook_rejected_recipient_mismatch',
          timestamp: new Date(),
          notes: `Rejected Twilio callback for message ${MessageSid}: recipient missing or mismatch`,
          metadata: { MessageSid, MessageStatus }
        });
        await sos.save();
        return res.status(403).json({
          error: To ? 'Callback recipient does not match SOS notification recipient' : 'Callback recipient (To) is required',
          code: 'RECIPIENT_MISMATCH'
        });
      }
    }

    // 6. Strict duplicate / idempotency check
    const callbackKey = `${MessageSid}:${MessageStatus}`;
    if (Array.isArray(sos.processedCallbacks) && sos.processedCallbacks.includes(callbackKey)) {
      return res.status(200).json({
        ok: true,
        idempotent: true,
        status: matchedContact?.deliveryStatus || matchedNotif?.status
      });
    }

    // 7. Enforce state machine transition validity
    const currentStatus = matchedNotif?.status || matchedContact?.deliveryStatus || 'provider_accepted';
    if (currentStatus === normalizedStatus) {
      // Same state reached via different Twilio sub-status -> idempotent accept
      if (!sos.processedCallbacks) sos.processedCallbacks = [];
      sos.processedCallbacks.push(callbackKey);
      await sos.save();
      return res.status(200).json({ ok: true, idempotent: true, status: currentStatus });
    }

    const allowedNext = ALLOWED_DELIVERY_TRANSITIONS[currentStatus];
    if (!allowedNext || !allowedNext.has(normalizedStatus)) {
      if (!sos.auditLog) sos.auditLog = [];
      sos.auditLog.push({
        action: 'webhook_rejected_invalid_transition',
        timestamp: new Date(),
        notes: `Rejected illegal status transition ${currentStatus} -> ${normalizedStatus} for ${MessageSid}`,
        metadata: { MessageSid, currentStatus, attemptedStatus: normalizedStatus }
      });
      await sos.save();
      return res.status(409).json({
        error: `Unauthorized status transition from ${currentStatus} to ${normalizedStatus}`,
        code: 'INVALID_STATUS_TRANSITION'
      });
    }

    // 8. Apply valid state transition atomically
    let updated = false;
    sos.notificationsSent.forEach(n => {
      if (n.messageId === MessageSid) {
        n.status = normalizedStatus;
        if (ErrorCode) n.error = `Twilio Code ${ErrorCode}: ${ErrorMessage || ''}`;
        updated = true;
      }
    });

    sos.emergencyContacts.forEach(c => {
      if (c.messageId === MessageSid) {
        c.deliveryStatus = normalizedStatus;
        if (normalizedStatus === 'delivered' && !c.notifiedAt) {
          c.notifiedAt = new Date();
        }
        updated = true;
      }
    });

    if (updated) {
      if (!sos.processedCallbacks) sos.processedCallbacks = [];
      sos.processedCallbacks.push(callbackKey);
      if (!sos.auditLog) sos.auditLog = [];
      sos.auditLog.push({
        action: 'delivery_callback',
        timestamp: new Date(),
        notes: `Twilio verified callback for ${MessageSid}: ${currentStatus} -> ${normalizedStatus}`,
        metadata: { MessageSid, previousStatus: currentStatus, newStatus: normalizedStatus, MessageStatus, ErrorCode: ErrorCode || null }
      });
      await sos.save();
    }

    res.type('text/xml').status(200).send('<Response></Response>');
  } catch (err) {
    console.error('[SOS Twilio Webhook Error]:', err.message);
    res.status(500).json({ error: 'Webhook processing error' });
  }
};
