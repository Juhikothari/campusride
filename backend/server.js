// backend/server.js
// ✅ FIX: Force IPv4 DNS resolution globally — prevents ENETUNREACH on IPv6-only paths
// This must be the VERY FIRST line before any require() that does networking
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');

const express       = require('express');
const mongoose      = require("mongoose");
const cors          = require('cors');
const helmet        = require('helmet');
const mongoSanitize = require('mongo-sanitize');
const rateLimit     = require('express-rate-limit');
const jwt           = require('jsonwebtoken');
const dotenv        = require('dotenv');
const connectDB     = require('./config/db');
const http          = require("http");
const socketIo      = require("socket.io");

dotenv.config();
// Database connection managed on server startup or on require

const app    = express();
// Trust Render / reverse-proxy X-Forwarded-For so each client gets an isolated rate-limit bucket
app.set('trust proxy', 1);
// Use Express built-in 'simple' query parser (no qs nested object parsing) to prevent parameter pollution
app.set('query parser', 'simple');
const server = http.createServer(app);

global.io = null;

// ==========================================
// 1. PRODUCTION SECURITY HEADERS (HELMET)
// ==========================================
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https://res.cloudinary.com", "https://*.openstreetmap.org", "https://*.tile.openstreetmap.org", "https://tiles.openfreemap.org"],
      connectSrc: ["'self'", "https://oauth2.googleapis.com", "https://gmail.googleapis.com", "https://api.cloudinary.com", "https://exp.host", "https://*.onrender.com", "https://tiles.openfreemap.org", "https://photon.komoot.io", "https://router.project-osrm.org"],
      fontSrc: ["'self'", "data:"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: [],
    }
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// ==========================================
// 2. CORS
// ==========================================
const DEV_LOCAL_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3000',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:3000',
];

const getAllowedCorsOrigins = () => {
  const configured = [];
  if (process.env.FRONTEND_URL) {
    for (const entry of String(process.env.FRONTEND_URL).split(',')) {
      const clean = entry.trim();
      if (clean) configured.push(clean);
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    configured.push(...DEV_LOCAL_ORIGINS);
  }
  return configured;
};

app.use(cors({
  origin: function(origin, callback) {
    if (!origin) return callback(null, true);
    const dynamicAllowed = getAllowedCorsOrigins();
    if (dynamicAllowed.indexOf(origin) !== -1) return callback(null, true);
    if (process.env.NODE_ENV !== 'production') return callback(null, true);
    return callback(new Error('Blocked by CORS security policy'));
  },
  credentials: true,
  methods: ['GET','POST','PUT','DELETE','OPTIONS','PATCH'],
  allowedHeaders: ['Content-Type','Authorization']
}));

// Helper to detect MongoDB operator / dotted-path keys ($ or .) recursively
const hasDangerousObjectKey = (value, depth = 0) => {
  if (!value || typeof value !== 'object' || depth > 20) return false;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasDangerousObjectKey(item, depth + 1)) return true;
    }
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key.includes('$') || key.includes('.')) return true;
    if (hasDangerousObjectKey(value[key], depth + 1)) return true;
  }
  return false;
};

// ==========================================
// 3. BODY PARSERS & NOSQL INJECTION PROTECTION
// ==========================================
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Reject keys containing '$' or '.' in query or body with 400, then sanitize residual values
app.use((req, res, next) => {
  if (hasDangerousObjectKey(req.query) || hasDangerousObjectKey(req.body)) {
    return res.status(400).json({
      code: 'INVALID_INPUT_KEY',
      message: 'Request contains invalid parameter or field keys.'
    });
  }
  if (req.body) req.body = mongoSanitize(req.body);
  if (req.params) req.params = mongoSanitize(req.params);
  if (req.query) {
    for (const key in req.query) {
      req.query[key] = mongoSanitize(req.query[key]);
    }
  }
  next();
});

// ==========================================
// 4. RATE LIMITING
// ==========================================
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests from this client, please try again after 15 minutes.' }
});
app.use('/api/', globalLimiter);

const createAuthLimiter = (max = 25, msg = 'Too many authentication attempts, please try again after 15 minutes.') => rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: msg }
});
const loginLimiter = createAuthLimiter(40);
const registerLimiter = createAuthLimiter(25);
const passwordResetLimiter = createAuthLimiter(25);
const supportLimiter = createAuthLimiter(25);
const otpAuthLimiter = createAuthLimiter(30, 'Too many OTP requests, please try again after 15 minutes.');
app.use('/api/auth/login', loginLimiter);
app.use('/api/auth/refresh', createAuthLimiter(40));
app.use('/api/auth/register', (req, res, next) => (
  req.path === '/' ? registerLimiter(req, res, next) : next()
));
app.use('/api/auth/register/send-email-otp', otpAuthLimiter);
app.use('/api/auth/register/verify-email-otp', otpAuthLimiter);
app.use('/api/auth/send-otp', otpAuthLimiter);
app.use('/api/auth/forgot-password', passwordResetLimiter);
app.use('/api/auth/verify-otp', otpAuthLimiter);
app.use('/api/auth/reset-password', passwordResetLimiter);
app.use('/api/auth/contact-support', supportLimiter);

// ==========================================
// 5. REQUEST LOGGING (Sanitized: No credentials or tokens)
// ==========================================
const {
  sanitizeUrlForLogging,
  stripQueryFromUrl,
  sanitizeLogText,
  sanitizeErrorForClient
} = require('./utils/sanitize');

app.use((req, res, next) => {
  const sanitizedUrl = sanitizeUrlForLogging(req.originalUrl || req.url);
  console.log(`[${new Date().toISOString()}] ${req.method} ${sanitizedUrl}`);
  next();
});

