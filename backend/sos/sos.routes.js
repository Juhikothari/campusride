const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const auth = require('../middleware/auth');
const { isAdmin, requirePermission } = require('../admin/admin.middleware');
const controller = require('./sos.controller');

// Per-user emergency activation limiter: high enough for real emergencies while preventing flood abuse
const sosActivateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: (req) => `sos-user:${req.user?.userId || 'anon'}`,
  validate: { keyGeneratorIpFallback: false },
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many emergency triggers in a short window. Please dial 112 directly if you need immediate help.' },
});

// Verified Emergency Contacts management (must be declared before /:sosId wildcard)
router.get('/contacts', auth, controller.getEmergencyContacts);
router.post('/contacts', auth, controller.addEmergencyContact);
router.put('/contacts', auth, controller.updateEmergencyContacts);
router.post('/contacts/:contactId/send-otp', auth, controller.sendEmergencyContactOtp);
router.post('/contacts/:contactId/verify', auth, controller.verifyEmergencyContactOtp);
router.patch('/contacts/:contactId/primary', auth, controller.setPrimaryEmergencyContact);
router.delete('/contacts/:contactId', auth, controller.deleteEmergencyContact);

// User SOS routes
router.post('/activate', auth, sosActivateLimiter, controller.activateSOS);
router.post('/trigger', auth, sosActivateLimiter, controller.triggerSOS);
router.get('/ride/:rideId/active', auth, controller.getActiveSOSForRide);

// Public Provider Webhooks (Twilio status callbacks)
router.post('/webhook/twilio', express.urlencoded({ extended: false }), controller.handleTwilioWebhook);

// Admin routes - strictly requires verified Admin record & sos_sensitive permission (must precede /:sosId)
router.get('/admin/all', auth, isAdmin, requirePermission('sos_sensitive'), controller.getAllSOS);

// Parameterized SOS incident routes
router.get('/:sosId/status', auth, controller.getSOSStatus);
router.get('/:sosId', auth, controller.getSOS);
router.post('/:sosId/location', auth, controller.updateSOSLocation);
router.post('/:sosId/acknowledge', auth, controller.acknowledgeSOS);
router.post('/:sosId/resolve', auth, controller.resolveSOS);
router.post('/:sosId/cancel', auth, controller.cancelSOS);

module.exports = router;
