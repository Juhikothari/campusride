// backend/admin/admin.routes.js - Comprehensive Admin Routes
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { isAdmin, isSuperAdmin, requirePermission } = require('./admin.middleware');
const controller = require('./admin.controller');
const rewardsController = require('../rewards/rewards.controller');

// All routes require auth + verified admin role
router.use(auth, isAdmin);

// ── Dashboard Stats ───────────────────────────────────────────────
router.get('/stats', requirePermission('reports', 'users', 'rides'), controller.getStats);

// ── KYC Management ────────────────────────────────────────────────
router.get('/kyc',                 requirePermission('verifications'), controller.getKYCSubmissions);
router.post('/kyc/approve',        requirePermission('verifications'), controller.approveKYC);
router.put('/kyc/:userId/approve', requirePermission('verifications'), controller.approveKYC);
router.post('/kyc/reject',         requirePermission('verifications'), controller.rejectKYC);
router.put('/kyc/:userId/reject',  requirePermission('verifications'), controller.rejectKYC);
router.post('/kyc/revoke',         requirePermission('verifications'), controller.revokeKYC);
router.put('/kyc/:userId/revoke',  requirePermission('verifications'), controller.revokeKYC);
router.put('/kyc/:userId',         requirePermission('verifications'), controller.reviewKYC);

// ── User Management ───────────────────────────────────────────────
router.get('/users',                        requirePermission('users'), controller.getUsers);
router.get('/users/blocked',                requirePermission('users'), controller.getBlockedUsers);
router.get('/users/:id',                    requirePermission('users'), controller.getUserDetail);
router.post('/users/suspend',               requirePermission('users'), controller.suspendUser);
router.put('/users/:id/suspend',            requirePermission('users'), controller.suspendUser);
router.post('/users/warn',                  requirePermission('users'), controller.warnUser);
router.post('/users/:id/warn',              requirePermission('users'), controller.warnUser);
router.put('/users/:id/warn',               requirePermission('users'), controller.warnUser);
router.post('/users/revoke-sanctions',      requirePermission('users'), controller.revokeSanctions);
router.post('/users/:id/revoke-sanctions',  requirePermission('users'), controller.revokeSanctions);
router.put('/users/:id/revoke-sanctions',   requirePermission('users'), controller.revokeSanctions);
router.post('/users/block',                 requirePermission('users'), controller.blockUser);
router.post('/users/:id/block',             requirePermission('users'), controller.blockUser);
router.put('/users/:id/block',              requirePermission('users'), controller.blockUser);
router.post('/users/unblock',               requirePermission('users'), controller.unblockUser);
router.post('/users/:id/unblock',           requirePermission('users'), controller.unblockUser);
router.put('/users/:id/unblock',            requirePermission('users'), controller.unblockUser);
router.delete('/users/:userId',             isSuperAdmin, controller.deleteUser);
router.delete('/users/:id',                 isSuperAdmin, controller.deleteUser);

// ── Ride Management ───────────────────────────────────────────────
router.get('/rides',              requirePermission('rides'), controller.getAllRides);
router.post('/rides/force-cancel',requirePermission('rides'), controller.forceCancelRide);
router.delete('/rides/:id',       isSuperAdmin, controller.deleteRide);

// ── Incident Management ───────────────────────────────────────────
router.get('/incidents',            requirePermission('reports'), controller.getAllIncidents);
router.put('/incidents/:id/status', requirePermission('reports'), controller.updateIncidentStatus);

// ── Broadcast Notifications (Superadmin only) ─────────────────────
router.post('/notifications/broadcast', isSuperAdmin, controller.broadcastNotification);

// ── Audit Logs ────────────────────────────────────────────────────
router.get('/audit-logs', requirePermission('reports'), controller.getAuditLogs);

// ── Settings & Export (Mutation & Export strictly Superadmin only) ──
router.get('/settings',      requirePermission('settings'), controller.getAllSettings);
router.post('/settings',     isSuperAdmin, controller.setSetting);
router.get('/settings/:key', requirePermission('settings'), controller.getSetting);
router.get('/export/:type',  isSuperAdmin, controller.exportData);

// ── College Directory Management ──────────────────────────────────
router.get('/colleges/pending',  requirePermission('rides', 'verifications'), controller.getPendingColleges);
router.post('/colleges/approve', requirePermission('rides', 'verifications'), controller.approveCollege);
router.post('/colleges/add',     requirePermission('rides', 'verifications'), controller.addCollege);
router.delete('/colleges/:id',   isSuperAdmin, controller.deleteCollege);

// ── Campus Rewards Management ────────────────────────────────────
router.get('/rewards',        requirePermission('users'), rewardsController.adminListRewards);
router.post('/rewards',       requirePermission('users'), rewardsController.adminCreateReward);
router.delete('/rewards/:id', requirePermission('users'), rewardsController.adminDeleteReward);

module.exports = router;
