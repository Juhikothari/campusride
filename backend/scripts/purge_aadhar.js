// backend/scripts/purge_aadhar.js
// Idempotent purge script removing legacy Aadhaar KYC files, KycDocument records, and User fields.
// Safe by default: runs in --dry-run mode unless --apply is explicitly passed.

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

try {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
} catch {}

const KycDocument = require('../kyc/kycDocument.model');
const User = require('../users/users.model');
const { resolveSafePrivatePath } = require('../kyc/kyc.controller');

async function purgeAadharData({
  dryRun = true,
  KycDocModel = KycDocument,
  UserModel = User,
  resolvePath = resolveSafePrivatePath,
  fsImpl = fs,
  logger = console,
} = {}) {
  let shouldCloseDb = false;
  if (mongoose.connection.readyState !== 1 && KycDocModel === KycDocument && UserModel === User) {
    if (process.env.MONGO_URI && !process.env.MONGODB_URI) {
      throw new Error('MONGO_URI is no longer supported when MONGODB_URI is unset. Set MONGODB_URI instead.');
    }
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error('MONGODB_URI is required to run purge_aadhar.');
    }
    await mongoose.connect(uri);
    shouldCloseDb = true;
  }

  try {
    const docQuery = KycDocModel.find({ docType: 'aadhar' });
    let docs;
    if (typeof docQuery?.select === 'function') {
      const selected = docQuery.select('_id storedRef');
      docs = typeof selected?.lean === 'function' ? await selected.lean() : await selected;
    } else if (typeof docQuery?.lean === 'function') {
      docs = await docQuery.lean();
    } else {
      docs = await docQuery;
    }

    const userQuery = UserModel.find({ 'kycDocuments.aadhar': { $exists: true } });
    let usersWithField;
    if (typeof userQuery?.select === 'function') {
      const selected = userQuery.select('_id kycDocuments.aadhar');
      usersWithField = typeof selected?.lean === 'function' ? await selected.lean() : await selected;
    } else if (typeof userQuery?.lean === 'function') {
      usersWithField = await userQuery.lean();
    } else {
      usersWithField = await userQuery;
    }

    const candidateRefs = new Set();
    for (const d of docs || []) {
      if (d?.storedRef) candidateRefs.add(String(d.storedRef));
    }
    for (const u of usersWithField || []) {
      const ref = u?.kycDocuments?.aadhar;
      if (typeof ref === 'string' && ref.startsWith('private://')) {
        candidateRefs.add(ref);
      }
    }

    let filesMatched = 0;
    let filesDeleted = 0;
    let unsafePathsSkipped = 0;

    for (const ref of candidateRefs) {
      const safeCheck = resolvePath(ref);
      if (!safeCheck || !safeCheck.valid || !safeCheck.filePath) {
        unsafePathsSkipped++;
        continue;
      }
      if (fsImpl.existsSync(safeCheck.filePath)) {
        filesMatched++;
        if (!dryRun) {
          fsImpl.unlinkSync(safeCheck.filePath);
          filesDeleted++;
        }
      }
    }

    let dbRecordsDeleted = 0;
    let usersUnsetCount = 0;

    if (!dryRun) {
      if ((docs || []).length > 0) {
        const delRes = await KycDocModel.deleteMany({ docType: 'aadhar' });
        dbRecordsDeleted = delRes?.deletedCount ?? (docs || []).length;
      }
      if ((usersWithField || []).length > 0) {
        const updRes = await UserModel.updateMany(
          { 'kycDocuments.aadhar': { $exists: true } },
          { $unset: { 'kycDocuments.aadhar': '' } },
          { strict: false }
        );
        usersUnsetCount = updRes?.modifiedCount ?? (usersWithField || []).length;
      }
    }

    // Print counts ONLY — never log file names, paths, or user IDs
    const summary = {
      dryRun: Boolean(dryRun),
      kycDocumentsFound: (docs || []).length,
      usersWithFieldFound: (usersWithField || []).length,
      filesMatched,
      filesDeleted,
      dbRecordsDeleted,
      usersUnsetCount,
      unsafePathsSkipped,
    };
    if (logger && typeof logger.log === 'function') {
      logger.log(JSON.stringify(summary));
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
  purgeAadharData({ dryRun: !apply })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Purge failed:', err.message);
      process.exit(1);
    });
}

module.exports = { purgeAadharData };