// ==========================================
// 6. SOCKET.IO (Authenticated & Room Authorized)
// ==========================================
const io = socketIo(server, {
  cors: {
    origin: function(origin, callback) {
      if (!origin) return callback(null, true);
      if (getAllowedCorsOrigins().indexOf(origin) !== -1) return callback(null, true);
      if (process.env.NODE_ENV !== 'production') return callback(null, true);
      return callback(new Error('Blocked by Socket.IO CORS security policy'));
    },
    methods: ["GET","POST"],
    credentials: true
  },
  transports: ['websocket', 'polling'],
  pingTimeout: 60000,
  pingInterval: 25000,
  maxHttpBufferSize: 1e6
});

global.io = io;
app.set("io", io);

io.engine.on("connection_error", (err) => {
  console.log('Socket.IO Connection Error:', { code: err.code, message: err.message });
});

const connectedUsers = new Map();

// Helper to forcibly disconnect all active sockets of a user
global.disconnectUserSockets = (userId, reason = 'session_revoked') => {
  try {
    const uIdStr = userId.toString();
    for (const [id, s] of io.of("/").sockets) {
      if (s.userId === uIdStr) {
        s.emit('session_terminated', { reason });
        // Allow Socket.IO frame flush before tearing down underlying transport
        setTimeout(() => {
          try { s.disconnect(true); } catch {}
        }, 25);
        console.log(`🔌 Forcibly disconnected socket ${s.id} for user ${uIdStr} (${reason})`);
      }
    }
    connectedUsers.delete(uIdStr);
  } catch (e) {
    console.error('Error disconnecting user sockets:', e.message);
  }
};

const {
  resolveAdminAuthorization,
  hasAdminPermission,
  getAuthorizedAdminRooms,
  canJoinAdminRoom,
} = require('./admin/admin.middleware');

let customReconcileAuthResolver = null;

function setReconcileAuthResolverForTesting(fn) {
  customReconcileAuthResolver = typeof fn === 'function' ? fn : null;
}

function failCloseSocket(targetSocket, reason = 'reconciliation_failed', code = 'RECONCILE_FAIL_CLOSED') {
  if (!targetSocket) return;
  for (const room of Array.from(targetSocket.rooms || [])) {
    if (room !== targetSocket.id) {
      try { targetSocket.leave(room); } catch {}
    }
  }
  targetSocket.isVerifiedAdmin = false;
  targetSocket.isSuperAdmin = false;
  targetSocket.isLegacyAdmin = false;
  targetSocket.adminPermissions = [];
  targetSocket.adminRole = null;
  targetSocket.userRole = null;
  try {
    targetSocket.emit('session_terminated', { reason, code });
  } catch {}
  if (targetSocket.userId) {
    connectedUsers.delete(String(targetSocket.userId));
  }
  setTimeout(() => {
    try { targetSocket.disconnect(true); } catch {}
  }, 25);
}

/**
 * Reconciles a single connected Socket.IO client against live MongoDB User, Admin, Ride, and Booking records.
 * Actively leaves any stale administrative, provider, ride, or community room memberships and forcibly disconnects
 * sockets whose user account is restricted, whose sessionSeed has been revoked, or whose reconciliation fails (fail-closed).
 */
