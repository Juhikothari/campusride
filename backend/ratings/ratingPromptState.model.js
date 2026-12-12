const mongoose = require('mongoose');

const ratingPromptStateSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    rideId: { type: mongoose.Schema.Types.ObjectId, ref: 'Ride', required: true },
    reviewedUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    action: { type: String, enum: ['later', 'skip'], required: true },
    laterCount: { type: Number, default: 0 },
    snoozedUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

ratingPromptStateSchema.index({ userId: 1, rideId: 1, reviewedUser: 1 }, { unique: true });

module.exports = mongoose.model('RatingPromptState', ratingPromptStateSchema);
