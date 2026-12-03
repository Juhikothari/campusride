// backend/notifications/notifications.routes.js
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const Notification = require('./notifications.model');
const { sendServerError } = require('../utils/sanitize');

// Get my notifications (supports both / and /my)
const getMyNotificationsHandler = async (req, res) => {
  try {
    const { limit = 20, unreadOnly = false } = req.query;
    
    const query = { userId: req.user.userId };
    if (unreadOnly === 'true') {
      query.readAt = null;
    }
    
    const notifications = await Notification.find(query)
      .sort({ createdAt: -1 })
      .limit(parseInt(limit));
    
    const unreadCount = await Notification.countDocuments({
      userId: req.user.userId,
      readAt: null
    });
    
    res.json({
      notifications,
      unreadCount
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

router.get('/', auth, getMyNotificationsHandler);
router.get('/my', auth, getMyNotificationsHandler);

// Mark as read
router.put('/:id/read', auth, async (req, res) => {
  try {
    const notification = await Notification.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.userId },
      { readAt: new Date() },
      { new: true }
    );
    
    if (!notification) {
      return res.status(404).json({ message: 'Notification not found' });
    }
    
    res.json(notification);
  } catch (error) {
    sendServerError(res, error);
  }
});

// Mark all as read
router.put('/read-all', auth, async (req, res) => {
  try {
    await Notification.updateMany(
      { userId: req.user.userId, readAt: null },
      { readAt: new Date() }
    );
    res.json({ message: 'All notifications marked as read' });
  } catch (error) {
    sendServerError(res, error);
  }
});

// Get unread count (for badge)
router.get('/unread-count', auth, async (req, res) => {
  try {
    const count = await Notification.countDocuments({
      userId: req.user.userId,
      readAt: null
    });
    res.json({ unreadCount: count });
  } catch (error) {
    sendServerError(res, error);
  }
});

// Register push notification token (FCM / Expo)
router.post('/register-token', auth, async (req, res) => {
  try {
    const { token, platform } = req.body;
    if (!token) return res.status(400).json({ message: 'Push token required' });
    const User = require('../users/users.model');
    await User.findByIdAndUpdate(req.user.userId, {
      $set: { pushToken: token, pushPlatform: platform || 'expo' }
    });
    res.json({ success: true, message: 'Push token registered successfully' });
  } catch (error) {
    sendServerError(res, error);
  }
});

// Unregister push notification token (on logout or account switch)
router.post('/unregister-token', auth, async (req, res) => {
  try {
    const User = require('../users/users.model');
    await User.findByIdAndUpdate(req.user.userId, {
      $set: { pushToken: null, pushPlatform: null }
    });
    res.json({ success: true, message: 'Push token unregistered successfully' });
  } catch (error) {
    sendServerError(res, error);
  }
});

module.exports = router;