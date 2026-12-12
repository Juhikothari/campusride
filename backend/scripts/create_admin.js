// backend/scripts/create_admin.js
// CLI utility to provision an administrator account out-of-band (never via public HTTP API).
// Usage:
//   node scripts/create_admin.js --email admin@hogo.company --name "Hogo Admin" [--phone 9876543210] [--role admin|superadmin] [--permissions users,rides,reports] [--dry-run]
//   (Password MUST be provided via interactive prompt or ADMIN_PASSWORD environment variable; --password CLI flag is disallowed.)

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const path = require('path');
const readline = require('readline');

try {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
} catch {}

const User = require('../users/users.model');
const Admin = require('../admin/admin.model');
const { validatePasswordPolicy } = require('../utils/commonPasswords');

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
const DEFAULT_ADMIN_PERMISSIONS = ['users', 'rides', 'bookings', 'verifications', 'reports'];

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx > -1) {
      args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function promptQuestion(query, { silent = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: Boolean(process.stdin.isTTY),
    });
    if (silent && rl.output) {
      rl._writeToOutput = function writeMasked(strToWrite) {
        if (strToWrite.includes(query)) {
          rl.output.write(query);
        }
      };
    }
    rl.question(query, (answer) => {
      if (silent && rl.output) rl.output.write('\n');
      rl.close();
      resolve(answer);
    });
  });
}

async function generateUniquePlaceholderPhone() {
  for (let i = 0; i < 15; i++) {
    const candidate = `999${crypto.randomInt(1000000, 9999999)}`;
    const exists = await User.exists({ phone: candidate });
    if (!exists) return candidate;
  }
  return `99${String(Date.now()).slice(-8)}`;
}

async function createAdminAccount({
  email,
  password,
  name = 'Hogo Administrator',
  phone = null,
  role = 'admin',
  permissions = null,
  dryRun = false,
} = {}) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Valid administrator email address is required.');
  }
  const pwdCheck = validatePasswordPolicy(password, cleanEmail);
  if (!pwdCheck.valid) {
    throw new Error(pwdCheck.message);
  }

  const normalizedRole = role === 'superadmin' ? 'superadmin' : (role === 'admin' ? 'admin' : null);
  if (!normalizedRole) {
    throw new Error('Admin role must be "admin" or "superadmin".');
  }

  let resolvedPermissions;
  if (Array.isArray(permissions) && permissions.length > 0) {
    resolvedPermissions = permissions
      .map((p) => String(p).trim())
      .filter((p) => ALL_ADMIN_PERMISSIONS.includes(p));
    if (resolvedPermissions.length === 0) {
      throw new Error('No valid admin permissions specified.');
    }
  } else {
    resolvedPermissions = normalizedRole === 'superadmin'
      ? [...ALL_ADMIN_PERMISSIONS]
      : [...DEFAULT_ADMIN_PERMISSIONS];
  }

  let shouldCloseDb = false;
  if (mongoose.connection.readyState !== 1) {
    if (process.env.MONGO_URI && !process.env.MONGODB_URI) {
      throw new Error('MONGO_URI is no longer supported when MONGODB_URI is unset. Set MONGODB_URI instead.');
    }
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('MONGODB_URI is required to run create_admin in production.');
      }
      const connectDB = require('../config/db');
      await connectDB();
    } else {
      await mongoose.connect(uri);
    }
    shouldCloseDb = true;
  }

  try {
    const existing = await User.findOne({ email: cleanEmail });
    if (existing) {
      throw new Error(`A user with email ${cleanEmail} already exists.`);
    }

    let resolvedPhone = typeof phone === 'string' && phone.trim() ? phone.trim() : null;
    if (resolvedPhone && !/^[6-9]\d{9}$/.test(resolvedPhone.replace(/^\+91/, ''))) {
      throw new Error('Provided phone number must be a valid 10-digit Indian mobile number.');
    }
    if (!resolvedPhone) {
      resolvedPhone = dryRun
        ? `999${crypto.randomInt(1000000, 9999999)}`
        : await generateUniquePlaceholderPhone();
    } else {
      const phoneTaken = await User.exists({ phone: resolvedPhone });
      if (phoneTaken) {
        throw new Error(`An account with phone ${resolvedPhone} already exists.`);
      }
    }

    if (dryRun) {
      return {
        dryRun: true,
        email: cleanEmail,
        name: String(name || 'Hogo Administrator').trim(),
        phone: resolvedPhone,
        adminRole: normalizedRole,
        permissions: resolvedPermissions,
      };
    }

    const salt = await bcrypt.genSalt(12);
    const hashedPassword = await bcrypt.hash(password, salt);
    const sessionSeed = crypto.randomBytes(16).toString('hex');

    const user = await User.create({
      name: String(name || 'Hogo Administrator').trim(),
      email: cleanEmail,
      phone: resolvedPhone,
      password: hashedPassword,
      role: 'admin',
      kycStatus: 'approved',
      isLoggedIn: false,
      currentSessionSeed: sessionSeed,
    });

    const adminRecord = await Admin.create({
      userId: user._id,
      email: cleanEmail,
      role: normalizedRole,
      permissions: resolvedPermissions,
      disabled: false,
    });

    return {
      dryRun: false,
      userId: String(user._id),
      adminId: String(adminRecord._id),
      email: user.email,
      phone: user.phone,
      adminRole: adminRecord.role,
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
    const args = parseCliArgs(process.argv.slice(2));
    if (Object.prototype.hasOwnProperty.call(args, 'password')) {
      throw new Error('--password CLI flag has been removed to prevent shell history leakage. Use ADMIN_PASSWORD env var or interactive prompt.');
    }

    const email = args.email || (await promptQuestion('Admin email: '));
    const envPassword = typeof process.env.ADMIN_PASSWORD === 'string' && process.env.ADMIN_PASSWORD
      ? process.env.ADMIN_PASSWORD
      : null;
    const password = envPassword || (await promptQuestion('Admin password (min 10 chars): ', { silent: true }));
    const name = args.name || 'Hogo Administrator';
    const phone = typeof args.phone === 'string' && args.phone.trim() ? args.phone.trim() : null;
    const role = args.role || 'admin';
    const permissions = typeof args.permissions === 'string'
      ? args.permissions.split(',').map((p) => p.trim()).filter(Boolean)
      : null;
    const dryRun = Boolean(args['dry-run']);

    const result = await createAdminAccount({
      email,
      password,
      name,
      phone,
      role,
      permissions,
      dryRun,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  })().catch((err) => {
    console.error('create_admin failed:', err.message);
    process.exit(1);
  });
}

module.exports = {
  createAdminAccount,
  parseCliArgs,
  ALL_ADMIN_PERMISSIONS,
  DEFAULT_ADMIN_PERMISSIONS,
};
