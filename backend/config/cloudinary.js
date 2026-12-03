const cloudinary = require('cloudinary').v2;

function isCloudinaryConfigured(env = process.env) {
  return Boolean(
    env.CLOUDINARY_CLOUD_NAME &&
    env.CLOUDINARY_API_KEY &&
    env.CLOUDINARY_API_SECRET
  );
}

if (isCloudinaryConfigured()) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
} else if (process.env.NODE_ENV !== 'test') {
  console.warn('⚠️ Cloudinary credentials incomplete; authenticated media uploads will fail closed.');
}

cloudinary.isCloudinaryConfigured = isCloudinaryConfigured;

module.exports = cloudinary;