const User  = require('../users/users.model');
const Admin = require('./admin.model');

const DEFAULT_LEGACY_ADMIN_PERMISSIONS = Object.freeze(['users', 'rides', 'bookings', 'verifications', 'reports']);

const ADMIN_SOCKET_ROOM_PERMISSIONS = Object.freeze({
  'admin-users':         ['users'],
  'admin-rides':         ['rides'],
  'admin-bookings':      ['bookings'],
  'admin-verifications': ['verifications'],
  'admin-reports':       ['reports'],
  'admin-sos-sensitive': ['sos_sensitive'],
});

/**
 * Pure resolver computing server-side administrator identity & permissions
 * from persisted User and Admin documents.
 * Never grants admin privileges when User.role !== 'admin' (even if a stale/inconsistent Admin doc exists).
 * Never promotes an ordinary or legacy admin to superadmin.
 */
function resolveAdminContextFromDocs(user, adminRecord) {
  const isActive = Boolean(user && !user.blocked && !user.isBlocked && !user.suspended);
  const hasUserAdminRole = Boolean(isActive && user.role === 'admin');

  if (!hasUserAdminRole) {
    return {
      user: user || null,
      adminRecord: null,
      isActive,
      isVerifiedAdmin: false,
      isLegacyAdmin: false,
      isSuperAdmin: false,
      adminRole: null,
      permissions: [],
    };
  }

  if (adminRecord) {
    const validRecordRole = ['admin', 'superadmin'].includes(adminRecord.role);
    if (!validRecordRole) {
      return {
        user,
        adminRecord: null,
        isActive,
        isVerifiedAdmin: false,
        isLegacyAdmin: false,
        isSuperAdmin: false,
        adminRole: null,
        permissions: [],
      };
    }

    const adminRole = adminRecord.role === 'superadmin' ? 'superadmin' : 'admin';
    return {
      user,
      adminRecord,
      isActive,
      isVerifiedAdmin: true,
      isLegacyAdmin: false,
      isSuperAdmin: adminRole === 'superadmin',
      adminRole,
      permissions: Array.isArray(adminRecord.permissions) ? [...adminRecord.permissions] : [],
    };
  }

  // Intentional legacy compatibility ONLY for User accounts with role='admin' lacking an Admin record
  return {
    user,
    adminRecord: null,
    isActive,
    isVerifiedAdmin: true,
    isLegacyAdmin: true,
    isSuperAdmin: false,
    adminRole: 'admin',
    permissions: [...DEFAULT_LEGACY_ADMIN_PERMISSIONS],
  };
}

async function resolveAdminAuthorization(userId) {
  if (!userId) {
    return resolveAdminContextFromDocs(null, null);
  }
  const [user, adminRecord] = await Promise.all([
    User.findById(userId).select('role blocked isBlocked suspended college name currentSessionSeed'),
    Admin.findOne({ userId }).select('role permissions'),
  ]);
  return resolveAdminContextFromDocs(user, adminRecord);
}

function hasAdminPermission(adminCtx, ...requiredPermissions) {
  if (!adminCtx || !adminCtx.isVerifiedAdmin) return false;
  if (adminCtx.isSuperAdmin) return true;
  if (!Array.isArray(requiredPermissions) || requiredPermissions.length === 0) return false;
  return requiredPermissions.some((p) => adminCtx.permissions.includes(p));
}

function getAuthorizedAdminRooms(adminCtx) {
  if (!adminCtx || !adminCtx.isVerifiedAdmin) return [];
  const rooms = new Set();

  if (adminCtx.isSuperAdmin) {
    rooms.add('admin');
    rooms.add('admins');
    rooms.add('admin-superadmin');
    for (const roomName of Object.keys(ADMIN_SOCKET_ROOM_PERMISSIONS)) {
      rooms.add(roomName);
    }
    return Array.from(rooms);
  }

  for (const [roomName, reqPerms] of Object.entries(ADMIN_SOCKET_ROOM_PERMISSIONS)) {
    if (reqPerms.some((p) => adminCtx.permissions.includes(p))) {
      rooms.add(roomName);
    }
  }
  return Array.from(rooms);
}

