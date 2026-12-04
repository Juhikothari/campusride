// backend/community/community.controller.js
// Scoped per college, supports walk joins with USN, deletes, and replies
const Post = require('./community.model');
const ChatMsg = require('./chatmsg.model');
const User = require('../users/users.model');
const College = require('../colleges/colleges.model');
const { sendServerError } = require('../utils/sanitize');
const { normalizeStoredMediaItem } = require('../utils/mediaRef');
const { resolveAdminAuthorization } = require('../admin/admin.middleware');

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

const getActorAccess = async (userId) => {
  const authCtx = await resolveAdminAuthorization(userId);
  const user = authCtx?.user;
  const isVerifiedAdmin = Boolean(authCtx?.isVerifiedAdmin && authCtx?.isActive);
  const isKycApproved = Boolean(user && authCtx?.isActive && user.kycStatus === 'approved');
  return {
    authCtx,
    user,
    isActive: Boolean(authCtx?.isActive),
    isVerifiedAdmin,
    isKycApproved,
    isAuthorized: Boolean(user && authCtx?.isActive && (isVerifiedAdmin || isKycApproved)),
  };
};

// GET /api/community/colleges — verified admin list of colleges for multi-college community moderation & broadcasting
exports.getCommunityColleges = async (req, res) => {
  try {
    const actor = await getActorAccess(req.user.userId);
    if (!actor.isVerifiedAdmin) {
      return res.status(403).json({
        code: 'ADMIN_REQUIRED',
        message: 'Verified active administrator access required to view all campus communities.',
      });
    }

    const [approvedColleges, userColleges, postColleges, chatColleges] = await Promise.all([
      College.find({ status: 'approved' }).select('name short city').lean(),
      User.distinct('college', { college: { $nin: [null, ''] } }),
      Post.distinct('college', { college: { $nin: [null, '', ALL_COLLEGES_SCOPE] } }),
      ChatMsg.distinct('college', { college: { $nin: [null, '', ALL_COLLEGES_SCOPE] } }),
    ]);

    const collegeMap = new Map();
    const upsertCollege = (rawName, extra = {}) => {
      const display = String(rawName || '').trim();
      if (!display) return;
      const key = display.toLowerCase();
      if (key === ALL_COLLEGES_SCOPE || key === 'all') return;
      if (!collegeMap.has(key)) {
        collegeMap.set(key, {
          key,
          name: display,
          short: extra.short || '',
          city: extra.city || '',
        });
      }
    };

    approvedColleges.forEach((c) => upsertCollege(c.name, { short: c.short, city: c.city }));
    [...userColleges, ...postColleges, ...chatColleges].forEach((name) => upsertCollege(name));

    const colleges = Array.from(collegeMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    res.json({ colleges });
  } catch (err) {
    sendServerError(res, err);
  }
};

// GET /api/community  — list posts for logged-in user's college (+ all-college announcements), or any/all colleges for verified admins
exports.getPosts = async (req, res) => {
  try {
    const actor = await getActorAccess(req.user.userId);
    if (!actor.isActive) {
      return res.status(403).json({ message: 'Account is blocked, suspended, or inactive.' });
    }
    if (!actor.isAuthorized) {
      return res.status(403).json({
        code: 'KYC_REQUIRED',
        message: 'Your KYC must be verified by campus admin before accessing Campus Community.',
      });
    }

    const user = actor.user;
    const normalizedUserCollege = normalizeCollegeSlug(user?.college);
    if (!actor.isVerifiedAdmin && !normalizedUserCollege) {
      return res.status(400).json({ message: 'College not found for user' });
    }

    const requestedCollegeRaw = req.query?.college !== undefined ? String(req.query.college).trim() : '';
    const requestedCollege = normalizeCollegeSlug(requestedCollegeRaw);

    const queryFilter = {};
    if (actor.isVerifiedAdmin) {
      if (requestedCollege && requestedCollege !== 'all') {
        if (requestedCollege === ALL_COLLEGES_SCOPE) {
          queryFilter.college = ALL_COLLEGES_SCOPE;
        } else {
          queryFilter.college = requestedCollege;
        }
      }
      // If omitted or 'all', verified admin sees posts across ALL colleges + __all__ broadcasts
    } else {
      if (requestedCollege && requestedCollege !== 'all' && requestedCollege !== ALL_COLLEGES_SCOPE && requestedCollege !== normalizedUserCollege) {
        return res.status(403).json({
          code: 'COLLEGE_FORBIDDEN',
          message: 'Access denied: You can only view your own college campus community.',
        });
      }
      queryFilter.college = { $in: [normalizedUserCollege, ALL_COLLEGES_SCOPE] };
    }

    // If 'walk' requested, filter to walk only; visible until (scheduledAt || createdAt) + 4 hours
    if (req.query.type === 'walk') {
      queryFilter.type = 'walk';
      const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);
      try {
        await Post.deleteMany({
          type: 'walk',
          $or: [
            { scheduledAt: { $ne: null, $lt: fourHoursAgo } },
            { scheduledAt: null, createdAt: { $lt: fourHoursAgo } },
          ],
        });
      } catch (delErr) {
        console.error('[WalkPurge] Error auto-deleting stale walks:', delErr?.message);
      }
      queryFilter.$or = [
        { scheduledAt: { $gte: fourHoursAgo } },
        { scheduledAt: null, createdAt: { $gte: fourHoursAgo } },
      ];
    } else if (req.query.type !== 'all') {
      queryFilter.type = { $ne: 'walk' };
    }

    const posts = await Post.find(queryFilter)
      .populate('author', 'name college usn role')
      .populate('joinedUsers.userId', 'name college')
      .sort({ createdAt: -1 })
      .limit(120);

    const requesterId = String(req.user.userId);
    const sanitizedPosts = posts.map((p) => {
      const obj = p.toObject();
      if (obj.anonymous && !actor.isVerifiedAdmin) {
        const isAuthor = String(obj.author?._id || obj.author || '') === requesterId;
        if (!isAuthor) {
          obj.author = {
            _id: null,
            name: 'Anonymous',
            usn: '',
            college: obj.college,
          };
        }
      }
      obj.isAllColleges = obj.college === ALL_COLLEGES_SCOPE;
      return obj;
    });

    res.json(sanitizedPosts);
  } catch (err) {
    sendServerError(res, err);
  }
};

