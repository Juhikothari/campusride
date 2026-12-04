const Rating = require('./ratings.model');
const User = require('../users/users.model');
const Notification = require('../notifications/notifications.model');
const Booking = require('../bookings/bookings.model');
const Ride = require('../rides/rides.model');
const { sendServerError } = require('../utils/sanitize');

exports.addRating = async (req, res) => {
  try {
    const { rideId, rating, comment } = req.body;
    const reviewedUser = req.body.reviewedUser || req.body.reviewee;
    const reviewer = req.user.userId;
    if (!rideId) {
      return res.status(400).json({ message: 'rideId is required to submit a ride rating' });
    }

    console.log('📥 addRating called:', { reviewer, reviewedUser, rating, rideId });

    if (!reviewedUser) {
      return res.status(400).json({ message: 'reviewedUser is required' });
    }

    // Prevent self-rating
    if (String(reviewer) === String(reviewedUser)) {
      return res.status(400).json({ message: 'You cannot rate yourself' });
    }

    // Validate rating value
    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ message: 'Rating must be between 1 and 5' });
    }

    if (String(reviewer) === String(reviewedUser)) {
      return res.status(400).json({ message: 'You cannot rate yourself' });
    }

    // Prevent duplicate rating for the same reviewedUser on the same ride
    const existing = await Rating.findOne({ rideId, reviewer, reviewedUser });
    if (existing) {
      return res.status(409).json({ message: 'You have already rated this buddy for this ride' });
    }

    const newRating = new Rating({
      rideId: rideId || undefined,
      reviewer,
      reviewedUser,
      rating,
      comment: comment?.trim() || undefined,
    });

    try {
      await newRating.save();
    } catch (saveErr) {
      if (saveErr?.code === 11000 && String(saveErr?.message || '').includes('rideId_1_reviewer_1')) {
        await Rating.collection.dropIndex('rideId_1_reviewer_1').catch(() => {});
        await Rating.syncIndexes().catch(() => {});
        await newRating.save();
      } else {
        throw saveErr;
      }
    }
    console.log('✅ Rating saved:', newRating._id);

    // Update the reviewed user's aggregate rating — defensive against missing fields
    const user = await User.findById(reviewedUser);
    if (!user) return res.status(404).json({ message: 'User not found' });

    const prevTotal = user.totalRatings || 0;
    const prevAvg   = user.averageRating || 0;
    const newTotal  = prevTotal + 1;
    const newAvg    = ((prevAvg * prevTotal) + Number(rating)) / newTotal;

    await User.findByIdAndUpdate(reviewedUser, {
      totalRatings:  newTotal,
      averageRating: Number(newAvg.toFixed(2)),
    });

    const populated = await Rating.findById(newRating._id).populate('reviewer', 'name');

    // Notify provider/reviewed user about new rating
    try {
      await Notification.create({
        userId: reviewedUser,
        userType: 'provider',
        type: 'rating_received',
        title: '⭐ New rating received',
        body: `${populated?.reviewer?.name || 'A user'} rated your ride ${rating}/5.`,
        data: {
          rideId,
          ratingId: populated?._id,
          rating,
          reviewerId: reviewer,
        },
        channels: ['in_app'],
        priority: 'medium',
      });
    } catch (notifErr) {
      console.error('⚠ Failed to create rating notification:', notifErr.message);
    }

    res.status(201).json({
      message: 'Rating added successfully',
      rating: populated,
    });

  } catch (error) {
    sendServerError(res, error, 'Unable to submit rating', { field: 'error', logLabel: 'addRating error' });
  }
};

exports.getUserRatings = async (req, res) => {
  try {
    const ratings = await Rating.find({ reviewedUser: req.params.userId })
      .populate('reviewer', 'name college')
      .populate('reviewedUser', 'name')
      .sort({ createdAt: -1 });

    res.status(200).json(ratings);

  } catch (error) {
    console.error('getUserRatings error:', error);
    sendServerError(res, error, undefined, { field: 'error' });
  }
};

exports.getRatingsByReviewer = async (req, res) => {
  try {
    const ratings = await Rating.find({ reviewer: req.params.userId })
      .populate('reviewer', 'name college')
      .populate('reviewedUser', 'name')
      .sort({ createdAt: -1 });

    res.status(200).json(ratings);
  } catch (error) {
    console.error('getRatingsByReviewer error:', error);
    sendServerError(res, error, undefined, { field: 'error' });
  }
};

exports.getRideRatings = async (req, res) => {
  try {
    const ratings = await Rating.find({ rideId: req.params.rideId })
      .populate('reviewer', 'name college')
      .populate('reviewedUser', 'name')
      .sort({ createdAt: -1 });

    res.status(200).json(ratings);
  } catch (error) {
    console.error('getRideRatings error:', error);
    sendServerError(res, error, undefined, { field: 'error' });
  }
};

