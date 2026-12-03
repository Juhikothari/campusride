# HOGO (CampusRide) — Security Remediation Log

**Last Updated:** December 3, 2026  
**Auditor:** Principal Application Security Architect  
**Status:** All Identified P0/High Security Findings Remediated & Verified in Code/CI (165/165 Automated Backend Tests Passing: 82 Security + 10 Registration/Gmail OTP + 5 SOS System + 60 Chatbot + 8 Ola Maps)  

---

## Remediation Log Entries

### [2026-11-23] REM-01: SOS Emergency System Architecture & Delivery Transparency
- **Affected Components:** `backend/sos/sos.model.js`, `backend/sos/sos.controller.js`, `backend/services/sms/sms.service.js`, `backend/notifications/push.helper.js`
- **Actions Taken:**
  - Standardized notification statuses to `['pending', 'queued', 'sent', 'delivered', 'failed', 'client_action_required']`.
  - Added notification metadata: `provider`, `messageId`, `attempts`, `error`, `notes`.
  - Implemented pluggable SMS Gateway abstraction (`backend/services/sms/sms.service.js`). When credentials are not configured, provider returns `NOT_CONFIGURED` with `client_action_required`.
  - `emergencyContactsNotified` count strictly increments on confirmed provider acceptance (`sent` or `delivered`), never on contact list size.
  - Implemented push notification response awaiting with Expo push ticket validation and retry backoff.
  - Added `idempotencyKey` tracking and full lifecycle `auditLog`.
- **Status:** **VERIFIED** via 3 dedicated automated integration tests.

---

### [2026-11-23] REM-02: Private KYC Document Storage & Magic-Byte Validation
- **Affected Components:** `backend/kyc/kyc.controller.js`, `backend/kyc/kyc.routes.js`, `backend/users/users.model.js`
- **Actions Taken:**
  - Created isolated private directory `backend/uploads/kyc_private/` outside public web root with restricted filesystem mode.
  - Built magic-byte validator inspecting binary headers for genuine JPEG (`FF D8 FF`), PNG (`89 50 4E 47...`), and WebP (`RIFF...WEBP`).
  - Enforced 5MB size limit across multipart and base64 submissions.
  - Completely rejected arbitrary external HTTP/HTTPS URLs to eliminate SSRF attack vectors.
  - Added short-lived 15-minute signed URL generator (`GET /api/kyc/document/:userId/:docType/signed-url`).
  - Added secure deletion (`DELETE /api/kyc/document/:userId/:docType`) and audit logging (`user.kycAuditLogs`).
- **Status:** **VERIFIED** via 4 dedicated automated integration tests.

---

### [2026-11-23] REM-03: Socket.IO Session Seed Revocation & Real-Time Security
- **Affected Components:** `backend/server.js`, `backend/auth/auth.controller.js`, `backend/admin/admin.controller.js`, `campusride-mobile/src/hooks/useSocket.js`
- **Actions Taken:**
  - Socket.IO `authenticate` listener now verifies `decoded.sessionSeed === user.currentSessionSeed`. Stale/revoked session seeds are rejected immediately.
  - Blocked identity switching on active socket connections.
  - Implemented `global.disconnectUserSockets(userId, reason)` in `server.js`.
  - Wired `disconnectUserSockets` into `auth.controller.js` (`logout`, `resetPasswordWithToken`) and `admin.controller.js` (`suspendUser`, `blockUser`, automatic 3-warning suspension).
  - Added per-socket rate limiting (max 30 events/sec) to defend against WebSocket event flooding.
- **Status:** **VERIFIED** via 3 dedicated automated integration tests.

---

### [2026-11-23] REM-04: MongoDB Fail-Closed Startup & URI Consolidation
- **Affected Components:** `backend/config/db.js`, `backend/server.js`, `render.yaml`
- **Actions Taken:**
  - Standardized on `MONGODB_URI` across application code and deployment descriptors.
  - Removed fallback to localhost in production mode. Process exits immediately (`process.exit(1)`) if URI is missing or malformed.
  - Configured connection pooling: `maxPoolSize: 50`, `minPoolSize: 5`, `serverSelectionTimeoutMS: 5000`.
  - Server startup in `server.js` now strictly awaits `connectDB()` before invoking `server.listen()`.
- **Status:** **VERIFIED** via code inspection and test suite startup.

---

### [2026-11-23] REM-05: Mobile Token Storage Plaintext Fallback Elimination
- **Affected Components:** `campusride-mobile/src/services/api.js`
- **Actions Taken:**
  - Removed `AsyncStorage.setItem('cr_token', t)` fallback on native platforms.
  - If `SecureStore` is unavailable on native devices, authentication throws an error and fails safely.
  - Implemented automatic migration and purging of legacy unencrypted tokens from `AsyncStorage`.
- **Status:** **VERIFIED** via source code audit.

---

### [2026-11-23] REM-06: Field-Level Profile Information Privacy
- **Affected Components:** `backend/users/users.routes.js`
- **Actions Taken:**
  - Implemented relation-aware field masking in `GET /api/users/:id`:
    - Unrelated users receive only public fields: `_id`, `name`, `profilePhoto`, `college`, `role`, `kycStatus`, `createdAt`.
    - Phone number, email, USN, gender, and emergency contacts are stripped for non-participants.
    - Active ride co-participants receive coordination fields (`usn`, `gender`) for pickup safety without exposing personal email or phone numbers.
    - Account owners and verified administrators receive full permitted profile details.
  - Replaced deprecated Mongoose `{ new: true }` with `{ returnDocument: 'after' }`.
- **Status:** **VERIFIED** via 2 dedicated automated integration tests.

---

### [2026-11-23] REM-07: CI/CD Pipeline Build Failure Enforcement
- **Affected Components:** `.github/workflows/build-release.yml`, `.github/workflows/build-apk.yml`
- **Actions Taken:**
  - Removed `|| true` on `npx expo-doctor` and EAS build commands.
  - Set `if-no-files-found: error` on artifact upload steps.
  - Added automated backend regression test job as a required check before mobile build jobs run.
  - Removed debug signing injections from release workflows.
- **Status:** **VERIFIED** via GitHub Actions workflow definitions.

---

