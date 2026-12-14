# HOGO (CampusRide)

Peer-to-peer verified campus ride-pooling platform (Express 5 + MongoDB backend in `backend/`, Expo React Native mobile app in `campusride-mobile/`).

## KYC & Data Minimization Policy
- HOGO verifies campus affiliation via **College ID Card**, **Live Selfie**, and **Driving License** (for ride providers).
- **Aadhaar is NOT collected** anywhere in the backend API, database schemas, or mobile app; requests attempting to submit or upload Aadhaar document types are rejected with HTTP `400`.
- All configuration uses `MONGODB_URI` (see [ENVIRONMENT_CONFIGURATION_GUIDE.md](./ENVIRONMENT_CONFIGURATION_GUIDE.md) and [render.yaml](./render.yaml)).
