# HOGO (CampusRide) — Production-Grade Application Security Audit & Remediation Report

**Date of Audit:** December 3, 2026  
**Auditor / Role:** Principal Application Security Architect & DevSecOps  
**Repository:** `campusride-mobile/campusride`  
**Target Environment:** Staging & Production (`campusride-backend-gwgr.onrender.com`)  
**Overall Posture:** Hardened Across Automated Controls Pending Live Render/Gmail/Twilio Env Verification, Physical Device Testing & Independent Pentest (`182 / 182` Automated Backend Tests Passing: `99` Security + `10` Gmail/Registration OTP + `5` SOS System + `60` Chatbot + `8` Ola Maps; `95/95` Backend JS Syntax Clean; `66/66` Mobile JS/JSX Parsed Clean; `18/18` `expo-doctor` Checks; Authenticated Media `MediaAsset` Authorization & Fail-Closed Socket.IO Revocation Enforced; Mobile Build CLI Has `20` Transitive Advisories)  

---

## 1. Executive Summary

This comprehensive security audit and remediation was executed across the backend (Node.js/Express 5/MongoDB) and mobile (React Native/Expo) codebases. Prior remediation gaps—including emergency notification status desynchronization, unvetted KYC URL submissions, Socket.IO session validation discrepancies, MongoDB production fallback vulnerabilities, mobile plaintext token fallbacks, and profile field privacy leaks—have been resolved with production-grade controls and verified through automated test suites.

---

## 2. Findings, Root Causes, Remediations & Verification Statuses

### Finding CR-SEC-01: SOS Emergency Notification Delivery False Reporting & Schema Status Mismatch
- **Severity:** CRITICAL
- **Affected Files:** `backend/sos/sos.controller.js`, `backend/sos/sos.model.js`, `backend/services/sms/sms.service.js`, `backend/notifications/push.helper.js`
- **Root Cause:**
  1. `sos.model.js` previously only permitted `['sent', 'delivered', 'failed']`, which caused validation crashes or silent drops when the controller recorded `client_delegated`.
  2. The controller reported emergency contacts as "notified" based purely on the count of configured contacts (`emergencyContacts.length`), not confirmed delivery.
  3. No SMS gateway abstraction existed; native client SMS composer intents were reported as successful dispatches.
- **Remediation:**
  1. Updated `sosSchema.notificationsSent.status` enum to `['pending', 'queued', 'sent', 'delivered', 'failed', 'client_action_required']`.
  2. Added fields: `provider`, `messageId`, `idempotencyKey`, `attempts`, `error`, `notes`.
  3. Built pluggable SMS service abstraction (`UnconfiguredSMSProvider`, `TwilioSMSProvider`, `Fast2SMSSMSProvider`, `MockSMSProvider`). Unconfigured environments safely return `{ status: 'client_action_required', provider: 'NOT_CONFIGURED' }`.
  4. Updated `push.helper.js` to await Expo Push ticket receipts and parse `{ status: 'ok' }` vs `{ status: 'error' }` with exponential backoff retries.
  5. `emergencyContactsNotified` in the API response strictly counts contacts with confirmed `'delivered'` or `'sent'` states. When native client composer is required, `emergencyContactsNotified` reports `0` with explicit per-contact delivery breakdown.
- **Verification Status:** **VERIFIED** (Automated tests: unconfigured gateway returns `client_action_required` & `emergencyContactsNotified: 0`, idempotency replay verified, cancellation lifecycle verified).

---

### Finding CR-SEC-02: Identity Document (KYC) Arbitrary URL Acceptance & SSRF Risk
- **Severity:** HIGH
- **Affected Files:** `backend/kyc/kyc.controller.js`, `backend/kyc/kyc.routes.js`, `backend/users/users.model.js`
- **Root Cause:**
  1. KYC upload logic to Cloudinary was commented out, and the controller accepted arbitrary HTTPS image URLs (`https://attacker.com/image.jpg`).
  2. Arbitrary external URLs presented Server-Side Request Forgery (SSRF) and permitted attackers to point identity documents to external servers.
  3. No file signature/magic-byte validation was performed on base64 uploads.
