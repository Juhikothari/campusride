# HOGO (CampusRide) — Production Environment Configuration Guide

**Updated:** November 25, 2026  
**Target Platform:** Render Web Service (Single-Instance Persistent Disk) / AWS / Docker  
**Status:** Updated Configuration Guide (Production secrets not stored in repository)  

---

## 1. Required Production Environment Variables

| Variable Name | Required? | Example / Format | Security Notes |
|---|---|---|---|
| `NODE_ENV` | **YES** | `production` | Enforces fail-closed database startup, disables verbose error stack traces. |
| `PORT` | **YES** | `10000` (Render) / `5000` | Port for Express HTTP/WebSocket server. |
| `MONGODB_URI` | **YES** | `mongodb+srv://user:pass@cluster.mongodb.net/hogo?retryWrites=true&w=majority` | Production database connection string. Must start with `mongodb://` or `mongodb+srv://`. If absent in production, server fails closed immediately. |
| `JWT_SECRET` | **YES** | `64-character-hex-or-base64-random-string` | Secret key for 15-minute HS256 access JWT signing and short-lived signed URLs. Minimum **32 characters** required in production (`validateProductionSecurityConfig`). |
| `OTP_HMAC_SECRET` | **YES (Prod)** | `64-character-random-string` (`openssl rand -hex 32`) | Secret key for HMAC-SHA256 hashing of OTP codes, reset tokens, and 30-day rotating refresh tokens (`OtpChallenge`, `RefreshToken`). Minimum **32 characters** required in production; server fails closed on startup if missing. |
| `KYC_ENCRYPTION_KEY` | **YES (Prod)** | 32-byte base64 (`openssl rand -base64 32`) | Active AES-256-GCM key used to encrypt all private KYC documents at rest on disk. Server fails closed in production if missing or not 32 decoded bytes. |
| `KYC_ENCRYPTION_KEY_ID` | Optional | `1` (integer `1..255`) | Key identifier byte embedded in ciphertext header for key rotation (defaults to `1`). |
| `KYC_ENCRYPTION_KEY_PREVIOUS` | Optional (Rotation) | 32-byte base64 | Previous AES-256-GCM key retained during key rotation so existing encrypted KYC files decrypt cleanly until migrated. |
| `KYC_ENCRYPTION_KEY_PREVIOUS_ID` | Optional (Rotation) | `1` (integer `1..255`) | Key identifier byte matching `KYC_ENCRYPTION_KEY_PREVIOUS`. |
| `KYC_ALLOW_LEGACY_V1` | Optional | `false` (default in Prod) | Must remain `false` in production; only enable temporarily when decrypting un-migrated V1 KYC files before running `encrypt_existing_kyc.js`. |
| `EMAIL_PROVIDER` | **YES** | `gmail` | Must be set to `gmail` for production transactional OTP & support email delivery. No fallback provider is used. |
| `GOOGLE_EMAIL` | **YES** | `admin@hogo.company` | Authorized Google Workspace sender email identity (`From` & `Reply-To`). |
| `SUPPORT_EMAIL` | Optional | `admin@hogo.company` | Support inbox fallback if `GOOGLE_EMAIL` is unset (defaults to `GOOGLE_EMAIL` / `admin@hogo.company`). |
| `GOOGLE_CLIENT_ID` | **YES** | `your_client_id` | Google Cloud OAuth2 Client ID (backend secret only; never exposed to client). |
| `GOOGLE_CLIENT_SECRET` | **YES** | `your_client_secret` | Google Cloud OAuth2 Client Secret (backend secret only; redacted from errors/logs). |
| `GOOGLE_REFRESH_TOKEN` | **YES** | `your_refresh_token` | Google OAuth2 offline refresh token scoped to `https://www.googleapis.com/auth/gmail.send`. |
| `REQUIRE_REGISTRATION_OTP` | **YES (Prod)** | `true` | Backend fails closed and mandates college email OTP verification for every non-admin registration in `NODE_ENV=production` even if unset. OTP challenges & single-use tokens are stored hashed in MongoDB (`OtpChallenge`). |
| `SMS_PROVIDER` | **SOS Only (Optional)** | `twilio`, `fast2sms`, or `msg91` | Required only if enabling backend automated SOS emergency SMS dispatch & emergency contact verification (registration does NOT use phone OTP). |
| `KYC_STORAGE_DIR` | **YES (Prod)** | `/data/uploads/kyc_private` | Persistent disk mount path for private KYC files (`render.yaml`). Single-instance durable; multi-instance requires S3/R2. |
| `OLA_MAPS_API_KEY` / `OLA_MAPS_CLIENT_ID` / `OLA_MAPS_CLIENT_SECRET` | Recommended | Backend secrets only | Server-side Ola Maps credentials for Indian autocomplete, geocoding, directions, matrix & nearby search. |
| `FRONTEND_URL` | Optional | `https://campusride.app` | Production web application URL for CORS allowlisting. |
| `PHOTON_URL` / `NOMINATIM_URL` / `OSRM_URL` | Optional | `https://photon.komoot.io` / `https://router.project-osrm.org` | Self-hosted or public OpenStreetMap geocoding and routing backends. |
| `GEOAPIFY_API_KEY` | Optional | `your_geoapify_key` | Optional fallback geocoding provider when Photon/Nominatim are degraded. |
| `GROQ_API_KEY` | **YES (AI Chat)** | `gsk_...` | Server-side only Groq API key for HOGO AI Assistant (`/api/chatbot/message`). Never expose to React Native client. |
| `GROQ_MODEL` | Optional | `llama-3.3-70b-versatile` | Configurable primary Groq model (with `llama-3.1-8b-instant` fallback). |
| `EXPO_PUBLIC_MAPLIBRE_STYLE_URL` | Optional (Mobile) | `https://tiles.openfreemap.org/styles/liberty` | Vector tile style URL consumed by `@maplibre/maplibre-react-native`. |