async function reconcileSingleSocket(targetSocket) {
  if (!targetSocket || !targetSocket.userId) return { disconnected: false, failed: false, authCtx: null };

  try {
    const authResolver = customReconcileAuthResolver || resolveAdminAuthorization;
    const authCtx = await authResolver(targetSocket.userId);
    const liveUser = authCtx?.user;

    const isSessionValid = Boolean(
      liveUser &&
      authCtx.isActive &&
      typeof targetSocket.sessionSeed === 'string' &&
      liveUser.currentSessionSeed &&
      liveUser.currentSessionSeed === targetSocket.sessionSeed
    );

    if (!isSessionValid) {
      const reason = !liveUser
        ? 'account_deleted'
        : (!authCtx?.isActive ? 'account_restricted' : 'session_revoked');
      failCloseSocket(targetSocket, reason, 'SESSION_REVOKED');
      return { disconnected: true, failed: false, authCtx };
    }

    const wasVerifiedAdmin = Boolean(targetSocket.isVerifiedAdmin);

    // Always refresh verified metadata from live DB records
    targetSocket.userRole = authCtx.isVerifiedAdmin ? 'admin' : liveUser.role;
    targetSocket.adminRole = authCtx.adminRole;
    targetSocket.adminPermissions = [...authCtx.permissions];
    targetSocket.isVerifiedAdmin = authCtx.isVerifiedAdmin;
    targetSocket.isLegacyAdmin = authCtx.isLegacyAdmin;
    targetSocket.isSuperAdmin = authCtx.isSuperAdmin;
    targetSocket.userCollege = liveUser.college || '';

    // 1. Reconcile administrative rooms ('admin', 'admins', 'admin-*')
    const authorizedAdminRooms = new Set(getAuthorizedAdminRooms(authCtx));
    const currentRooms = Array.from(targetSocket.rooms || []);

    for (const room of currentRooms) {
      if (room === 'admin' || room === 'admins' || room.startsWith('admin-')) {
        if (!authorizedAdminRooms.has(room)) {
          targetSocket.leave(room);
          targetSocket.emit('room_access_revoked', { room, reason: 'admin_permission_revoked' });
        }
      }
    }

    if (wasVerifiedAdmin && !authCtx.isVerifiedAdmin) {
      targetSocket.emit('authorization_revoked', { reason: 'admin_access_revoked' });
    }

    // 2. Reconcile private provider rooms ('provider-*')
    for (const room of currentRooms) {
      if (room.startsWith('provider-')) {
        const targetProviderId = room.slice('provider-'.length);
        const isSelfProvider = targetProviderId === targetSocket.userId && ['provider', 'both'].includes(liveUser.role);
        const isAuthorizedProviderAdmin = authCtx.isSuperAdmin || hasAdminPermission(authCtx, 'bookings');
        if (!isSelfProvider && !isAuthorizedProviderAdmin) {
          targetSocket.leave(room);
          targetSocket.emit('room_access_revoked', { room, reason: 'provider_authorization_revoked' });
        }
      }
    }

    // 3. Reconcile private ride rooms ('ride-*')
    const rideRooms = currentRooms.filter((r) => r.startsWith('ride-'));
    if (rideRooms.length > 0) {
      const Ride = require('./rides/rides.model');
      const Booking = require('./bookings/bookings.model');
      const canAdminJoinRide = authCtx.isSuperAdmin || hasAdminPermission(authCtx, 'rides');

      const rideIds = rideRooms
        .map((r) => r.slice('ride-'.length))
        .filter((id) => mongoose.isValidObjectId(id));

      const [rides, acceptedBookings] = await Promise.all([
        rideIds.length > 0 ? Ride.find({ _id: { $in: rideIds } }).select('providerId status') : [],
        rideIds.length > 0
          ? Booking.find({
              rideId: { $in: rideIds },
              seekerId: targetSocket.userId,
              status: 'accepted',
            }).select('rideId')
          : [],
      ]);

      const rideMap = new Map(rides.map((r) => [String(r._id), r]));
      const acceptedRideSet = new Set(acceptedBookings.map((b) => String(b.rideId)));

      for (const room of rideRooms) {
        const rId = room.slice('ride-'.length);
        const rideDoc = rideMap.get(rId);
        const isRideActive = Boolean(rideDoc && !['completed', 'cancelled'].includes(rideDoc.status));
        const isRideProvider = Boolean(
          isRideActive &&
          rideDoc.providerId.toString() === targetSocket.userId &&
          ['provider', 'both'].includes(liveUser.role)
        );
        const isAcceptedSeeker = Boolean(isRideActive && acceptedRideSet.has(rId));
        const isAuthorizedRideAdmin = Boolean(canAdminJoinRide && isRideActive);

        if (!isRideProvider && !isAcceptedSeeker && !isAuthorizedRideAdmin) {
          targetSocket.leave(room);
          targetSocket.emit('room_access_revoked', { room, reason: 'ride_authorization_revoked' });
        }
      }
    }

    // 4. Reconcile community college rooms ('college-*'): require verified admin or approved KYC
    if (!authCtx.isVerifiedAdmin && liveUser.kycStatus !== 'approved') {
      for (const room of currentRooms) {
        if (room.startsWith('college-')) {
          targetSocket.leave(room);
          targetSocket.emit('room_access_revoked', { room, reason: 'kyc_required' });
        }
      }
    }

    return { disconnected: false, failed: false, authCtx };
  } catch (err) {
    console.error('[Socket Reconcile Fail-Closed]:', err?.message || err);
    failCloseSocket(targetSocket, 'reconciliation_failed', 'RECONCILE_FAIL_CLOSED');
    return { disconnected: true, failed: true, error: err?.message || 'reconciliation_failed', authCtx: null };
  }
}

let reconcileInFlightPromise = null;
let reconcileNeedsAnotherPass = false;

function failCloseAllSockets(reason = 'reconciliation_failed') {
  if (!io || io.of('/').sockets.size === 0) return 0;
  let closed = 0;
  for (const [, s] of io.of('/').sockets) {
    if (!s.userId) continue;
    failCloseSocket(s, reason, 'RECONCILE_FAIL_CLOSED');
    closed += 1;
  }
  return closed;
}

async function reconcileSocketAuthorizations({ userIds, strict = false } = {}) {
  if (!io || io.of('/').sockets.size === 0) {
    return { ok: true, totalChecked: 0, disconnectedCount: 0, failedCount: 0, errors: [] };
  }

  const filterSet = Array.isArray(userIds) && userIds.length > 0
    ? new Set(userIds.map((id) => String(id)))
    : null;

  if (mongoose.connection.readyState !== 1) {
    let disconnectedCount = 0;
    for (const [, s] of io.of('/').sockets) {
      if (!s.userId) continue;
      if (filterSet && !filterSet.has(String(s.userId))) continue;
      failCloseSocket(s, 'database_unavailable', 'RECONCILE_FAIL_CLOSED');
      disconnectedCount += 1;
    }
    const failSummary = {
      ok: false,
      totalChecked: disconnectedCount,
      disconnectedCount,
      failedCount: disconnectedCount,
      reason: 'database_unavailable',
      errors: disconnectedCount > 0 ? ['MongoDB unavailable during socket authorization reconciliation'] : [],
    };
    if (strict && disconnectedCount > 0) {
      throw new Error('Socket authorization reconciliation failed closed: database unavailable');
    }
    return failSummary;
  }

  if (reconcileInFlightPromise) {
    reconcileNeedsAnotherPass = true;
    return reconcileInFlightPromise;
  }

  const runPass = async () => {
    const passFilterSet = Array.isArray(userIds) && userIds.length > 0
      ? new Set(userIds.map((id) => String(id)))
      : null;

    const tasks = [];
    for (const [, s] of io.of('/').sockets) {
      if (!s.userId) continue;
      if (passFilterSet && !passFilterSet.has(String(s.userId))) continue;
      tasks.push(reconcileSingleSocket(s));
    }
    if (tasks.length === 0) {
      return { ok: true, totalChecked: 0, disconnectedCount: 0, failedCount: 0, errors: [] };
    }
    const results = await Promise.all(tasks);
    const failedResults = results.filter((r) => r?.failed);
    const disconnectedCount = results.filter((r) => r?.disconnected).length;
    return {
      ok: failedResults.length === 0,
      totalChecked: results.length,
      disconnectedCount,
      failedCount: failedResults.length,
      errors: failedResults.map((r) => r.error).filter(Boolean),
    };
  };

  let lastSummary = { ok: true, totalChecked: 0, disconnectedCount: 0, failedCount: 0, errors: [] };
  reconcileInFlightPromise = (async () => {
    do {
      reconcileNeedsAnotherPass = false;
      lastSummary = await runPass();
    } while (reconcileNeedsAnotherPass);
    return lastSummary;
  })().finally(() => {
    reconcileInFlightPromise = null;
  });

  const finalSummary = await reconcileInFlightPromise;
  if (strict && finalSummary.failedCount > 0) {
    throw new Error(`Socket authorization reconciliation failed closed (${finalSummary.failedCount} failed)`);
  }
  return finalSummary;
}

