const mongoose = require('mongoose');
const Reward = require('./reward.model');
const User = require('../users/users.model');
const AuditLog = require('../admin/auditLog.model');
const Notification = require('../notifications/notifications.model');
const { sendServerError } = require('../utils/sanitize');

const VALID_REWARD_TYPES = ['voucher', 'points', 'badge', 'perk'];
const VALID_TARGET_TYPES = ['all', 'college', 'user'];

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function serializeRewardForUser(doc, userIdStr) {
  const claimedEntry = Array.isArray(doc.claimedBy)
    ? doc.claimedBy.find((c) => String(c.userId) === String(userIdStr))
    : null;
  return {
    id: doc._id,
    _id: doc._id,
    title: doc.title,
    description: doc.description || '',
    rewardType: doc.rewardType || 'perk',
    valueLabel: doc.valueLabel || '',
    promoCode: doc.promoCode || '',
    icon: doc.icon || '🎁',
    targetType: doc.targetType,
    expiresAt: doc.expiresAt || null,
    createdAt: doc.createdAt,
    claimed: Boolean(claimedEntry),
    claimedAt: claimedEntry ? claimedEntry.claimedAt : null,
  };
}

// ── Admin: Create & assign a reward (user / college / all) ────────
exports.adminCreateReward = async (req, res) => {
  try {
    const {
      title,
      description = '',
      rewardType = 'perk',
      valueLabel = '',
      promoCode = '',
      icon = '🎁',
      targetType = 'user',
      targetUserId = null,
      targetCollege = null,
      expiresInDays = null,
    } = req.body || {};

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle || cleanTitle.length > 100) {
      return res.status(400).json({ message: 'Reward title (1-100 characters) is required.' });
    }

    if (!VALID_REWARD_TYPES.includes(rewardType)) {
      return res.status(400).json({ message: `Invalid rewardType. Allowed: ${VALID_REWARD_TYPES.join(', ')}` });
    }
    if (!VALID_TARGET_TYPES.includes(targetType)) {
      return res.status(400).json({ message: `Invalid targetType. Allowed: ${VALID_TARGET_TYPES.join(', ')}` });
    }

    let resolvedUser = null;
    let cleanCollege = null;

    if (targetType === 'user') {
      if (!targetUserId || !mongoose.Types.ObjectId.isValid(String(targetUserId))) {
        return res.status(400).json({ message: 'Valid targetUserId is required when granting a user reward.' });
      }
      resolvedUser = await User.findById(targetUserId).select('name email role college blocked suspended');
      if (!resolvedUser) {
        return res.status(404).json({ message: 'Target user account not found.' });
      }
      if (resolvedUser.blocked) {
        return res.status(400).json({ message: 'Cannot grant rewards to a blocked user.' });
      }
    } else if (targetType === 'college') {
      cleanCollege = typeof targetCollege === 'string' ? targetCollege.trim() : '';
      if (!cleanCollege) {
        return res.status(400).json({ message: 'Target college name is required for college-wide rewards.' });
      }
    }

    let expiresAt = null;
    if (expiresInDays !== null && expiresInDays !== undefined && expiresInDays !== '') {
      const daysNum = Number(expiresInDays);
      if (!Number.isFinite(daysNum) || daysNum <= 0 || daysNum > 3650) {
        return res.status(400).json({ message: 'expiresInDays must be between 1 and 3650 days.' });
      }
      expiresAt = new Date(Date.now() + daysNum * 24 * 60 * 60 * 1000);
    }

    const adminUser = await User.findById(req.user.userId).select('name').lean();
    const reward = await Reward.create({
      title: cleanTitle,
      description: typeof description === 'string' ? description.trim().slice(0, 400) : '',
      rewardType,
      valueLabel: typeof valueLabel === 'string' ? valueLabel.trim().slice(0, 40) : '',
      promoCode: typeof promoCode === 'string' ? promoCode.trim().slice(0, 40) : '',
      icon: typeof icon === 'string' && icon.trim() ? icon.trim().slice(0, 12) : '🎁',
      targetType,
      targetUserId: resolvedUser ? resolvedUser._id : null,
      targetCollege: cleanCollege,
      createdBy: req.user.userId,
      createdByName: adminUser?.name || 'Hogo Admin',
      expiresAt,
      isActive: true,
    });

    await AuditLog.create({
      action: 'GRANT_REWARD',
      adminId: req.user.userId,
      targetId: resolvedUser ? resolvedUser._id : reward._id,
      meta: {
        rewardId: reward._id,
        title: reward.title,
        targetType,
        targetCollege: cleanCollege,
        valueLabel: reward.valueLabel,
      },
    }).catch(() => {});

    // Notify targeted user(s) in-app and via Socket.IO
    const rewardMsg = `${reward.icon} ${reward.title}${reward.valueLabel ? ` (${reward.valueLabel})` : ''} has been added to your Campus Rewards!`;
    if (resolvedUser) {
      await Notification.create({
        userId: resolvedUser._id,
        title: '🎁 New Campus Reward Unlocked!',
        body: rewardMsg,
        type: 'reward_granted',
        data: { rewardId: reward._id.toString(), screen: 'Rewards' },
      }).catch(() => {});

      if (global.io) {
        global.io.to(`user-${resolvedUser._id.toString()}`).emit('notification', {
          title: '🎁 New Campus Reward Unlocked!',
          body: rewardMsg,
          type: 'reward_granted',
          rewardId: reward._id.toString(),
          targetUserId: resolvedUser._id.toString(),
        });
      }
    } else {
      const userFilter = { blocked: { $ne: true }, role: { $ne: 'admin' } };
      if (targetType === 'college' && cleanCollege) {
        userFilter.college = { $regex: new RegExp(`^${escapeRegex(cleanCollege)}$`, 'i') };
      }
      const recipients = await User.find(userFilter).select('_id').limit(1000).lean();
      if (recipients.length > 0) {
        await Notification.insertMany(
          recipients.map((u) => ({
            userId: u._id,
            title: '🎁 New Campus Reward Available!',
            body: rewardMsg,
            type: 'reward_granted',
            data: { rewardId: reward._id.toString(), screen: 'Rewards' },
          })),
          { ordered: false }
        ).catch(() => {});

        if (global.io) {
          for (const u of recipients) {
            global.io.to(`user-${u._id.toString()}`).emit('notification', {
              title: '🎁 New Campus Reward Available!',
              body: rewardMsg,
              type: 'reward_granted',
              rewardId: reward._id.toString(),
              targetUserId: u._id.toString(),
            });
          }
        }
      }
    }

    res.status(201).json({
      message: 'Reward created and delivered successfully.',
      reward: {
        id: reward._id,
        _id: reward._id,
        title: reward.title,
        description: reward.description,
        rewardType: reward.rewardType,
        valueLabel: reward.valueLabel,
        promoCode: reward.promoCode,
        icon: reward.icon,
        targetType: reward.targetType,
        targetUserId: reward.targetUserId,
        targetCollege: reward.targetCollege,
        expiresAt: reward.expiresAt,
        isActive: reward.isActive,
        claimedCount: 0,
        createdAt: reward.createdAt,
      },
    });
  } catch (err) {
    sendServerError(res, err);
  }
};

