const mongoose = require('mongoose');
const User = require('./users/users.model');
const Admin = require('./admin/admin.model');
require('dotenv').config();

const email = 'admin@hogo.company';
const permissions = [
  'users', 'rides', 'bookings', 'verifications', 'reports',
  'settings', 'sos_view', 'sos_sensitive', 'sos_manage'
];

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is missing');

  await mongoose.connect(process.env.MONGODB_URI);
  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const user = await User.findOne({ email }).session(session);

      if (!user) throw new Error('Existing user was not found. No changes made.');

      if (user.blocked || user.isBlocked || user.suspended) {
        throw new Error('Account is blocked or suspended. No changes made.');
      }

      const existing = await Admin.findOne({
        $or: [{ userId: user._id }, { email }]
      }).session(session);

      if (existing && String(existing.userId) !== String(user._id)) {
        throw new Error('An admin record belongs to a different user. No changes made.');
      }

      console.log(JSON.stringify({
        email: user.email,
        userId: String(user._id),
        currentRole: user.role || '(missing)',
        targetRole: 'admin',
        existingAdminRecord: Boolean(existing),
        permissions
      }, null, 2));

      if (!process.argv.includes('--apply')) {
        console.log('DRY RUN ONLY. No changes made.');
        throw new Error('DRY_RUN_COMPLETE');
      }

      await User.updateOne(
        { _id: user._id },
        { $set: { role: 'admin' } },
        { session, runValidators: true }
      );

      if (existing) {
        await Admin.updateOne(
          { _id: existing._id },
          { $set: {
            email,
            role: 'admin',
            permissions,
            disabled: false
          }},
          { session, runValidators: true }
        );
      } else {
        await Admin.create([{
          userId: user._id,
          email,
          role: 'admin',
          permissions,
          disabled: false
        }], { session });
      }

      console.log('ADMIN PROMOTION APPLIED.');
    });
  } catch (err) {
    if (err.message !== 'DRY_RUN_COMPLETE') throw err;
  } finally {
    await session.endSession();
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error('Operation stopped:', err.message);
  process.exitCode = 1;
});