### [2026-11-23] REM-08: Database-Aware Health Checks
- **Affected Components:** `backend/server.js`
- **Actions Taken:**
  - Implemented `/api/health/live` (process liveness).
  - Implemented `/api/health/ready` (verifies `mongoose.connection.readyState === 1`, returns 200 or 503).
  - Updated legacy `/api/health` and `/health` to return HTTP 503 when the database is disconnected.
- **Status:** **VERIFIED** via 2 dedicated automated integration tests.

---

### [2026-11-24] REM-09: KYC Storage Durability & Persistent Storage Architecture
- **Affected Components:** `render.yaml`, `backend/kyc/kyc.controller.js`, `backend/scripts/backup_restore_kyc.js`, `backend/scripts/migrate_legacy_kyc.js`
- **Actions Taken:**
  - Configured persistent disk in `render.yaml` (`mountPath: /data/uploads/kyc_private`, `sizeGB: 10`).
  - Added configurable `KYC_STORAGE_DIR` environment variable pointing to the persistent disk path.
  - Implemented automated backup and restore script (`backend/scripts/backup_restore_kyc.js`) with tarball compression, checksum validation, and retention policies.
  - Implemented migration script (`backend/scripts/migrate_legacy_kyc.js`) to migrate legacy Cloudinary and base64 documents into private disk storage.
  - Permanently removed legacy HTTP 302 redirects to public Cloudinary URLs; unmigrated documents return HTTP 400 (`LEGACY_DOCUMENT_UNMIGRATED`).
- **Status:** **VERIFIED** via automated integration tests and persistent disk configuration.

---

### [2026-11-24] REM-10: KYC Signed URL Single-Use Cryptographic Claim Binding
- **Affected Components:** `backend/kyc/kyc.controller.js`, `backend/middleware/auth.js`
- **Actions Taken:**
  - Fixed signed URL generation in `getSignedDocumentUrl` to issue short-lived tokens (max 15 minutes) cryptographically bound with `targetUserId`, `docType`, `purpose: 'kyc_document_access'`, and requester `sessionSeed`.
  - In `getDocumentImage`, enforced verification of signed token claims: rejecting target user mismatch (HTTP 403), document type mismatch (HTTP 403), and missing/invalid purpose (HTTP 403).
  - Supported token delivery via query string (`?token=...`) with single-device session verification and algorithm enforcement.
- **Status:** **VERIFIED** via 4 dedicated automated regression tests.

---

### [2026-11-24] REM-11: SOS Emergency Dispatch State Normalization
- **Affected Components:** `backend/sos/sos.model.js`, `backend/sos/sos.controller.js`, `backend/sos/sos.routes.js`, `backend/services/sms/sms.service.js`, `backend/notifications/push.helper.js`
- **Actions Taken:**
  - Added `'provider_accepted'` to `notificationsSent.status` and `emergencyContacts.deliveryStatus` enums in `sos.model.js`.
  - Updated Twilio and Fast2SMS dispatchers to record gateway acceptance as `'provider_accepted'` instead of claiming premature delivery.
  - Implemented Twilio delivery webhook (`POST /api/sos/webhook/twilio`) to process asynchronous delivery receipts and transition status to `'delivered'`.
  - Enforced that `triggerSOS` response counts `emergencyContactsNotified` strictly based on confirmed `'delivered'` state.
- **Status:** **VERIFIED** via webhook delivery integration tests.

---

### [2026-11-24] REM-12: Sensitive Query Parameter & Request Log Masking
- **Affected Components:** `backend/server.js`
- **Actions Taken:**
  - Created and exported `sanitizeUrlForLogging(url)` in `server.js`.
  - Automatically redacts query parameters matching `token`, `jwt`, `apiKey`, `key`, `secret`, `password`, `otp`, `phone`, `email` with `[REDACTED]`.
  - Applied sanitization across Morgan HTTP logging and custom console log outputs.
- **Status:** **VERIFIED** via unit test in `tests/security.test.js`.

---

### [2026-11-24] REM-13: Categorized Multi-Tier Concurrency & Throughput Isolation
- **Affected Components:** `backend/tests/load_test_runner.js`, `LOAD_TEST_REPORT.md`
- **Actions Taken:**
  - Refactored benchmark runner to categorize responses into 2xx (Success), 3xx (Redirect), 4xx (Client Error), 429 (Rate Limited), 5xx (Server Error), Network Errors, and Timeouts.
  - Separated true 2xx Application Throughput (req/s) from total pipeline throughput.
  - Verified 0 server crashes (0 HTTP 5xx errors) and 50/50 successful WebSocket authentications under load.
- **Status:** **VERIFIED** via automated load test runner.

---

### [2026-11-24] REM-14: Ride Search Mandatory Drop Location Validation
- **Affected Components:** `backend/rides/rides.controller.js`, `campusride-mobile/src/screens/SearchRidesScreen.jsx`
- **Actions Taken:**
  - Backend `GET /api/ride/search` validates presence of both pickup and drop coordinates, returning HTTP 400 `MISSING_DROP_LOCATION` or `MISSING_PICKUP_LOCATION` when incomplete.
  - Coordinate proximity validation rejects identical pickup/drop coordinates (< 50m) with HTTP 400 `IDENTICAL_LOCATIONS`.
  - Frontend displays contextual helper `"Please select your drop location to find available rides."` when only pickup is selected, disables "Find a Ride" button, and auto-clears rides when either endpoint is cleared.
- **Status:** **VERIFIED** via 4 automated integration tests and mobile component verification.

---

### [2026-11-24] REM-15: Unique Indian Vehicle Registration Enforcement & Disciplinary Sanctions Restoration
- **Affected Components:** `backend/utils/vehicle.js`, `backend/users/users.model.js`, `backend/users/users.routes.js`, `backend/kyc/kyc.controller.js`, `backend/admin/admin.controller.js`, `backend/admin/auditLog.model.js`
- **Actions Taken:**
  - Created vehicle registration normalization and regex validation for Indian standard and BH formats (`backend/utils/vehicle.js`).
  - Added sparse unique index on `vehicles.vehicleNumber` in `User` schema.
  - Enforced atomic duplicate vehicle check in `PUT /api/users/profile/vehicle` and `POST /api/kyc/submit`, returning HTTP 409 Conflict (`VEHICLE_ALREADY_REGISTERED`).
  - In `admin.controller.js` `revokeSanctions`, restored warning count to 2 (NOT 0) to preserve disciplinary history while unsuspending accounts.
  - Extended `AuditLog` enum to support `'WARN_USER'`, `'REVOKE_SANCTIONS'`, and `'APPROVE_COLLEGE'`.
