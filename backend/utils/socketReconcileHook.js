const RECONCILE_HOOK_METHODS = [
  'save',
  'findOneAndUpdate',
  'updateOne',
  'updateMany',
  'findOneAndDelete',
  'deleteOne',
  'deleteMany',
];

/**
 * Registers post-mutation Mongoose middleware BEFORE mongoose.model() compiles the schema.
 * Whenever an authorization-critical document (User, Admin, Booking, Ride) is mutated
 * directly in MongoDB, active Socket.IO room memberships are reconciled immediately so
 * revoked admins, suspended/blocked users, demoted providers, or cancelled seekers stop
 * receiving private/admin broadcasts right away.
 */
function attachSocketReconcileHooks(schema) {
  if (!schema || schema._hogoSocketReconcileHooked) return;
  schema._hogoSocketReconcileHooked = true;

  for (const hookName of RECONCILE_HOOK_METHODS) {
    schema.post(hookName, async function reconcileAfterMutation() {
      if (typeof global.reconcileSocketAuthorizations !== 'function') return;
      try {
        await global.reconcileSocketAuthorizations();
      } catch (err) {
        console.error('[Socket Reconcile Hook Error]:', err?.message || err);
      }
    });
  }
}

module.exports = {
  attachSocketReconcileHooks,
  RECONCILE_HOOK_METHODS,
};
