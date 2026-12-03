const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  phone: { type: String, required: true },
  password: { type: String, required: true },
  role: {
    type: String,
    enum: ['provider', 'seeker', 'both', 'admin'],
    required: true
  },
  college: {
    type: String,
    required: function () { return this.role !== 'admin'; }
  },

  // USN — University Seat Number (shown during ride for identity)
  usn: { type: String, default: '' },

  // Gender for safety features
  gender: {
    type: String,
    enum: ['male', 'female', 'other', 'prefer_not_to_say'],
    default: 'prefer_not_to_say'
  },

  // Profile photo (Cloudinary URL)
  profilePhoto: { type: String, default: '' },

  suspended: { type: Boolean, default: false },
  suspendedUntil: { type: Date, default: null },
  suspensionReason: { type: String, default: '' },
  warningsCount: { type: Number, default: 0 },
  warningsHistory: [{
    warningNumber: Number,
    reason: String,
    severity: String,
    incidentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Incident' },
    issuedAt: { type: Date, default: Date.now },
  }],
  kycRejectionReason: { type: String, default: '' },

  // Block user fields
  blocked: { type: Boolean, default: false },
  blockReason: { type: String, default: '' },
  blockedAt: { type: Date },
  blockedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

  // KYC fields
  kycStatus: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'not_submitted', 'not_required'],
    default: 'not_submitted'
  },
  kycDocuments: {
    aadhar: String,
    drivingLicense: String,
    collegeIdCard: String,
    selfie: String,
    vehiclePhoto: String,
    vehicleNumber: String,
    vehicleName: String,
    vehicleType: { type: String, default: 'car' },
    vehicleStatus: { type: String, enum: ['pending', 'approved', 'rejected', 'not_submitted'], default: 'not_submitted' },
    vehicleSubmittedAt: Date,
  },
  // Multi-vehicle support
  vehicles: [{
    vehicleNumber: { type: String, uppercase: true, trim: true },
    vehicleName:   { type: String, trim: true },
    vehicleType:   { type: String, default: 'car' },
    status:        { type: String, enum: ['pending', 'approved', 'rejected'], default: 'approved' },
    isDefault:     { type: Boolean, default: false },
    submittedAt:   { type: Date, default: Date.now }
  }],
  kycSubmittedAt: { type: Date },
  kycVerifiedAt: { type: Date },
  kycRemarks: { type: String },
  kycAuditLogs: [{
    action: { type: String, required: true },
    docType: { type: String },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    timestamp: { type: Date, default: Date.now },
    ip: { type: String },
    notes: { type: String }
  }],

  emergencyContact: { type: String, default: '' },
  emergencyContacts: [{
    name:           { type: String, required: true, trim: true, maxlength: 60 },
    phone:          { type: String, required: true, trim: true },
    relation:       { type: String, default: 'Emergency', trim: true, maxlength: 40 },
    isPrimary:      { type: Boolean, default: false },
    verified:       { type: Boolean, default: false },
    verifiedAt:     { type: Date, default: null },
    consentGiven:   { type: Boolean, default: false },
    consentGivenAt: { type: Date, default: null },
    addedAt:        { type: Date, default: Date.now },
  }],
  pushToken:        { type: String, default: null },
  pushPlatform:     { type: String, default: null },

  // ── Single-device login ─────────────────────────────────────────
  // Rotated on every login. The JWT carries this seed; if it doesn't
  // match the stored value the token is rejected (session replaced).
  currentSessionSeed: { type: String, default: '' },
  activeDeviceId:     { type: String, default: null },
  isLoggedIn:         { type: Boolean, default: false },

  // ── Phone number edit throttle ──────────────────────────────────
  // Users can only update their phone number once every 90 days.
  phoneLastUpdatedAt: { type: Date, default: null },

  // ── Per-account brute-force login lockout ───────────────────────
  failedLoginAttempts: { type: Number, default: 0 },
  lockUntil:           { type: Date, default: null },
  lockoutCount:        { type: Number, default: 0 },

}, { timestamps: true });

// Sparse unique index to guarantee no two accounts share a vehicle registration number
userSchema.index({ 'vehicles.vehicleNumber': 1 }, { unique: true, sparse: true });

const { attachSocketReconcileHooks } = require('../utils/socketReconcileHook');
attachSocketReconcileHooks(userSchema);

module.exports = mongoose.model('User', userSchema);
