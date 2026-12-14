// backend/scripts/grant_hogo_admin.js
// One-off operator maintenance script to grant scoped Admin access to an existing user.
// Usage: node backend/scripts/grant_hogo_admin.js --email user@example.com [--apply]
// Safe by default: runs in --dry-run mode unless --apply is explicitly passed.

const path = require('path');
const mongoose = require('mongoose');
const User = require('../users/users.model');
const Admin = require('../admin/admin.model');

try {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
} catch {}

const DEFAULT_ADMIN_PERMISSIONS = [
  'users', 'rides', 'bookings', 'verifications', 'reports',
  'settings', 'sos_view', 'sos_sensitive', 'sos_manage',
];

function parseGrantAdminArgs(argv = process.argv.slice(2)) {
  let email = '';
  let apply = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg === '--apply') {
      apply = true;
    } else if (arg === '--dry-run') {
      apply = false;
    } else if (arg.startsWith('--email=')) {
      email = arg.slice('--email='.length).trim().toLowerCase();
    } else if (arg === '--email' && i + 1 < argv.length) {
      email = String(argv[i + 1] || '').trim().toLowerCase();
      i++;
    }
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const err = new Error('Usage: node backend/scripts/grant_hogo_admin.js --email <user-email> [--apply]');
    err.code = 'MISSING_EMAIL_ARG';
    throw err;
  }

  return { email, dryRun: !apply };
}

async function grantHogoAdmin({
  email,
  dryRun = true,
  permissions = DEFAULT_ADMIN_PERMISSIONS,
  UserModel = User,
  AdminModel = Admin,
  logger = console,
} = {}) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error('Explicit valid --email argument is required.');
  }

  const user = await UserModel.findOne({ email: normalizedEmail });
  if (!user) throw new Error('Existing user was not found. No changes made.');

  if (user.blocked || user.isBlocked || user.suspended) {
    throw new Error('Account is blocked or suspended. No changes made.');
  }

  const existing = await AdminModel.findOne({
    $or: [{ userId: user._id }, { email: normalizedEmail }],
  });

  if (existing && String(existing.userId) !== String(user._id)) {
    throw new Error('An admin record belongs to a different user. No changes made.');
  }

  const preview = {
    email: user.email,
    userId: String(user._id),
    currentRole: user.role || '(missing)',
    targetRole: 'admin',
    existingAdminRecord: Boolean(existing),
    dryRun: Boolean(dryRun),
    permissions,
  };
  if (logger && typeof logger.log === 'function') {
    logger.log(JSON.stringify(preview, null, 2));
  }

  if (dryRun) {
    if (logger && typeof logger.log === 'function') {
      logger.log('DRY RUN ONLY. No changes made. Pass --apply to execute.');
      logger.log('SECURITY REMINDER: Delete backend/scripts/grant_hogo_admin.js after use.');
    }
    return { applied: false, dryRun: true, ...preview };
  }

  await UserModel.updateOne(
    { _id: user._id },
    { $set: { role: 'admin' } },
    { runValidators: true }
  );

  if (existing) {
    await AdminModel.updateOne(
      { _id: existing._id },
      {
        $set: {
          email: normalizedEmail,
          role: 'admin',
          permissions,
          disabled: false,
        },
      },
      { runValidators: true }
    );
  } else {
    await AdminModel.create({
      userId: user._id,
      email: normalizedEmail,
      role: 'admin',
      permissions,
      disabled: false,
    });
  }

  if (logger && typeof logger.log === 'function') {
    logger.log('ADMIN PROMOTION APPLIED.');
    logger.log('SECURITY REMINDER: Delete backend/scripts/grant_hogo_admin.js after use.');
  }

  return { applied: true, dryRun: false, ...preview };
}

async function main() {
  const { email, dryRun } = parseGrantAdminArgs(process.argv.slice(2));
  if (process.env.MONGO_URI && !process.env.MONGODB_URI) {
    throw new Error('MONGO_URI is no longer supported when MONGODB_URI is unset. Set MONGODB_URI instead.');
  }
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is missing');

  await mongoose.connect(process.env.MONGODB_URI);
  try {
    await grantHogoAdmin({ email, dryRun });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Operation stopped:', err.message);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_ADMIN_PERMISSIONS,
  parseGrantAdminArgs,
  grantHogoAdmin,
};
