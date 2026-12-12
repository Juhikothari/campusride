const mongoose = require('mongoose');

const chatMsgSchema = new mongoose.Schema({
  college:        { type: String, required: true, index: true },
  sender:         { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  message:        { type: String, default: '', maxlength: 500 },
  anonymous:      { type: Boolean, default: false },
  fileAttachment: {
    publicId:     { type: String, default: '' },
    resourceType: { type: String, enum: ['image', 'raw', ''], default: '' },
    url:          { type: String },
    name:         { type: String },
    size:         { type: Number },
    fileType:     { type: String, default: 'pdf' },
  },
  reactions: [{
    emoji:  { type: String, required: true, trim: true, maxlength: 16 },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  }],
}, { timestamps: true });

module.exports = mongoose.model('ChatMsg', chatMsgSchema);