- **Status:** **VERIFIED** via automated tests in `tests/security.test.js`.

---

### [2026-11-25] REM-16: Fail-Closed Twilio Webhook HMAC Authentication & Delivery State Machine
- **Affected Components:** `backend/sos/sos.controller.js`, `backend/sos/sos.model.js`, `backend/services/sms/sms.service.js`, `backend/package.json`
- **Actions Taken:**
  - Installed official `twilio` SDK and enforced `twilio.validateRequest` HMAC signature validation in `handleTwilioWebhook`.
  - Enforced fail-closed HTTP 503 (`TWILIO_NOT_CONFIGURED`) when `TWILIO_AUTH_TOKEN` is unset.
  - Resolved canonical webhook URL strictly from trusted environment configuration (`TWILIO_WEBHOOK_URL` / `WEBHOOK_BASE_URL` / `PUBLIC_URL` / `RENDER_EXTERNAL_URL`), ignoring client-spoofable `X-Forwarded-*` headers.
  - Enforced `AccountSid` equality, `MessageSid` existence, `TWILIO` provider match, normalized recipient `To` match, legal state-transition validation (`ALLOWED_DELIVERY_TRANSITIONS`), and `processedCallbacks` idempotent deduplication without logging secret tokens or signatures.
- **Status:** **VERIFIED** via automated signed/forged webhook regression suite (`SOS STATES`); live production Twilio credentials **NOT CONFIGURED** in local workspace.

---

### [2026-11-25] REM-17: Sensitive Query Parameter Redaction Across 404, Errors, and Logs
- **Affected Components:** `backend/utils/sanitize.js`, `backend/server.js`, `backend/admin/admin.middleware.js`, `backend/ratings/ratings.controller.js`
- **Actions Taken:**
  - Extracted shared `sanitize.js` (`sanitizeUrlForLogging`, `stripQueryFromUrl`, `sanitizeLogText`, `sanitizeErrorForClient`).
  - Removed raw `req.originalUrl` and unsanitized query strings from Express 404 responses and error logs (`req.path` / `stripQueryFromUrl` used in JSON responses; query secrets redacted in logs).
  - Removed raw `error.stack` / `error.message` leakage from `admin.middleware.js` and `ratings.controller.js`.
- **Status:** **VERIFIED** via `LOGGING` test in `tests/security.test.js`.

---

### [2026-11-25] REM-18: Expo Push Receipt Verification Worker & Token Pruning
- **Affected Components:** `backend/notifications/pushTicket.model.js`, `backend/notifications/pushReceipt.worker.js`, `backend/notifications/push.helper.js`, `backend/server.js`, `campusride-mobile/src/screens/LiveTrackingScreen.jsx`
- **Actions Taken:**
  - Added `PushTicket` collection preserving Expo ticket IDs, distinct states (`pending`, `queued`, `provider_accepted`, `delivered`, `failed`, `client_action_required`), bounded exponential backoff retries (`maxRetries: 5`), and a 30-day TTL index (`expiresAt`).
  - Implemented multi-instance safe `claimDueTickets` using atomic `processingLockUntil` lease updates and batch polling against Expo's receipt API (batch size 100).
  - Pruned invalid `pushToken` values automatically on permanent `DeviceNotRegistered` receipts and synchronized linked `SOS.notificationsSent` & `auditLog`.
  - Updated SOS confirmation UI text so receipt acceptance never claims confirmed human reading.
- **Status:** **VERIFIED** via `EXPO PUSH WORKER` integration test in `tests/security.test.js`.

---

### [2026-11-25] REM-19: KYC Document Ownership Registry & Legacy Migration Verification
- **Affected Components:** `backend/kyc/kycDocument.model.js`, `backend/kyc/kyc.controller.js`, `backend/scripts/migrate_legacy_kyc.js`, `campusride-mobile/src/screens/KYCScreen.jsx`, `campusride-mobile/src/services/api.js`
- **Actions Taken:**
  - Added `KycDocument` registry (`docId`, `ownerId`, `docType`, unique `storedRef`, `sha256`, `mime`, `size`, `status`).
  - Fixed constant initialization order (`KYC_STORAGE_DIR` before `RESOLVED_KYC_DIR`), added `resolveSafePrivatePath` traversal guard, and enforced cross-account ownership, `docType` matching, physical disk existence, and `op: 'read'` + `jti` signed URL claims.
  - Updated mobile `KYCScreen.jsx` to upload private multipart files directly to `POST /api/kyc/upload` via `api.uploadKycDocument` rather than public Cloudinary.
  - Executed `migrate_legacy_kyc.js` (`2` users / `2` documents scanned, `2` verified on disk, `2` `KycDocument` records backfilled, `0` missing/failed) and tested `backup_restore_kyc.js` backup/restore roundtrip (`13` files verified).
- **Status:** **VERIFIED** via `KYC OWNERSHIP` test and script execution (note: Render `/data/uploads/kyc_private` disk provides persistence for a single backend instance; multi-instance horizontal scaling requires private S3/R2 storage).

---

### [2026-11-25] REM-20: Native MapLibre + OpenStreetMap Migration & Geocoding/Routing Proxy Hardening
- **Affected Components:** `backend/location/location.routes.js`, `campusride-mobile/app.json`, `campusride-mobile/src/config/mapConfig.js`, `src/components/LiveMapView.jsx`, `src/components/StopsMap.jsx`, `src/components/LocationSearch.jsx`, `src/components/MapPickerModal.jsx`, `src/screens/SearchRidesScreen.jsx`, `src/screens/LiveTrackingScreen.jsx`, `src/services/api.js`
- **Actions Taken:**
  - Removed WebView/Leaflet and Google tile URLs from active map components; installed `@maplibre/maplibre-react-native` (`^11.5.1`) using OpenFreeMap liberty style and visible `© OpenStreetMap contributors · OpenFreeMap` attribution.
  - Hardened `location.routes.js` with `60 req/min` rate limiting, 5-minute TTL caching, strict `[-90,90]`/`[-180,180]` coordinate validation, Photon primary + Geoapify/Nominatim fallbacks returning GeoJSON `[lng, lat]`, and OSRM `/route` returning fail-honest `routeAvailable: false` instead of fabricated ETAs/routes on upstream failure.
