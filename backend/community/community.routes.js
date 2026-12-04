// backend/community/community.routes.js
const express = require('express');
const router  = express.Router();
const auth    = require('../middleware/auth');
const { sendServerError } = require('../utils/sanitize');
const { normalizeStoredMediaItem } = require('../utils/mediaRef');
const { resolveAdminAuthorization } = require('../admin/admin.middleware');
const {
  getPosts, createPost, getCommunityColleges, toggleLike, addReply, deleteReply, deletePost, toggleJoinWalk,
} = require('./community.controller');

const ALL_COLLEGES_SCOPE = '__all__';

const normalizeCollegeSlug = (value) => {
  const clean = String(value || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean === 'all' || clean === '__all__') return ALL_COLLEGES_SCOPE;
  return clean;
};

const toCollegeRoom = (collegeLower) => `college-${String(collegeLower || '').trim().toLowerCase().replace(/\s+/g, '-')}`;

const emitToCollegeTarget = (io, targetCollegeLower, eventName, payload) => {
  if (!io || !targetCollegeLower) return;
  if (targetCollegeLower === ALL_COLLEGES_SCOPE) {
    try {
      const rooms = io.sockets?.adapter?.rooms;
      if (rooms && typeof rooms.forEach === 'function') {
        rooms.forEach((_, roomName) => {
          if (typeof roomName === 'string' && roomName.startsWith('college-')) {
            io.to(roomName).emit(eventName, payload);
          }
        });
      }
      io.to(toCollegeRoom(ALL_COLLEGES_SCOPE)).emit(eventName, payload);
    } catch (_) {}
    return;
  }
  io.to(toCollegeRoom(targetCollegeLower)).emit(eventName, payload);
};

router.get('/colleges',       auth, getCommunityColleges);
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