// ── Admin: List all rewards ───────────────────────────────────────
exports.adminListRewards = async (req, res) => {
  try {
    const docs = await Reward.find()
      .sort({ createdAt: -1 })
      .limit(200)
      .populate('targetUserId', 'name email college')
      .lean();

    const rewards = docs.map((d) => ({
      id: d._id,
      _id: d._id,
      title: d.title,
      description: d.description || '',
      rewardType: d.rewardType,
      valueLabel: d.valueLabel || '',
      promoCode: d.promoCode || '',
      icon: d.icon || '🎁',
      targetType: d.targetType,
      targetUser: d.targetUserId ? {
        id: d.targetUserId._id,
        name: d.targetUserId.name,
        email: d.targetUserId.email,
        college: d.targetUserId.college,
      } : null,
      targetCollege: d.targetCollege || null,
      expiresAt: d.expiresAt || null,
      isActive: Boolean(d.isActive),
      claimedCount: Array.isArray(d.claimedBy) ? d.claimedBy.length : 0,
      createdByName: d.createdByName || 'Hogo Admin',
      createdAt: d.createdAt,
    }));

    res.json({ rewards });
  } catch (err) {
    sendServerError(res, err);
  }
};

// ── Admin: Remove/Deactivate a reward ─────────────────────────────
exports.adminDeleteReward = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid reward ID.' });
    }

    const deleted = await Reward.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ message: 'Reward not found.' });
    }

    await AuditLog.create({
      action: 'DELETE_REWARD',
      adminId: req.user.userId,
      targetId: deleted._id,
      meta: { title: deleted.title },
    }).catch(() => {});

    res.json({ success: true, message: 'Reward removed.' });
  } catch (err) {
    sendServerError(res, err);
  }
};

// ── Authenticated User: Fetch active rewards visible to my account ─
exports.getMyRewards = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select('college role blocked suspended').lean();
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const now = new Date();
    const audienceFilters = [
      { targetType: 'all' },
      { targetType: 'user', targetUserId: user._id },
    ];
    if (user.college && typeof user.college === 'string' && user.college.trim()) {
      audienceFilters.push({
        targetType: 'college',
        targetCollege: { $regex: new RegExp(`^${escapeRegex(user.college.trim())}$`, 'i') },
      });
    }

    const docs = await Reward.find({
      isActive: true,
      $and: [
        { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
        { $or: audienceFilters },
      ],
    })
      .sort({ createdAt: -1 })
      .lean();

    const rewards = docs.map((d) => serializeRewardForUser(d, req.user.userId));
    res.json({ rewards });
  } catch (err) {
    sendServerError(res, err);
  }
};

// ── Authenticated User: Claim an eligible reward ──────────────────
exports.claimMyReward = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid reward ID.' });
    }

    const user = await User.findById(req.user.userId).select('college blocked suspended').lean();
    if (!user) return res.status(404).json({ message: 'User not found.' });

    const now = new Date();
    const reward = await Reward.findOne({
      _id: id,
      isActive: true,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    });
    if (!reward) {
      return res.status(404).json({ message: 'Reward not found or expired.' });
    }

    const isEligible =
      reward.targetType === 'all' ||
      (reward.targetType === 'user' && String(reward.targetUserId) === String(req.user.userId)) ||
      (reward.targetType === 'college' &&
        user.college &&
        reward.targetCollege &&
        user.college.trim().toLowerCase() === reward.targetCollege.trim().toLowerCase());

    if (!isEligible) {
      return res.status(403).json({ message: 'This reward is not assigned to your account.' });
    }

    const updated = await Reward.findOneAndUpdate(
      { _id: reward._id, 'claimedBy.userId': { $ne: req.user.userId } },
      { $push: { claimedBy: { userId: req.user.userId, claimedAt: now } } },
      { returnDocument: 'after' }
    ).lean();

    const finalDoc = updated || reward.toObject();
    res.json({
      success: true,
      message: updated ? 'Reward claimed!' : 'Reward already claimed.',
      reward: serializeRewardForUser(finalDoc, req.user.userId),
    });
  } catch (err) {
    sendServerError(res, err);
  }
};