// POST /api/community  — create a post, storing college (or '__all__' for verified admin broadcasts)
exports.createPost = async (req, res) => {
  try {
    const { content, type, anonymous, attachments, scheduledAt, college, targetScope } = req.body || {};
    if (!content?.trim() && (!Array.isArray(attachments) || attachments.length === 0)) {
      return res.status(400).json({ message: 'Content is required' });
    }

    const actor = await getActorAccess(req.user.userId);
    if (!actor.isActive) {
      return res.status(403).json({ message: 'Account is blocked, suspended, or inactive.' });
    }
    if (!actor.isAuthorized) {
      return res.status(403).json({
        code: 'KYC_REQUIRED',
        message: 'Your KYC must be verified by campus admin before posting in Campus Community.',
      });
    }

    const user = actor.user;
    const normalizedUserCollege = normalizeCollegeSlug(user?.college);

    let targetCollege = normalizedUserCollege;
    if (actor.isVerifiedAdmin) {
      const requestedTarget = normalizeCollegeSlug(targetScope === 'all' ? ALL_COLLEGES_SCOPE : college);
      targetCollege = requestedTarget || normalizedUserCollege || ALL_COLLEGES_SCOPE;
    } else {
      if (!normalizedUserCollege) {
        return res.status(400).json({ message: 'College not found for user' });
      }
      const attemptedScope = normalizeCollegeSlug(targetScope === 'all' ? ALL_COLLEGES_SCOPE : college);
      if (attemptedScope && attemptedScope !== normalizedUserCollege) {
        return res.status(403).json({
          code: 'ADMIN_REQUIRED',
          message: 'Only verified administrators can post to all colleges or another campus.',
        });
      }
    }

    let cleanType = type || 'tip';
    const allowed = ['tip', 'landmark', 'alert', 'walk', 'general', 'question'];
    if (!allowed.includes(cleanType)) cleanType = 'tip';

    let parsedScheduledAt = null;
    if (cleanType === 'walk' && scheduledAt) {
      const d = new Date(scheduledAt);
      if (!Number.isNaN(d.getTime())) parsedScheduledAt = d;
    }

    const rawAttachments = Array.isArray(attachments) ? attachments.slice(0, 5) : [];
    const safeAttachments = [];
    for (const att of rawAttachments) {
      const normalized = normalizeStoredMediaItem(att, { defaultKind: att?.type === 'pdf' ? 'pdf' : 'image' });
      if (normalized.error) {
        return res.status(400).json({ message: normalized.error, code: normalized.code });
      }
      safeAttachments.push({
        publicId: normalized.value.publicId,
        resourceType: normalized.value.resourceType,
        type: normalized.value.type || (normalized.value.resourceType === 'raw' ? 'pdf' : 'image'),
        name: normalized.value.name || (normalized.value.resourceType === 'raw' ? 'document.pdf' : 'image.jpg'),
      });
    }

    const post = new Post({
      author:      req.user.userId,
      college:     targetCollege,
      content:     (content && content.trim()) ? content.trim() : 'Shared an attachment',
      type:        cleanType,
      anonymous:   !!anonymous,
      attachments: safeAttachments,
      ...(parsedScheduledAt ? { scheduledAt: parsedScheduledAt } : {}),
    });

    await post.save();
    await post.populate('author', 'name college usn role');

    const responseObj = post.toObject();
    responseObj.isAllColleges = responseObj.college === ALL_COLLEGES_SCOPE;

    // Notify target college(s) via socket of new post
    try {
      const io = req.app.get('io');
      if (io) {
        const socketPayload = {
          post: responseObj,
          college: targetCollege,
          isAllColleges: targetCollege === ALL_COLLEGES_SCOPE,
          authorId: responseObj.anonymous ? null : req.user.userId,
        };
        emitToCollegeTarget(io, targetCollege, 'new-community-post', socketPayload);
      }
    } catch (_) {}

    res.status(201).json(responseObj);
  } catch (err) {
    sendServerError(res, err);
  }
};

