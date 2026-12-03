// backend/scripts/create_admin.js
// CLI utility to provision an administrator account out-of-band (replaces disabled public admin self-registration).
// Usage:
//   node scripts/create_admin.js --email=ops@hogo.company --name="Ops Admin" --phone=9999999999 --role=admin
//   (Prompts securely for password if --password is omitted; never logs passwords.)

const crypto = require('crypto');
const path = require('path');
const readline = require('readline');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

try {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
} catch {}

const User = require('../users/users.model');
const Admin = require('../admin/admin.model');
const { LEGACY_ADMIN_MIGRATION_PERMISSIONS } = require('../admin/admin.middleware');

const ALL_ADMIN_PERMISSIONS = [
  'users',
  'rides',
  'bookings',
  'verifications',
  'reports',
  'settings',
  'sos_view',
  'sos_sensitive',
  'sos_manage',
];

function parseCliArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq === -1) {
      args[raw.slice(2)] = true;
    } else {
      args[raw.slice(2, eq)] = raw.slice(eq + 1);
    }
  }
  return args;
}

function promptLine(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: process.stdin.isTTY,
    });
    if (hidden && process.stdin.isTTY) {
      const origWrite = rl._writeToOutput;
      rl._writeToOutput = function writeMuted(str) {
        if (str.includes(question)) origWrite.call(rl, question);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function createAdminUser({
  email,
  password,
  name = 'HOGO Administrator',
  phone = '9000000000',
  role = 'admin',
  permissions,
} = {}) {
  const normEmail = String(email || '').trim().toLowerCase();
  if (!normEmail || !normEmail.includes('@')) {
    throw new Error('A valid admin email is required.');
  }
  const passStr = String(password || '');
  if (passStr.length < 10 || passStr.length > 128) {
    throw new Error('Admin password must be between 10 and 128 characters.');
  }
  if (!['admin', 'superadmin'].includes(role)) {
    throw new Error('Admin record role must be "admin" or "superadmin".');
  }

  let shouldCloseDb = false;
  if (mongoose.connection.readyState !== 1) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error('MONGODB_URI is required to run create_admin.');
    }
    await mongoose.connect(uri);
    shouldCloseDb = true;
  }

  try {
    const existing = await User.findOne({ email: normEmail });
    if (existing) {
      throw new Error(`An account with email ${normEmail} already exists.`);
    }

    const hashedPassword = await bcrypt.hash(passStr, 12);
    const sessionSeed = crypto.randomBytes(32).toString('hex');
    const resolvedPerms = Array.isArray(permissions) && permissions.length > 0
      ? permissions
      : (role === 'superadmin' ? [...ALL_ADMIN_PERMISSIONS] : [...LEGACY_ADMIN_MIGRATION_PERMISSIONS]);

    const user = await User.create({
      name: String(name || 'HOGO Administrator').trim(),
      email: normEmail,
      phone: String(phone || '9000000000').trim(),
      password: hashedPassword,
      role: 'admin',
      college: 'Admin HQ',
      kycStatus: 'approved',
      isLoggedIn: false,
      currentSessionSeed: sessionSeed,
    });

    const adminRecord = await Admin.create({
      userId: user._id,
      email: user.email,
      role,
      permissions: resolvedPerms,
      disabled: false,
    });

    return {
      userId: String(user._id),
      adminId: String(adminRecord._id),
      email: user.email,
      role: adminRecord.role,
      permissions: adminRecord.permissions,
    };
  } finally {
    if (shouldCloseDb) {
      await mongoose.connection.close();
    }
  }
}

if (require.main === module) {
  (async () => {
    try {
      const cli = parseCliArgs(process.argv.slice(2));
      const email = cli.email || (await promptLine('Admin email: '));
      const password = cli.password || (await promptLine('Admin password (min 10 chars): ', { hidden: true }));
      const name = cli.name || 'HOGO Administrator';
      const phone = cli.phone || '9000000000';
      const role = cli.role === 'superadmin' ? 'superadmin' : 'admin';
      const permissions = typeof cli.permissions === 'string'
        ? cli.permissions.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;

      const created = await createAdminUser({ email, password, name, phone, role, permissions });
      console.log(JSON.stringify({ status: 'created', ...created }, null, 2));
      process.exit(0);
    } catch (err) {
      console.error('Failed to create admin user:', err.message);
      process.exit(1);
    }
  })();
}

module.exports = { createAdminUser, ALL_ADMIN_PERMISSIONS };