global.reconcileSocketAuthorizations = reconcileSocketAuthorizations;
global.reconcileAdminSocketRooms = reconcileSocketAuthorizations;
global.failCloseAllSockets = failCloseAllSockets;

// Authorization-critical Mongoose post-hooks are registered pre-compilation inside each
// respective model file (users.model.js, admin.model.js, bookings.model.js, rides.model.js)
// via utils/socketReconcileHook.js. Keep a periodic safety sweep for external out-of-band DB mutations.
setInterval(() => {
  reconcileSocketAuthorizations().catch(() => {});
}, 15000).unref();

io.on("connection", (socket) => {
  console.log("✅ Socket Connected:", socket.id, "Transport:", socket.conn.transport.name);
  socket.emit('connected', { socketId: socket.id, timestamp: new Date().toISOString() });

  // Rate limit events per socket
  socket.use(([event, ...args], next) => {
    const now = Date.now();
    socket.eventTimestamps = (socket.eventTimestamps || []).filter(t => now - t < 1000);
    if (socket.eventTimestamps.length >= 30) {
      socket.emit('rate_limit_exceeded', { message: 'Too many socket events. Slow down.' });
      return next(new Error('Rate limit exceeded on socket events'));
    }
    socket.eventTimestamps.push(now);
    next();
  });

  // Re-verify active user status, live currentSessionSeed, and Admin permissions from MongoDB
  // AND immediately evict stale room memberships before every privileged socket action.
  const verifyActiveSocketSession = async () => {
    if (!socket.userId || !socket.sessionSeed) {
      socket.emit('error', { message: 'Authentication required', code: 'AUTH_REQUIRED' });
      return null;
    }

    const { disconnected, authCtx } = await reconcileSingleSocket(socket);
    if (disconnected || !authCtx) {
      return null;
    }
    return authCtx;
  };

  // Cryptographically verify identity on authenticate
  socket.on('authenticate', async (data) => {
    try {
      if (!data?.token) {
        return socket.emit('authenticated', { success: false, error: 'Authentication token required' });
      }

      let decoded;
      try {
        decoded = jwt.verify(data.token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      } catch (jwtErr) {
        return socket.emit('authenticated', { success: false, error: 'Invalid or expired token' });
      }

      const verifiedUserId = decoded.userId;
      if (!verifiedUserId) {
        return socket.emit('authenticated', { success: false, error: 'Token missing user identity' });
      }

      const authCtx = await resolveAdminAuthorization(verifiedUserId);
      const user = authCtx.user;

      if (!user) {
        return socket.emit('authenticated', { success: false, error: 'User account not found' });
      }

      if (!authCtx.isActive) {
        return socket.emit('authenticated', { success: false, error: 'Account is restricted or suspended' });
      }

      // Prevent identity switching on an already authenticated socket
      if (socket.userId && socket.userId !== user._id.toString()) {
        return socket.emit('authenticated', {
          success: false,
          error: 'Identity switching on an active socket connection is prohibited'
        });
      }

      // Single-device session verification (strictly rejects missing, empty, or stale sessionSeed)
      if (
        typeof decoded.sessionSeed !== 'string' ||
        !decoded.sessionSeed.trim() ||
        !user.currentSessionSeed ||
        user.currentSessionSeed !== decoded.sessionSeed
      ) {
        return socket.emit('authenticated', {
          success: false,
          error: 'Session expired, replaced, or revoked. Please log in again.',
          code: 'SESSION_REVOKED'
        });
      }

      // Clear previous rooms during legitimate re-authentication
      for (const room of socket.rooms) {
        if (room !== socket.id) socket.leave(room);
      }

      // Derive role & scoped permissions strictly server-side from User + Admin documents
      socket.userId = user._id.toString();
      socket.userRole = authCtx.isVerifiedAdmin ? 'admin' : user.role;
      socket.adminRole = authCtx.adminRole;
      socket.adminPermissions = [...authCtx.permissions];
      socket.isVerifiedAdmin = authCtx.isVerifiedAdmin;
      socket.isLegacyAdmin = authCtx.isLegacyAdmin;
      socket.isSuperAdmin = authCtx.isSuperAdmin;
      socket.userCollege = user.college || '';
      socket.sessionSeed = decoded.sessionSeed;

      connectedUsers.set(socket.userId, {
        socketId: socket.id,
        userType: socket.userRole,
        adminRole: socket.adminRole,
        joinedAt: new Date()
      });

      // Join personal user rooms
      socket.join(`user-${socket.userId}`);
      socket.join(`seeker-${socket.userId}`);

      if (['provider', 'both'].includes(user.role)) {
        socket.join(`provider-${socket.userId}`);
      }

      // STRICT SCOPED AUTHORIZATION: Join only the administrative rooms explicitly permitted by DB role & permissions
      const authorizedAdminRooms = getAuthorizedAdminRooms(authCtx);
      for (const adminRoom of authorizedAdminRooms) {
        socket.join(adminRoom);
      }
      if (authorizedAdminRooms.length > 0) {
        console.log(`🛡️  Verified Admin ${socket.userId} (${socket.adminRole}) joined scoped admin rooms: ${authorizedAdminRooms.join(', ')}`);
      }

      // Auto-join user to verified college room + global broadcast room (requires approved KYC or verified admin)
      if (authCtx.isVerifiedAdmin || user.kycStatus === 'approved') {
        socket.join('college-__all__');
        if (user.college) {
          const collegeRoom = `college-${user.college.trim().toLowerCase().replace(/\s+/g, '-')}`;
          socket.join(collegeRoom);
          socket.collegeRoom = collegeRoom;
        }
      }

      socket.emit('authenticated', {
        success: true,
        userId: socket.userId,
        userType: socket.userRole,
        adminRole: socket.adminRole,
        permissions: socket.adminPermissions,
        isLegacyAdmin: socket.isLegacyAdmin,
        isSuperAdmin: socket.isSuperAdmin,
        authorizedRooms: authorizedAdminRooms,
        college: socket.userCollege
      });
      console.log(`✅ User ${socket.userId} authenticated with role ${socket.userRole}`);
    } catch (error) {
      socket.emit('authenticated', { success: false, error: error.message });
    }
  });

  // Explicit administrative room join handler: enforces live DB Admin record & permission check per room
  socket.on("join-admin", async (payload) => {
    try {
      const targetRoom = typeof payload === 'string'
        ? payload.trim()
        : String(payload?.room || '').trim();
      const authCtx = await verifyActiveSocketSession();
      if (!authCtx) return;

      if (!canJoinAdminRoom(authCtx, targetRoom)) {
        return socket.emit('error', {
          message: 'Access denied: Insufficient administrative socket permissions',
          code: 'ADMIN_SOCKET_FORBIDDEN',
          room: targetRoom,
        });
      }

      socket.join(targetRoom);
      socket.emit('joined-admin', { room: targetRoom });
    } catch (err) {
      socket.emit('error', { message: err.message });
    }
  });

  // Authorized provider room join: only active self-provider, superadmin, or verified bookings-permission admin
  socket.on("join-provider", async (providerId) => {
    try {
      const authCtx = await verifyActiveSocketSession();
      if (!authCtx) return;

      const cleanProviderId = String(providerId || '').trim();
      if (!cleanProviderId || !mongoose.isValidObjectId(cleanProviderId)) {
        return socket.emit('error', { message: 'Valid providerId is required', code: 'INVALID_PROVIDER_ID' });
      }

      const isSelfProvider = cleanProviderId === socket.userId && ['provider', 'both'].includes(authCtx.user.role);
      const isAuthorizedAdmin = authCtx.isSuperAdmin || hasAdminPermission(authCtx, 'bookings');

      if (!isSelfProvider && !isAuthorizedAdmin) {
        return socket.emit('error', {
          message: "Access denied: You cannot join another provider's private channel",
          code: 'PROVIDER_SOCKET_FORBIDDEN',
        });
      }

      if (!isSelfProvider) {
        const User = require('./users/users.model');
        const targetProvider = await User.findById(cleanProviderId).select('_id');
        if (!targetProvider) {
          return socket.emit('error', { message: 'Provider not found', code: 'PROVIDER_NOT_FOUND' });
        }
      }

      socket.join(`provider-${cleanProviderId}`);
      socket.emit('joined-provider', { providerId: cleanProviderId });
    } catch (err) {
      socket.emit('error', { message: err.message });
    }
  });

  // Authorized ride room join: only active ride provider, accepted/completed seeker, superadmin, or verified 'rides' admin
  socket.on("join-ride", async (rideId) => {
    try {
      const authCtx = await verifyActiveSocketSession();
      if (!authCtx) return;

      const cleanRideId = String(rideId || '').trim();
      if (!cleanRideId || !mongoose.isValidObjectId(cleanRideId)) {
        return socket.emit('error', { message: 'Valid rideId is required', code: 'INVALID_RIDE_ID' });
      }

      const Ride = require('./rides/rides.model');
      const Booking = require('./bookings/bookings.model');
      const ride = await Ride.findById(cleanRideId).select('providerId status');
      if (!ride) return socket.emit('error', { message: 'Ride not found' });

      const isRideActive = !['completed', 'cancelled'].includes(ride.status);
      const isProvider = isRideActive && ride.providerId.toString() === socket.userId && ['provider', 'both'].includes(authCtx.user.role);
      const isSeeker = isRideActive && await Booking.exists({
        rideId: cleanRideId,
        seekerId: socket.userId,
        status: 'accepted'
      });
      const isAuthorizedAdmin = isRideActive && (authCtx.isSuperAdmin || hasAdminPermission(authCtx, 'rides'));

      if (isProvider || isSeeker || isAuthorizedAdmin) {
        socket.join(`ride-${cleanRideId}`);
        socket.emit('joined-ride', { rideId: cleanRideId });
      } else {
        socket.emit('chat-error', {
          message: 'Unauthorized: You are not an accepted participant in this ride',
          code: 'RIDE_SOCKET_FORBIDDEN',
        });
      }
    } catch (err) {
      socket.emit('error', { message: err.message });
    }
  });

  // ── Community chat: join college room ─────────────────────────
  socket.on("join-college-chat", async (payload) => {
    try {
      const authCtx = await verifyActiveSocketSession();
      if (!authCtx) {
        return socket.emit('college-chat-error', { message: 'Authentication required' });
      }

      const user = authCtx.user;
      if (!authCtx.isVerifiedAdmin && user?.kycStatus !== 'approved') {
        return socket.emit('college-chat-error', { message: 'KYC verification required for Campus Community' });
      }

      const rawTarget = payload && typeof payload === 'object' ? payload.college : '';
      const cleanRequested = String(rawTarget || '').trim().toLowerCase();
      const targetCollege = authCtx.isVerifiedAdmin && cleanRequested
        ? (cleanRequested === 'all' || cleanRequested === '__all__' ? '__all__' : cleanRequested)
        : String(user?.college || '').trim().toLowerCase();

      if (!targetCollege && !authCtx.isVerifiedAdmin) {
        return socket.emit('college-chat-error', { message: 'College not registered for user' });
      }

      socket.join('college-__all__');
      const collegeRoom = targetCollege ? `college-${targetCollege.replace(/\s+/g, '-')}` : 'college-__all__';
      socket.join(collegeRoom);
      socket.collegeRoom = collegeRoom;
      socket.userCollege = user?.college || '';
      socket.emit('college-chat-joined', { college: targetCollege || '__all__', room: collegeRoom });
    } catch (error) {
      socket.emit('college-chat-error', { message: 'Could not join college community' });
    }
  });

  // ── Community chat: send message (with server-verified sender) ────
  socket.on("send-community-message", async (data, ack) => {
    try {
      const authCtx = await verifyActiveSocketSession();
      if (!authCtx) {
        socket.emit('college-chat-error', { message: 'Authentication required' });
        if (typeof ack === 'function') ack({ ok: false, error: 'Authentication required' });
        return;
      }

      const { message, anonymous, fileAttachment, college, targetScope } = data || {};
      const hasAttachment = Boolean(fileAttachment && typeof fileAttachment === 'object' && (fileAttachment.publicId || fileAttachment.url));
      if (!message?.trim() && !hasAttachment) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Empty message' });
        return;
      }

      const User    = require('./users/users.model');
      const ChatMsg = require('./community/chatmsg.model');
      const { normalizeStoredMediaItem } = require('./utils/mediaRef');
      const user = await User.findById(socket.userId).select('college name usn blocked isBlocked suspended kycStatus');

      if (!user || user.blocked || user.isBlocked || user.suspended) {
        socket.emit('college-chat-error', { message: 'Unauthorized or account restricted' });
        if (typeof ack === 'function') ack({ ok: false, error: 'Unauthorized or account restricted' });
        return;
      }

      if (!authCtx.isVerifiedAdmin && user.kycStatus !== 'approved') {
        socket.emit('college-chat-error', { message: 'KYC verification required for Campus Community' });
        if (typeof ack === 'function') ack({ ok: false, error: 'KYC verification required' });
        return;
      }

      const userCollegeLower = String(user.college || '').trim().toLowerCase();
      const rawTarget = targetScope === 'all' ? '__all__' : college;
      const requestedTarget = String(rawTarget || '').trim().toLowerCase();
      let targetCollege = userCollegeLower;

      if (authCtx.isVerifiedAdmin) {
        targetCollege = requestedTarget
          ? ((requestedTarget === 'all' || requestedTarget === '__all__') ? '__all__' : requestedTarget)
          : (userCollegeLower || '__all__');
      } else {
        if (!userCollegeLower) {
          socket.emit('college-chat-error', { message: 'Unauthorized or account restricted' });
          if (typeof ack === 'function') ack({ ok: false, error: 'College not set' });
          return;
        }
        if (requestedTarget && requestedTarget !== userCollegeLower) {
          socket.emit('college-chat-error', { message: 'Unauthorized target college' });
          if (typeof ack === 'function') ack({ ok: false, error: 'Unauthorized target college' });
          return;
        }
      }

      let safeFileAttachment;
      if (hasAttachment) {
        const normalizedFile = normalizeStoredMediaItem(fileAttachment, {
          defaultKind: fileAttachment.fileType === 'image' ? 'image' : 'pdf',
        });
        if (normalizedFile.error) {
          socket.emit('college-chat-error', { message: normalizedFile.error });
          if (typeof ack === 'function') ack({ ok: false, error: normalizedFile.error });
          return;
        }
        safeFileAttachment = {
          publicId: normalizedFile.value.publicId,
          resourceType: normalizedFile.value.resourceType,
          name: normalizedFile.value.name || 'Document.pdf',
          size: normalizedFile.value.size || 0,
          fileType: normalizedFile.value.fileType || (normalizedFile.value.resourceType === 'raw' ? 'pdf' : 'image'),
        };
      }

      const collegeRoom = `college-${targetCollege.replace(/\s+/g, '-')}`;
      if (!socket.rooms.has(collegeRoom)) {
        socket.join(collegeRoom);
        socket.collegeRoom = collegeRoom;
        socket.userCollege = user.college;
      }

      const isAnon = !!anonymous;

      const saved = await ChatMsg.create({
        college:        targetCollege,
        sender:         socket.userId,
        message:        message ? message.trim() : '',
        anonymous:      isAnon,
        fileAttachment: safeFileAttachment,
      });

      const payload = {
        _id:            saved._id,
        senderId:       isAnon ? null : socket.userId,
        senderName:     isAnon ? 'Anonymous' : user.name,
        senderUsn:      isAnon ? '' : (user.usn || ''),
        college:        targetCollege === '__all__' ? '__all__' : (targetCollege === userCollegeLower ? user.college : targetCollege),
        isAllColleges:  targetCollege === '__all__',
        message:        message ? message.trim() : '',
        anonymous:      isAnon,
        fileAttachment: saved.fileAttachment || null,
        reactions:      [],
        createdAt:      saved.createdAt.toISOString(),
      };

      if (targetCollege === '__all__') {
        io.sockets?.adapter?.rooms?.forEach((_, roomName) => {
          if (typeof roomName === 'string' && roomName.startsWith('college-')) {
            io.to(roomName).emit("receive-community-message", payload);
          }
        });
      } else {
        io.to(collegeRoom).emit("receive-community-message", payload);
      }
      if (typeof ack === 'function') ack({ ok: true, message: payload });
    } catch (error) {
      console.error("send-community-message error:", error.message);
      socket.emit('college-chat-error', { message: 'Failed to send message' });
      if (typeof ack === 'function') ack({ ok: false, error: 'Failed to send message' });
    }
  });

  // ── Community chat: delete own message (or authorized moderator for own college / superadmin) ──
  socket.on("delete-community-message", async (data) => {
    try {
      const authCtx = await verifyActiveSocketSession();
      if (!authCtx) return;

      const { messageId } = data || {};
      if (!messageId || !mongoose.isValidObjectId(String(messageId))) return;

      const ChatMsg = require('./community/chatmsg.model');
      const msg = await ChatMsg.findById(messageId);
      if (!msg) return;

      const isSender = msg.sender.toString() === socket.userId;
      const userCollegeLower = String(authCtx.user?.college || '').trim().toLowerCase();
      const canModerateCollege = authCtx.isVerifiedAdmin && hasAdminPermission(authCtx, 'users', 'reports') &&
        (authCtx.isSuperAdmin || (userCollegeLower && userCollegeLower === msg.college));

      if (!isSender && !canModerateCollege) {
        return socket.emit('college-chat-error', { message: 'Unauthorized to delete this community message' });
      }

      const slug = String(msg.college || '').trim().toLowerCase().replace(/\s+/g, '-');
      await msg.deleteOne();
      if (slug === '__all__') {
        io.sockets?.adapter?.rooms?.forEach((_, roomName) => {
          if (typeof roomName === 'string' && roomName.startsWith('college-')) {
            io.to(roomName).emit("community-message-deleted", { messageId });
          }
        });
      } else {
        io.to(`college-${slug}`).emit("community-message-deleted", { messageId });
      }
    } catch (err) {
      console.error("delete-community-message error:", err.message);
    }
  });

  // ── Ride chat (Authorized participants or verified superadmin only) ──
  socket.on("send-message", async (data) => {
    try {
      const authCtx = await verifyActiveSocketSession();
      if (!authCtx) return;

      const Chat = require('./chat/chat.model');
      const Ride = require('./rides/rides.model');
      const Booking = require('./bookings/bookings.model');
      const { rideId, message } = data || {};

      if (!rideId || !mongoose.isValidObjectId(String(rideId)) || !message?.trim()) return;

      const user = authCtx.user;
      const ride = await Ride.findById(rideId).select('college providerId');
      if (!ride) return;

      const isProvider = ride.providerId.toString() === socket.userId;
      const isSeeker = await Booking.exists({
        rideId,
        seekerId: socket.userId,
        status: { $in: ['accepted', 'completed'] }
      });

      if (!isProvider && !isSeeker && !authCtx.isSuperAdmin) {
        socket.emit('chat-error', { message: 'You are not an authorized participant in this ride.' });
        return;
      }

      const chat = new Chat({ rideId, sender: socket.userId, message: message.trim() });
      await chat.save();
      io.to(`ride-${rideId}`).emit("receive-message", {
        rideId,
        senderId: socket.userId,
        senderName: user.name,
        message: message.trim(),
        createdAt: chat.createdAt
      });
    } catch (error) {
      console.error("Chat error:", error.message);
    }
  });

  socket.conn.on("upgrade", () => {
    console.log(`Socket ${socket.id} upgraded to ${socket.conn.transport.name}`);
  });

  socket.on("disconnect", (reason) => {
    console.log("❌ Socket Disconnected:", socket.id, "Reason:", reason);
    if (socket.userId) {
      connectedUsers.delete(socket.userId);
    }
  });
});

