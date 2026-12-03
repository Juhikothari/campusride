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
 * directly in MongoDB, active Socket.IO room memberships are reconciled fail-closed
 * immediately so revoked admins, suspended/blocked users, demoted providers, or cancelled
 * seekers stop receiving private/admin broadcasts right away — and any reconciliation
 * failure evicts and terminates affected sockets fail-closed instead of silently continuing.
 */
function attachSocketReconcileHooks(schema) {
  if (!schema || schema._hogoSocketReconcileHooked) return;
  schema._hogoSocketReconcileHooked = true;

  for (const hookName of RECONCILE_HOOK_METHODS) {
    schema.post(hookName, async function reconcileAfterMutation() {
      if (typeof global.reconcileSocketAuthorizations !== 'function') return;
      try {
        const result = await global.reconcileSocketAuthorizations();
        if (result && result.ok === false) {
          console.error('[Socket Reconcile Hook Fail-Closed]:', {
            hookName,
            failedCount: result.failedCount,
            disconnectedCount: result.disconnectedCount,
            reason: result.reason || 'reconciliation_failed',
          });
        }
      } catch (err) {
        console.error('[Socket Reconcile Hook Error]:', err?.message || err);
        if (typeof global.failCloseAllSockets === 'function') {
          try {
            global.failCloseAllSockets('reconcile_hook_error');
          } catch (_) {}
        }
      }
    });
  }
}

module.exports = {
  attachSocketReconcileHooks,
  RECONCILE_HOOK_METHODS,
};
