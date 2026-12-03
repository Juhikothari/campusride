// backend/scripts/migrate_legacy_admins.js
// Controlled migration script converting legacy User(role='admin') accounts
// that lack an Admin collection document into explicit, scoped Admin records.
//
// Guarantees:
// - Default mode is --dry-run (pass --apply or { dryRun: false } to write changes).
// - Never promotes legacy admins to 'superadmin' (assigns role: 'admin' only).
// - Assigns explicit non-SOS/non-settings permissions: ['users', 'rides', 'bookings', 'verifications', 'reports'].
// - Marks blocked/suspended legacy admin accounts disabled: true.

const mongoose = require('mongoose');
const path = require('path');

try {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
} catch {}

const User = require('../users/users.model');
const Admin = require('../admin/admin.model');
const { LEGACY_ADMIN_MIGRATION_PERMISSIONS } = require('../admin/admin.middleware');

async function migrateLegacyAdmins({ dryRun = true } = {}) {
  let shouldCloseDb = false;
  if (mongoose.connection.readyState !== 1) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error('MONGODB_URI is required to run migrate_legacy_admins.');
    }
    await mongoose.connect(uri);
    shouldCloseDb = true;
  }

  try {
    const adminUsers = await User.find({ role: 'admin' })
      .select('_id name email blocked isBlocked suspended createdAt');
    const existingRecords = await Admin.find({ userId: { $in: adminUsers.map((u) => u._id) } })
      .select('userId role disabled permissions');

    const existingByUserId = new Map(existingRecords.map((rec) => [String(rec.userId), rec]));
    const summary = {
      dryRun: Boolean(dryRun),
      totalAdminUsers: adminUsers.length,
      alreadyExplicitCount: 0,
      legacyIdentifiedCount: 0,
      migratedCount: 0,
      disabledOnMigrationCount: 0,
      legacyAccounts: [],
    };

    for (const user of adminUsers) {
      if (existingByUserId.has(String(user._id))) {
        summary.alreadyExplicitCount++;
        continue;
      }

      summary.legacyIdentifiedCount++;
      const isRestricted = Boolean(user.blocked || user.isBlocked || user.suspended);
      summary.legacyAccounts.push({
        userId: String(user._id),
        email: user.email,
        disabled: isRestricted,
        targetRole: 'admin',
        permissions: [...LEGACY_ADMIN_MIGRATION_PERMISSIONS],
      });

      if (!dryRun) {
        await Admin.create({
          userId: user._id,
          email: user.email,
          role: 'admin', // Never auto-promote legacy admins to superadmin
          permissions: [...LEGACY_ADMIN_MIGRATION_PERMISSIONS],
          disabled: isRestricted,
        });
        summary.migratedCount++;
        if (isRestricted) summary.disabledOnMigrationCount++;
      }
    }

    return summary;
  } finally {
    if (shouldCloseDb) {
      await mongoose.connection.close();
    }
  }
}

if (require.main === module) {
  const apply = process.argv.includes('--apply');
  migrateLegacyAdmins({ dryRun: !apply })
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Migration failed:', err.message);
      process.exit(1);
    });
}

module.exports = { migrateLegacyAdmins };
