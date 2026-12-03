const mongoose = require('mongoose');

const adminSchema = new mongoose.Schema({
  userId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User',
    required: true,
    unique: true
  },
  email: { type: String, required: true, unique: true },
  role: { 
    type: String, 
    enum: ['admin', 'superadmin'], 
    default: 'admin' 
  },
  permissions: [{
    type: String,
    enum: ['users', 'rides', 'bookings', 'verifications', 'reports', 'settings', 'sos_view', 'sos_sensitive', 'sos_manage']
  }],
  disabled: { type: Boolean, default: false },
  lastLogin: { type: Date },
  createdAt: { type: Date, default: Date.now }
});

const { attachSocketReconcileHooks } = require('../utils/socketReconcileHook');
attachSocketReconcileHooks(adminSchema);

module.exports = mongoose.model('Admin', adminSchema);