// ── Chat messages (college-scoped; verified admins may view/message any college or '__all__') ──
const handleGetChatMessages = async (req, res) => {
  try {
    const ChatMsg = require('./chatmsg.model');
    const authCtx = await resolveAdminAuthorization(req.user.userId);
    const user = authCtx?.user;
    if (!user || !authCtx?.isActive) {
      return res.status(403).json({ message: 'Unauthorized account status' });
    }

    const isAdmin = Boolean(authCtx.isVerifiedAdmin);
    const userCollegeLower = normalizeCollegeSlug(user.college);
    const rawParam = req.params?.college
      ? decodeURIComponent(req.params.college)
      : (req.query?.college !== undefined ? String(req.query.college) : '');
    const requestedCollege = normalizeCollegeSlug(rawParam);

    if (!isAdmin && user.kycStatus !== 'approved') {
      return res.status(403).json({
        code: 'KYC_REQUIRED',
        message: 'Your KYC must be verified by campus admin before accessing Campus Community Chat.',
      });
    }

    if (!isAdmin) {
      if (!userCollegeLower) return res.status(400).json({ message: 'College not found' });
      if (requestedCollege && requestedCollege !== ALL_COLLEGES_SCOPE && requestedCollege !== userCollegeLower) {
        return res.status(403).json({ message: 'Access denied: You can only view your own college campus chat.' });
      }
    }

    const msgQuery = {};
    if (isAdmin) {
      if (rawParam && rawParam.trim().toLowerCase() !== 'all') {
        msgQuery.college = requestedCollege;
      }
      // If omitted or 'all', admin retrieves messages across all colleges + __all__
    } else {
      msgQuery.college = { $in: [userCollegeLower, ALL_COLLEGES_SCOPE] };
      if (user.createdAt) {
        msgQuery.createdAt = { $gte: user.createdAt };
      }
    }

    const messages = await ChatMsg
      .find(msgQuery)
      .populate('sender', 'name usn role')
      .sort({ createdAt: 1 })
      .limit(150);

    const result = messages.map(m => {
      const obj = m.toObject();
      const isAnon = !!obj.anonymous;
      return {
        _id: obj._id,
        senderId: isAnon ? null : (obj.sender?._id || obj.sender),
        senderName: isAnon ? 'Anonymous' : (obj.sender?.name || 'User'),
        senderUsn: isAnon ? '' : (obj.sender?.usn || ''),
        college: obj.college,
        isAllColleges: obj.college === ALL_COLLEGES_SCOPE,
        message: obj.message,
        anonymous: isAnon,
        fileAttachment: obj.fileAttachment || null,
        createdAt: obj.createdAt,
        ...(isAdmin ? { _adminSenderInfo: `${obj.sender?.name} (${obj.sender?.usn || obj.sender?.role || 'no USN'})` } : {}),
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
    const ChatMsg = require('./chatmsg.model');
    const authCtx = await resolveAdminAuthorization(req.user.userId);
    const user = authCtx?.user;
    if (!user || !authCtx?.isActive) {
      return res.status(403).json({ message: 'Unauthorized account status' });
    }

    const isAdmin = Boolean(authCtx.isVerifiedAdmin);
    if (!isAdmin && user.kycStatus !== 'approved') {
      return res.status(403).json({
        code: 'KYC_REQUIRED',
        message: 'Your KYC must be verified by campus admin before sending messages in Campus Community Chat.',
      });
    }

    const { message, anonymous, fileAttachment, college, targetScope } = req.body || {};
    const cleanText = typeof message === 'string' ? message.trim() : '';
    const hasFile = Boolean(fileAttachment && typeof fileAttachment === 'object' && (fileAttachment.publicId || fileAttachment.url));
    if (!cleanText && !hasFile) {
      return res.status(400).json({ message: 'Message text or file attachment is required' });
    }

    const userCollegeLower = normalizeCollegeSlug(user.college);
    const rawTarget = req.params?.college
      ? decodeURIComponent(req.params.college)
      : (targetScope === 'all' ? ALL_COLLEGES_SCOPE : college);
    const requestedTarget = normalizeCollegeSlug(rawTarget);

    let targetCollege = userCollegeLower;
    if (isAdmin) {
      targetCollege = requestedTarget || userCollegeLower || ALL_COLLEGES_SCOPE;
    } else {
      if (!userCollegeLower) {
        return res.status(403).json({ message: 'College not registered for user' });
      }
      if (requestedTarget && requestedTarget !== userCollegeLower) {
        return res.status(403).json({ message: 'Access denied: You can only post in your own college campus chat.' });
      }
    }

    let safeFileAttachment;
    if (hasFile) {
      const normalizedFile = normalizeStoredMediaItem(fileAttachment, {
        defaultKind: fileAttachment.fileType === 'image' ? 'image' : 'pdf',
      });
      if (normalizedFile.error) {
        return res.status(400).json({ message: normalizedFile.error, code: normalizedFile.code });
      }
      safeFileAttachment = {
        publicId: normalizedFile.value.publicId,
        resourceType: normalizedFile.value.resourceType,
        name: normalizedFile.value.name || 'Document.pdf',
        size: normalizedFile.value.size || 0,
        fileType: normalizedFile.value.fileType || (normalizedFile.value.resourceType === 'raw' ? 'pdf' : 'image'),
      };
    }

    const isAnon = Boolean(anonymous);
    const saved = await ChatMsg.create({
      college:        targetCollege,
      sender:         req.user.userId,
      message:        cleanText,
      anonymous:      isAnon,
      fileAttachment: safeFileAttachment,
    });

    const payload = {
      _id:            saved._id,
      senderId:       isAnon ? null : req.user.userId,
      senderName:     isAnon ? 'Anonymous' : (user.name || 'User'),
      senderUsn:      isAnon ? '' : (user.usn || ''),
      college:        targetCollege === ALL_COLLEGES_SCOPE ? ALL_COLLEGES_SCOPE : (targetCollege === userCollegeLower ? user.college : targetCollege),
      isAllColleges:  targetCollege === ALL_COLLEGES_SCOPE,
      message:        cleanText,
      anonymous:      isAnon,
      fileAttachment: saved.fileAttachment || null,
      createdAt:      saved.createdAt.toISOString(),
    };

    try {
      const io = req.app.get('io');
      emitToCollegeTarget(io, targetCollege, 'receive-community-message', payload);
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
    const authCtx = await resolveAdminAuthorization(req.user.userId);
    const actor = authCtx?.user;
    if (!actor || !authCtx?.isActive) {
      return res.status(403).json({ message: 'Unauthorized account status' });
    }
    const isAdmin = Boolean(authCtx.isVerifiedAdmin);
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
    const msgCollege = normalizeCollegeSlug(msg.college);
    await msg.deleteOne();
    try {
      const io = req.app.get('io');
      emitToCollegeTarget(io, msgCollege, 'community-message-deleted', { messageId: req.params.id });
    } catch (_) {}
    res.json({ message: 'Deleted' });
  } catch (err) {
    sendServerError(res, err);
  }
};

router.delete('/chat/messages/:id', auth, handleDeleteChatMessage);
router.delete('/chat/:id', auth, handleDeleteChatMessage);

module.exports = router;
