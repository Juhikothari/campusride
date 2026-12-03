// backend/community/community.routes.js
const express = require('express');
const router  = express.Router();
const auth    = require('../middleware/auth');
const { sendServerError } = require('../utils/sanitize');
const {
  getPosts, createPost, toggleLike, addReply, deleteReply, deletePost, toggleJoinWalk,
} = require('./community.controller');

router.get('/',               auth, getPosts);
router.get('/posts',          auth, getPosts);
router.post('/',              auth, createPost);
router.post('/posts',         auth, createPost);
router.patch('/:id/like',     auth, toggleLike);
router.post('/:id/like',      auth, toggleLike);
router.post('/posts/:id/like',auth, toggleLike);
router.post('/:id/reply',     auth, addReply);
router.post('/posts/:id/reply', auth, addReply);
router.delete('/:id/reply/:replyId', auth, deleteReply);
router.delete('/posts/:id/reply/:replyId', auth, deleteReply);
router.post('/:id/join-walk', auth, toggleJoinWalk);
router.post('/posts/:id/join-walk', auth, toggleJoinWalk);
router.delete('/:id',         auth, deletePost);
router.delete('/posts/:id',   auth, deletePost);

// ── Chat messages (college-scoped) ────────────────────────────────
const handleGetChatMessages = async (req, res) => {
  try {
    const User    = require('../users/users.model');
    const ChatMsg = require('./chatmsg.model');

    const user = await User.findById(req.user.userId).select('college role kycStatus createdAt');
    const userCollegeLower = (user?.college || '').trim().toLowerCase();
    const collegeParam = req.params?.college
      ? decodeURIComponent(req.params.college).trim().toLowerCase()
      : userCollegeLower;
    if (!collegeParam) return res.status(400).json({ message: 'College not found' });

    const isAdmin = user?.role === 'admin' || req.user.role === 'admin';
    if (!isAdmin && collegeParam !== userCollegeLower) {
      return res.status(403).json({ message: 'Access denied: You can only view your own college campus chat.' });
    }
    if (!isAdmin && user?.kycStatus !== 'approved') {
      return res.status(403).json({
        code: 'KYC_REQUIRED',
        message: 'Your KYC must be verified by campus admin before accessing Campus Community Chat.',
      });
    }

    const msgQuery = { college: collegeParam };
    if (!isAdmin && user?.createdAt) {
      msgQuery.createdAt = { $gte: user.createdAt };
    }

    const messages = await ChatMsg
      .find(msgQuery)
      .populate('sender', 'name usn role')
      .sort({ createdAt: 1 })
      .limit(100);

    const result = messages.map(m => {
      const obj = m.toObject();
      const isAnon = !!obj.anonymous;
      return {
        _id: obj._id,
        senderId: isAnon ? null : (obj.sender?._id || obj.sender),
        senderName: isAnon ? 'Anonymous' : (obj.sender?.name || 'User'),
        senderUsn: isAnon ? '' : (obj.sender?.usn || ''),
        college: obj.college,
        message: obj.message,
        anonymous: isAnon,
        fileAttachment: obj.fileAttachment || null,
        createdAt: obj.createdAt,
        ...(isAdmin ? { _adminSenderInfo: `${obj.sender?.name} (${obj.sender?.usn || 'no USN'})` } : {}),
      };
    });

    res.json(result);
  } catch (err) {
    sendServerError(res, err);
  }
};

router.get('/chat/messages', auth, handleGetChatMessages);
router.get('/chat/:college', auth, handleGetChatMessages);