// ==========================================
// 5. HEALTH ROUTES (LIVENESS & DATABASE-AWARE READINESS)
// ==========================================
app.get('/', (req, res) => res.json({
  message: 'HOGO API is running!',
  timestamp: new Date().toISOString(),
  socketConnections: connectedUsers.size
}));

// Liveness probe: confirms the Node.js process is responsive
app.get('/api/health/live', (req, res) => {
  res.status(200).json({
    status: 'alive',
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  });
});

// Readiness probe: confirms database connection AND live Google Workspace Gmail OAuth2 readiness
app.get('/api/health/ready', async (req, res) => {
  const dbState = mongoose.connection.readyState;
  if (dbState !== 1) {
    return res.status(503).json({
      status: 'not_ready',
      database: dbState === 2 ? 'connecting' : 'disconnected',
      error: 'Database is not ready to serve traffic'
    });
  }

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    const { getGmailReadinessStatus } = require('./services/email/gmail.service');
    const gmailStatus = await getGmailReadinessStatus(process.env);
    if (!gmailStatus.ready) {
      const isMissingConfig = ['GMAIL_CONFIG_INCOMPLETE', 'EMAIL_PROVIDER_INVALID'].includes(gmailStatus.code);
      return res.status(503).json({
        status: 'not_ready',
        database: 'connected',
        email: isMissingConfig ? 'unconfigured' : 'unavailable',
        code: gmailStatus.code,
        error: gmailStatus.message || 'Email OTP delivery is unavailable: Gmail OAuth2 readiness check failed.',
      });
    }
  }

  return res.status(200).json({
    status: 'ready',
    database: 'connected',
    email: isProd ? 'gmail' : 'test_mode',
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  });
});

