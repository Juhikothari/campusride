const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const controller = require('./rewards.controller');

router.get('/my', auth, controller.getMyRewards);
router.post('/:id/claim', auth, controller.claimMyReward);

module.exports = router;
