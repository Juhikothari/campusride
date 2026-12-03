const { sendPushToUser } = require('./push.helper');
// backend/notifications/notifications.helper.js - Centralized Scoped Admin & Push Notification Helper
const User = require('../users/users.model');
const Admin = require('../admin/admin.model');
const Notification = require('./notifications.model');
const { resolveAdminContextFromDocs, hasAdminPermission } = require('../admin/admin.middleware');

function resolveAdminNotificationRouting(type) {
  if (type === 'emergency_sos' || type === 'sos_alert') {
    return {
      requiredPermission: 'sos_sensitive',
      rooms: ['admin-sos-sensitive'],
      socketEvent: 'adminSOSAlert',
      alsoEmitGenericAdminNotif: false, // Restrict sensitive SOS alerts strictly to sos_sensitive/superadmin
    };
  }
  if (type === 'kyc_submission') {
    return {
      requiredPermission: 'verifications',
      rooms: ['admin-verifications'],
      socketEvent: 'newKYCSubmission',
      alsoEmitGenericAdminNotif: true,
    };
  }
  if (type === 'vehicle_submission') {
    return {
      requiredPermission: 'verifications',
      rooms: ['admin-verifications'],
      socketEvent: 'newVehicleSubmission',
      alsoEmitGenericAdminNotif: true,
    };
  }
  if (type === 'incident_report') {
    return {
      requiredPermission: 'reports',
      rooms: ['admin-reports'],
      socketEvent: 'newIncidentReport',
      alsoEmitGenericAdminNotif: true,
    };
  }
  return {
    requiredPermission: 'reports',
    rooms: ['admin-reports', 'admin-superadmin'],
    socketEvent: null,
    alsoEmitGenericAdminNotif: true,
  };
}

/**
 * Dispatch administrative notification strictly to verified active administrators
 * whose server-side role/permissions authorize the target notification category:
 * 1. Persists Notification records in MongoDB only for authorized admins
 * 2. Emits Socket.IO events strictly to scoped administrative rooms (never broad 'admin'/'admins')
 * 3. Emits personal user-${admin._id} + push notifications only to authorized admins
 */
async function notifyAdmins({ title, message, type = 'admin_alert', data = {}, priority = 'high' }) {
  try {
    const routing = resolveAdminNotificationRouting(type);

    // 1. Locate active admin users and join with Admin records
    const candidateAdmins = await User.find({
      role: 'admin',
      blocked: { $ne: true },
      isBlocked: { $ne: true },
      suspended: { $ne: true },
    }).select('_id name email phone role blocked isBlocked suspended');

    const adminRecords = candidateAdmins.length > 0
      ? await Admin.find({ userId: { $in: candidateAdmins.map((u) => u._id) }, disabled: { $ne: true } }).select('userId role permissions disabled')
      : [];
    const adminByUserId = new Map(adminRecords.map((r) => [String(r.userId), r]));

    const authorizedAdmins = candidateAdmins.filter((userDoc) => {
      const ctx = resolveAdminContextFromDocs(userDoc, adminByUserId.get(String(userDoc._id)) || null);
      return hasAdminPermission(ctx, routing.requiredPermission);
    });

    if (authorizedAdmins.length === 0) {
      console.log(`[notifyAdmins] Note: No authorized admins (${routing.requiredPermission}) available for [${type}].`);
    }

    // 2. Persist notification in database only for authorized admin accounts
    const notifDocs = authorizedAdmins.map(admin => ({
      userId: admin._id,
      userType: 'admin',
      type,
      title,
      body: message,
      data,
      priority,
      channels: ['in_app', 'push', 'socket'],
      createdAt: new Date(),
    }));

    if (notifDocs.length > 0) {
      await Notification.insertMany(notifDocs);
    }

    // 3. Reconcile stale room memberships BEFORE emitting real-time WebSocket broadcasts
    if (global.io) {
      if (typeof global.reconcileSocketAuthorizations === 'function') {
        await global.reconcileSocketAuthorizations();
      }

      const payload = {
        title,
        message,
        body: message,
        type,
        data,
        priority,
        timestamp: new Date().toISOString(),
      };

      for (const roomName of routing.rooms) {
        if (routing.alsoEmitGenericAdminNotif) {
          global.io.to(roomName).emit('admin-notification', payload);
        }
        if (routing.socketEvent) {
          global.io.to(roomName).emit(routing.socketEvent, payload);
        }
      }

      // Deliver in-app inbox sync directly ONLY to authorized admins' personal channels & push tokens
      // (Dedicated category socket events are emitted once to the scoped admin-* rooms above to prevent duplicate alerts)
      for (const admin of authorizedAdmins) {
        if (routing.alsoEmitGenericAdminNotif) {
          global.io.to(`user-${admin._id}`).emit('admin-notification', payload);
        }
        global.io.to(`user-${admin._id}`).emit('new-notification', payload);
        sendPushToUser(admin._id, { title, body: message, data }).catch(() => {});
      }
    }

    console.log(`[notifyAdmins] Successfully notified ${authorizedAdmins.length} admin(s): [${type}] ${title}`);
    return true;
  } catch (err) {
    console.error('[notifyAdmins] Error broadcasting admin notification:', err?.message);
    return false;
  }
}

module.exports = { notifyAdmins, resolveAdminNotificationRouting };