// Backward-compatible database-aware health endpoints
app.get('/api/health', (req, res) => {
  const isConnected = mongoose.connection.readyState === 1;
  if (isConnected) {
    return res.status(200).json({ status: 'OK', database: 'connected', uptime: process.uptime() });
  }
  return res.status(503).json({ status: 'DEGRADED', database: 'disconnected', uptime: process.uptime() });
});

app.get('/health', (req, res) => {
  const isConnected = mongoose.connection.readyState === 1;
  const status = isConnected ? 200 : 503;
  res.status(status).json({
    status: isConnected ? 'OK' : 'DEGRADED',
    database: isConnected ? 'Connected' : 'Disconnected',
    socketConnections: connectedUsers.size
  });
});

app.get('/api/ping', (req, res) => res.send('pong'));

app.get('/socket-test', (req, res) => res.json({
  socketIoVersion: require('socket.io/package.json').version,
  activeConnections: connectedUsers.size,
  transports: ['websocket', 'polling']
}));

// ==========================================
// 6. ROUTES
// ==========================================
app.use('/api/auth',          require('./auth/auth.routes'));
app.use('/api/users',         require('./users/users.routes'));
app.use('/api/location',      require('./location/location.routes'));
app.use('/api/ride',          require('./rides/rides.routes'));
app.use('/api/booking',       require('./bookings/bookings.routes'));
app.use('/api/ratings',       require('./ratings/ratings.routes'));
app.use('/api/kyc',           require('./kyc/kyc.routes'));
app.use('/api/media',         require('./media/media.routes'));
app.use('/api/tracking',      require('./tracking/tracking.routes'));
app.use('/api/chat',          require('./chat/chat.routes'));
app.use('/api/admin',         require('./admin/admin.routes'));
app.use('/api/alerts',        require('./alerts/alerts.routes'));
app.use('/api/sos',           require('./sos/sos.routes'));
app.use('/api/incidents',     require('./incidents/incidents.routes'));
app.use('/api/notifications', require('./notifications/notifications.routes'));
app.use('/api/rewards',       require('./rewards/rewards.routes'));
app.use('/api/community',     require('./community/community.routes'));
app.use('/api/chatbot',       require('./chatbot/chatbot.routes'));
app.use('/api/colleges',      require('./colleges/colleges.routes'));