// POST / PATCH /api/community/:id/like - Track likes with toggle support
exports.toggleLike = async (req, res) => {
  try {
    const actor = await getActorAccess(req.user.userId);
    if (!actor.isAuthorized) {
      return res.status(403).json({ code: 'KYC_REQUIRED', message: 'Your KYC must be verified before interacting in Campus Community.' });
    }
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });

    const userCollege = normalizeCollegeSlug(actor.user?.college);
    if (!actor.isVerifiedAdmin && post.college !== ALL_COLLEGES_SCOPE && post.college !== userCollege) {
      return res.status(403).json({ message: 'Access denied to another campus post' });
    }

    if (!post.likedBy) post.likedBy = [];
    const uid = req.user?.userId || req.user?.id || req.user?._id;
    const userIdStr = (uid || '').toString();
    const existingIdx = post.likedBy.findIndex(id => (id._id || id).toString() === userIdStr);
    let userLiked = false;

    if (existingIdx >= 0) {
      post.likedBy.splice(existingIdx, 1);
      post.likes = Math.max(0, (post.likes || 1) - 1);
      userLiked = false;
    } else {
      if (uid) post.likedBy.push(uid);
      post.likes = (post.likes || 0) + 1;
      userLiked = true;
    }

    await post.save();
    res.json({ likes: post.likes, liked: userLiked, likedBy: post.likedBy });
  } catch (err) {
    sendServerError(res, err);
  }
};

// POST /api/community/:id/reply - Only notifies post author (never the commenter)
exports.addReply = async (req, res) => {
  try {
    const { content, anonymous } = req.body;
    if (!content?.trim()) return res.status(400).json({ message: 'Reply content required' });

    const actor = await getActorAccess(req.user.userId);
    if (!actor.isAuthorized) {
      return res.status(403).json({ code: 'KYC_REQUIRED', message: 'Your KYC must be verified before replying in Campus Community.' });
    }
    const user = actor.user;
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });

    const userCollege = normalizeCollegeSlug(user?.college);
    if (!actor.isVerifiedAdmin && post.college !== ALL_COLLEGES_SCOPE && post.college !== userCollege) {
      return res.status(403).json({ message: 'Access denied to another campus post' });
    }

    post.replies.push({
      authorId:   req.user.userId,
      authorName: user?.name || 'Unknown',
      content:    content.trim(),
      anonymous:  !!anonymous,
      createdAt:  new Date(),
    });
    await post.save();
    await post.populate('author', 'name college usn role');

    // Notify post author and prior commenters
    const authorId = (post.author?._id || post.author || '').toString();
    const currentUserId = (req.user?.userId || req.user?.id || '').toString();
    const replierName = anonymous ? 'Someone' : (user?.name || 'A classmate');
    const snippet = content.trim().length > 60 ? `${content.trim().slice(0, 60)}…` : content.trim();

    const usersToNotify = new Map(); // userId -> { isAuthor: boolean }
    if (authorId && authorId !== currentUserId) {
      usersToNotify.set(authorId, { isAuthor: true });
    }
    (post.replies || []).forEach(r => {
      const commenterId = (r.authorId?._id || r.authorId || '').toString();
      if (commenterId && commenterId !== currentUserId && !usersToNotify.has(commenterId)) {
        usersToNotify.set(commenterId, { isAuthor: false });
      }
    });

    const Notification = require('../notifications/notifications.model');
    const io = req.app.get('io') || global.io;

    for (const [targetUserId, info] of usersToNotify.entries()) {
      const title = info.isAuthor ? '💬 New Reply to Your Post' : '💬 New Reply in Conversation';
      const body = `${replierName} replied: "${snippet}"`;

      try {
        await Notification.create({
          userId: targetUserId,
          userType: 'user',
          type: 'community-reply',
          title,
          body,
          data: { postId: post._id },
          priority: 'medium',
          channels: ['in_app', 'push', 'socket'],
        });
      } catch (notifErr) {
        console.log('[Community] Save notification error:', notifErr.message);
      }

      if (io) {
        const notifPayload = {
          title,
          message: body,
          type: 'community-reply',
          postId: post._id,
          authorId: targetUserId,
          createdAt: new Date(),
        };
        // Emit only community-reply to avoid duplicate notifications on client
        io.to(`user-${targetUserId}`).emit('community-reply', notifPayload);
      }
    }

    res.json(post);
  } catch (err) {
    sendServerError(res, err);
  }
};

