const { sendPushToUser } = require('../notifications/push.helper');
// backend/bookings/bookings.controller.js - CORRECTED
const Booking = require('./bookings.model');
const Ride = require('../rides/rides.model');
const User = require('../users/users.model');
const Notification = require('../notifications/notifications.model');

// ================= REQUEST BOOKING (Seeker) =================
exports.requestBooking = async (req, res) => {
  try {
    const { autoCancelStaleRides } = require('../rides/rides.controller');
    await autoCancelStaleRides();

    //const { rideId } = req.body;
    const { rideId, seats } = req.body;
    const seekerId = req.user.userId;

    // Check if ride exists and is active
    const ride = await Ride.findById(rideId).populate('providerId', 'name fcmToken socketId college kycDocuments usn');
    if (!ride) {
      return res.status(404).json({ message: 'Ride not found' });
    }
    if (ride.status !== 'active') {
      return res.status(400).json({ message: 'Ride is not active' });
    }
    if (ride.seatsAvailable < 1) {
      return res.status(400).json({ message: 'No seats available' });
    }

    // Same college check & KYC check for seeker
    const { normalizeCollege } = require('../config/collegeDomains');
const { sendServerError } = require('../utils/sanitize');
    const seeker = await User.findById(seekerId).select('college gender kycStatus role email kycDocuments');
    if (seeker?.college && ride.college) {
      const normSeeker = normalizeCollege(seeker.college);
      const normRide   = normalizeCollege(ride.college);
      if (normSeeker && normRide && normSeeker !== normRide) {
        return res.status(403).json({ message: 'You can only book rides from your own college.' });
      }
    }

    // KYC approval check for seeker
    const kycSt = (seeker?.kycStatus || '').toLowerCase().trim();
    const isApproved =
      kycSt === 'approved' ||
      kycSt === 'not_required' ||
      seeker?.kycDocuments?.vehicleStatus === 'approved' ||
      seeker?.role === 'admin' ||
      (seeker?.email && seeker.email.toLowerCase().includes('admin'));

    if (!isApproved) {
      return res.status(403).json({
        message: 'Your KYC documents must be approved by campus admin before you can book rides.'
      });
    }

    // Women-only ride check
    if (ride.womenOnly && seeker?.gender !== 'female') {
      return res.status(403).json({ message: 'This is a women-only ride.' });
    }

    // Check if user already requested this ride with an active or pending booking
    const existingActiveBooking = await Booking.findOne({
      rideId,
      seekerId,
      status: { $in: ['pending', 'accepted'] }
    });
    if (existingActiveBooking) {
      return res.status(400).json({ message: 'You already requested this ride' });
    }

    // Clean up any previously cancelled or rejected booking for this ride so re-booking is allowed
    await Booking.deleteMany({
      rideId,
      seekerId,
      status: { $in: ['cancelled', 'rejected'] }
    });

    // ── Block seeker if they are currently offering an active/in-progress ride ──
    const activeProviderRide = await Ride.findOne({
      providerId: seekerId,
      status: { $in: ['active', 'in-progress'] }
    });
    if (activeProviderRide) {
      return res.status(400).json({
        code: 'ACTIVE_PROVIDER_RIDE_EXISTS',
        message: 'You have already posted an active ride, so you cannot book a ride at the same time.'
      });
    }

    // ── Block seeker if they already have an active OR pending booking ────────────
    // A seeker can only book 1 active ride at a time
    const existingSeekersBookings = await Booking.find({
      seekerId,
      status: { $in: ['pending', 'accepted'] },
    }).populate('rideId', 'date status');

    const activeBooking = existingSeekersBookings.find(
      (b) => b.rideId && b.rideId.status !== 'completed' && b.rideId.status !== 'cancelled'
    );

    if (activeBooking) {
      return res.status(400).json({
        code: 'ACTIVE_BOOKING_EXISTS',
        message: 'You already have an active or pending booking. Complete or cancel it before booking another ride.',
        bookingId: activeBooking._id,
      });
    }

    // Create booking
    const requestedSeats = Math.max(1, parseInt(seats) || 1);

    // Validate seats
    if (requestedSeats < 1 || requestedSeats > ride.seatsAvailable) {
      return res.status(400).json({ message: `Invalid seat count. Available: ${ride.seatsAvailable}` });
    }

    const cleanPoint = (p) => {
      if (!p || typeof p !== 'object') return null;
      const lat = Number(p.lat != null ? p.lat : (Array.isArray(p.coordinates) ? p.coordinates[1] : (p.latitude != null ? p.latitude : null)));
      const lng = Number(p.lng != null ? p.lng : (Array.isArray(p.coordinates) ? p.coordinates[0] : (p.longitude != null ? p.longitude : null)));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
      const addr = typeof p.address === 'string' ? p.address : (typeof p.label === 'string' ? p.label : (typeof p.text === 'string' ? p.text : ''));
      return {
        type: 'Point',
        coordinates: [lng, lat],
        address: addr.slice(0, 250),
      };
    };
    const seekerPickup = cleanPoint(req.body.pickup);
    const seekerDrop   = cleanPoint(req.body.drop);

    // Calculate distance-based fare for seeker's segment
    let bookingFare = Number(req.body.fare);
    if (!Number.isFinite(bookingFare) || bookingFare <= 0) {
      const pCoords = seekerPickup?.coordinates || ride.pickup?.coordinates;
      const dCoords = seekerDrop?.coordinates || ride.drop?.coordinates;
      if (Array.isArray(pCoords) && Array.isArray(dCoords)) {
        const dLat = (dCoords[1] - pCoords[1]) * Math.PI / 180;
        const dLng = (dCoords[0] - pCoords[0]) * Math.PI / 180;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(pCoords[1] * Math.PI / 180) * Math.cos(dCoords[1] * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
        const distKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        const vt = (ride.vehicleType || 'car').toLowerCase();
        const is2W = vt.includes('bike') || vt.includes('motorcycle') || vt.includes('scooter');
        const base = is2W ? 15 : (vt === 'xuv' ? 25 : (vt === 'suv' ? 22 : 20));
        const perKm = is2W ? 5 : (vt === 'xuv' ? 10 : (vt === 'suv' ? 8.5 : 7));
        bookingFare = distKm <= 1.0 ? base : Math.round(base + (distKm * perKm));
      } else {
        bookingFare = ride.costPerSeat || 30;
      }
    }

// Create booking WITH seats (seat availability is updated ONLY when provider accepts)
const booking = new Booking({
  rideId,
  seekerId,
  seats: requestedSeats,
  fare: bookingFare,
  status: 'pending',
  pickup: seekerPickup || { type: 'Point', coordinates: ride.pickup?.coordinates, address: ride.pickup?.address || '' },
  drop:   seekerDrop   || { type: 'Point', coordinates: ride.drop?.coordinates,   address: ride.drop?.address   || '' },
  pickupCode: String(require('crypto').randomInt(0, 10000)).padStart(4, '0'),
});

await booking.save();
    // ================= PROVIDER NOTIFICATION: New Booking Request =================
    try {
      const providerNotification = new Notification({
        userId: ride.providerId._id,
        userType: 'provider',
        type: 'BOOKING_REQUEST',
        title: '🚗 New Ride Request!',
        body: `A buddy has requested to join your ride from ${ride.pickup?.name || 'pickup'} to ${ride.drop?.name || 'drop'}`,
        data: {
          type: 'BOOKING_REQUEST',
          screen: 'ProviderBookings',
          bookingId: booking._id,
          rideId: ride._id,
          seekerId: seekerId,
          seekerName: req.user.name,
          pickup: ride.pickup,
          drop: ride.drop,
          date: ride.date,
          time: ride.time
        },
        priority: 'high',
        channels: ['in_app', 'socket']
      });
      await providerNotification.save();
      sendPushToUser(ride.providerId._id || ride.providerId, {
        title: '🚗 New Ride Request!',
        body: providerNotification.body,
        data: { type: 'BOOKING_REQUEST', screen: 'ProviderBookings', rideId: String(ride._id), bookingId: String(booking._id) }
      }).catch(() => {});

      // Real-time socket notification
      const io = req.app.get('io');
      if (io) {
        const notifObj = providerNotification.toObject();
        io.to(`provider-${ride.providerId._id}`).to(`user-${ride.providerId._id}`).emit('new-notification', notifObj);
        io.to(`provider-${ride.providerId._id}`).emit('new-booking', {
          notification: notifObj,
          booking: {
            _id: booking._id,
            seeker: {
              _id: seekerId,
              name: req.user.name,
              phone: req.user.phone
            },
            ride: {
              _id: ride._id,
              pickup: ride.pickup,
              drop: ride.drop,
              date: ride.date,
              time: ride.time
            },
            createdAt: booking.createdAt
          }
        });
      }
    } catch (notifError) {
      console.error('Provider notification error:', notifError);
      // Don't fail the booking if notification fails
    }

    // ================= SEEKER ALERT: Low Availability Notification =================
    // If seats remaining is 2 or less, notify other seekers with matching alerts
    if (ride.seatsAvailable <= 2 && ride.seatsAvailable > 0) {
      try {
        const Alert = require('../alerts/alerts.model');
        
        // Find active alerts matching this ride's route
        const matchingAlerts = await Alert.find({
          isActive: true,
          userId: { $ne: seekerId }, // Don't notify the booker
          pickup: {
            $near: {
              $geometry: ride.pickup,
              $maxDistance: 10000 // 10km radius
            }
          },
          date: {
            $gte: new Date(ride.date.setHours(0,0,0,0)),
            $lt: new Date(ride.date.setHours(23,59,59,999))
          }
        }).populate('userId', 'name');

        // Filter by drop distance
        const alertsToNotify = matchingAlerts.filter(alert => {
          if (!alert.drop || !alert.drop.coordinates || !ride.drop?.coordinates) return false;
          
          const R = 6371e3;
          const φ1 = ride.drop.coordinates[1] * Math.PI / 180;
          const φ2 = alert.drop.coordinates[1] * Math.PI / 180;
          const Δφ = (alert.drop.coordinates[1] - ride.drop.coordinates[1]) * Math.PI / 180;
          const Δλ = (alert.drop.coordinates[0] - ride.drop.coordinates[0]) * Math.PI / 180;
          const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
                    Math.cos(φ1) * Math.cos(φ2) *
                    Math.sin(Δλ/2) * Math.sin(Δλ/2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
          const distance = R * c;
          
          return distance <= (alert.dropRadius || 5000);
        });

        // Create urgent notifications
        for (const alert of alertsToNotify) {
          const urgentNotification = new Notification({
            userId: alert.userId._id,
            userType: 'seeker',
            type: 'URGENT_AVAILABILITY',
            title: `🔥 Only ${ride.seatsAvailable} seat${ride.seatsAvailable > 1 ? 's' : ''} left!`,
            body: `Hurry! Ride from ${ride.pickup?.name || 'pickup'} to ${ride.drop?.name || 'drop'} on ${ride.date?.toDateString()} has only ${ride.seatsAvailable} seat${ride.seatsAvailable > 1 ? 's' : ''} remaining.`,
            data: {
              rideId: ride._id,
              remainingSeats: ride.seatsAvailable,
              pickup: ride.pickup,
              drop: ride.drop,
              date: ride.date,
              time: ride.time,
              urgency: 'critical'
            },
            priority: 'critical',
            channels: ['in_app', 'socket'],
            expiresAt: new Date(Date.now() + 3600000) // 1 hour
          });
          await urgentNotification.save();

          // Real-time notification
          const io = req.app.get('io');
          if (io) {
            io.to(`user-${alert.userId._id}`).emit('urgent-availability', {
              notification: urgentNotification.toObject(),
              ride: {
                _id: ride._id,
                pickup: ride.pickup,
                drop: ride.drop,
                date: ride.date,
                time: ride.time,
                seatsAvailable: ride.seatsAvailable,
                price: ride.costPerSeat
              }
            });
          }
        }

        console.log(`[URGENT] Sent ${alertsToNotify.length} low availability notifications`);
      } catch (alertError) {
        console.error('Low availability notification error:', alertError);
        // Don't fail the booking if alert notification fails
      }
    }

    res.status(201).json({
      message: 'Booking requested successfully',
      booking
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

// ================= RESPOND TO BOOKING (Provider) =================
exports.respondBooking = async (req, res) => {
  try {
    const { bookingId, status } = req.body; // status: 'accepted' or 'rejected'
    const providerId = req.user.userId;

    if (!['accepted', 'rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status. Use accepted or rejected' });
    }

    const booking = await Booking.findById(bookingId).populate('rideId').populate('seekerId', 'name');
    if (!booking) {
      return res.status(404).json({ message: 'Booking not found' });
    }

    // Verify the provider owns this ride
    if (booking.rideId.providerId.toString() !== providerId) {
      return res.status(403).json({ message: 'Not authorized to respond to this booking' });
    }

    // Deduct seats when provider accepts (seat availability updates only upon acceptance)
    if (status === 'accepted') {
      const ride = await Ride.findById(booking.rideId._id);
      if (ride) {
        const seatsNeeded = booking.seats || 1;
        if (ride.seatsAvailable < seatsNeeded) {
          return res.status(400).json({ message: `Not enough seats available. Only ${ride.seatsAvailable} seat(s) left.` });
        }
        ride.seatsAvailable = Math.max(0, ride.seatsAvailable - seatsNeeded);
        await ride.save();
      }
    }

    booking.status = status;
    await booking.save();

    // If accepted: cancel ALL other active rides from same provider
    if (status === 'accepted') {
      try {
        const acceptedRide = booking.rideId;
        const rideDate = new Date(acceptedRide.date);
        const dayStart = new Date(rideDate); dayStart.setHours(0,0,0,0);
        const dayEnd   = new Date(rideDate); dayEnd.setHours(23,59,59,999);

        const otherRides = await Ride.find({
          providerId: acceptedRide.providerId,
          _id: { $ne: acceptedRide._id },
          status: 'active',
          date: { $gte: dayStart, $lte: dayEnd },
        });

        console.log(`Auto-cancelling ${otherRides.length} other rides for provider`);

        const io = req.app.get('io');
        for (const otherRide of otherRides) {
          otherRide.status = 'cancelled';
          otherRide.cancelReason = 'Provider already accepted another ride for this time';
          otherRide.cancelledAt = new Date();
          await otherRide.save();

          const pendingBookings = await Booking.find({ rideId: otherRide._id, status: { $in: ['pending','accepted'] } });
          for (const ob of pendingBookings) {
            ob.status = 'cancelled';
            await ob.save();
            if (io) {
              io.to(`user-${ob.seekerId}`).emit('booking-response', {
                booking: { _id: ob._id, status: 'cancelled' },
                notification: { title: '❌ Ride Cancelled', body: 'The provider accepted another booking. Please search for a new ride.' }
              });
            }
          }
        }
      } catch (cancelErr) {
        console.error('Auto-cancel other rides error:', cancelErr.message);
      }

      // ── Also cancel all other pending bookings from this same seeker ──────
      // If seeker has requested multiple rides, accepting one cancels their others
      try {
        const otherSeekerBookings = await Booking.find({
          seekerId: booking.seekerId._id,
          _id: { $ne: bookingId },
          status: 'pending',
        });
        const io = req.app.get('io');
        for (const ob of otherSeekerBookings) {
          ob.status = 'cancelled';
          ob.cancelReason = 'You already have a confirmed booking for this time';
          await ob.save();
          // Restore seat on that ride
          const otherRide = await Ride.findById(ob.rideId);
          if (otherRide) {
            otherRide.seatsAvailable += ob.seats || 1;
            await otherRide.save();
          }
        }
        console.log('Auto-cancelled ' + otherSeekerBookings.length + ' other bookings for seeker');
      } catch (seekerCancelErr) {
        console.error('Seeker auto-cancel error:', seekerCancelErr.message);
      }
    }

    // ================= SEEKER NOTIFICATION: Booking Response =================
    try {
      const seekerNotification = new Notification({
        userId: booking.seekerId._id,
        userType: 'seeker',
        type: status === 'accepted' ? 'BOOKING_CONFIRMED' : 'BOOKING_CANCELLED',
        title: status === 'accepted' ? '✅ Booking Accepted!' : '❌ Booking Declined',
        body: status === 'accepted' 
          ? `Your booking for ${booking.rideId.pickup?.name || 'pickup'} to ${booking.rideId.drop?.name || 'drop'} has been accepted by your buddy.`
          : `Your booking request was declined. ${booking.rideId.seatsAvailable > 0 ? 'Seats are still available - try booking again.' : 'No seats available.'}`,
        data: {
          bookingId: booking._id,
          rideId: booking.rideId._id,
          status: status,
          pickup: booking.rideId.pickup,
          drop: booking.rideId.drop
        },
        priority: status === 'accepted' ? 'high' : 'normal',
        channels: ['in_app', 'socket']
      });
      await seekerNotification.save();
      sendPushToUser(booking.seekerId._id || booking.seekerId, {
        title: seekerNotification.title,
        body: seekerNotification.body,
        data: {
          type: 'BOOKING_CONFIRMED',
          screen: 'MyBookings',
          status: 'accepted',
          rideId: String(booking.rideId?._id || booking.rideId),
          bookingId: String(booking._id),
        }
      }).catch(() => {});

      // Real-time notification to seeker
      const io = req.app.get('io');
      if (io) {
        const notifObj = seekerNotification.toObject();
        io.to(`user-${booking.seekerId._id}`).to(`seeker-${booking.seekerId._id}`).emit('new-notification', notifObj);
        io.to(`user-${booking.seekerId._id}`).emit('booking-response', {
          status: status,
          notification: notifObj,
          booking: {
            _id: booking._id,
            status: status,
            ride: {
              _id: booking.rideId._id,
              pickup: booking.rideId.pickup,
              drop: booking.rideId.drop
            }
          }
        });
      }
    } catch (notifError) {
      console.error('Seeker notification error:', notifError);
    }

    res.json({
      message: `Booking ${status}`,
      booking
    });
  } catch (error) {
    sendServerError(res, error);
  }
};

// ================= GET MY BOOKINGS (Seeker) =================
exports.getMyBookings = async (req, res) => {
  try {
    const { autoCancelStaleRides } = require('../rides/rides.controller');
    await autoCancelStaleRides();
    const bookings = await Booking.find({ seekerId: req.user.userId })
      .populate({
        path: 'rideId',
        select: 'pickup drop date time costPerSeat status vehicleType vehicleName vehicleNumber college womenOnly cancelReason seekerChecklistCompleted seatsAvailable riderReachedSeeker riderReachedSeekerAt',
        populate: {
          path: 'providerId',
          select: 'name phone usn gender kycDocuments rating college',
        }
      })
      .sort({ createdAt: -1 });

    const activeRideIds = [];
    bookings.forEach((b) => {
      const rStatus = b.rideId?.status;
      if (b.rideId?._id && (rStatus === 'active' || rStatus === 'in-progress')) {
        activeRideIds.push(b.rideId._id);
      }
    });

    const latestLocByRideId = new Map();
    if (activeRideIds.length > 0) {
      try {
        const Tracking = require('../tracking/tracking.model');
        const trackingDocs = await Tracking.find({ rideId: { $in: activeRideIds } })
          .select('rideId locations updatedAt')
          .lean();
        trackingDocs.forEach((doc) => {
          const locs = Array.isArray(doc.locations) ? doc.locations : [];
          const last = locs.length > 0 ? locs[locs.length - 1] : null;
          if (last && Number.isFinite(Number(last.lat)) && Number.isFinite(Number(last.lng))) {
            latestLocByRideId.set(String(doc.rideId), {
              lat: Number(last.lat),
              lng: Number(last.lng),
              time: last.time || doc.updatedAt || null,
              source: 'tracking',
            });
          }
        });
      } catch {}
    }

    // Filter out orphaned bookings whose ride document no longer exists, and apply privacy masking
    const sanitized = bookings
      .filter(b => b.rideId && typeof b.rideId === 'object' && b.rideId._id && (b.rideId.pickup || b.rideId.drop))
      .map(b => {
        const bObj = b.toObject();
        const rIdStr = String(bObj.rideId._id);
        const tracked = latestLocByRideId.get(rIdStr);
        if (tracked) {
          bObj.rideId.providerLocation = tracked;
        } else if (
          Array.isArray(bObj.rideId.pickup?.coordinates) &&
          bObj.rideId.pickup.coordinates.length >= 2
        ) {
          const [c0, c1] = bObj.rideId.pickup.coordinates.map(Number);
          if (Number.isFinite(c0) && Number.isFinite(c1)) {
            bObj.rideId.providerLocation = {
              lat: c0 > 50 ? c1 : c0,
              lng: c0 > 50 ? c0 : c1,
              time: null,
              source: 'ride_pickup',
            };
          }
        }
        if (b.status !== 'accepted') {
          if (bObj.rideId && typeof bObj.rideId === 'object') {
            bObj.rideId.vehicleNumber = null;
            if (bObj.rideId.providerId && typeof bObj.rideId.providerId === 'object') {
              bObj.rideId.providerId.phone = null;
              if (bObj.rideId.providerId.kycDocuments) {
                bObj.rideId.providerId.kycDocuments.vehicleNumber = null;
              }
            }
          }
        }
        // Mask provider name with USN
        if (bObj.rideId?.providerId && typeof bObj.rideId.providerId === 'object') {
          bObj.rideId.providerId.name = bObj.rideId.providerId.usn || 'Student Commuter';
        }
        return bObj;
      });

    res.json(sanitized);
  } catch (error) {
    sendServerError(res, error);
  }
};

// ================= GET RIDE REQUESTS (Provider) =================
exports.getRideRequests = async (req, res) => {
  try {
    const { autoCancelStaleRides } = require('../rides/rides.controller');
    await autoCancelStaleRides();
    const providerId = req.user.userId;

    // Get all rides by this provider
    const rides = await Ride.find({ providerId });
    const rideIds = rides.map(r => r._id);

    // Get all accepted+pending bookings for these rides
    const bookings = await Booking.find({ 
      rideId: { $in: rideIds },
      status: { $in: ['pending', 'accepted', 'cancelled'] }
    })
    .populate('rideId', 'pickup drop date time costPerSeat vehicleType vehicleName vehicleNumber college status cancelReason seatsAvailable')
    .populate('seekerId', 'name phone rating usn gender college')
    .sort({ createdAt: -1 });

    // Privacy masking: Only reveal phone after booking is accepted; always show USN; never show name
    const sanitized = bookings.map(b => {
      const bObj = b.toObject();
      if (b.status === 'pending' && bObj.seekerId) {
        bObj.seekerId.phone = null;
      }
      if (bObj.seekerId) {
        const rawUsn = bObj.seekerId.usn && bObj.seekerId.usn.toUpperCase() !== 'STUDENT' ? bObj.seekerId.usn.trim() : null;
        bObj.seekerId.usn = rawUsn ? (rawUsn.length > 3 ? rawUsn.slice(-3).toUpperCase() : rawUsn.toUpperCase()) : 'Buddy';
        bObj.seekerId.name = bObj.seekerId.usn;
      }
      return bObj;
    });

    res.json(sanitized);
  } catch (error) {
    sendServerError(res, error);
  }
};

// ================= GET BOOKINGS FOR SPECIFIC RIDE =================
exports.getBookingsForRide = async (req, res) => {
  try {
    const { rideId } = req.params;
    const providerId = req.user.userId;

    // Verify provider owns this ride
    const ride = await Ride.findById(rideId);
    if (!ride) {
      return res.status(404).json({ message: 'Ride not found' });
    }
    if (ride.providerId.toString() !== providerId) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const bookings = await Booking.find({ rideId })
      .populate('seekerId', 'name phone rating college usn gender')
      .sort({ createdAt: -1 });

    // Privacy masking: Only reveal phone after booking is accepted; always show USN; never show name
    const sanitized = bookings.map(b => {
      const bObj = b.toObject();
      if (b.status === 'pending' && bObj.seekerId) {
        bObj.seekerId.phone = null;
      }
      if (bObj.seekerId) {
        const rawUsn = bObj.seekerId.usn && bObj.seekerId.usn.toUpperCase() !== 'STUDENT' ? bObj.seekerId.usn.trim() : null;
        bObj.seekerId.usn = rawUsn ? (rawUsn.length > 3 ? rawUsn.slice(-3).toUpperCase() : rawUsn.toUpperCase()) : 'Buddy';
        bObj.seekerId.name = bObj.seekerId.usn;
      }
      return bObj;
    });

    res.json(sanitized);
  } catch (error) {
    sendServerError(res, error);
  }
};
// ── Seeker cancels their own booking ────────────────────────────
exports.cancelBooking = async (req, res) => {
  try {
    const { bookingId } = req.params;
    const seekerId = req.user.userId;

    const booking = await Booking.findById(bookingId).populate('rideId');
    if (!booking) return res.status(404).json({ message: 'Booking not found' });
    if (booking.seekerId.toString() !== seekerId) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    if (['cancelled', 'rejected'].includes(booking.status)) {
      return res.status(400).json({ message: 'Booking already cancelled' });
    }

    // Restore seat and remove passenger from ride if accepted
    const rideIdVal = booking.rideId?._id || booking.rideId;
    if (booking.status === 'accepted') {
      const ride = await Ride.findById(rideIdVal);
      if (ride) {
        ride.seatsAvailable = (ride.seatsAvailable || 0) + (booking.seats || 1);
        if (Array.isArray(ride.passengers)) {
          ride.passengers = ride.passengers.filter(p => {
            const pSeeker = p.seeker?._id || p.seeker;
            const pBooking = p.bookingId?._id || p.bookingId;
            return String(pSeeker) !== String(seekerId) && String(pBooking) !== String(bookingId);
          });
        }
        await ride.save();
      }
    }

    const reason = (req.body?.reason || req.query?.reason || 'Seeker cancelled ride').trim();
    booking.status = 'cancelled';
    booking.cancelReason = reason;
    booking.cancelledAt = new Date();
    await booking.save();

    const seekerUser = await User.findById(seekerId).select('usn name');
    const seekerTag = seekerUser?.usn ? `USN ${seekerUser.usn}` : 'A buddy';
    const providerId = booking.rideId?.providerId?._id || booking.rideId?.providerId;

    // Persist notification for provider (post-save hook also dispatches push notification)
    let savedNotif = null;
    if (providerId) {
      savedNotif = await Notification.create({
        userId: providerId,
        userType: 'provider',
        type: 'BOOKING_CANCELLED',
        title: '❌ Booking Cancelled by Buddy',
        body: `${seekerTag} cancelled their booking (${reason}).`,
        priority: 'high',
        data: {
          screen: 'ProviderBookings',
          bookingId: String(booking._id),
          rideId: String(rideIdVal || ''),
          reason,
        },
      }).catch(() => null);
    }

    // Notify provider (both user- and provider- rooms) & active ride room via Socket.IO
    const io = req.app.get('io');
    if (io) {
      const cancelPayload = {
        bookingId: booking._id,
        rideId: rideIdVal,
        seekerId: seekerId,
        recipientId: String(providerId || ''),
        seekerName: seekerTag,
        reason,
      };
      if (providerId) {
        io.to(`user-${providerId}`).emit('booking-cancelled', cancelPayload);
        io.to(`provider-${providerId}`).emit('booking-cancelled', cancelPayload);
        io.to(`user-${providerId}`).emit('active-trip-changed', { rideId: rideIdVal, bookingId: booking._id });
        io.to(`provider-${providerId}`).emit('active-trip-changed', { rideId: rideIdVal, bookingId: booking._id });
        if (savedNotif) {
          io.to(`user-${providerId}`).emit('new-notification', savedNotif);
          io.to(`provider-${providerId}`).emit('new-notification', savedNotif);
        }
      }
      io.to(`user-${seekerId}`).emit('booking-cancelled', cancelPayload);
      if (rideIdVal) {
        io.to(`ride-${rideIdVal}`).emit('booking-cancelled', cancelPayload);
        io.to(`ride-${rideIdVal}`).emit('active-trip-changed', { rideId: rideIdVal, bookingId: booking._id });
      }
      if (typeof global.reconcileSocketAuthorizations === 'function') {
        await global.reconcileSocketAuthorizations({ userIds: [seekerId] });
      }
    }

    res.json({ message: 'Booking cancelled successfully', booking });
  } catch (err) {
    sendServerError(res, err);
  }
};


// ================= SEEKER: get my pickup code =================
// The code is only ever sent to the seeker (never to the provider).
exports.getPickupCode = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.bookingId).select('+pickupCode');
    if (!booking) return res.status(404).json({ message: 'Booking not found' });
    if (String(booking.seekerId) !== String(req.user.userId)) {
      return res.status(403).json({ message: 'Not your booking' });
    }
    if (booking.status !== 'accepted') {
      return res.status(400).json({ message: 'Code is available once the provider accepts your request' });
    }
    res.json({ pickupCode: booking.pickupCode || null, stopStatus: booking.stopStatus });
  } catch (error) {
    res.status(500).json({ message: 'Could not load pickup code' });
  }
};

// ================= PROVIDER: mark a stop done =================
// PUT /api/booking/:bookingId/stop   body: { action: 'pickup' | 'drop', code? }
exports.updateStop = async (req, res) => {
  try {
    const { action, code } = req.body || {};
    if (!['pickup', 'drop'].includes(action)) {
      return res.status(400).json({ message: "action must be 'pickup' or 'drop'" });
    }

    const booking = await Booking.findById(req.params.bookingId).select('+pickupCode +codeAttempts');
    if (!booking) return res.status(404).json({ message: 'Booking not found' });

    const ride = await Ride.findById(booking.rideId);
    if (!ride || String(ride.providerId) !== String(req.user.userId)) {
      return res.status(403).json({ message: 'Only the ride provider can update stops' });
    }
    if (booking.status !== 'accepted') {
      return res.status(400).json({ message: 'Booking is not accepted' });
    }

    let rideStartedNow = false;
    if (action === 'pickup') {
      if (booking.stopStatus !== 'waiting') {
        return res.status(400).json({ message: 'Passenger is already picked up' });
      }
      booking.riderArrived = true;
      booking.riderArrivedAt = booking.riderArrivedAt || new Date();
      booking.stopStatus = 'picked_up';
      booking.pickedUpAt = new Date();
      if (ride.status === 'active') {
        ride.status = 'in-progress';
        ride.startedAt = ride.startedAt || new Date();
        ride.passengerPickedUpAt = ride.passengerPickedUpAt || new Date();
        await ride.save();
        rideStartedNow = true;
      }
    } else {
      if (booking.stopStatus !== 'picked_up') {
        return res.status(400).json({ message: 'Passenger has not been picked up yet' });
      }
      booking.stopStatus = 'dropped';
      booking.droppedAt = new Date();
    }
    await booking.save();

    const io = req.app.get('io');
    if (io) {
      const payload = {
        bookingId: booking._id,
        rideId: booking.rideId,
        seekerId: String(booking.seekerId),
        stopStatus: booking.stopStatus,
        rideStatus: ride.status,
      };
      io.to(`user-${booking.seekerId}`).to(`seeker-${booking.seekerId}`).emit('stop-updated', payload);
      io.to(`ride-${booking.rideId}`).emit('stop-updated', payload);
      if (action === 'pickup') {
        io.to(`user-${booking.seekerId}`).to(`seeker-${booking.seekerId}`).emit('passengerPickedUp', payload);
        io.to(`ride-${booking.rideId}`).emit('passengerPickedUp', payload);
        if (rideStartedNow) {
          io.to(`ride-${booking.rideId}`).emit('rideStarted', {
            rideId: ride._id,
            status: 'in-progress',
            startedAt: ride.startedAt,
          });
        }
      }
    }

    if (action === 'pickup') {
      try {
        const pickupNotif = new Notification({
          userId: booking.seekerId,
          userType: 'seeker',
          type: 'RIDE_STARTED',
          title: '🚀 Trip In Progress',
          body: `Your trip has started! En route to ${booking.drop?.address || ride.drop?.address || 'destination'}.`,
          data: {
            rideId: ride._id,
            bookingId: booking._id,
            stopStatus: booking.stopStatus,
          },
          priority: 'high',
          channels: ['in_app', 'push', 'socket']
        });
        await pickupNotif.save();
        sendPushToUser(booking.seekerId, {
          title: pickupNotif.title,
          body: pickupNotif.body,
          data: { type: 'RIDE_STARTED', screen: 'LiveTracking', rideId: String(ride._id), bookingId: String(booking._id) }
        }).catch(() => {});
        if (io) {
          io.to(`user-${booking.seekerId}`).to(`seeker-${booking.seekerId}`).emit('new-notification', pickupNotif.toObject());
        }
      } catch {}
    }

    res.json({ bookingId: booking._id, stopStatus: booking.stopStatus, rideStatus: ride.status });
  } catch (error) {
    console.error('updateStop error:', error.message);
    res.status(500).json({ message: 'Could not update stop' });
  }
};