exports.getPendingRatings = async (req, res) => {
  try {
    const userId = String(req.user.userId);
    const formatUsn = (u, fallback) => {
      const raw = u?.usn && u.usn.toUpperCase() !== 'STUDENT' ? u.usn.trim() : '';
      if (!raw) return fallback;
      return `USN ${raw.length > 3 ? raw.slice(-3).toUpperCase() : raw.toUpperCase()}`;
    };

    const [acceptedBookings, completedDriverRides, submittedRatings] = await Promise.all([
      Booking.find({ seekerId: userId, status: 'accepted' })
        .populate({
          path: 'rideId',
          select: '_id status providerId pickup drop date time completedAt updatedAt',
          populate: { path: 'providerId', select: '_id name usn' },
        })
        .sort({ updatedAt: -1 }),
      Ride.find({ providerId: userId, status: 'completed' })
        .select('_id status date time completedAt updatedAt pickup drop')
        .sort({ completedAt: -1, updatedAt: -1 })
        .limit(25),
      Rating.find({ reviewer: userId }).select('rideId reviewedUser'),
    ]);

    const ratedPairSet = new Set(
      submittedRatings.map((r) => `${String(r.rideId)}:${String(r.reviewedUser)}`)
    );

    const pendingRatings = [];
    const seenPairs = new Set();

    // 1. Seeker pending ratings for completed rides OR individually dropped multi-seeker stops (rate the provider/rider)
    for (const b of acceptedBookings) {
      const ride = b?.rideId;
      if (!ride || (ride.status !== 'completed' && b.stopStatus !== 'dropped') || !ride.providerId) continue;
      const providerObj = typeof ride.providerId === 'object' ? ride.providerId : { _id: ride.providerId };
      const rideIdStr = String(ride._id);
      const targetIdStr = String(providerObj._id);
      if (!targetIdStr || targetIdStr === userId) continue;

      const pairKey = `${rideIdStr}:${targetIdStr}`;
      if (ratedPairSet.has(pairKey) || seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const label = formatUsn(providerObj, 'your Rider');
      pendingRatings.push({
        rideId: rideIdStr,
        targetId: targetIdStr,
        targetUser: {
          _id: targetIdStr,
          usn: providerObj.usn || '',
          name: label,
        },
        targetRole: 'driver',
        buddyLabel: label,
        pickupAddress: ride.pickup?.address || ride.pickup?.name || '',
        dropAddress: ride.drop?.address || ride.drop?.name || '',
        completedAt: ride.completedAt || ride.updatedAt || ride.date || b.updatedAt,
      });
    }

    // 2. Provider pending ratings for completed rides (rate each accepted seeker)
    if (completedDriverRides.length > 0) {
      const driverRideIds = completedDriverRides.map((r) => r._id);
      const driverBookings = await Booking.find({ rideId: { $in: driverRideIds }, status: 'accepted' })
        .populate('seekerId', '_id name usn')
        .sort({ createdAt: 1 });
      const rideMap = new Map(completedDriverRides.map((r) => [String(r._id), r]));
      const byRide = new Map();
      for (const db of driverBookings) {
        const rk = String(db.rideId);
        if (!byRide.has(rk)) byRide.set(rk, []);
        byRide.get(rk).push(db);
      }

      for (const [rideIdStr, list] of byRide.entries()) {
        const ride = rideMap.get(rideIdStr);
        list.forEach((db, idx) => {
          const sObj = db?.seekerId && typeof db.seekerId === 'object' ? db.seekerId : null;
          const targetIdStr = sObj?._id ? String(sObj._id) : null;
          if (!targetIdStr || targetIdStr === userId) return;

          const pairKey = `${rideIdStr}:${targetIdStr}`;
          if (ratedPairSet.has(pairKey) || seenPairs.has(pairKey)) return;
          seenPairs.add(pairKey);

          const shortUsn = formatUsn(sObj, `Buddy ${idx + 1}`);
          pendingRatings.push({
            rideId: rideIdStr,
            targetId: targetIdStr,
            targetUser: {
              _id: targetIdStr,
              usn: sObj.usn || '',
              name: shortUsn,
            },
            targetRole: 'buddy',
            buddyLabel: list.length > 1 ? `Seeker ${idx + 1} (${shortUsn})` : shortUsn,
            pickupAddress: ride?.pickup?.address || ride?.pickup?.name || '',
            dropAddress: ride?.drop?.address || ride?.drop?.name || '',
            completedAt: ride?.completedAt || ride?.updatedAt || ride?.date || db.updatedAt,
          });
        });
      }
    }

    pendingRatings.sort((a, b) => new Date(b.completedAt || 0).getTime() - new Date(a.completedAt || 0).getTime());
    res.json({ pendingRatings });
  } catch (error) {
    console.error('getPendingRatings error:', error);
    sendServerError(res, error, undefined, { field: 'error' });
  }
};