- **Status:** **VERIFIED** on backend & JS layer (`LOCATION & ROUTING` test, live Photon/Nominatim/OSRM/OpenFreeMap check, `check_jsx.js`, `expo-doctor` 18/18); native Android APK rendering verified via GitHub Actions CI build.

---

### [2026-11-26] REM-21: Pre-Production Security Gate Remediations & HOGO AI Upgrade
- **Affected Components:** `backend/incidents/incidents.controller.js`, `backend/alerts/alerts.controller.js`, `backend/community/community.routes.js`, `backend/admin/admin.controller.js`, `backend/auth/auth.controller.js`, `backend/middleware/auth.js`, `backend/server.js`, `backend/chatbot/*`, `campusride-mobile/src/screens/*`
- **Actions Taken:**
  - Fixed Incident Evidence IDOR (`POST /api/incidents/:id/evidence`), Alert Update Mass Assignment (`PUT /api/alerts/:id`), Cross-College Community Chat Read IDOR (`GET /api/community/chat/:college`), ReDoS regex escaping in admin search/broadcast/login, Multer 400 error mapping, and removed hardcoded client `'freewheel'` admin key string from `RegisterScreen.jsx`.
  - Fixed mobile session persistence (`AuthContext.jsx`), full-app `SuspendedAccountScreen` lockout with `ACCOUNT_SUSPENDED`/`ACCOUNT_BLOCKED` 403 codes, non-redirecting suspension/revocation notifications, draggable MapLibre `ViewAnnotation` pin, community-style selfie `ImageEditorModal`, custom "Other" college two-box highlight behavior, and completed-ride confirmed buddies ordering.
  - Upgraded HOGO AI Assistant with RAG over a 30-topic verified Knowledge Base, word-boundary emergency disambiguation, read-only user-scoped `appTools` with minimal PII, Groq retry/timeout handling, and a 56-case chatbot test suite.
- **Status:** **VERIFIED** via `npm test` (`128 / 128` as of Nov 30: `68` security + `60` chatbot), JSX validation (`62` files), and `expo-doctor` (`18/18`).

---

### [2026-11-30] REM-22: Atomic KYC Staging Claim, Rollback & Release APK Signing Certificate Verification
- **Affected Components:** `backend/kyc/kyc.controller.js`, `backend/auth/auth.controller.js`, `backend/chatbot/*`, `backend/community/community.routes.js`, `backend/bookings/bookings.controller.js`, `.github/workflows/build-apk.yml`, `campusride-mobile/src/*`
- **Actions Taken:**
  - Replaced TOCTOU staging document bind with atomic MongoDB `KycDocument.findOneAndUpdate({ docId, storedRef, docType, status: 'staging', ownerId: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }, { $set: { ownerId, status: 'attached', attachedAt: now, expiresAt: null } })` in `bindRegistrationDocument()`.
  - Added `releaseFailedRegistrationDocuments()` rollback and `try/catch` handling in `auth.controller.js` `register()` so failed multi-document bindings or duplicate `User` creations never leave orphaned `ownerId` attachments.
  - Hardened `.github/workflows/build-apk.yml` to assert `signingConfigs.release` on `buildTypes.release` after `expo prebuild`, extract expected keystore certificate digests cleanly without printing passwords, run `apksigner verify --verbose --print-certs` on `app-release.apk`, reject `CN=Android Debug`, and require exact SHA-256 and SHA-1 certificate fingerprint match before artifact/release upload.
  - Sanitized `backend/chatbot/knowledgeBase.js`, `rag.js`, and `chatbot.routes.js` system prompt to remove pricing formulas, API routes, database schema names, and internal vendor details; fixed authenticated College Chat delivery (`POST /api/community/chat/messages` + `getSharedSocket`) and anonymous icon (`🎭`); fixed image Rotate button visibility; enforced active-posted-ride seeker popup and cancel options on bookings/rides.
- **Status:** **VERIFIED** via `npm test` (`128 / 128` passing: `68 / 68` security + `60 / 60` chatbot), `62 / 62` JS/JSX AST parse, `npx expo-doctor` (`18 / 18`), and GitHub Actions release signing verification (`46309336138`, APK `v1.0.112`).

---

### [2026-11-30] REM-23: Signed KYC Link Exact Document Version & Integrity Binding (`docId` + `sha256`)
- **Affected Components:** `backend/kyc/kyc.controller.js`, `backend/middleware/auth.js`, `backend/tests/security.test.js`
- **Actions Taken:**
  - Updated `getSignedDocumentUrl` to look up the active `KycDocument` registry record (`status IN ['uploaded', 'attached']`, matching `ownerId`, `docType`, `storedRef`), verify physical file presence, and embed authoritative `docId` and `sha256` claims inside the 15-minute signed JWT without exposing `sha256` or `storedRef` in JSON responses.
  - Enforced `!decoded.docId || !decoded.sha256` in `auth.js` (`kycDocumentAuth`) for purpose-scoped signed links while preserving standard Bearer authentication (`authMiddleware` + `kycDocumentAuth` Bearer fallback).
  - Updated `getDocumentImage` to verify `docRecord.docId === decoded.docId`, `docRecord.sha256 === decoded.sha256`, on-disk `sha256` integrity, `docRecord.status IN ['uploaded', 'attached']`, `docRecord.ownerId === userId`, `docRecord.docType === docType`, and `docRecord.storedRef === fileRef` before logging `'document_accessed'` and streaming bytes.
  - Added 7-case regression coverage in `FINAL GATE (Signed KYC Version Binding)` verifying original signed read, invalidation on document replacement/hash tamper/owner change/deletion, cross-user isolation, and owner/admin Bearer access.
- **Status:** **VERIFIED** via `npm test` (`68 / 68` Security + `60 / 60` Chatbot = `128 / 128` passing).