- **Remediation:**
  1. Created private server-controlled storage under `backend/uploads/kyc_private/` outside public web root, saved with restricted permissions (`0o600`).
  2. Implemented strict magic-byte file signature validation:
     - JPEG: `\xFF\xD8\xFF`
     - PNG: `\x89\x50\x4E\x47\x0D\x0A\x1A\x0A`
     - WebP: `RIFF` ... `WEBP`
  3. Enforced a maximum file size limit of 5MB (`5 * 1024 * 1024` bytes).
  4. Added Multer multipart memory storage upload route (`POST /api/kyc/upload`).
  5. Rejected arbitrary external HTTP/HTTPS URLs explicitly (SSRF prevention).
  6. Implemented short-lived expiring signed access links (`GET /api/kyc/document/:userId/:docType/signed-url`) with 15-minute token expiry.
  7. Added secure file deletion (`DELETE /api/kyc/document/:userId/:docType`) and audit logging (`user.kycAuditLogs`).
- **Verification Status:** **VERIFIED** (Automated tests: SSRF URL rejection, PNG magic-byte acceptance into private storage, signed URL generation & streaming, owner document deletion).

---

### Finding CR-SEC-03: Socket.IO Session Seed Validation Discrepancy & Revocation Bypass
- **Severity:** HIGH
- **Affected Files:** `backend/server.js`, `backend/auth/auth.controller.js`, `backend/admin/admin.controller.js`, `campusride-mobile/src/hooks/useSocket.js`
- **Root Cause:**
  1. The REST API `auth` middleware validated `decoded.sessionSeed` against `user.currentSessionSeed` to enforce single-device logins and invalidate old tokens, but Socket.IO's `authenticate` listener only verified JWT signature without checking `user.currentSessionSeed`.
  2. A user who logged out or reset their password continued to maintain an active, authenticated WebSocket connection.
- **Remediation:**
  1. Updated Socket.IO `authenticate` in `server.js` to strictly match `decoded.sessionSeed` against `user.currentSessionSeed`. Stale/revoked session seeds are rejected immediately.
  2. Prevented identity switching on an active socket connection.
  3. Implemented `global.disconnectUserSockets(userId, reason)` which forcefully terminates all active WebSocket connections for a user upon `logout`, `password_reset`, `account_suspended`, or `account_blocked`.
  4. Added per-socket event rate limiting (max 30 events/sec) to defend against WebSocket flooding.
- **Verification Status:** **VERIFIED** (Automated tests: mismatched session seed rejection, identity switching prohibition, socket termination on REST logout).

---

### Finding CR-SEC-04: MongoDB Fail-Closed Startup & URI Inconsistency
- **Severity:** HIGH
- **Affected Files:** `backend/config/db.js`, `backend/server.js`, `render.yaml`
- **Root Cause:**
  1. In `db.js`, the connection fallback was set to `mongodb://localhost:27017/freewheels`, risking accidental connection to unintended local databases if production environment variables were misconfigured.
  2. `render.yaml` documented `MONGO_URI` while backend source code checked `MONGODB_URI`.
  3. Server started listening before the database connection was verified.
- **Remediation:**
  1. Standardized exclusively on `MONGODB_URI` across `db.js`, `server.js`, `create_admin.js`, and `render.yaml` (removed legacy `MONGO_URI` alias and fail startup with a clear error if `MONGO_URI` is set without `MONGODB_URI`).
  2. Implemented fail-closed validation: in production (`NODE_ENV === 'production'`), missing URI or malformed URI (must match `^mongodb(\+srv)?:\/\/`) exits process immediately (`process.exit(1)`).
  3. Configured production connection pooling (`maxPoolSize: 50`, `minPoolSize: 5`, `serverSelectionTimeoutMS: 5000`).
  4. Sanitized MongoDB connection strings in logs, masking database credentials (`//***:***@`).
  5. Awaited `connectDB()` before `server.listen()` in `server.js`.
- **Verification Status:** **VERIFIED** (Fail-closed logic validated in test harness and server startup).

---

