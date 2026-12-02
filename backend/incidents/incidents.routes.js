const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { isAdmin, requirePermission } = require('../admin/admin.middleware');
const controller = require('./incidents.controller');

router.post('/report', auth, controller.reportIncident);
router.post('/',       auth, controller.reportIncident);
router.post('/:id/evidence', auth, controller.addEvidence);
router.get('/my', auth, controller.getMyIncidents);

// Admin-only incident oversight routes
router.get('/all', auth, isAdmin, requirePermission('reports'), controller.getAllIncidents);
router.post('/:id/export', auth, isAdmin, requirePermission('reports'), controller.exportIncident);
router.put('/:id/status',  auth, isAdmin, requirePermission('reports'), controller.updateStatus);

module.exports = router;