---

### [2026-11-30] REM-24: Fail-Closed KYC Registry Checks, Ola Maps Provider Abstraction & Booking/Map/SOS Sync
- **Affected Components:** `backend/kyc/kyc.controller.js`, `backend/location/providers/olaMaps.provider.js`, `backend/location/location.routes.js`, `backend/bookings/bookings.controller.js`, `backend/chatbot/*`, `backend/tests/security.test.js`, `backend/tests/chatbot.test.js`, `backend/tests/olaMaps.test.js`, `campusride-mobile/src/*`
- **Actions Taken:**
  - Removed the `if (docRecord)` conditional bypass on Bearer KYC document reads in `getDocumentImage()`. Enforced mandatory `KycDocument` presence (`DOCUMENT_REGISTRY_MISSING`), active status (`uploaded`/`attached`), `ownerId === userId`, `docType === docType`, `storedRef === fileRef`, disk file presence, and SHA-256 verification on ALL reads (both Bearer sessions and signed links, including owner and admin).
  - Implemented `backend/location/providers/olaMaps.provider.js` (Autocomplete, Forward Geocode, Reverse Geocode, Places Search, Directions with Polyline-to-GeoJSON decoding, Distance Matrix, Snap to Road) with server-only auth and OSM/OSRM fallback retained.
  - Updated Google Maps navigation links (`dir_action=navigate` + Android `google.navigation:`), filtered empty orphaned bookings, added shared `CancelReasonModal` + provider `BOOKING_CANCELLED` notification/socket sync, restricted seeker map to seeker drop only, added `Start Ride` after `Picked Up (USN)`, automated SOS trigger + direct `112` dial redirect, and removed chatbot fare/payment suggestion/details.
- **Status:** **VERIFIED** via `npm test` (`71 / 71` Security + `60 / 60` Chatbot + `6 / 6` Ola Maps = `137 / 137` passing), Babel JSX parse (`63 / 63` files), and `npx expo-doctor` (`18 / 18`).

---