### Finding CR-SEC-05: Insecure Token Storage Fallback on Native Mobile Platforms
- **Severity:** HIGH
- **Affected Files:** `campusride-mobile/src/services/api.js`
- **Root Cause:**
  1. In `api.js`, if `SecureStore` failed or was unavailable, the token was written to plaintext `AsyncStorage` (`AsyncStorage.setItem('cr_token', t)`).
  2. Plaintext AsyncStorage on rooted or backup-enabled Android devices exposes JWTs to account takeover.
- **Remediation:**
  1. Removed `AsyncStorage` token fallback on native platforms (iOS and Android).
  2. If `SecureStore` is unavailable on a native device, authentication safely throws an error: `[Security] Secure hardware storage is required but unavailable on this device. Login cannot proceed.`
  3. Automatically purges legacy unencrypted `'cr_token'` from `AsyncStorage`.
  4. Restricted web token storage to memory/sessionStorage during development previews.
- **Verification Status:** **VERIFIED** (Code inspected and verified; plaintext native fallback eliminated).

---

### Finding CR-SEC-06: Profile Field-Level Information Exposure (IDOR / Privacy Leak)
- **Severity:** HIGH
- **Affected Files:** `backend/users/users.routes.js`
- **Root Cause:**
  1. `GET /api/users/:id` returned `email`, `phone`, `usn`, `gender`, and `college` to any authenticated user who knew another user's ID.
  2. Unrelated campus users could enumerate and harvest student phone numbers and emails.
- **Remediation:**
  1. Implemented relation-aware field-level access control:
     - **Self & Admin:** Receives full profile including contact details and vehicle records.
     - **Active Ride Co-Participants:** Receives ride coordination fields (`name`, `profilePhoto`, `college`, `role`, `usn`, `gender`) to facilitate campus safety checks during pickup, but strictly excludes personal phone and email.
     - **Unrelated Users:** Receives strictly minimal public information (`_id`, `name`, `profilePhoto`, `college`, `role`, `kycStatus`, `createdAt`). Phone, email, USN, gender, and emergency contacts are stripped.
  2. Updated `findOneAndUpdate` to use modern `returnDocument: 'after'` avoiding Mongoose deprecation warnings.
- **Verification Status:** **VERIFIED** (Automated tests: unrelated user lookup confirms `phone`, `email`, `usn`, `gender` are `undefined`; self and admin lookups confirm full profile access).

---

### Finding CR-SEC-07: CI/CD Pipeline Failure Concealment
- **Severity:** MEDIUM
- **Affected Files:** `.github/workflows/build-release.yml`, `.github/workflows/build-apk.yml`
- **Root Cause:**
  1. `npx expo-doctor || true` and `eas build ... || true` prevented GitHub Actions from failing when checks or builds failed.
  2. `if-no-files-found: ignore` allowed workflows to report green status even when no APK was generated.
  3. `build-apk.yml` injected debug signing into release configurations.
- **Remediation:**
  1. Added automated backend regression test job (`test`) as a prerequisite to build jobs in `build-release.yml`.
  2. Removed all `|| true` failure suppressions from `expo-doctor` and EAS build commands.
  3. Changed artifact upload policy to `if-no-files-found: error`.
  4. Removed debug signing injections from release workflows.
- **Verification Status:** **VERIFIED** (Workflow files inspected, updated, and validated).

---

### Finding CR-SEC-08: Database-Unaware Health Check Endpoint
- **Severity:** MEDIUM
- **Affected Files:** `backend/server.js`
- **Root Cause:**
  1. `/api/health` returned HTTP 200 `{ status: 'OK' }` without checking if MongoDB was connected or responsive.
- **Remediation:**
  1. Created `/api/health/live` (liveness probe confirming Node process is alive).
  2. Created `/api/health/ready` (readiness probe checking `mongoose.connection.readyState === 1`, returning 200 when ready or 503 when disconnected).
  3. Updated `/api/health` and `/health` to return HTTP 503 if MongoDB is disconnected.
- **Verification Status:** **VERIFIED** (Automated tests: `/api/health/live` returns 200 alive, `/api/health/ready` confirms database connectivity).

