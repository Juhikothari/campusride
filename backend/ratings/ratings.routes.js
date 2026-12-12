const express = require('express');
const router = express.Router();
const ratingsController = require('./ratings.controller');
const authMiddleware = require('../middleware/auth');

// POST /api/ratings and /api/ratings/add — requires auth
router.post('/', authMiddleware, ratingsController.addRating);
router.post('/add', authMiddleware, ratingsController.addRating);

// GET /api/ratings/my-ratings — get ratings received by current user
router.get('/my-ratings', authMiddleware, (req, res) => {
  req.params.userId = req.user.userId;
  return ratingsController.getUserRatings(req, res);
});

// GET /api/ratings/pending — completed rides still awaiting a rating from current user (seeker or provider)
router.get('/pending', authMiddleware, ratingsController.getPendingRatings);
router.post('/prompt-action', authMiddleware, ratingsController.recordPromptAction);

// GET /api/ratings/ride/:rideId — requires auth (prevents unauthenticated ride scraping)
router.get('/ride/:rideId', authMiddleware, ratingsController.getRideRatings);

// GET /api/ratings/reviewer/:userId — requires auth (prevents unauthenticated commute history scraping)
router.get('/reviewer/:userId', authMiddleware, ratingsController.getRatingsByReviewer);

// GET /api/ratings/:userId — public (no auth required to view ratings)
router.get('/:userId', ratingsController.getUserRatings);

module.exports = router;