### [2026-12-03] REM-25: Google Workspace Gmail OAuth2, Email-Only Registration, P0 JWT Revocation, P0 SOS Contact Privacy & Admin Permission Boundaries
- **Affected Components:** `backend/services/email/gmail.service.js`, `backend/auth/auth.controller.js`, `backend/auth/auth.routes.js`, `backend/auth/otp.model.js`, `backend/middleware/auth.js`, `backend/server.js`, `backend/sos/sos.controller.js`, `backend/sos/sos.routes.js`, `backend/admin/admin.middleware.js`, `backend/admin/admin.routes.js`, `backend/admin/admin.controller.js`, `backend/incidents/incidents.routes.js`, `backend/kyc/kyc.routes.js`, `backend/ratings/*`, `backend/package.json`, `campusride-mobile/src/screens/RegisterScreen.jsx`, `campusride-mobile/src/services/api.js`
- **Actions Taken:**
  - Replaced Brevo (`@getbrevo/brevo`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`) with server-side **Google Workspace Gmail OAuth2 REST API** (`https://oauth2.googleapis.com/token` + `https://gmail.googleapis.com/gmail/v1/users/me/messages/send` using least-privilege scope `https://www.googleapis.com/auth/gmail.send` over TLS 1.2+), fail-closed config validation (`EMAIL_PROVIDER=gmail`, `GOOGLE_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`), sender mismatch guard, credential/OTP scrubbing, per-email 15-minute rate limits (`max 5` + 60s cooldown), and automatic OTP challenge deletion on delivery failure.
  - Removed registration phone OTP endpoints (`POST /api/auth/register/send-phone-otp`, `/verify-phone-otp`), schema purposes (`reg_phone_otp`, `reg_phone_verified`), backend validation tokens, and mobile phone OTP handlers; kept phone as a contact field and SOS SMS separate.
  - Closed P0 JWT `sessionSeed` bypass in `backend/middleware/auth.js` and `backend/server.js` (missing/empty/stale `sessionSeed` rejected with `401`/`SESSION_REVOKED`), rotated `currentSessionSeed` on admin `suspendUser`/`warnUser`/`blockUser`, and deleted the obsolete unauthenticated `backend/socket/socket.js` helper.
  - Added explicit `serializeSosForViewer` allowlist DTO in `backend/sos/sos.controller.js` so `emergencyContacts`, phones, and `notificationsSent` are stripped for non-owner ride participants across `getSOS`, `getSOSStatus`, `acknowledgeSOS`, `resolveSOS`, `cancelSOS`, and `getActiveSOSForRide`.
  - Added `requirePermission(...)` and enforced `isSuperAdmin` across `admin.routes.js`, `incidents.routes.js`, `kyc.routes.js`, and `sos.routes.js`. Uninstalled `@getbrevo/brevo` and patched `ws` transitive advisories (`0` production vulnerabilities in `npm audit --omit=dev`).
- **Status:** **VERIFIED** via `npm test` (`156 / 156`: `78` Security + `6` Registration/Gmail OTP + `4` SOS System + `60` Chatbot + `8` Ola Maps), `node --check` (`0` syntax errors), `@babel/parser` (`65 / 65` mobile files), and `npx expo-doctor` (`18 / 18`). Note: live Gmail OAuth2 delivery against production Google Workspace requires live `GOOGLE_*` credentials on Render.

---

### [2026-12-03] REM-26: Registration OTP Domain-Bypass Fix, Production Gmail Readiness Gating, Atomic Cooldown Concurrency & Dedicated OTP Rate Limiter
- **Affected Components:** `backend/auth/auth.controller.js`, `backend/services/email/gmail.service.js`, `backend/server.js`, `backend/tests/registrationOtp.test.js`, `campusride-mobile/src/screens/ExtraScreens.jsx`
- **Actions Taken:**
  - Closed the `role=admin` college-domain validation bypass in `sendRegistrationEmailOtp()` (`backend/auth/auth.controller.js`): explicitly rejects `role=admin` (`403 ADMIN_OTP_FORBIDDEN`), restricts public registration OTP roles strictly to `['seeker', 'provider', 'both']` (`400 INVALID_ROLE`), and unconditionally enforces `validateCollegeEmail()`, while preserving `ADMIN_KEY`-protected admin registration in `register()`.
  - Added `getGmailReadinessStatus()` in `backend/services/email/gmail.service.js` and gated `GET /api/health/ready` in `backend/server.js` so `NODE_ENV=production` returns HTTP `503` (`email: 'unconfigured'`) when `EMAIL_PROVIDER=gmail` or any `GOOGLE_*` variable is missing/invalid, while keeping `/api/health/live` alive (`200`) and preserving `NODE_ENV=test`.
  - Replaced read-then-write OTP cooldown checking with an atomic MongoDB aggregation-pipeline `findOneAndUpdate(..., { upsert: true, returnDocument: 'after' })` reservation (`reserveEmailOtpSlot`) backed by the unique `key` index so concurrent bursts cannot bypass the 60s resend cooldown or 15-minute limit; added `otpAuthLimiter` on OTP routes and scoped `/api/auth/register` `authLimiter` strictly to `req.path === '/'` so OTP endpoints are never double-counted.
  - Added regression tests 16 (`role=admin`/invalid role rejection), 17 (production `/api/health/ready` Gmail check + `/api/health/live`), and 18 (5-way concurrent burst cooldown race) in `backend/tests/registrationOtp.test.js`; also synchronized the shared `PRERIDE_CHECKLIST_ITEMS` to 3 items in `ExtraScreens.jsx`.
- **Status:** **VERIFIED** via `npm test` (`159 / 159` passing in `9,556.70 ms`: `78` Security + `9` Registration/Gmail OTP + `4` SOS System + `60` Chatbot + `8` Ola Maps), `node --check` (`81 / 81` backend `.js` files), `@babel/parser` (`65 / 65` mobile JS/JSX files), and `npx expo-doctor` (`18 / 18` checks passed).

---

### [2026-12-03] REM-27: Version 17 Final Pre-Launch Patch — Scoped SOS Admin Permissions, Render Readiness Path & Live Gmail OAuth Readiness
- **Affected Components:** `backend/sos/sos.controller.js`, `backend/sos/sos.routes.js`, `backend/admin/admin.model.js`, `backend/services/email/gmail.service.js`, `backend/server.js`, `render.yaml`, `backend/tests/sosSystem.test.js`, `backend/tests/registrationOtp.test.js`
- **Actions Taken:**
  - Replaced direct `user.role === 'admin'` checks across `getSOS`, `getSOSStatus`, `acknowledgeSOS`, `resolveSOS`, `cancelSOS`, `getActiveSOSForRide`, and `getAllSOS` with verified `resolveVerifiedSosAdmin()` (`User.role === 'admin'` + explicit `Admin` collection record) and scoped permission enforcement (`sos_view`, `sos_sensitive`, `sos_manage`) added to `backend/admin/admin.model.js` and `backend/sos/sos.routes.js` (`GET /api/sos/admin/all` now requires `sos_sensitive`).
  - Ensured legacy `user.role === 'admin'` accounts without an explicit `Admin` record are denied SOS admin operations, restricted `emergencyContacts` / phones / `notificationsSent` strictly to SOS owners, `sos_sensitive` admins, or superadmins, and serialized all SOS outputs (including `activateSOS`, `triggerSOS`, idempotent replays, and `getAllSOS`) via allowlisted `serializeSosForViewer()` DTOs without raw MongoDB internals.
  - Updated `render.yaml` `healthCheckPath` from `/api/health` to `/api/health/ready`.
  - Upgraded `backend/services/email/gmail.service.js` (`verifyGmailOAuthReadiness` / `getGmailReadinessStatus`) and `GET /api/health/ready` in `backend/server.js` to verify live Google OAuth token refresh (without sending OTP emails), cache healthy verifications for 5 minutes (shared token cache), enforce a `5000ms` readiness timeout, handle `invalid_grant` / revoked tokens safely with HTTP `503` in production, recover cleanly when credentials/network recover, keep `/api/health/live` independent, and redact all credentials/tokens.
  - Added regression tests covering legacy admins, scoped SOS admins, superadmins, owners, providers, and accepted seekers (`sosSystem.test.js` Test 5) plus missing config, valid mocked OAuth refresh & caching, `invalid_grant` revocation, strict timeout, and readiness recovery (`registrationOtp.test.js` Tests 17 & 19).
- **Status:** **VERIFIED** via `npm test` (`161 / 161` passing in `10,465.00 ms`: `78` Security + `10` Registration/Gmail OTP + `5` SOS System + `60` Chatbot + `8` Ola Maps), `node --check` (`81 / 81` backend `.js` files), `@babel/parser` (`65 / 65` mobile JS/JSX files), and `npx expo-doctor` (`18 / 18` checks passed). Note: live Google Workspace Gmail & Twilio SMS delivery remain subject to live production credentials on Render.

---

### [2026-12-03] REM-28: Version 18 — Socket.IO Admin Authorization Hardening, Scoped Room Segmentation & Live Session Checks
- **Affected Components:** `backend/admin/admin.middleware.js`, `backend/server.js`, `backend/notifications/notifications.helper.js`, `backend/sos/sos.controller.js`, `backend/tests/security.test.js`
- **Actions Taken:**
  - Replaced `isVerifiedAdmin = user.role === 'admin' || !!adminRecord` and all unrestricted `socket.userRole === 'admin'` checks in `backend/server.js` with centralized `resolveAdminAuthorization()` / `resolveAdminContextFromDocs()` helpers (`backend/admin/admin.middleware.js`), verifying BOTH active `User.role === 'admin'` AND the `Admin` database document (or intentional non-superadmin legacy policy) and preventing non-admin users with inconsistent `Admin` records from gaining admin privileges across REST and Socket.IO.
  - Replaced indiscriminate `'admin'`/`'admins'` room membership for all admins with scoped permission channels (`admin-users`, `admin-rides`, `admin-bookings`, `admin-verifications`, `admin-reports`, `admin-sos-sensitive`, and superadmin-only `admin`/`admins`/`admin-superadmin`); updated `notifications.helper.js` and `sos.controller.js` (`adminSOSAlert`, `sosLocationUpdated`, `newKYCSubmission`, `newVehicleSubmission`, `newIncidentReport`) to route alerts strictly to matching scoped channels and authorized admins (and eliminated duplicate personal+room `adminSOSAlert` emissions).
  - Enforced `verifyActiveSocketSession()` (re-checking live DB suspension/block state and `currentSessionSeed`) on every privileged socket action: `join-admin` (`canJoinAdminRoom`), `join-provider` (self `provider`/`both` or `superadmin`/`bookings`), `join-ride` (ride provider, accepted/completed seeker, `superadmin`, or `rides`), `send-message` (ride participants or `superadmin`), `delete-community-message` (author or college-scoped `users`/`reports` moderator/`superadmin`), `join-college-chat`, and `send-community-message`.
  - Added real `socket.io-client` regression suites `SOCKET.IO V18 (1-8)` and `SOCKET.IO V18 (9-12)` in `backend/tests/security.test.js` covering all 12 scenarios.
- **Status:** **VERIFIED** via `npm test` (`163 / 163` passing in `11,354.50 ms`: `80` Security + `10` Registration/Gmail OTP + `5` SOS System + `60` Chatbot + `8` Ola Maps), `node --check` (`81 / 81` backend `.js` files), `@babel/parser` (`65 / 65` mobile JS/JSX files), and `npx expo-doctor` (`18 / 18` checks passed).

---

### [2026-12-03] REM-29: Version 20 — Real-Time Socket Room Eviction, Explicit Admin Migration & Seeker Pending Rating Persistence
- **Affected Components:** `backend/server.js`, `backend/admin/admin.middleware.js`, `backend/admin/admin.model.js`, `backend/scripts/migrate_legacy_admins.js`, `backend/notifications/notifications.helper.js`, `backend/sos/sos.controller.js`, `backend/bookings/bookings.controller.js`, `backend/rides/rides.controller.js`, `backend/ratings/ratings.controller.js`, `backend/ratings/ratings.routes.js`, `campusride-mobile/src/services/api.js`, `campusride-mobile/src/screens/DashboardScreen.jsx`, `campusride-mobile/src/screens/LiveTrackingScreen.jsx`, `campusride-mobile/src/screens/ExtraScreens.jsx`, `backend/tests/security.test.js`
- **Actions Taken:**
  - Implemented `reconcileSingleSocket()` & `reconcileSocketAuthorizations()` (`backend/server.js`) comparing live DB `Admin`/`User`/`Ride`/`Booking` state against active `socket.rooms` — actively calling `socket.leave(...)` on stale `admin`, `admins`, `admin-*`, `provider-*`, and `ride-*` rooms and disconnecting suspended/blocked/session-revoked sockets. Wired Mongoose post-hooks across `Admin`, `User`, `Booking`, and `Ride`, pre-broadcast reconciliation inside `notifyAdmins()` / `sos.controller.js`, event-driven controller calls on booking cancel / ride complete / ride cancel, and a 15-second `.unref()` background sweep.
  - Removed implicit legacy admin privilege fallback in `backend/admin/admin.middleware.js` (`resolveAdminContextFromDocs()`), added `disabled` flag on `Admin` model (`backend/admin/admin.model.js`), and created `backend/scripts/migrate_legacy_admins.js` (`--dry-run` default, `--apply` to create explicit `role: 'admin'` records with `['users', 'rides', 'bookings', 'verifications', 'reports']`, never auto-promoting to `superadmin`).
  - Migration Procedure: Run `node scripts/migrate_legacy_admins.js` (`dryRun`) in `backend/` to inspect un-migrated `User(role='admin')` rows, then `node scripts/migrate_legacy_admins.js --apply` before enforcing explicit `Admin` records in production.
  - Implemented `GET /api/ratings/pending` (`ratings.controller.js` & `ratings.routes.js`), `api.getPendingRatings()` (`api.js`), and server-synced `fetchPendingRatingsFromServer()` in `DashboardScreen.jsx`, ensuring unsubmitted ratings are NOT suppressed across app restarts when closing the app or tapping "Later" (both `DashboardScreen.jsx` & `LiveTrackingScreen.jsx`).
- **Status:** **VERIFIED** via `npm test` (`165 / 165` passing in `10,563.76 ms`: `82` Security + `10` Registration/Gmail OTP + `5` SOS System + `60` Chatbot + `8` Ola Maps), `node --check` (`82 / 82` backend `.js` files), `@babel/parser` (`65 / 65` mobile JS/JSX files), and `npx expo-doctor` (`18 / 18` checks passed).

---

### [2026-12-03] REM-30: Version 21 — Pre-Compile Mongoose Revocation Middleware, 3-Hour Ride Auto-Cancel, Orange Theme & APK Upgrade Fix
- **Affected Components:** `backend/utils/socketReconcileHook.js`, `backend/users/users.model.js`, `backend/admin/admin.model.js`, `backend/bookings/bookings.model.js`, `backend/rides/rides.model.js`, `backend/server.js`, `backend/rides/rides.controller.js`, `backend/bookings/bookings.controller.js`, `backend/tracking/tracking.controller.js`, `backend/admin/admin.controller.js`, `backend/sos/sos.controller.js`, `backend/tests/security.test.js`, `campusride-mobile/src/theme/index.js`, `campusride-mobile/src/theme/themed.jsx`, `campusride-mobile/App.jsx`, `campusride-mobile/app.json`, `.github/workflows/build-apk.yml`, `campusride-mobile/assets/*.png`, `campusride-mobile/src/screens/ChatBotScreen.jsx`, `campusride-mobile/src/components/LiveMapView.jsx`, `campusride-mobile/src/components/UI.jsx`
- **Actions Taken:**
  - Moved Mongoose socket-reconciliation middleware BEFORE `mongoose.model()` compilation via `attachSocketReconcileHooks(schema)` (`backend/utils/socketReconcileHook.js`) in `users.model.js`, `admin.model.js`, `bookings.model.js`, and `rides.model.js`; removed late registration from `server.js` while retaining the 15-second `.unref()` fallback sweep and adding pre-emit reconciliation safeguards in `admin.controller.js`, `tracking.controller.js`, and `sos.controller.js`.
  - Added isolated `VERSION 21 P0` Socket.IO revocation regression test (`security.test.js`) mutating `Admin`, `User`, `Booking`, and `Ride` directly in MongoDB without calling `notifyAdmins()` or `reconcileSocketAuthorizations()`.
  - Updated `autoCancelStaleRides()` (`rides.controller.js` + 5m `.unref()` sweep in `server.js` + query hooks in `getMyRides`, `searchRides`, `createRide`, `requestBooking`, `getMyBookings`, `getRideRequests`) so all uncompleted `active` & `in-progress` rides older than 3 hours auto-cancel with their pending/accepted bookings while preserving fresh & future-scheduled rides (`3-HOUR AUTO-CANCEL` test).
  - Updated mobile Light & Dark palette to HOGO Orange/Slate (`#FF8A32`, `#202B38`/`#F5F5F5`, `#F7F8FA`/`#171D25`, `#FFFFFF`/`#242D38`, `#16A36A`/`#36C98F`, `#FFB020`/`#FFC45C`, `#DC4545`/`#FF7070`, `#E5E7EB`/`#394552`), re-colored HOGO icon/logo/splash PNG assets, fixed `ChatBotScreen.jsx` scrollable multiline `TextInput` above keyboard on Android/iOS, and bumped `android.versionCode` (`250` + monotonic CI `250 + github.run_number`) to resolve APK upgrade conflicts.
- **Status:** **VERIFIED** via `npm test` (`168 / 168` passing in `9,712.29 ms`: `85` Security + `10` Registration/Gmail OTP + `5` SOS System + `60` Chatbot + `8` Ola Maps), `node --check` (`83 / 83` backend `.js` files), `@babel/parser` (`66 / 66` mobile JS/JSX + plugin files), `npx expo config --json`, and `npx expo-doctor` (`18 / 18` checks passed). Note: also restored Navy Blue & Teal brand theme/logo while fixing rating modal/notification loop prevention, direct system-only SOS Call & SMS native intents (`HogoDirectIntent`), UI card cleanups, active-seeker ride-posting guard, and direct provider checklist socket/notification sync.

---

### [2026-12-03] REM-31: Tasks 1–11 Hardening & Version 23 — P1 Media Authorization, Socket.IO Fail-Closed Revocation & Ride/Community UX Fixes
- **Affected Components:** `backend/media/mediaAsset.model.js`, `backend/media/media.routes.js`, `backend/server.js`, `backend/utils/socketReconcileHook.js`, `backend/community/community.controller.js`, `backend/community/community.routes.js`, `backend/admin/admin.middleware.js`, `backend/rides/rides.controller.js`, `backend/bookings/bookings.routes.js`, `backend/users/users.routes.js`, `backend/tests/security.test.js`, `campusride-mobile/src/services/api.js`, `campusride-mobile/src/services/cloudinary.js`, `campusride-mobile/src/hooks/useSocket.js`, `campusride-mobile/src/components/UI.jsx`, `campusride-mobile/src/screens/*.jsx`
- **Actions Taken:**
  - **P1 Media Signed-URL IDOR (`backend/media/`):** Added `MediaAsset` MongoDB schema (`publicId`, `ownerId`, `resourceType`, `mimeType`, `size`, `visibility`, `college`, `incidentId`, `deletedAt`, `revokedAt`), persisted metadata on `POST /api/media/upload`, reduced `SIGNED_URL_TTL_SECONDS` to `180`s, enforced strict authorization in `GET /api/media/signed-url` (owner, same-college KYC-approved user for `'college'`, `'reports'`-scoped admin for `'incident'`, never authorizing on `publicId` format alone, rejecting invalid/mismatched `resourceType`), added `DELETE /api/media/asset` revocation, and updated mobile upload callers (`api.js`, `cloudinary.js`, `ProfileScreen.jsx`, `CommunityScreen.jsx`, `ExtraScreens.jsx`, `MiscScreens.jsx`) to pass explicit visibility scopes.
  - **Socket.IO Fail-Closed Revocation (`server.js` & `socketReconcileHook.js`):** Added `failCloseSocket()` & `failCloseAllSockets()` so any DB outage or reconciliation exception immediately strips all privileged/non-self rooms (`admin*`, `provider-*`, `ride-*`, `college-*`), emits `session_terminated` (`code: 'RECONCILE_FAIL_CLOSED'`), disconnects affected sockets, and returns structured failure metadata (`ok: false`, `failedCount`, `strict: true` throw) while keeping DB queries scoped to connected authenticated sockets and preserving the 15-second `.unref()` safety sweep.
  - **Product & Safety Fixes:** Fixed `bookings.routes.js` `req.body` init on `/:bookingId/accept|reject`; preserved approved KYC when adding vehicles in `users.routes.js`; enforced strict 1-active-ride creation guard (`ACTIVE_RIDE_EXISTS`) + mobile cancel popup (`CreateRideScreen.jsx`); enforced server & mobile KYC gating + post-signup chat history isolation (`createdAt >= user.createdAt`) on Campus Community; added `startedAt` tracking & 3-hour expiry for started `in-progress` rides; fixed multi-seeker independent checklists across backend and mobile (`RideDetailScreen`, `PreRideChecklistScreen`, `DashboardScreen`, `LiveTrackingScreen`); wired direct per-seeker cancellation sync (`useSocket.js`, `MyBookingsScreen.jsx`, `LiveTrackingScreen.jsx`); fixed Women-Only vs Depart Now/Schedule spacing (`UI.jsx`, `CreateRideScreen.jsx`, `SearchRidesScreen.jsx`), missing back arrows across secondary screens, and Rapido-style pre-arrival seeker map + Haversine fallback ETA before pickup.
- **Status:** **VERIFIED (Automated + Static)** via `cd backend && npm test` (`182 / 182` passing in `21,119.47 ms`: `99` Security + `10` Registration/Gmail OTP + `5` SOS System + `60` Chatbot + `8` Ola Maps), `node --check` (`95 / 95` backend JS files), `@babel/parser` (`66 / 66` mobile JS/JSX files), `npx expo config --json` (`exit 0`), `npx expo-doctor` (`18 / 18`), and `npm audit --omit=dev` (backend `0` vulnerabilities; mobile `20` CLI/build transitive advisories). Live Render production verification, live Gmail/Twilio credential tests, physical device tests, and independent pentesting remain required separately.


