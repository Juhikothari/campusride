// ══════════════════════════════════════════════════════
//  HOGO API SERVICE  —  React Native version
// ══════════════════════════════════════════════════════
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// Live Render backend API URL
export const API_BASE = 'https://campusride-backend-gwgr.onrender.com';
const BASE = `${API_BASE}/api`;

const SECURE_TOKEN_KEY = 'cr_token_sec';
const SECURE_REFRESH_TOKEN_KEY = 'cr_refresh_token_sec';
const SECURE_USER_KEY = 'cr_user_sec';
const ACCOUNT_RESTRICTION_KEY = '@cr_account_restriction';
const LEGACY_PLAINTEXT_CREDENTIAL_KEYS = ['cr_token', 'cr_refresh_token', 'token', 'refreshToken'];
const LEGACY_PLAINTEXT_USER_KEYS = ['cr_user', '@user'];
let webMemoryToken = '';
let webMemoryRefreshToken = '';
let webMemoryUser = '';
const restrictionListeners = new Set();
const sessionExpiredListeners = new Set();
let refreshInFlightPromise = null;
let lastRefreshHardFailed = false;

export const subscribeSessionExpired = (cb) => {
  sessionExpiredListeners.add(cb);
  return () => sessionExpiredListeners.delete(cb);
};

export const emitSessionExpired = () => {
  sessionExpiredListeners.forEach((cb) => {
    try { cb(); } catch (_) {}
  });
};

export const subscribeAccountRestriction = (cb) => {
  restrictionListeners.add(cb);
  return () => restrictionListeners.delete(cb);
};

export const emitAccountRestriction = (payload) => {
  restrictionListeners.forEach((cb) => {
    try { cb(payload); } catch (_) {}
  });
};

// ── Legacy AsyncStorage Credential & PII Purge (called once at startup before any auth call) ──
async function purgeSingleAsyncStorageKey(key, emitOnFailure = false) {
  try {
    await AsyncStorage.removeItem(key);
  } catch (_) {}

  let stillPresent = false;
  try {
    stillPresent = (await AsyncStorage.getItem(key)) !== null;
  } catch (_) {
    stillPresent = true;
  }

  if (!stillPresent) return true;

  // Retry removal once
  try {
    await AsyncStorage.removeItem(key);
  } catch (_) {}

  try {
    stillPresent = (await AsyncStorage.getItem(key)) !== null;
  } catch (_) {
    stillPresent = true;
  }

  if (stillPresent) {
    console.warn(`[Security] Failed to purge legacy AsyncStorage key "${key}".`);
    if (emitOnFailure) {
      emitSessionExpired();
    }
    return false;
  }
  return true;
}

export const sanitizeAccountRestrictionForStorage = (restr) => {
  if (!restr || typeof restr !== 'object') return null;
  const status = restr.status === 'blocked' ? 'blocked' : restr.status === 'suspended' ? 'suspended' : null;
  if (!status) return null;
  return {
    status,
    until: restr.until || null,
  };
};

