// backend/scripts/backup_restore_kyc.js
// Utility for ciphertext-only backup and restoration testing of the private KYC storage volume.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isEncryptedKycBuffer } = require('../utils/kycCrypto');

const KYC_STORAGE_DIR = process.env.KYC_STORAGE_DIR
  ? path.resolve(process.env.KYC_STORAGE_DIR)
  : (fs.existsSync('/data/uploads/kyc_private')
      ? '/data/uploads/kyc_private'
      : path.resolve(__dirname, '../uploads/kyc_private'));

/**
 * Creates a timestamped directory backup of encrypted KYC ciphertext files only.
 * Refuses to back up plaintext unencrypted files.
 */
function createKycBackup(targetBackupDir, sourceDir = KYC_STORAGE_DIR) {
  const srcRoot = path.resolve(sourceDir);
  if (!fs.existsSync(srcRoot)) {
    throw new Error(`Source KYC directory does not exist: ${srcRoot}`);
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFolder = targetBackupDir || path.resolve(srcRoot, `../kyc_backups/backup_${timestamp}`);
  fs.mkdirSync(backupFolder, { recursive: true, mode: 0o700 });

  const files = fs.readdirSync(srcRoot).filter((f) => fs.statSync(path.join(srcRoot, f)).isFile());
  let copiedCount = 0;
  const manifest = [];

  for (const file of files) {
    const src = path.join(srcRoot, file);
    const dest = path.join(backupFolder, file);
    const buf = fs.readFileSync(src);
    if (!isEncryptedKycBuffer(buf)) {
      throw new Error(`Refusing plaintext KYC backup for unencrypted file: ${file}. Encrypt all files first.`);
    }
    const ciphertextHash = crypto.createHash('sha256').update(buf).digest('hex');
    fs.writeFileSync(dest, buf, { mode: 0o600 });
    copiedCount++;
    manifest.push({ file, size: buf.length, ciphertextSha256: ciphertextHash, encrypted: true, version: buf[0], keyId: buf[1] });
  }

  const manifestPath = path.join(backupFolder, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ timestamp, ciphertextOnly: true, fileCount: copiedCount, files: manifest }, null, 2), { mode: 0o600 });

  console.log(`[KYC Backup] Successfully backed up ${copiedCount} encrypted files to: ${backupFolder}`);
  return { backupFolder, count: copiedCount, manifestPath, ciphertextOnly: true };
}

/**
 * Restores encrypted KYC ciphertext files from a backup directory into the active storage dir.
 */
function restoreKycBackup(backupFolder, targetDir = KYC_STORAGE_DIR) {
  if (!fs.existsSync(backupFolder)) {
    throw new Error(`Backup folder not found: ${backupFolder}`);
  }

  const dstRoot = path.resolve(targetDir);
  if (!fs.existsSync(dstRoot)) {
    fs.mkdirSync(dstRoot, { recursive: true, mode: 0o700 });
  }

  const manifestPath = path.join(backupFolder, 'manifest.json');
  let manifest = null;
  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  }

  const files = fs.readdirSync(backupFolder).filter((f) => f !== 'manifest.json' && fs.statSync(path.join(backupFolder, f)).isFile());
  let restoredCount = 0;
  let verifiedCount = 0;

  for (const file of files) {
    const src = path.join(backupFolder, file);
    const dest = path.join(dstRoot, file);
    const srcBuf = fs.readFileSync(src);
    if (!isEncryptedKycBuffer(srcBuf)) {
      throw new Error(`Refusing restore of non-ciphertext file: ${file}`);
    }
    fs.writeFileSync(dest, srcBuf, { mode: 0o600 });
    restoredCount++;

    if (manifest) {
      const entry = manifest.files?.find((m) => m.file === file);
      if (entry) {
        const expectedHash = entry.ciphertextSha256 || entry.sha256;
        const hash = crypto.createHash('sha256').update(srcBuf).digest('hex');
        if (hash === expectedHash) {
          verifiedCount++;
        } else {
          throw new Error(`Ciphertext integrity check failed for restored file ${file}`);
        }
      }
    }
  }

  console.log(`[KYC Restore] Restored ${restoredCount} encrypted files to ${dstRoot}. Verified: ${verifiedCount}`);
  return { restoredCount, verifiedCount };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const action = args[0] || 'backup';
  if (action === 'backup') {
    createKycBackup(args[1]);
  } else if (action === 'restore') {
    if (!args[1]) {
      console.error('Usage: node backup_restore_kyc.js restore <backup_folder_path>');
      process.exit(1);
    }
    restoreKycBackup(args[1]);
  } else {
    console.log('Usage: node backup_restore_kyc.js [backup|restore] [path]');
  }
}

module.exports = { createKycBackup, restoreKycBackup, KYC_STORAGE_DIR };