const handlePostChatMessage = async (req, res) => {
  try {
    const User    = require('../users/users.model');
    const ChatMsg = require('./chatmsg.model');

    const { message, anonymous, fileAttachment } = req.body || {};
    const cleanText = typeof message === 'string' ? message.trim() : '';
    const hasFile = Boolean(fileAttachment && typeof fileAttachment === 'object' && fileAttachment.url);
    if (!cleanText && !hasFile) {
      return res.status(400).json({ message: 'Message text or file attachment is required' });
    }

    const user = await User.findById(req.user.userId).select('college name usn role blocked suspended kycStatus');
    const userCollegeLower = (user?.college || '').trim().toLowerCase();
    const collegeParam = req.params?.college
      ? decodeURIComponent(req.params.college).trim().toLowerCase()
      : userCollegeLower;
    if (!user || user.blocked || user.suspended || !userCollegeLower || !collegeParam) {
      return res.status(403).json({ message: 'Unauthorized or college not registered for user' });
    }

    const isAdmin = user.role === 'admin' || req.user.role === 'admin';
    if (!isAdmin && collegeParam !== userCollegeLower) {
      return res.status(403).json({ message: 'Access denied: You can only post in your own college campus chat.' });
    }
    if (!isAdmin && user.kycStatus !== 'approved') {
      return res.status(403).json({
        code: 'KYC_REQUIRED',
        message: 'Your KYC must be verified by campus admin before sending messages in Campus Community Chat.',
      });
    }

    const isAnon = Boolean(anonymous);
    const saved = await ChatMsg.create({
      college:        collegeParam,
      sender:         req.user.userId,
      message:        cleanText,
      anonymous:      isAnon,
      fileAttachment: hasFile ? {
        url:      fileAttachment.url,
        name:     fileAttachment.name,
        size:     fileAttachment.size,
        fileType: fileAttachment.fileType || 'pdf',
      } : undefined,
    });

    const payload = {
      _id:            saved._id,
      senderId:       isAnon ? null : req.user.userId,
      senderName:     isAnon ? 'Anonymous' : (user.name || 'User'),
      senderUsn:      isAnon ? '' : (user.usn || ''),
      college:        user.college,
      message:        cleanText,
      anonymous:      isAnon,
      fileAttachment: saved.fileAttachment || null,
      createdAt:      saved.createdAt.toISOString(),
    };

    try {
      const io = req.app.get('io');
      if (io) {
        const collegeRoom = `college-${collegeParam.replace(/\s+/g, '-')}`;
        io.to(collegeRoom).emit('receive-community-message', payload);
      }
    } catch (_) {}

    return res.status(201).json(payload);
  } catch (err) {
    return sendServerError(res, err);
  }
};

router.post('/chat/messages', auth, handlePostChatMessage);
router.post('/chat/:college', auth, handlePostChatMessage);

const handleDeleteChatMessage = async (req, res) => {
  try {
    const ChatMsg = require('./chatmsg.model');
    const User    = require('../users/users.model');
    const actor = await User.findById(req.user.userId).select('college role kycStatus blocked suspended');
    if (!actor || actor.blocked || actor.suspended) {
      return res.status(403).json({ message: 'Unauthorized account status' });
    }
    const isAdmin = actor.role === 'admin' || req.user.role === 'admin';
    if (!isAdmin && actor.kycStatus !== 'approved') {
      return res.status(403).json({
        code: 'KYC_REQUIRED',
        message: 'Complete your KYC verification to access Campus Community.',
      });
    }
    const msg = await ChatMsg.findById(req.params.id);
    if (!msg) return res.status(404).json({ message: 'Message not found' });
    if (msg.sender.toString() !== req.user.userId && !isAdmin) {
      return res.status(403).json({ message: 'Can only delete your own messages' });
    }
    await msg.deleteOne();
    try {
      const io = req.app.get('io');
      if (io && actor?.college) {
        const collegeRoom = `college-${actor.college.trim().toLowerCase().replace(/\s+/g, '-')}`;
        io.to(collegeRoom).emit('community-message-deleted', { messageId: req.params.id });
      }
    } catch (_) {}
    res.json({ message: 'Deleted' });
  } catch (err) {
    sendServerError(res, err);
  }
};

router.delete('/chat/messages/:id', auth, handleDeleteChatMessage);
router.delete('/chat/:id', auth, handleDeleteChatMessage);

module.exports = router;
