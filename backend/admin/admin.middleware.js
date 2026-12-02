const User  = require('../users/users.model');
const Admin = require('./admin.model');

const DEFAULT_LEGACY_ADMIN_PERMISSIONS = ['users', 'rides', 'bookings', 'verifications', 'reports'];

/**
 * Server-side verified administrator check.
 * Strictly verifies database records and respects explicit Admin role/permissions.
 * Never assumes an Admin database record is a superadmin.
 */
const isAdmin = async (req, res, next) => {
  try {
    if (!req.user || !req.user.userId) {
      return res.status(401).json({ message: 'Authentication required' });
    }

    const user = await User.findById(req.user.userId);
    if (!user) return res.status(401).json({ message: 'Account not found' });

    if (user.blocked || user.isBlocked) {
      return res.status(403).json({ message: 'Account is blocked. Administrative access revoked.' });
    }
    if (user.suspended) {
      return res.status(403).json({ message: 'Account is currently suspended. Administrative access revoked.' });
    }

    const adminRecord = await Admin.findOne({ userId: req.user.userId });
    if (adminRecord) {
      req.adminUser = user;
      req.admin = adminRecord;
      req.adminRole = adminRecord.role === 'superadmin' ? 'superadmin' : 'admin';
      req.adminPermissions = Array.isArray(adminRecord.permissions) ? adminRecord.permissions : [];
      req.user.role = 'admin';
      return next();
    }

    if (user.role === 'admin') {
      req.adminUser = user;
      // Users with role='admin' but without an explicit superadmin Admin document remain non-superadmin
      req.admin = { role: 'admin', permissions: DEFAULT_LEGACY_ADMIN_PERMISSIONS };
      req.adminRole = 'admin';
      req.adminPermissions = DEFAULT_LEGACY_ADMIN_PERMISSIONS;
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

    const admin = await Admin.findOne({ userId: req.user.userId });
    if (!admin || admin.role !== 'superadmin') {
      return res.status(403).json({
        message: 'Access denied: Super-admin privileges required.',
        code: 'SUPERADMIN_REQUIRED',
      });
    }
    req.admin = admin;
    req.adminRole = 'superadmin';
    next();
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = { isAdmin, isSuperAdmin, requirePermission };
