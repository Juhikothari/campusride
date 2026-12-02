const mongoose = require('mongoose');

const otpChallengeSchema = new mongoose.Schema(
  {
    // Deterministic lookup key scoped by purpose (e.g. "reg_email_otp:user@college.edu" or "reg_email_verified:<sha256>")
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    purpose: {
      type: String,
      required: true,
      enum: [
        'reset_otp',
        'reset_token',
        'reg_email_otp',
        'reg_email_verified',
        'sos_contact_otp',
      ],
      index: true,
    },
    // Exact normalized email or phone number bound to this challenge/token
    target: {
      type: String,
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // SHA-256 hex digest of the OTP code or verification/reset token
    secretHash: {
      type: String,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    requestCount: {
      type: Number,
      default: 1,
    },
    windowStartAt: {
      type: Date,
      default: Date.now,
    },
    requestedAt: {
      type: Date,
      default: Date.now,
    },
    // Automatically purged by MongoDB TTL monitor; application queries also enforce expiresAt > now
    expiresAt: {
      type: Date,
      required: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: false,
  }
);

otpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
otpChallengeSchema.index({ purpose: 1, target: 1, consumedAt: 1 });

module.exports = mongoose.model('OtpChallenge', otpChallengeSchema);