// DELETE /api/community/:id/reply/:replyId - Delete comment on post
exports.deleteReply = async (req, res) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });

    const reply = post.replies.id(req.params.replyId);
    if (!reply) return res.status(404).json({ message: 'Comment not found' });

    const actor = await getActorAccess(req.user.userId);
    const currentUserId = (req.user?.userId || req.user?.id || '').toString();
    const isReplyAuthor = (reply.authorId?._id || reply.authorId || '').toString() === currentUserId;
    const isPostAuthor  = (post.author?._id || post.author || '').toString() === currentUserId;
    const isAdmin       = actor.isVerifiedAdmin;

    if (!isReplyAuthor && !isPostAuthor && !isAdmin) {
      return res.status(403).json({ message: 'Not authorized to delete this comment' });
    }

    post.replies.pull(req.params.replyId);
    await post.save();
    await post.populate('author', 'name college usn');
    res.json(post);
  } catch (err) {
    sendServerError(res, err);
  }
};

// POST /api/community/:id/join-walk  — toggle join walk with USN
exports.toggleJoinWalk = async (req, res) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Walk request not found' });
    if (post.type !== 'walk') return res.status(400).json({ message: 'Can only join walk requests' });

    const actor = await getActorAccess(req.user.userId);
    if (!actor.isAuthorized) {
      return res.status(403).json({ code: 'KYC_REQUIRED', message: 'Your KYC must be verified before joining Walk Together.' });
    }
    const user = actor.user;
    const userIdStr = req.user.userId.toString();

    if (!post.joinedUsers) post.joinedUsers = [];
    const existingIndex = post.joinedUsers.findIndex(j => (j.userId?.toString() === userIdStr || j.userId?._id?.toString() === userIdStr));

    let isJoined = false;
    if (existingIndex > -1) {
      post.joinedUsers.splice(existingIndex, 1);
      isJoined = false;
    } else {
      const studentName = user?.name?.trim() || 'Verified Student';
      const studentUsn = user?.usn?.trim() || `STU-${userIdStr.slice(-4).toUpperCase()}`;
      post.joinedUsers.push({
        userId: req.user.userId,
        name: studentName,
        usn: studentUsn,
        joinedAt: new Date(),
      });
      isJoined = true;
    }

    await post.save();
    await post.populate('author', 'name college usn');
    await post.populate('joinedUsers.userId', 'name college');

    // Notify walk post author when someone joins
    const authorId = (post.author?._id || post.author || '').toString();
    if (isJoined && authorId && authorId !== userIdStr) {
      const io = req.app.get('io');
      const studentName = user?.name?.trim() || 'A verified student';
      const notifPayload = {
        title: '🚶 Someone Joined Your Walk Together!',
        message: `${studentName} just joined your walk companion request!`,
        type: 'walk-join',
        postId: post._id,
        createdAt: new Date(),
      };

      // Save notification to DB if model is available
      try {
        const Notification = require('../notifications/notifications.model');
        if (Notification) {
          await Notification.create({
            userId: authorId,
            type: 'WALK_JOIN',
            title: notifPayload.title,
            body: notifPayload.message,
            data: { postId: post._id },
          });
        }
      } catch (e) {
        // notification save is non-blocking
      }

      if (io) {
        io.to(`user-${authorId}`).emit('new-notification', notifPayload);
        io.to(`user-${authorId}`).emit('walk-joined', {
          postId: post._id,
          name: studentName,
          usn: user?.usn?.trim(),
          joinedCount: post.joinedUsers.length,
        });
      }
    }

    res.json({
      post,
      isJoined,
      joinedCount: post.joinedUsers.length,
      joinedUsers: post.joinedUsers,
    });
  } catch (err) {
    sendServerError(res, err);
  }
};

// DELETE /api/community/:id  — delete own post (or verified admin)
exports.deletePost = async (req, res) => {
  try {
    const actor = await getActorAccess(req.user.userId);
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });
    const currentUserId = (req.user?.userId || req.user?.id || '').toString();
    const authorId = (post.author?._id || post.author || '').toString();
    const isOwner = authorId === currentUserId;
    const isAdmin = actor.isVerifiedAdmin;
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: 'You can only delete your own posts' });
    }
    await post.deleteOne();
    res.json({ message: 'Post deleted successfully', postId: req.params.id });
  } catch (err) {
    sendServerError(res, err);
  }
};
