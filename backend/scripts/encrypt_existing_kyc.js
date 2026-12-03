// backend/scripts/encrypt_existing_kyc.js
// Idempotent at-rest AES-256-GCM migration script for private KYC files.
// Default is --dry-run. Pass --apply (or { dryRun: false }) to encrypt plaintext files on disk.
// Verifies decrypt + plaintext SHA-256 match before replacing any plaintext file.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

try {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
} catch {}

const KycDocument = require('../kyc/kycDocument.model');
const {
  validateKycEncryptionConfig,
  isEncryptedKycBuffer,
  encryptKycBuffer,
  decryptKycBuffer,
} = require('../utils/kycCrypto');

function getDefaultStorageDir() {
  if (process.env.KYC_STORAGE_DIR) return path.resolve(process.env.KYC_STORAGE_DIR);
  if (fs.existsSync('/data/uploads/kyc_private')) return '/data/uploads/kyc_private';
  return path.resolve(__dirname, '../uploads/kyc_private');
}

async function encryptExistingKycFiles({
  dryRun = true,
  storageDir = null,
  env = process.env,
} = {}) {
  validateKycEncryptionConfig(env);

  const targetDir = storageDir ? path.resolve(storageDir) : getDefaultStorageDir();
  if (!fs.existsSync(targetDir)) {
    return {
      dryRun: Boolean(dryRun),
      storageDir: targetDir,
      totalFiles: 0,
      alreadyEncryptedCount: 0,
      plaintextFoundCount: 0,
      encryptedCount: 0,
      failedCount: 0,
      files: [],
    };
  }

  let shouldCloseDb = false;
  if (mongoose.connection.readyState !== 1 && process.env.MONGODB_URI) {
    await mongoose.connect(process.env.MONGODB_URI);
    shouldCloseDb = true;
  }

  try {
    const entries = fs.readdirSync(targetDir).filter((name) => {
      const full = path.join(targetDir, name);
      return fs.statSync(full).isFile() && !name.endsWith('.enc.tmp');
    });

    const summary = {
      dryRun: Boolean(dryRun),
      storageDir: targetDir,
      totalFiles: entries.length,
      alreadyEncryptedCount: 0,
      plaintextFoundCount: 0,
      encryptedCount: 0,
      failedCount: 0,
      files: [],
    };

    for (const filename of entries) {
      const filePath = path.join(targetDir, filename);
      const rawBuf = fs.readFileSync(filePath);

      if (isEncryptedKycBuffer(rawBuf)) {
        try {
          const decrypted = decryptKycBuffer(rawBuf, env);
          const plainSha = crypto.createHash('sha256').update(decrypted).digest('hex');
          if (mongoose.connection.readyState === 1) {
            const doc = await KycDocument.findOne({ filename }).select('sha256').lean();
            if (doc && doc.sha256 && doc.sha256 !== plainSha) {
              throw new Error(`SHA-256 mismatch for encrypted file ${filename}`);
            }
          }
          summary.alreadyEncryptedCount++;
          summary.files.push({ filename, status: 'already_encrypted' });
          continue;
        } catch (err) {
          summary.failedCount++;
          summary.files.push({ filename, status: 'error', reason: err.message });
          continue;
        }
      }

      summary.plaintextFoundCount++;
      const expectedSha = crypto.createHash('sha256').update(rawBuf).digest('hex');

      if (mongoose.connection.readyState === 1) {
        const doc = await KycDocument.findOne({ filename }).select('sha256').lean();
        if (doc && doc.sha256 && doc.sha256 !== expectedSha) {
          summary.failedCount++;
          summary.files.push({ filename, status: 'error', reason: 'Plaintext SHA-256 does not match KycDocument registry' });
          continue;
        }
      }

      if (dryRun) {
        summary.files.push({ filename, status: 'needs_encryption', sha256: expectedSha });
        continue;
      }

      // Encrypt -> verify decrypt + sha256 match BEFORE replacing plaintext on disk
      const encryptedBuf = encryptKycBuffer(rawBuf, env);
      const verifyPlain = decryptKycBuffer(encryptedBuf, env);
      const verifySha = crypto.createHash('sha256').update(verifyPlain).digest('hex');
      if (verifySha !== expectedSha || !verifyPlain.equals(rawBuf)) {
        throw new Error(`Round-trip verification failed for ${filename}; plaintext preserved.`);
      }

      const tmpPath = `${filePath}.${process.pid}.enc.tmp`;
      fs.writeFileSync(tmpPath, encryptedBuf, { mode: 0o600 });

      const writtenBuf = fs.readFileSync(tmpPath);
      const verifyWritten = decryptKycBuffer(writtenBuf, env);
      const verifyWrittenSha = crypto.createHash('sha256').update(verifyWritten).digest('hex');
      if (verifyWrittenSha !== expectedSha) {
        try { fs.unlinkSync(tmpPath); } catch {}
        throw new Error(`Disk round-trip verification failed for ${filename}; plaintext preserved.`);
      }

      fs.renameSync(tmpPath, filePath);
      summary.encryptedCount++;
      summary.files.push({ filename, status: 'encrypted', sha256: expectedSha });
    }

    return summary;
  } finally {
    if (shouldCloseDb) {
      await mongoose.connection.close();
    }
  }
}

if (require.main === module) {
  const apply = process.argv.includes('--apply');
  encryptExistingKycFiles({ dryRun: !apply })
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
      process.exit(summary.failedCount > 0 ? 1 : 0);
    })
    .catch((err) => {
      console.error('encrypt_existing_kyc failed:', err.message);
      process.exit(1);
    });
}

module.exports = { encryptExistingKycFiles };
