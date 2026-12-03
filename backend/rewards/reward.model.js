const mongoose = require('mongoose');

const rewardSchema = new mongoose.Schema({
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100,
  },
  description: {
    type: String,
    default: '',
    trim: true,
    maxlength: 400,
  },
  rewardType: {
    type: String,
    enum: ['voucher', 'points', 'badge', 'perk'],
    default: 'perk',
  },
  valueLabel: {
    type: String,
    default: '',
    trim: true,
    maxlength: 40,
  },
  promoCode: {
    type: String,
    default: '',
    trim: true,
    maxlength: 40,
  },
  icon: {
    type: String,
    default: '🎁',
    maxlength: 12,
  },
  targetType: {
    type: String,
    enum: ['all', 'college', 'user'],
    default: 'user',
    index: true,
  },
  targetUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    index: true,
  },
  targetCollege: {
    type: String,
    default: null,
    trim: true,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  createdByName: {
    type: String,
    default: 'Hogo Admin',
  },
  expiresAt: {
    type: Date,
    default: null,
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true,
  },
  claimedBy: [{
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    claimedAt: { type: Date, default: Date.now },
  }],
}, { timestamps: true });

rewardSchema.index({ isActive: 1, targetType: 1, targetUserId: 1 });

module.exports = mongoose.model('Reward', rewardSchema);