export const getStoredAccountRestriction = async () => {
  try {
    const raw = await AsyncStorage.getItem(ACCOUNT_RESTRICTION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const sanitized = sanitizeAccountRestrictionForStorage(parsed);
    if (!sanitized) {
      await AsyncStorage.removeItem(ACCOUNT_RESTRICTION_KEY).catch(() => {});
      return null;
    }
    const keys = parsed && typeof parsed === 'object' ? Object.keys(parsed) : [];
    const hasLegacyFields = keys.some((k) => k !== 'status' && k !== 'until');
    if (hasLegacyFields) {
      await AsyncStorage.setItem(ACCOUNT_RESTRICTION_KEY, JSON.stringify(sanitized)).catch(() => {});
    }
    return sanitized;
  } catch (_) {
    await AsyncStorage.removeItem(ACCOUNT_RESTRICTION_KEY).catch(() => {});
    return null;
  }
};

export const setStoredAccountRestriction = async (restr) => {
  const sanitized = sanitizeAccountRestrictionForStorage(restr);
  if (!sanitized) {
    await AsyncStorage.removeItem(ACCOUNT_RESTRICTION_KEY).catch(() => {});
    return null;
  }
  await AsyncStorage.setItem(ACCOUNT_RESTRICTION_KEY, JSON.stringify(sanitized)).catch(() => {});
  return sanitized;
};

export const clearStoredAccountRestriction = async () => {
  await AsyncStorage.removeItem(ACCOUNT_RESTRICTION_KEY).catch(() => {});
};

async function purgeLegacyRestrictionReason() {
  try {
    const raw = await AsyncStorage.getItem(ACCOUNT_RESTRICTION_KEY);
    if (!raw) return;
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (_) {}
    const sanitized = sanitizeAccountRestrictionForStorage(parsed);
    if (!sanitized) {
      await AsyncStorage.removeItem(ACCOUNT_RESTRICTION_KEY).catch(() => {});
      return;
    }
    const keys = parsed && typeof parsed === 'object' ? Object.keys(parsed) : [];
    if (keys.some((k) => k !== 'status' && k !== 'until')) {
      // Remove legacy reason text while preserving non-PII { status, until }
      await AsyncStorage.removeItem(ACCOUNT_RESTRICTION_KEY).catch(() => {});
      await AsyncStorage.setItem(ACCOUNT_RESTRICTION_KEY, JSON.stringify(sanitized)).catch(() => {});
    }
  } catch (_) {
    await AsyncStorage.removeItem(ACCOUNT_RESTRICTION_KEY).catch(() => {});
  }
}

export const purgeLegacyPlaintextCredentials = async () => {
  let allCredentialsClean = true;
  for (const key of LEGACY_PLAINTEXT_CREDENTIAL_KEYS) {
    const clean = await purgeSingleAsyncStorageKey(key, true);
    if (!clean) allCredentialsClean = false;
  }
  for (const key of LEGACY_PLAINTEXT_USER_KEYS) {
    await purgeSingleAsyncStorageKey(key, false);
  }
  await purgeLegacyRestrictionReason();
  return allCredentialsClean;
};

// ── Token / User helpers (Strict Hardware-backed SecureStore for credentials) ──────────────
export const getToken = async () => {
  if (Platform.OS === 'web') {
    return webMemoryToken || (typeof window !== 'undefined' ? sessionStorage.getItem(SECURE_TOKEN_KEY) : '') || '';
  }

  // Native iOS & Android: Strictly hardware-backed SecureStore (no AsyncStorage fallback or migration)
  const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
  if (!isAvailable) {
    throw new Error('[Security] Hardware keystore / SecureStore is unavailable on this device.');
  }

  return (await SecureStore.getItemAsync(SECURE_TOKEN_KEY)) || '';
};

export const setToken = async (t) => {
  if (!t) return;

  if (Platform.OS === 'web') {
    webMemoryToken = t;
    if (typeof window !== 'undefined') sessionStorage.setItem(SECURE_TOKEN_KEY, t);
    return;
  }

  // Native iOS & Android: Hardware keystore only. Never fallback to AsyncStorage.
  const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
  if (!isAvailable) {
    throw new Error('[Security] Secure hardware storage is required but unavailable on this device. Login cannot proceed.');
  }

  await SecureStore.setItemAsync(SECURE_TOKEN_KEY, t, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
};

export const removeToken = async () => {
  if (Platform.OS === 'web') {
    webMemoryToken = '';
    if (typeof window !== 'undefined') sessionStorage.removeItem(SECURE_TOKEN_KEY);
    return;
  }

  try {
    const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
    if (isAvailable) {
      await SecureStore.deleteItemAsync(SECURE_TOKEN_KEY);
    }
  } catch (_) {}
};

export const getRefreshToken = async () => {
  if (Platform.OS === 'web') {
    return webMemoryRefreshToken || (typeof window !== 'undefined' ? sessionStorage.getItem(SECURE_REFRESH_TOKEN_KEY) : '') || '';
  }
  const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
  if (!isAvailable) return '';
  return (await SecureStore.getItemAsync(SECURE_REFRESH_TOKEN_KEY)) || '';
};

export const setRefreshToken = async (rt) => {
  if (!rt) return;
  if (Platform.OS === 'web') {
    webMemoryRefreshToken = rt;
    if (typeof window !== 'undefined') sessionStorage.setItem(SECURE_REFRESH_TOKEN_KEY, rt);
    return;
  }
  const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
  if (!isAvailable) {
    throw new Error('[Security] Secure hardware storage is required for refresh tokens.');
  }
  await SecureStore.setItemAsync(SECURE_REFRESH_TOKEN_KEY, rt, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
};

export const removeRefreshToken = async () => {
  if (Platform.OS === 'web') {
    webMemoryRefreshToken = '';
    if (typeof window !== 'undefined') sessionStorage.removeItem(SECURE_REFRESH_TOKEN_KEY);
    return;
  }
  try {
    const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
    if (isAvailable) {
      await SecureStore.deleteItemAsync(SECURE_REFRESH_TOKEN_KEY);
    }
  } catch (_) {}
};

export const isTokenExpiringSoon = (token, leewaySeconds = 60) => {
  if (!token || typeof token !== 'string') return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const json = typeof atob === 'function'
      ? atob(b64 + pad)
      : Buffer.from(b64 + pad, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    if (!payload?.exp) return false;
    return payload.exp * 1000 <= Date.now() + leewaySeconds * 1000;
  } catch {
    return false;
  }
};

export const refreshSessionOnce = async () => {
  if (refreshInFlightPromise) {
    return refreshInFlightPromise;
  }
  refreshInFlightPromise = (async () => {
    lastRefreshHardFailed = false;
    try {
      const rt = await getRefreshToken();
      if (!rt) {
        lastRefreshHardFailed = true;
        return null;
      }
      const deviceId = await AsyncStorage.getItem('@cr_device_id').catch(() => null);
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: rt, ...(deviceId ? { deviceId } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.token) {
        if (res.status === 401 || res.status === 403) {
          lastRefreshHardFailed = true;
          await removeToken().catch(() => {});
          await removeRefreshToken().catch(() => {});
          emitSessionExpired();
        }
        return null;
      }
      await setToken(data.token);
      if (data.refreshToken) {
        await setRefreshToken(data.refreshToken);
      }
      if (data.user) {
        await setUser(data.user).catch(() => {});
      }
      return data.token;
    } catch {
      return null;
    } finally {
      refreshInFlightPromise = null;
    }
  })();
  return refreshInFlightPromise;
};

export const sanitizeNonSensitiveUser = (u) => {
  if (!u || typeof u !== 'object') return null;
  const rawId = u._id || u.id || u.userId || '';
  if (!rawId && !u.role) return null;
  return {
    ...(u._id ? { _id: String(u._id) } : {}),
    id: String(rawId || ''),
    name: typeof u.name === 'string' ? u.name : '',
    role: typeof u.role === 'string' ? u.role : 'seeker',
    kycStatus: typeof u.kycStatus === 'string' ? u.kycStatus : 'none',
  };
};

export const getUser = async () => {
  if (Platform.OS === 'web') {
    const raw = webMemoryUser || (typeof window !== 'undefined' ? sessionStorage.getItem(SECURE_USER_KEY) : '');
    if (!raw) return null;
    try { return sanitizeNonSensitiveUser(JSON.parse(raw)); } catch { return null; }
  }
  const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
  if (!isAvailable) return null;
  const raw = await SecureStore.getItemAsync(SECURE_USER_KEY).catch(() => null);
  if (!raw) return null;
  try { return sanitizeNonSensitiveUser(JSON.parse(raw)); } catch { return null; }
};

export const setUser = async (u) => {
  const safeUser = sanitizeNonSensitiveUser(u);
  if (!safeUser) return removeUser();
  const payload = JSON.stringify(safeUser);

  // Always ensure legacy PII user cache is deleted from AsyncStorage
  for (const key of LEGACY_PLAINTEXT_USER_KEYS) {
    try { await AsyncStorage.removeItem(key); } catch (_) {}
  }

  if (Platform.OS === 'web') {
    webMemoryUser = payload;
    if (typeof window !== 'undefined') sessionStorage.setItem(SECURE_USER_KEY, payload);
    return;
  }
  const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
  if (!isAvailable) return;
  await SecureStore.setItemAsync(SECURE_USER_KEY, payload, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
  });
};

export const removeUser = async () => {
  for (const key of LEGACY_PLAINTEXT_USER_KEYS) {
    try { await AsyncStorage.removeItem(key); } catch (_) {}
  }
  if (Platform.OS === 'web') {
    webMemoryUser = '';
    if (typeof window !== 'undefined') sessionStorage.removeItem(SECURE_USER_KEY);
    return;
  }
  try {
    const isAvailable = await SecureStore.isAvailableAsync().catch(() => false);
    if (isAvailable) {
      await SecureStore.deleteItemAsync(SECURE_USER_KEY);
    }
  } catch (_) {}
};

const AUTH_SKIP_REFRESH_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout', '/auth/reset-password-otp', '/auth/reset-password'];

// ── Base fetch wrapper with 30-second timeout & silent 401 refresh ─
export const request = async (path, options = {}) => {
  const skipProactiveRefresh = AUTH_SKIP_REFRESH_PATHS.some((p) => path.startsWith(p));
  let token = await getToken();
  if (!skipProactiveRefresh && token && isTokenExpiringSoon(token, 45)) {
    const refreshed = await refreshSessionOnce();
    if (refreshed) token = refreshed;
  }
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const controller = new AbortController();
  const timeoutMs  = options.timeout || 30000; // Increased to 30s to allow Render free tier wakeups
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let res;
  try {
    res = await fetch(`${BASE}${path}`, { ...options, headers, signal: controller.signal });
  } catch (networkErr) {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (externalSignal?.aborted) {
      const abortErr = new Error('Request cancelled');
      abortErr.name = 'AbortError';
      abortErr.isAborted = true;
      throw abortErr;
    }
    // Automatic retry once for GET requests during backend spin-up
    if (!options._retry && (!options.method || options.method === 'GET')) {
      try {
        return await request(path, { ...options, _retry: true, timeout: 35000 });
      } catch (_) {}
    }
    if (networkErr.name === 'AbortError') {
      const err = new Error(`Request timed out. Server may be busy or waking up. Please retry in a moment.`);
      err.isTimeout = true;
      throw err;
    }
    throw new Error(
      `Unable to connect to the server. Please check your internet connection and try again.`
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (res.status === 404) {
      const err = new Error(`Endpoint not found (404). Server might be updating.`);
      err.status = 404;
      throw err;
    }
    const err = new Error(`Server returned non-JSON response (Status ${res.status}).`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json().catch(() => ({}));

  if (
    res.status === 401 &&
    !options._didRefresh &&
    !options._noRefresh &&
    !AUTH_SKIP_REFRESH_PATHS.some((p) => path.startsWith(p))
  ) {
    const newAccessToken = await refreshSessionOnce();
    if (newAccessToken) {
      return await request(path, { ...options, _didRefresh: true });
    }
    if (lastRefreshHardFailed) {
      await removeToken().catch(() => {});
      await removeRefreshToken().catch(() => {});
      emitSessionExpired();
    }
  }

  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.code;
    err.retryable = Boolean(data.retryable ?? (res.status >= 500 || res.status === 429));
    err.suspended = Boolean(data.suspended || data.code === 'ACCOUNT_SUSPENDED');
    err.blocked = Boolean(data.blocked || data.code === 'ACCOUNT_BLOCKED');
    err.suspensionReason = data.suspensionReason || data.blockReason || data.message || '';
    err.suspendedUntil = data.suspendedUntil || null;
    if (res.status === 403 && (err.suspended || err.blocked)) {
      emitAccountRestriction({
        status: err.blocked ? 'blocked' : 'suspended',
        reason: err.suspensionReason || data.message,
        until: err.suspendedUntil,
      });
    }
    throw err;
  }
  return data;
};

// ── Auth ──────────────────────────────────────────────
export const login             = (body) => request('/auth/login',    { method:'POST', body: JSON.stringify(body) });
export const logout            = ()     => request('/auth/logout',   { method:'POST' }).catch(() => ({}));
export const register          = (body) => request('/auth/register', { method:'POST', body: JSON.stringify(body) });
export const sendRegEmailOtp   = (email, college, role) => request('/auth/register/send-email-otp', { method:'POST', body: JSON.stringify({ email, college, role }) });
export const verifyRegEmailOtp = (email, otp) => request('/auth/register/verify-email-otp', { method:'POST', body: JSON.stringify({ email, otp }) });
export const getMe             = ()     => request('/auth/me');
export const forgotPassword    = (email) => request('/auth/send-otp', { method:'POST', body: JSON.stringify({ email }) });
export const sendOtp           = (email) => request('/auth/send-otp', { method:'POST', body: JSON.stringify({ email }) });
export const verifyOtp         = (email, otp) => request('/auth/verify-otp', { method:'POST', body: JSON.stringify({ email, otp }) });
export const resetPassword     = (payload) => {
  const body = typeof payload === 'object' ? payload : { resetToken: payload };
  return request('/auth/reset-password-otp', { method:'POST', body: JSON.stringify(body) });
};

// ── AI Chatbot ────────────────────────────────────────
export const sendChatbotMessage = (messages, signal) =>
  request('/chatbot/message', {
    method: 'POST',
    body: JSON.stringify({ messages }),
    timeout: 35000,
    ...(signal ? { signal } : {}),
  });

// ── Users ─────────────────────────────────────────────
export const getProfile        = ()     => request('/users/profile');
export const updateProfile     = (body) => request('/users/profile', { method:'PUT', body: JSON.stringify(body) });
export const updatePhoneNumber = (phone) => request('/users/profile/phone', { method:'PUT', body: JSON.stringify({ phone }) });
export const saveVehicle       = (data) => request('/users/profile/vehicle', { method:'PUT', body: JSON.stringify(data) });
export const deleteUserVehicle = (vehicleNumber) => request('/users/profile/vehicles/' + encodeURIComponent(vehicleNumber), { method: 'DELETE' });
export const getUserVehicles   = ()     => request('/users/profile/vehicles').catch(async () => {
  const profile = await getProfile().catch(() => null);
  if (profile?.vehicles && Array.isArray(profile.vehicles) && profile.vehicles.length > 0) return profile.vehicles;
  if (profile?.kycDocuments?.vehicleNumber) {
    const isApproved = profile.kycStatus === 'approved' || profile.kycDocuments.vehicleStatus === 'approved';
    return [{
      vehicleNumber: profile.kycDocuments.vehicleNumber,
      vehicleName: profile.kycDocuments.vehicleName || 'Registered Vehicle',
      vehicleType: profile.kycDocuments.vehicleType || 'car',
      status: isApproved ? 'approved' : (profile.kycDocuments.vehicleStatus || 'pending'),
    }];
  }
  return [];
});

// ── Location & Routing ────────────────────────────────
export const searchLocation    = (q, signal, bias) => {
  const params = new URLSearchParams({ q });
  if (bias?.lat && bias?.lng) {
    params.set('lat', String(bias.lat));
    params.set('lng', String(bias.lng));
  }
  return request(`/location/search?${params.toString()}`, signal ? { signal } : {});
};
export const forwardGeocode    = (address, signal) =>
  request(`/location/geocode?address=${encodeURIComponent(address)}`, signal ? { signal } : {});
export const searchPlaces      = (lat, lng, q = '', radius = 5000, types = '') => {
  const params = new URLSearchParams({ lat: String(lat), lng: String(lng), radius: String(radius) });
  if (q) params.set('q', q);
  if (types) params.set('types', types);
  return request(`/location/places?${params.toString()}`);
};
export const reverseGeocode    = (lat, lng, signal) => request(`/location/reverse?lat=${lat}&lng=${lng}`, signal ? { signal } : {});
export const resolveMapsLink   = (url) => request('/location/resolve-maps-link', { method:'POST', body: JSON.stringify({ url }) });
export const getOptimalRoute   = (fromLat, fromLng, toLat, toLng, waypoints = []) => {
  const wpParam = Array.isArray(waypoints) && waypoints.length
    ? `&waypoints=${encodeURIComponent(waypoints.filter(w => w?.lat != null && w?.lng != null).map(w => `${w.lat},${w.lng}`).join('|'))}`
    : '';
  return request(`/location/route?fromLat=${fromLat}&fromLng=${fromLng}&toLat=${toLat}&toLng=${toLng}${wpParam}`);
};
export const getDistance       = (fromLat, fromLng, toLat, toLng) =>
  request(`/location/distance?fromLat=${fromLat}&fromLng=${fromLng}&toLat=${toLat}&toLng=${toLng}`);
export const getDistanceMatrix = (origins = [], destinations = []) => {
  const oStr = origins.map(o => `${o.lat},${o.lng}`).join('|');
  const dStr = destinations.map(d => `${d.lat},${d.lng}`).join('|');
  return request(`/location/distance-matrix?origins=${encodeURIComponent(oStr)}&destinations=${encodeURIComponent(dStr)}`);
};
export const snapToRoad        = (points = [], enhancePath = false) => {
  const pStr = points.map(p => `${p.lat},${p.lng}`).join('|');
  return request(`/location/snap-to-road?points=${encodeURIComponent(pStr)}&enhancePath=${enhancePath ? 'true' : 'false'}`);
};

// ── Rides ─────────────────────────────────────────────
export const searchRides       = (params) => {
  const qs = new URLSearchParams(
    Object.fromEntries(Object.entries(params).filter(([,v]) => v !== undefined && v !== ''))
  ).toString();
  return request(`/ride/search?${qs}`);
};
export const getRideById       = (id)   => request(`/ride/${id}`);
export const createRide        = (body) => request('/ride/create', { method:'POST', body: JSON.stringify(body) });
export const getMyRides        = ()     => request('/ride/my');
export const startRide         = (id)   => request(`/ride/${id}/start`, { method:'POST' });
export const completeRide      = (id)   => request(`/ride/${id}/complete`, { method:'POST' });
export const cancelRide        = (id, reason) => request(`/ride/${id}/cancel`, { method:'POST', body: JSON.stringify({ reason }) });
export const markArrivedAtSeeker = (rideId, bookingId = null) =>
  request(`/ride/${rideId}/arrived`, { method:'POST', body: JSON.stringify(bookingId ? { bookingId } : {}) });
export const submitChecklist   = (rideId, body = {}) => request(`/ride/${rideId}/checklist`, { method:'POST', body: JSON.stringify(body) });
export const updateRideStatus  = (id, status) => {
  if (status === 'in-progress') return startRide(id);
  if (status === 'completed')   return completeRide(id);
  if (status === 'cancelled')   return cancelRide(id, 'Cancelled by provider');
  return request(`/ride/${id}`, { method:'PUT', body: JSON.stringify({ status }) });
};

// ── Bookings ──────────────────────────────────────────
// pickup / drop are optional: { lat, lng, address }. If omitted the ride's own points are used.
export const bookRide          = (rideId, seats = 1, pickup = null, drop = null, fare = null) =>
  request('/booking/request', { method:'POST', body: JSON.stringify({ rideId, seats, pickup, drop, ...(fare ? { fare } : {}) }) });
export const getPickupCode     = (bookingId) => request(`/booking/${bookingId}/pickup-code`);
export const updateBookingStop = (bookingId, action, code) =>
  request(`/booking/${bookingId}/stop`, { method:'PUT', body: JSON.stringify({ action, code }) });
// Provider: optimised pickup/drop order. loc = { lat, lng } of the vehicle (optional)
export const getRideStops      = (rideId, loc = null, includePending = false) => {
  const q = [];
  if (loc?.lat != null && loc?.lng != null) q.push(`lat=${loc.lat}`, `lng=${loc.lng}`);
  if (includePending) q.push('include=pending');
  return request(`/ride/${rideId}/stops${q.length ? `?${q.join('&')}` : ''}`);
};
export const getMyBookings     = ()     => request('/booking/my');
export const getRideRequests   = ()     => request('/booking/requests');
export const getRideBookings   = (rideId) => request(`/booking/ride/${rideId}`);
export const acceptBooking     = (id)   => request('/booking/respond', { method:'PUT', body: JSON.stringify({ bookingId: id, status: 'accepted' }) });
export const rejectBooking     = (id)   => request('/booking/respond', { method:'PUT', body: JSON.stringify({ bookingId: id, status: 'rejected' }) });
export const cancelBooking     = (id, reason) => request(`/booking/${id}/cancel`, { method:'DELETE', body: JSON.stringify({ reason }) });

// ── Ratings & Session-Wide Loop Prevention ───────────
const dismissedRatingKeysSession = new Set();
export const markRatingDismissedInSession = (rideId, targetId) => {
  if (rideId) dismissedRatingKeysSession.add(`${String(rideId)}:${String(targetId || '*')}`);
  if (rideId) dismissedRatingKeysSession.add(`${String(rideId)}:*`);
};
export const isRatingDismissedInSession = (rideId, targetId) => {
  if (!rideId) return false;
  return (
    dismissedRatingKeysSession.has(`${String(rideId)}:${String(targetId || '*')}`) ||
    dismissedRatingKeysSession.has(`${String(rideId)}:*`)
  );
};
export const submitRating             = (body) => request('/ratings', { method:'POST', body: JSON.stringify(body) });
export const getPendingRatings        = ()     => request('/ratings/pending');
export const recordRatingPromptAction = (body) => request('/ratings/prompt-action', { method:'POST', body: JSON.stringify(body) });
export const getMyRatings             = ()     => request('/ratings/my-ratings');

// ── KYC ───────────────────────────────────────────────
export const uploadRegistrationKycDocument = async (uri, docType) => {
  if (!uri || typeof uri !== 'string') throw new Error('Invalid file URI');
  if (uri.startsWith('private://kyc_private/')) return { storedRef: uri, regUploadToken: null };

  const filename = uri.split('/').pop() || `${docType}_${Date.now()}.jpg`;
  const ext = filename.split('.').pop()?.toLowerCase() || 'jpg';
  const mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';

  const formData = new FormData();
  formData.append('document', { uri, name: filename, type: mimeType });
  formData.append('docType', docType);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`${BASE}/kyc/register-upload`, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Upload failed (${res.status})`);
    return { storedRef: data.storedRef, regUploadToken: data.regUploadToken };
  } finally {
    clearTimeout(timer);
  }
};

export const uploadKycDocument = async (uri, docType) => {
  if (!uri || typeof uri !== 'string') throw new Error('Invalid file URI');
  if (uri.startsWith('private://kyc_private/')) return uri;

  let token = await getToken();
  if (!token || isTokenExpiringSoon(token, 45)) {
    const refreshed = await refreshSessionOnce();
    if (refreshed) token = refreshed;
  }
  const filename = uri.split('/').pop() || `${docType}_${Date.now()}.jpg`;
  const ext = filename.split('.').pop()?.toLowerCase() || 'jpg';
  const mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';

  const formData = new FormData();
  formData.append('document', { uri, name: filename, type: mimeType });
  formData.append('docType', docType);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`${BASE}/kyc/upload`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: formData,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Upload failed (${res.status})`);
    return data.storedRef;
  } finally {
    clearTimeout(timer);
  }
};
export const submitKyc         = (body) => request('/kyc/submit', { method:'POST', body: JSON.stringify(body) });
export const getKycStatus      = ()     => request('/kyc/status');

// ── Authenticated Backend Media Uploads (never unsigned direct Cloudinary) ──
export const MEDIA_PUBLIC_ID_REGEX = /^hogo_media\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/;
export const isMediaPublicId = (val) => typeof val === 'string' && MEDIA_PUBLIC_ID_REGEX.test(val.trim());

const mediaSignedUrlCache = new Map();
const mediaSignedUrlInFlight = new Map();

export const seedSignedMediaUrlCache = (publicId, resourceType = 'image', url, expiresInOrAt = 180) => {
  if (!isMediaPublicId(publicId) || !url) return;
  const rt = resourceType === 'raw' ? 'raw' : 'image';
  let ttlMs = 140000;
  if (typeof expiresInOrAt === 'string') {
    const parsedMs = new Date(expiresInOrAt).getTime() - Date.now() - 15000;
    if (Number.isFinite(parsedMs)) ttlMs = Math.max(5000, Math.min(140000, parsedMs));
  } else {
    ttlMs = Math.max(5000, Math.min(140000, (Number(expiresInOrAt) - 30) * 1000));
  }
  mediaSignedUrlCache.set(`${rt}:${publicId.trim()}`, {
    url,
    expiresAtMs: Date.now() + ttlMs,
  });
};

export const getMediaFileRequestSource = async (item, fallbackType = 'image') => {
  const publicId = typeof item === 'string'
    ? (isMediaPublicId(item) ? item.trim() : '')
    : (typeof item?.publicId === 'string' && isMediaPublicId(item.publicId) ? item.publicId.trim() : '');
  if (!publicId) return null;
  const rt = (typeof item === 'object' && item?.resourceType)
    ? item.resourceType
    : ((fallbackType === 'pdf' || fallbackType === 'raw' || item?.type === 'pdf' || item?.fileType === 'pdf') ? 'raw' : 'image');

  let token = await getToken();
  if (!token || isTokenExpiringSoon(token, 45)) {
    const refreshed = await refreshSessionOnce();
    if (refreshed) token = refreshed;
  }
  if (!token) return null;
  return {
    uri: `${BASE}/media/file?publicId=${encodeURIComponent(publicId)}&resourceType=${encodeURIComponent(rt)}`,
    headers: { Authorization: `Bearer ${token}` },
  };
};

export const clearSignedMediaUrlCache = (publicId, resourceType = 'image') => {
  if (!publicId) return;
  const rt = resourceType === 'raw' ? 'raw' : 'image';
  mediaSignedUrlCache.delete(`${rt}:${String(publicId).trim()}`);
};

export const getMediaSignedUrl = async (publicId, resourceType = 'image', { forceRefresh = false } = {}) => {
  const cleanId = typeof publicId === 'string' ? publicId.trim() : '';
  if (!isMediaPublicId(cleanId)) {
    throw new Error('Invalid media identifier');
  }
  const rt = resourceType === 'raw' ? 'raw' : 'image';
  const cacheKey = `${rt}:${cleanId}`;

  if (!forceRefresh) {
    const cached = mediaSignedUrlCache.get(cacheKey);
    if (cached && cached.url && cached.expiresAtMs > Date.now()) {
      return cached.url;
    }
  } else {
    mediaSignedUrlCache.delete(cacheKey);
  }

  if (mediaSignedUrlInFlight.has(cacheKey)) {
    return mediaSignedUrlInFlight.get(cacheKey);
  }

  const reqPromise = (async () => {
    const qs = `publicId=${encodeURIComponent(cleanId)}&resourceType=${encodeURIComponent(rt)}`;
    const data = await request(`/media/signed-url?${qs}`);
    if (!data?.url) throw new Error('Signed media URL unavailable');
    seedSignedMediaUrlCache(cleanId, rt, data.url, data.expiresInSeconds || 180);
    return data.url;
  })().finally(() => {
    mediaSignedUrlInFlight.delete(cacheKey);
  });

  mediaSignedUrlInFlight.set(cacheKey, reqPromise);
  return reqPromise;
};

export const resolveMediaRefUrl = async (item, fallbackType = 'image', { forceRefresh = false } = {}) => {
  if (!item) return null;
  if (typeof item === 'string') {
    const clean = item.trim();
    if (!clean) return null;
    if (isMediaPublicId(clean)) {
      return getMediaSignedUrl(clean, fallbackType === 'pdf' || fallbackType === 'raw' ? 'raw' : 'image', { forceRefresh });
    }
    if (/^(https?:|file:|content:|data:)/i.test(clean)) return clean;
    return null;
  }

  if (typeof item === 'object') {
    if (typeof item.publicId === 'string' && isMediaPublicId(item.publicId)) {
      const rt = item.resourceType || ((item.type === 'pdf' || item.fileType === 'pdf' || fallbackType === 'pdf' || fallbackType === 'raw') ? 'raw' : 'image');
      return getMediaSignedUrl(item.publicId, rt, { forceRefresh });
    }
    if (typeof item.uri === 'string' && /^(https?:|file:|content:|data:)/i.test(item.uri)) {
      return item.uri;
    }
    if (typeof item.url === 'string' && /^https?:/i.test(item.url)) {
      return item.url;
    }
  }
  return null;
};

export const uploadAuthenticatedMedia = async (uri, { type = 'image', visibility = 'private', college = null, incidentId = null, timeoutMs = 30000 } = {}) => {
  if (!uri || typeof uri !== 'string') throw new Error('Invalid media URI provided for upload');
  if (isMediaPublicId(uri)) return { publicId: uri.trim(), resourceType: type === 'pdf' ? 'raw' : 'image' };
  if (uri.startsWith('http://') || uri.startsWith('https://')) return { url: uri };

  let token = await getToken();
  if (!token || isTokenExpiringSoon(token, 45)) {
    const refreshed = await refreshSessionOnce();
    if (refreshed) token = refreshed;
  }
  if (!token) throw new Error('Authentication required for media upload');

  const filename = uri.split('/').pop() || `upload_${Date.now()}.${type === 'pdf' ? 'pdf' : 'jpg'}`;
  const fileExt = filename.split('.').pop()?.toLowerCase() || (type === 'pdf' ? 'pdf' : 'jpg');
  const mimeType = fileExt === 'png'
    ? 'image/png'
    : (fileExt === 'pdf' || type === 'pdf')
      ? 'application/pdf'
      : 'image/jpeg';

  const formData = new FormData();
  formData.append('file', { uri, name: filename, type: mimeType });
  if (visibility) formData.append('visibility', visibility);
  if (college) formData.append('college', college);
  if (incidentId) formData.append('incidentId', incidentId);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}/media/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Upload failed (${res.status})`);
    if (data?.publicId && data?.url) {
      seedSignedMediaUrlCache(data.publicId, data.resourceType || (type === 'pdf' ? 'raw' : 'image'), data.url, 180);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
};

// ── Community ─────────────────────────────────────────
export const getCommunityColleges = () => request('/community/colleges');
export const getCommunityPosts   = (type, college) => {
  const params = [];
  if (type) params.push(`type=${encodeURIComponent(type)}`);
  if (college) params.push(`college=${encodeURIComponent(college)}`);
  return request('/community' + (params.length ? `?${params.join('&')}` : ''));
};
export const createCommunityPost = (body)        => request('/community', { method:'POST', body: JSON.stringify(body) });
export const toggleCommunityLike = (id)          => request(`/community/${id}/like`, { method:'POST' });
export const addCommunityReply   = (id, content) => request(`/community/${id}/reply`, { method:'POST', body: JSON.stringify({ content }) });
export const deleteCommunityPost = (id)          => request(`/community/${id}`, { method:'DELETE' });
export const deleteCommunityReply = (postId, replyId) => request(`/community/${postId}/reply/${replyId}`, { method:'DELETE' });
export const joinWalkPost        = (id)          => request(`/community/${id}/join-walk`, { method:'POST' });
export const getChatMessages     = (college)     => request(college ? `/community/chat/${encodeURIComponent(college)}` : '/community/chat/messages');
export const sendChatMessage     = (message, anonymous = false, fileAttachment = null, college = null, targetScope = null) =>
  request('/community/chat/messages', {
    method: 'POST',
    body: JSON.stringify({
      message,
      anonymous,
      fileAttachment,
      ...(college ? { college } : {}),
      ...(targetScope ? { targetScope } : {}),
    }),
  });
export const reactToChatMessage  = (id, emoji)   => request(`/community/chat/${id}/react`, { method:'POST', body: JSON.stringify({ emoji }) });
export const deleteChatMessage   = (id)          => request(`/community/chat/${id}`, { method:'DELETE' });

// ── Rewards ───────────────────────────────────────────
export const getMyRewards  = () => request('/rewards/my');
export const claimMyReward = (id) => request(`/rewards/${id}/claim`, { method: 'POST' });

// ── Notifications ─────────────────────────────────────
export const getNotifications  = ()     => request('/notifications');
export const markNotificationsRead = () => request('/notifications/read-all', { method:'PUT' });
export const markNotificationRead  = (id) => request(`/notifications/${id}/read`, { method:'PUT' }).catch(() => ({}));

// ── SOS & Verified Emergency Contacts ─────────────────────────────
export const triggerSOS                 = (body) => request('/sos/trigger', { method:'POST', body: JSON.stringify(body) });
export const activateSOS                = (body) => request('/sos/activate', { method:'POST', body: JSON.stringify(body) });
export const getSOSStatus               = (sosId) => request(`/sos/${sosId}/status`);
export const updateSOSLocation          = (sosId, body) => request(`/sos/${sosId}/location`, { method:'POST', body: JSON.stringify(body) });
export const resolveSOS                 = (sosId, body = {}) => request(`/sos/${sosId}/resolve`, { method:'POST', body: JSON.stringify(body) });
export const getEmergencyContacts       = () => request('/sos/contacts');
export const addEmergencyContact        = (body) => request('/sos/contacts', { method:'POST', body: JSON.stringify(body) });
export const sendEmergencyContactOtp    = (contactId) => request(`/sos/contacts/${contactId}/send-otp`, { method:'POST' });
export const verifyEmergencyContactOtp  = (contactId, otp) => request(`/sos/contacts/${contactId}/verify`, { method:'POST', body: JSON.stringify({ otp }) });
export const setPrimaryEmergencyContact = (contactId) => request(`/sos/contacts/${contactId}/primary`, { method:'PATCH' });
export const deleteEmergencyContact     = (contactId) => request(`/sos/contacts/${contactId}`, { method:'DELETE' });
export const reportIncident    = (body) => request('/incidents/report', { method:'POST', body: JSON.stringify(body) });
export const getMyIncidents    = ()     => request('/incidents/my');

// ── Tracking ──────────────────────────────────────────
export const updateLocation    = (body) => request('/tracking/update', { method:'POST', body: JSON.stringify(body) });
export const getTracking       = (rideId) => request(`/tracking/${rideId}`);

// ── Admin ─────────────────────────────────────────────
export const getAdminStats     = ()     => request('/admin/stats');
export const getAllUsers        = ()     => request('/admin/users');
export const blockUser         = (id, reason) => request(`/admin/users/${id}/block`, { method:'PUT', body: JSON.stringify({ reason }) });
export const unblockUser       = (id)   => request(`/admin/users/${id}/unblock`, { method:'PUT' });
export const warnUser          = (userId, reason, incidentId) => request('/admin/users/warn', { method:'POST', body: JSON.stringify({ userId, reason, incidentId }) });
export const suspendUser       = (userId, reason, hours) => request('/admin/users/suspend', { method:'POST', body: JSON.stringify({ userId, reason, hours }) });
export const revokeSanctions   = (userId, incidentId, reason) => request('/admin/users/revoke-sanctions', { method:'POST', body: JSON.stringify({ userId, incidentId, reason }) });
export const getKycRequests    = (status = '') => request(`/admin/kyc${status ? '?status=' + status : ''}`);
export const approveKyc        = (id)   => request(`/admin/kyc/${id}`, { method:'PUT', body: JSON.stringify({ status: 'approved' }) }).catch(() => request(`/admin/kyc/${id}/approve`, { method:'PUT' }));
export const rejectKyc         = (id, remarks) => request(`/admin/kyc/${id}`, { method:'PUT', body: JSON.stringify({ status: 'rejected', remarks: remarks || 'Documents unclear' }) }).catch(() => request(`/admin/kyc/${id}/reject`, { method:'PUT', body: JSON.stringify({ remarks }) }));
export const getAdminRides     = (params = '') => request(`/admin/rides${params ? '?' + params : ''}`);
export const deleteAdminRide   = (id)   => request(`/admin/rides/${id}`, { method:'DELETE' });
export const getAdminIncidents = ()     => request('/admin/incidents');
export const updateIncidentStatus = (id, status) => request(`/admin/incidents/${id}/status`, { method:'PUT', body: JSON.stringify({ status }) });
export const getColleges       = (search = '') => request(`/colleges${search ? '?search=' + encodeURIComponent(search) : ''}`);
export const getPendingColleges = () => request('/admin/colleges/pending');
export const approveCollege     = (data) => request('/admin/colleges/approve', { method: 'POST', body: JSON.stringify(data) });
export const addAdminCollege    = (data) => request('/admin/colleges/add', { method: 'POST', body: JSON.stringify(data) });
export const deleteAdminCollege = (id) => request(`/admin/colleges/${id}`, { method: 'DELETE' });
export const registerPushToken = (token, platform) => request('/notifications/register-token', { method: 'POST', body: JSON.stringify({ token, platform }) });
export const unregisterPushToken = () => request('/notifications/unregister-token', { method: 'POST' }).catch(() => {});

// ── Generic API Client (matches axios-like calls across screens) ──
export const apiClient = {
  resolveMapsLink,
  getPickupCode,
  updateBookingStop,
  getRideStops,
  get: (path, config = {}) => {
    let p = path;
    if (config.params) {
      const q = new URLSearchParams(
        Object.fromEntries(Object.entries(config.params).filter(([, v]) => v !== undefined && v !== ''))
      ).toString();
      if (q) p += (p.includes('?') ? '&' : '?') + q;
    }
    return request(p, { method: 'GET', headers: config.headers }).then(data => ({ data }));
  },
  post: (path, body = {}, config = {}) =>
    request(path, { method: 'POST', body: JSON.stringify(body), headers: config.headers }).then(data => ({ data })),
  put: (path, body = {}, config = {}) =>
    request(path, { method: 'PUT', body: JSON.stringify(body), headers: config.headers }).then(data => ({ data })),
  delete: (path, config = {}) =>
    request(path, { method: 'DELETE', headers: config.headers }).then(data => ({ data })),
};
