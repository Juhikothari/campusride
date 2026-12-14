const { notifyAdmins } = require('../notifications/notifications.helper');
const { validateVehicleNumber } = require('../utils/vehicle');
// backend/users/users.routes.js
const express = require('express');
const router  = express.Router();
const auth    = require('../middleware/auth');
const User    = require('./users.model');
const { sendServerError } = require('../utils/sanitize');
const { isExpiringSignedMediaUrl } = require('../utils/mediaRef');

// ── GET /api/users/profile  — view own full profile ───────────────
router.get('/profile', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId)
      .select('-password -currentSessionSeed');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const PHONE_COOLDOWN_DAYS = 90;
    let phoneChangeCooldownDaysLeft = 0;
    if (user.phoneLastUpdatedAt) {
      const daysSince = (Date.now() - new Date(user.phoneLastUpdatedAt).getTime()) / (1000 * 60 * 60 * 24);
      phoneChangeCooldownDaysLeft = Math.max(0, Math.ceil(PHONE_COOLDOWN_DAYS - daysSince));
    }

    res.json({
      ...user.toObject(),
      canChangePhone: phoneChangeCooldownDaysLeft === 0,
      phoneChangeCooldownDaysLeft,
    });
  } catch (err) {
    sendServerError(res, err);
  }
});

// ── PUT /api/users/profile — update profile (explicit allowlist prevents mass-assignment) ──
router.put('/profile', auth, async (req, res) => {
  try {
    const allowedFields = ['gender', 'emergencyContact', 'usn', 'profilePhoto'];
    const safeUpdates = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) {
        if (key === 'profilePhoto' && typeof req.body[key] === 'string' && isExpiringSignedMediaUrl(req.body[key])) {
          return res.status(400).json({
            message: 'Expiring signed media URLs cannot be stored permanently; store publicId instead.',
            code: 'EXPIRING_MEDIA_URL_FORBIDDEN',
          });
        }
        safeUpdates[key] = req.body[key];
      }
    }

    if (safeUpdates.emergencyContact !== undefined) {
      const ecDigits = String(safeUpdates.emergencyContact || '').replace(/\D/g, '');
      safeUpdates.emergencyContact = ecDigits.length >= 10 ? ecDigits.slice(-10) : ecDigits;
      if (safeUpdates.emergencyContact && !/^\d{10}$/.test(safeUpdates.emergencyContact)) {
        return res.status(400).json({ message: 'Emergency contact must be a valid 10-digit number.' });
      }
      const existingUser = await User.findById(req.user.userId).select('emergencyContacts');
      if (existingUser && Array.isArray(existingUser.emergencyContacts) && existingUser.emergencyContacts.length > 0) {
        const ecTail = safeUpdates.emergencyContact;
        safeUpdates.emergencyContacts = existingUser.emergencyContacts.map((c) => {
          const obj = c.toObject ? c.toObject() : { ...c };
          const cDigits = String(obj.phone || '').replace(/\D/g, '');
          const cTail = cDigits.length >= 10 ? cDigits.slice(-10) : cDigits;
          return {
            ...obj,
            isPrimary: Boolean(ecTail && cTail === ecTail),
          };
        });
      }
    }

    if (Object.keys(safeUpdates).length === 0) {
      return res.status(400).json({ message: 'No editable profile fields provided' });
    }

    const user = await User.findByIdAndUpdate(
      req.user.userId,
      { $set: safeUpdates },
      { returnDocument: 'after', runValidators: true }
    ).select('-password -currentSessionSeed -kycDocuments');

    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (err) {
    sendServerError(res, err);
  }
});

// ── PUT /api/users/profile/phone  — update phone (90-day throttle) ─
router.put('/profile/phone', auth, async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone || !/^\d{10}$/.test(phone.replace(/\s/g, ''))) {
      return res.status(400).json({ message: 'Please provide a valid 10-digit phone number.' });
    }

    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });

    const PHONE_COOLDOWN_MS = 90 * 24 * 60 * 60 * 1000;
    if (user.phoneLastUpdatedAt) {
      const elapsed = Date.now() - new Date(user.phoneLastUpdatedAt).getTime();
      if (elapsed < PHONE_COOLDOWN_MS) {
        const daysLeft = Math.ceil((PHONE_COOLDOWN_MS - elapsed) / (1000 * 60 * 60 * 24));
        return res.status(429).json({
          message: `You can only update your phone number once every 90 days. Try again in ${daysLeft} day(s).`,
          daysLeft,
        });
      }
    }

    user.phone = phone.replace(/\s/g, '');
    user.phoneLastUpdatedAt = new Date();
    await user.save();

    res.json({ message: 'Phone number updated successfully.', phone: user.phone });
  } catch (err) {
    sendServerError(res, err);
  }
});