---

## 2. Third-Party Service Credentials (SMS, Storage)

### SMS Gateway (Emergency SOS & Emergency Contacts Only — Registration is Email OTP Only)
Registration uses **college email OTP only** via Google Workspace Gmail OAuth2 (`EMAIL_PROVIDER=gmail`). Automated backend SOS SMS dispatch uses `SMS_PROVIDER` (`twilio`, `fast2sms`, or `msg91`) and safely falls back to native `expo-sms` device SMS composer (`client_action_required`) when unconfigured.

To enable backend-automated SMS dispatch:

**Option A: Twilio**
```env
SMS_PROVIDER=twilio
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_twilio_auth_token
TWILIO_PHONE_NUMBER=+1234567890
# Required canonical base URL or explicit callback URL for strict HMAC validation (do NOT rely on spoofable headers)
TWILIO_WEBHOOK_URL=https://campusride-backend-gwgr.onrender.com/api/sos/webhook/twilio
# Or set WEBHOOK_BASE_URL / PUBLIC_URL / RENDER_EXTERNAL_URL
```
> **Note:** Until `TWILIO_AUTH_TOKEN` is configured, `POST /api/sos/webhook/twilio` fails closed with HTTP 503 `TWILIO_NOT_CONFIGURED`.

**Option B: MSG91 (India DLT Transactional Flow v5)**
```env
SMS_PROVIDER=msg91
MSG91_AUTH_KEY=your_msg91_authkey
MSG91_TEMPLATE_ID=your_dlt_flow_template_id
MSG91_SENDER_ID=HOGOSM
```

**Option C: Fast2SMS (India)**
```env
SMS_PROVIDER=fast2sms
FAST2SMS_API_KEY=your_fast2sms_api_key
FAST2SMS_ROUTE=q
```

### Cloudinary (Authenticated Media Uploads)
Used for backend-authenticated media uploads (`POST /api/media/upload`, `type: 'authenticated'`, accessed via signed time-limited `private_download_url` or `/api/media/file`). Mobile clients do **not** use unsigned presets (`EXPO_PUBLIC_CLOUDINARY_*` variables are removed). Private KYC identity documents (College ID, Live Selfie, Driving License — **Aadhaar is NOT collected**) are strictly encrypted with AES-256-GCM on disk (`backend/uploads/kyc_private/` or `KYC_STORAGE_DIR`) and never sent to Cloudinary.
```env
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
```

---

## 3. Deployment Configuration (`render.yaml`)

```yaml
services:
  - type: web
    name: campusride-backend
    runtime: node
    rootDir: backend
    buildCommand: npm install
    startCommand: node server.js
    envVars:
      - key: NODE_ENV
        value: production
      - key: PORT
        value: 10000
      - key: KYC_STORAGE_DIR
        value: /data/uploads/kyc_private
      - key: REQUIRE_REGISTRATION_OTP
        value: "true"
      # Set secrets & provider configs in Render dashboard -> Environment:
      # MONGODB_URI, JWT_SECRET (>= 32 chars), OTP_HMAC_SECRET (>= 32 chars),
      # KYC_ENCRYPTION_KEY, KYC_ENCRYPTION_KEY_ID, KYC_ENCRYPTION_KEY_PREVIOUS, KYC_ENCRYPTION_KEY_PREVIOUS_ID, KYC_ALLOW_LEGACY_V1=false,
      # EMAIL_PROVIDER=gmail, GOOGLE_EMAIL=admin@hogo.company, SUPPORT_EMAIL=admin@hogo.company,
      # GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN,
      # SMS_PROVIDER, TWILIO_*, FAST2SMS_*, MSG91_*, CLOUDINARY_*, FRONTEND_URL, GROQ_*, OLA_MAPS_*
    healthCheckPath: /api/health/ready
```

---

## 4. Secret Management & Admin Provisioning Best Practices
1. **Never commit `.env` files**: `.gitignore` must always include `.env`, `*.key`, and `uploads/kyc_private/`.
2. **CLI-Only Admin Provisioning (No Public `ADMIN_KEY` Registration)**: Public `/api/auth/register` rejects `admin`/`superadmin` roles (`400`). Provision new administrator accounts via CLI out-of-band: `cd backend && node scripts/create_admin.js --email <admin-email> --role admin`.
3. **Log Sanitization**: Database URIs containing passwords are automatically masked (`//***:***@`) in application logs.
4. **Rotating Secrets**: If `JWT_SECRET` is rotated, all existing sessions and tokens are automatically revoked, requiring users to log in again.