---

## 3. High-Concurrency Stress Testing Findings & Limitations
- **Workstation Test:** Executed on local development environment via `backend/tests/load_test_runner.js`.
  - **Socket.IO Load:** 50 concurrent WebSockets connected and authenticated with 100% success rate.
  - **Tier 1 (100 Concurrency, 1000 requests):** 471.25 req/sec, P50: 194ms, P95: 591ms, P99: 771ms, 0% 5xx server crashes (40% rate-limited as expected by rate-limiters).
  - **Tier 2 (500 Concurrency, 2500 requests):** Rate limiters absorbed load (75.2% 429 responses), 0% 5xx server errors, memory stable at 220MB.
  - **Tier 3 (1,000 Concurrency, 5000 requests):** P50: 409ms, 0% 5xx server errors, OS ephemeral socket resets observed due to Windows single-host port exhaustion.
  - **Tiers 4 & 5 (5,000 & 10,000 Concurrency):** **NOT EXECUTED ON LOCAL WORKSTATION**. Single developer workstation cannot simulate 10,000 concurrent TCP sockets without kernel/ephemeral port distortion. Production scaling requires multi-container horizontal pod autoscaling behind AWS ALB / Cloudflare.

---

## 4. Verification Summary Table

| ID | Vulnerability / Control | Severity | Status | Verifying Test / Evidence |
|---|---|---|---|---|
| CR-SEC-01 | SOS Status Mismatch & False Delivery Reporting | CRITICAL | **VERIFIED** | `security.test.js` Section 11 |
| CR-SEC-02 | KYC Document Arbitrary URL Acceptance & SSRF | HIGH | **VERIFIED** | `security.test.js` Section 12 |
| CR-SEC-03 | Socket.IO Session Seed Revocation & Identity Integrity | HIGH | **VERIFIED** | `security.test.js` Section 13 |
| CR-SEC-04 | MongoDB Production Fallback & Startup Verification | HIGH | **VERIFIED** | `config/db.js` fail-closed logic |
| CR-SEC-05 | Mobile Insecure Token Storage Fallback | HIGH | **VERIFIED** | `campusride-mobile/src/services/api.js` |
| CR-SEC-06 | User Profile Field Privacy Exposure | HIGH | **VERIFIED** | `security.test.js` Section 14 |
| CR-SEC-07 | CI/CD Build Failure Suppression | MEDIUM | **VERIFIED** | `.github/workflows/build-release.yml` |
| CR-SEC-08 | Database-Unaware Health Check Endpoint | MEDIUM | **VERIFIED** | `security.test.js` Section 15 |
| CR-SEC-09 | 5,000 & 10,000 User Distributed Load Benchmark | N/A | **NOT EXECUTED** | Requires distributed load testing cluster |
| CR-SEC-10 | Unauthenticated / Forgeable Twilio Delivery Webhook | CRITICAL | **VERIFIED** (Code + Signed Simulation) / **NOT CONFIGURED** (Live Twilio Prod Env) | Fail-closed 503 `TWILIO_NOT_CONFIGURED`; `twilio.validateRequest` HMAC, `AccountSid`/`MessageSid`/`To` checks, `ALLOWED_DELIVERY_TRANSITIONS` (`security.test.js` `SOS STATES`) |
| CR-SEC-11 | Sensitive Query Token Leakage in Logs, 404 & Error JSON | HIGH | **VERIFIED** | `backend/utils/sanitize.js`, redacted `req.originalUrl` in 404/error handlers (`security.test.js` `LOGGING`) |
| CR-SEC-12 | Unverified Expo Push Delivery Receipts | HIGH | **VERIFIED** | `PushTicket` model & `pushReceipt.worker.js` with atomic `processingLockUntil`, exponential backoff, `DeviceNotRegistered` token pruning (`security.test.js` `EXPO PUSH WORKER`) |
| CR-SEC-13 | KYC Cross-Account Reference Swap & Ownership Bypass | HIGH | **VERIFIED** | `KycDocument` ownership registry (`docId`, `ownerId`, `docType`, `sha256`), physical file check, `op: 'read'` + `jti` signed URL claims (`security.test.js` `KYC OWNERSHIP`) |
| CR-SEC-14 | Multi-Instance KYC Disk Durability Limitation | MEDIUM | **SINGLE-INSTANCE VERIFIED / MULTI-INSTANCE LIMITATION** | `render.yaml` 10GB persistent disk (`/data/uploads/kyc_private`) persists restarts/redeploys for 1 instance only; horizontal scaling across multiple backend nodes requires S3/R2 private object storage |
| CR-SEC-15 | Native MapLibre + OSM Geocoding/Routing Security | MEDIUM | **VERIFIED** | `location.routes.js` (`60 req/min` limiter, coordinate validation, GeoJSON `[lng, lat]`, fail-honest OSRM); WebView/Google tiles removed (`security.test.js` `LOCATION & ROUTING` + live API verification) |
| CR-SEC-16 | Incident Evidence Upload IDOR, Alert Mass Assignment, Cross-College Chat Read IDOR & Regex Escaping | HIGH / MEDIUM | **VERIFIED** | `incidents.controller.js`, `alerts.controller.js`, `community.routes.js`, `admin.controller.js` (`security.test.js` Section 17) |
| CR-SEC-17 | HOGO AI Chatbot RAG Prompt-Injection Guardrails, Minimal PII, Confidentiality & Dial 112 | HIGH | **VERIFIED** | `backend/chatbot/*` (`chatbot.test.js`: 60/60 passing; pricing formulas, endpoints & internal stack excluded) |
| CR-SEC-18 | Production Android Release Keystore Verification & Live Twilio Env | HIGH | **CI VERIFIED / TWILIO PROD UNCONFIGURED** | `.github/workflows/build-apk.yml` enforces `signingConfigs.release`, rejects debug certs, and runs `apksigner verify --verbose --print-certs` SHA-256/SHA-1 comparison against configured keystore (verified in CI run `46309336138`, APK `v1.0.112`); Twilio live SMS webhook requires prod creds |
| CR-SEC-19 | KYC Staging Document Concurrent Ownership Race & Orphaned Rollback | HIGH | **VERIFIED** | `kyc.controller.js` (`bindRegistrationDocument` atomic `findOneAndUpdate` claim on `status: 'staging'`, `ownerId: null`, valid expiry; `releaseFailedRegistrationDocuments` rollback in `auth.controller.js`); verified via concurrent race test (`[201, 409]`) in `security.test.js` |
| CR-SEC-20 | Signed KYC Link Exact Document Version & Integrity Binding (`docId` + `sha256`) | HIGH | **VERIFIED** | `getSignedDocumentUrl`, `kycDocumentAuth`, & `getDocumentImage` bind and verify authoritative `KycDocument.docId`, `sha256`, `ownerId`, `storedRef`, `docType`, and active status (`uploaded`/`attached`), invalidating replaced, hash-changed, owner-changed, or deleted links (`security.test.js` `FINAL GATE (Signed KYC Version Binding)`) |
| CR-SEC-21 | Google Workspace Gmail OAuth2 & Email-Only Registration OTP | HIGH | **VERIFIED (Mocked CI) / LIVE GMAIL PENDING** | `backend/services/email/gmail.service.js` (`https://www.googleapis.com/auth/gmail.send` over HTTPS/TLS), fail-closed config validation, OTP deletion on delivery failure, Brevo & registration phone OTP removed (`registrationOtp.test.js` Test 15, `security.test.js`) |
| CR-SEC-22 | P0 Missing/Empty `sessionSeed` JWT Bypass & Obsolete `socket.js` Removal | **CRITICAL (P0)** | **VERIFIED** | `auth.js` & `server.js` reject missing/empty/stale `sessionSeed` (no legacy bypass); `suspendUser`/`warnUser`/`blockUser` rotate `currentSessionSeed`; obsolete `backend/socket/socket.js` deleted (`security.test.js` `P0 JWT SESSION REVOCATION`) |
| CR-SEC-23 | P0 SOS Emergency Contact & Notification Recipient Privacy Leak | **CRITICAL (P0)** | **VERIFIED** | `serializeSosForViewer` allowlist DTO in `sos.controller.js` strips `emergencyContacts`, phones & `notificationsSent` for non-owner ride participants across `getSOS`, `getSOSStatus`, `acknowledgeSOS`, `resolveSOS`, `cancelSOS`, `getActiveSOSForRide` (`sosSystem.test.js`) |
| CR-SEC-24 | Admin Route Permission & Superadmin Boundary Enforcement | HIGH | **VERIFIED** | `admin.middleware.js` `requirePermission(...)` & `isSuperAdmin` enforced across `admin.routes.js`, `incidents.routes.js`, `kyc.routes.js`, `sos.routes.js`; scoped admins cannot access unlisted resources or superadmin actions (`security.test.js` `ADMIN AUTHORIZATION`) |
| CR-SEC-25 | Registration OTP `role=admin` Domain Bypass, Production Gmail Readiness Probe, Atomic OTP Cooldown Race & Dedicated `otpAuthLimiter` | HIGH | **VERIFIED** | `sendRegistrationEmailOtp()` rejects `role=admin` (`403`), restricts public OTP roles to `['seeker','provider','both']` (`400`), & unconditionally enforces `validateCollegeEmail()`; `/api/health/ready` returns HTTP `503` if Gmail OAuth2 config invalid in production (`NODE_ENV=production`); `reserveEmailOtpSlot()` uses atomic MongoDB pipeline `findOneAndUpdate`; dedicated `otpAuthLimiter` prevents `/api/auth/register` double-counting (`registrationOtp.test.js` Tests 16–18) |
| CR-SEC-26 | Scoped SOS Admin Permissions, Render `/api/health/ready` Path & Cached Live Gmail OAuth Readiness | HIGH | **VERIFIED** | `sos.controller.js` (`getSOS`, `getSOSStatus`, `acknowledgeSOS`, `resolveSOS`, `cancelSOS`, `getActiveSOSForRide`, `getAllSOS`) & `sos.routes.js` verify `User` + `Admin` records with explicit `sos_view`, `sos_sensitive`, `sos_manage` permissions (legacy non-record admins blocked `403`, raw MongoDB SOS docs stripped via DTO); `render.yaml` `healthCheckPath: /api/health/ready`; `gmail.service.js` `verifyGmailOAuthReadiness()` verifies OAuth refresh with 5m success cache, `5000ms` timeout, & safe `invalid_grant` / recovery handling (`sosSystem.test.js` Test 5, `registrationOtp.test.js` Tests 17 & 19) |
| CR-SEC-27 | Socket.IO Unrestricted `userRole === 'admin'` Bypass, Scoped Admin Rooms, Provider/Ride Isolation & Live Session Verification | HIGH | **VERIFIED** | `admin.middleware.js` (`resolveAdminAuthorization`, `getAuthorizedAdminRooms`, `canJoinAdminRoom`) enforces active `User.role === 'admin'` + explicit enabled `Admin` DB record; `server.js` segregates `admin-reports`, `admin-verifications`, `admin-sos-sensitive`, `admin-users`, `admin-rides`, `admin-bookings`, & `admin-superadmin`, verifies `verifyActiveSocketSession()` on all privileged socket events, and `notifications.helper.js` + `sos.controller.js` route alerts strictly to authorized scoped channels (`security.test.js` `SOCKET.IO V18`) |
| CR-SEC-28 | Version 20 — Real-Time Socket.IO Room Eviction on Permission/Role/Booking Revocation, Explicit Admin Migration & Seeker Pending Rating Persistence | **CRITICAL (P0)** | **VERIFIED** | `server.js` (`reconcileSingleSocket`, `reconcileSocketAuthorizations`, Mongoose post-hooks + pre-broadcast reconciliation + 15s `.unref()` sweep) actively evicts revoked `admin*`, `provider-*`, & `ride-*` memberships before broadcasts arrive; `admin.middleware.js` + `admin.model.js` (`disabled` flag) remove implicit legacy admin fallback; `backend/scripts/migrate_legacy_admins.js` provides controlled dry-run/apply migration without superadmin promotion; `GET /api/ratings/pending` + `DashboardScreen.jsx`/`LiveTrackingScreen.jsx` persist unsubmitted seeker & provider post-ride ratings across app restarts (`security.test.js` Section 19) |
| CR-SEC-29 | Version 21 — Pre-Compile Mongoose Revocation Middleware, Isolated DB-Mutation Socket Tests & 3-Hour Ride Auto-Cancel | **CRITICAL (P0)** | **VERIFIED** | Removed ineffective post-compile hook registration from `server.js`; registered `attachSocketReconcileHooks()` (`backend/utils/socketReconcileHook.js`) directly inside `users.model.js`, `admin.model.js`, `bookings.model.js`, and `rides.model.js` BEFORE `mongoose.model()` compilation with safe error logging + 15s `.unref()` fallback sweep + explicit controller reconciliation before private broadcasts (`admin.controller.js`, `tracking.controller.js`, `sos.controller.js`); isolated DB-mutation Socket.IO test proves immediate room eviction without calling `notifyAdmins()` or `reconcileSocketAuthorizations()`; `autoCancelStaleRides()` (`rides.controller.js` + 5m `.unref()` sweep) auto-cancels both `active` & `in-progress` rides older than 3 hours along with pending/accepted bookings (`security.test.js` `VERSION 21 P0` & `3-HOUR AUTO-CANCEL`) |
| CR-SEC-30 | Version 23 — P1 Authenticated Media Signed-URL IDOR | **HIGH (P1)** | **VERIFIED** | Added persisted `MediaAsset` ownership & visibility records (`backend/media/mediaAsset.model.js`), `GET /api/media/signed-url` strict policy enforcement (`private`, `college`+verified KYC, `incident`+`reports` admin, `support`), short-lived `180s` URLs, `resourceType` validation, soft-delete revocation (`DELETE /api/media/asset`), and client visibility tagging (`security.test.js` `VERSION 23 P1 (Media Signed-URL Authorization)`) |
| CR-SEC-31 | Version 23 — Socket.IO Fail-Closed Revocation on DB/Reconciliation Errors & Community KYC Room Eviction | **HIGH (P1)** | **VERIFIED** | Replaced swallow-only catch in `reconcileSocketAuthorizations()` (`backend/server.js`) and `socketReconcileHook.js` with `failCloseSocket()` / `failCloseAllSockets()` stripping privileged rooms, emitting `session_terminated` (`RECONCILE_FAIL_CLOSED`), disconnecting affected sockets on DB/auth failure, returning explicit failure summaries, and evicting unverified `college-*` sockets (`security.test.js` `VERSION 23 P1 (Socket.IO Fail-Closed Revocation)`) |
| CR-SEC-32 | Version 23 — Community KYC Gate, Single-Ride Guard, Started-Ride 3h Auto-Cancel, Multi-Seeker Checklists & Cancel Sync | **MEDIUM** | **VERIFIED** | Enforced server & mobile KYC gating on Community (`403 KYC_REQUIRED`) + post-signup chat filtering (`createdAt >= user.createdAt`), strict 1-active/posted-ride limit (`ACTIVE_RIDE_EXISTS`), `startedAt`-tracked 3h expiry on `in-progress` rides, per-booking seeker checklists (only setting `ride.seekerChecklistCompleted` when all accepted bookings complete), direct seeker `rideCancelled` sync, Rapido-style pre-arrival pickup map & ETA, and consistent screen back navigation (`security.test.js` `VERSION 23 PRODUCT REGRESSIONS`) |
| CR-SEC-33 | Aadhaar Removal & Legacy Purge | **HIGH (DATA MINIMIZATION)** | **VERIFIED** | Aadhaar is NOT collected (`VALID_DOC_TYPES` & `REG_KYC_DOC_TYPES` limited to `collegeIdCard`, `drivingLicense`, `selfie`, `vehiclePhoto`); requests sending `aadhar` rejected with HTTP `400`; `backend/scripts/purge_aadhar.js` (`--dry-run` default, `--apply` safe unlink & DB unset) verified in `purge_aadhar.test.js` |