// ── PUT /api/users/profile/vehicle  — save/add vehicle details ────────
// Supports single vehicle update and adds to multi-vehicle list with global uniqueness constraint
router.put('/profile/vehicle', auth, async (req, res) => {
  try {
    const { vehicleNumber, vehicleName, vehicleType } = req.body;

    if (!vehicleNumber?.trim()) {
      return res.status(400).json({ message: 'Vehicle registration number is required' });
    }
    if (!vehicleName?.trim()) {
      return res.status(400).json({ message: 'Vehicle name / model is required' });
    }

    const vVal = validateVehicleNumber(vehicleNumber);
    if (!vVal.valid) {
      return res.status(400).json({ message: vVal.reason });
    }
    const vn = vVal.normalized;

    // Check if vehicle number is already registered with another account
    const conflict = await User.findOne({
      _id: { $ne: req.user.userId },
      $or: [
        { 'vehicles.vehicleNumber': vn },
        { 'kycDocuments.vehicleNumber': vn }
      ]
    }).select('_id name email');

    if (conflict) {
      return res.status(409).json({
        message: 'This vehicle number is already registered with another account.',
        code: 'VEHICLE_ALREADY_REGISTERED'
      });
    }

    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ message: 'User not found' });

    // Merge into existing kycDocuments
    user.kycDocuments = {
      ...(user.kycDocuments || {}),
      vehicleNumber: vn,
      vehicleName:   vehicleName.trim(),
      vehicleType:   vehicleType || 'car',
      vehicleStatus: 'pending',
      vehicleSubmittedAt: new Date(),
    };
    if (user.kycStatus !== 'approved') {
      user.kycStatus = 'pending';
    }

    if (!user.vehicles) user.vehicles = [];
    const existingIndex = user.vehicles.findIndex(v => v.vehicleNumber === vn);
    if (existingIndex >= 0) {
      user.vehicles[existingIndex].vehicleName = vehicleName.trim();
      if (vehicleType) user.vehicles[existingIndex].vehicleType = vehicleType;
      user.vehicles[existingIndex].status = 'pending';
    } else {
      user.vehicles.push({
        vehicleNumber: vn,
        vehicleName: vehicleName.trim(),
        vehicleType: vehicleType || 'car',
        status: 'pending',
        isDefault: user.vehicles.length === 0,
      });
    }

    try {
      await user.save();
    } catch (saveErr) {
      if (saveErr.code === 11000 || (saveErr.message && saveErr.message.includes('duplicate key'))) {
        return res.status(409).json({
          message: 'This vehicle number is already registered with another account.',
          code: 'VEHICLE_ALREADY_REGISTERED'
        });
      }
      throw saveErr;
    }

    // Notify administrators of new vehicle submission for 24-hr review
    notifyAdmins({
      title: '🚗 New Vehicle Added for Verification',
      message: `${user.name || 'User'} (${user.college || 'Campus'}) added vehicle ${vn} (${vehicleName.trim()}) for 24-hr review.`,
      type: 'vehicle_submission',
      data: {
        userId: user._id,
        vehicleNumber: vn,
        vehicleName: vehicleName.trim(),
        vehicleType: vehicleType || 'car',
      },
      priority: 'high',
    }).catch(e => console.log('Admin vehicle notif error:', e));

    res.json({
      message: 'Vehicle submitted for admin review. Verification will be done in 24 hrs.',
      vehicleNumber: vn,
      vehicleName: vehicleName.trim(),
      vehicleStatus: 'pending',
      vehicles: user.vehicles,
    });
  } catch (err) {
    if (err.code === 11000 || (err.message && err.message.includes('duplicate key'))) {
      return res.status(409).json({
        message: 'This vehicle number is already registered with another account.',
        code: 'VEHICLE_ALREADY_REGISTERED'
      });
    }
    sendServerError(res, err);
  }
});