function canJoinAdminRoom(adminCtx, roomName) {
  if (!adminCtx || !adminCtx.isVerifiedAdmin || typeof roomName !== 'string') return false;
  const cleanRoom = roomName.trim();
  if (!cleanRoom) return false;
  if (['admin', 'admins', 'admin-superadmin'].includes(cleanRoom)) {
    return Boolean(adminCtx.isSuperAdmin);
  }
  const reqPerms = ADMIN_SOCKET_ROOM_PERMISSIONS[cleanRoom];
  if (!reqPerms) return false;
  return hasAdminPermission(adminCtx, ...reqPerms);
}

/**
 * Server-side verified administrator check.
 * Strictly verifies database records and respects explicit Admin role/permissions.
 * Never assumes an Admin database record is a superadmin and rejects non-admin Users.
 */
const isAdmin = async (req, res, next) => {
  try {
    if (!req.user || !req.user.userId) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const authCtx = await resolveAdminAuthorization(req.user.userId);
    const user = authCtx.user;
    if (!user) return res.status(401).json({ message: 'Account not found' });

    if (user.blocked || user.isBlocked) {
      return res.status(403).json({ message: 'Account is blocked. Administrative access revoked.' });
    }
    if (user.suspended) {
      return res.status(403).json({ message: 'Account is currently suspended. Administrative access revoked.' });
    }

    if (authCtx.isVerifiedAdmin) {
      req.adminUser = user;
      req.admin = authCtx.adminRecord || { role: 'admin', permissions: authCtx.permissions };
      req.adminRole = authCtx.adminRole;
      req.adminPermissions = authCtx.permissions;
      req.isSuperAdmin = authCtx.isSuperAdmin;
      req.user.role = 'admin';
      return next();
    }

    return res.status(403).json({
      message: 'Access denied: Administrator privileges required.',
      yourRole: user.role
    });

  } catch (error) {
    const isProd = process.env.NODE_ENV === 'production';
    res.status(500).json({ message: isProd ? 'Authorization service error' : 'Authorization service verification failed' });
  }
};

/**
 * Route-level permission check middleware (always used after isAdmin).
 * Superadmins automatically satisfy permission checks; scoped admins require an explicit matching permission.
 */
const requirePermission = (...requiredPermissions) => (req, res, next) => {
  if (!req.admin) {
    return res.status(403).json({ message: 'Access denied: Administrator context missing.', code: 'ADMIN_CONTEXT_MISSING' });
  }
  if (req.adminRole === 'superadmin' || req.admin.role === 'superadmin') {
    return next();
  }
  const perms = Array.isArray(req.adminPermissions)
    ? req.adminPermissions
    : (Array.isArray(req.admin.permissions) ? req.admin.permissions : []);

  const authorized = requiredPermissions.some((p) => perms.includes(p));
  if (!authorized) {
    return res.status(403).json({
      message: 'Access denied: Insufficient administrative permissions.',
      requiredPermissions,
      code: 'ADMIN_PERMISSION_DENIED',
    });
  }
  return next();
};

const isSuperAdmin = async (req, res, next) => {
  try {
    if (!req.user || !req.user.userId) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const authCtx = await resolveAdminAuthorization(req.user.userId);
    if (!authCtx.isVerifiedAdmin || !authCtx.isSuperAdmin) {
      return res.status(403).json({
        message: 'Access denied: Super-admin privileges required.',
        code: 'SUPERADMIN_REQUIRED',
      });
    }
    req.adminUser = authCtx.user;
    req.admin = authCtx.adminRecord;
    req.adminRole = 'superadmin';
    req.adminPermissions = authCtx.permissions;
    next();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  DEFAULT_LEGACY_ADMIN_PERMISSIONS,
  ADMIN_SOCKET_ROOM_PERMISSIONS,
  resolveAdminContextFromDocs,
  resolveAdminAuthorization,
  hasAdminPermission,
  getAuthorizedAdminRooms,
  canJoinAdminRoom,
  isAdmin,
  isSuperAdmin,
  requirePermission,
};