// ==========================================
// 7. ERROR HANDLERS (Sanitized — Never expose query strings, tokens, or stack traces)
// ==========================================
app.use((req, res) => {
  const safeLogUrl = sanitizeUrlForLogging(req.originalUrl || req.url);
  const safePath = stripQueryFromUrl(req.path || req.originalUrl || '/');
  console.log(`❌ 404: ${req.method} ${safeLogUrl}`);
  res.status(404).json({ error: 'Route not found', path: safePath, method: req.method });
});

app.use((err, req, res, next) => {
  console.error('❌ Error:', sanitizeLogText(err?.message || 'Internal Server Error'));
  const status = err.name === 'MulterError' ? 400 : (err.status || 500);
  res.status(status).json({
    error: sanitizeErrorForClient(err),
    code: err.code || (status === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR')
  });
});

const validateProductionSecurityConfig = (env = process.env) => {
  if (env.MONGO_URI && !env.MONGODB_URI) {
    throw new Error('FATAL: MONGO_URI is no longer supported when MONGODB_URI is unset. Set MONGODB_URI instead.');
  }
  const isRenderDeployment = Boolean(
    String(env.RENDER || '').toLowerCase() === 'true' ||
    env.RENDER_SERVICE_ID ||
    env.RENDER_SERVICE_NAME ||
    env.RENDER_EXTERNAL_URL ||
    env.RENDER_INSTANCE_ID ||
    String(env.PORT || '').trim() === '10000'
  );
  if (isRenderDeployment && env.NODE_ENV !== 'production') {
    throw new Error('FATAL: Render deployment environment detected with NODE_ENV !== "production". Refusing startup so development fallback keys cannot be used.');
  }

  const { validateKycEncryptionConfig } = require('./utils/kycCrypto');
  const { validateOtpHmacConfig } = require('./utils/otpCrypto');
  validateKycEncryptionConfig(env);
  validateOtpHmacConfig(env);
  if (env.NODE_ENV === 'production') {
    const jwtSecret = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
    if (!jwtSecret || jwtSecret.length < 32) {
      throw new Error('FATAL: JWT_SECRET must be set to at least 32 characters in production.');
    }
  }
};

// ==========================================
// 8. START SERVER & BACKGROUND CLEANUP JOBS
// ==========================================
const PORT = process.env.PORT || 5000;
if (require.main === module) {
  (async () => {
    try {
      validateProductionSecurityConfig(process.env);
      await connectDB();
      server.listen(PORT, () => {
        console.log(`🚀 Server running on port ${PORT}`);
        console.log(`📡 Socket.IO ready`);
        try {
          const { validateGmailConfig } = require('./services/email/gmail.service');
          validateGmailConfig(process.env);
          console.log('📧 Email provider verified: gmail (Google Workspace OAuth2)');
        } catch (mailCfgErr) {
          console.warn('⚠️  Email configuration notice:', mailCfgErr.message);
        }

        // Periodic 3-hour stale ride auto-cancel job (every 5 minutes)
        try {
          const { autoCancelStaleRides } = require('./rides/rides.controller');
          autoCancelStaleRides();
          setInterval(autoCancelStaleRides, 5 * 60 * 1000).unref();
          console.log('⏰ 3-Hour Ride Auto-Cancel Background Job started (5m interval)');
        } catch (jobErr) {
          console.error('Failed to start auto-cancel job:', jobErr.message);
        }

        // Background worker for Expo Push Notification Receipt Verification (30s interval)
        try {
          const { startPushReceiptWorker } = require('./notifications/pushReceipt.worker');
          startPushReceiptWorker(30 * 1000);
        } catch (workerErr) {
          console.error('Failed to start push receipt worker:', workerErr.message);
        }
      });
    } catch (startErr) {
      console.error('Fatal startup error: Failed to connect to MongoDB', startErr.message);
      process.exit(1);
    }
  })();
} else {
  // When imported (e.g. test runner), initiate DB connection
  connectDB().catch(err => console.warn('Non-main DB connection deferred:', err.message));
}

module.exports = {
  app,
  server,
  io,
  sanitizeUrlForLogging,
  validateProductionSecurityConfig,
  reconcileSocketAuthorizations,
  setReconcileAuthResolverForTesting,
};