// ── GET /api/users/profile/vehicles — get user's registered vehicles ──
router.get('/profile/vehicles', auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select('vehicles kycDocuments');
    if (!user) return res.status(404).json({ message: 'User not found' });

    let list = user.vehicles || [];
    if (list.length === 0 && user.kycDocuments?.vehicleNumber) {
      list = [{
        vehicleNumber: user.kycDocuments.vehicleNumber,
        vehicleName: user.kycDocuments.vehicleName || 'My Vehicle',
        vehicleType: user.kycDocuments.vehicleType || 'car',
        status: user.kycDocuments.vehicleStatus || 'pending',
        isDefault: true,
      }];
    }

    res.json(list);
  } catch (err) {
    sendServerError(res, err);
  }
});

const Booking = require('../bookings/bookings.model');
const Ride = require('../rides/rides.model');

// Check if requesting user shares an active ride with target user
async function checkRideCoParticipation(userId1, userId2) {
  if (!userId1 || !userId2 || userId1.toString() === userId2.toString()) return false;

  // Case 1: user1 is provider, user2 is accepted seeker on active ride
  const asProviderBooking = await Booking.findOne({
    seekerId: userId2,
    status: { $in: ['accepted', 'completed'] }
  });
  if (asProviderBooking) {
    const ride = await Ride.exists({
      _id: asProviderBooking.rideId,
      providerId: userId1,
      status: { $in: ['active', 'in-progress', 'pending'] }
    });
    if (ride) return true;
  }

  // Case 2: user2 is provider, user1 is accepted seeker on active ride
  const asSeekerBooking = await Booking.findOne({
    seekerId: userId1,
    status: { $in: ['accepted', 'completed'] }
  });
  if (asSeekerBooking) {
    const ride = await Ride.exists({
      _id: asSeekerBooking.rideId,
      providerId: userId2,
      status: { $in: ['active', 'in-progress', 'pending'] }
    });
    if (ride) return true;
  }

  // Case 3: Both are accepted seekers on the same active ride
  const user1Bookings = await Booking.find({
    seekerId: userId1,
    status: { $in: ['accepted', 'completed'] }
  }).select('rideId');

  if (user1Bookings.length > 0) {
    const rideIds = user1Bookings.map(b => b.rideId);
    const coBooking = await Booking.exists({
      rideId: { $in: rideIds },
      seekerId: userId2,
      status: { $in: ['accepted', 'completed'] }
    });
    if (coBooking) return true;
  }

  return false;
}

// ── GET /api/users/:id  — field-level privacy protected profile ─
router.get('/:id', auth, async (req, res) => {
  try {
    const targetUserId = req.params.id;
    const requesterId = req.user.userId;

    const user = await User.findById(targetUserId)
      .select('-password -currentSessionSeed');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const isSelf = requesterId.toString() === targetUserId.toString();
    const isAdmin = req.user.role === 'admin';

    // 1. Self or Admin gets full permitted profile
    if (isSelf || isAdmin) {
      return res.json(user);
    }

    // 2. Check if ride co-participant
    const isCoParticipant = await checkRideCoParticipation(requesterId, targetUserId);
    if (isCoParticipant) {
      // Return coordination fields necessary for campus safety: name, avatar, college, role, USN, gender
      // Strictly excludes personal phone number, email, and KYC documents
      return res.json({
        _id: user._id,
        name: user.name,
        profilePhoto: user.profilePhoto,
        college: user.college,
        role: user.role,
        usn: user.usn,
        gender: user.gender,
        kycStatus: user.kycStatus,
        createdAt: user.createdAt,
        isRideParticipant: true
      });
    }

    // 3. Unrelated user: Strictly minimal public information
    // Exclude phone, email, USN, gender, KYC documents, emergency contacts
    return res.json({
      _id: user._id,
      name: user.name,
      profilePhoto: user.profilePhoto,
      college: user.college,
      role: user.role,
      kycStatus: user.kycStatus,
      createdAt: user.createdAt
    });
  } catch (err) {
    sendServerError(res, err);
  }
});

module.exports = router;
