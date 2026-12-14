// backend/services/email/gmail.service.js
// Google Workspace Gmail OAuth2 email sender using HTTPS/TLS (port 443).
// Scope used: https://www.googleapis.com/auth/gmail.send (least-privilege Gmail send scope).

const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const HOGO_LOGO_PATH = path.join(__dirname, '..', '..', 'assets', 'hogo-logo.png');
const HOGO_LOGO_CID = 'hogo-logo@hogo.company';

const GOOGLE_OAUTH_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GOOGLE_TOKEN_HOST = 'oauth2.googleapis.com';
const GOOGLE_TOKEN_PATH = '/token';
const GMAIL_API_HOST = 'gmail.googleapis.com';
const GMAIL_SEND_PATH = '/gmail/v1/users/me/messages/send';
const GMAIL_PROFILE_PATH = '/gmail/v1/users/me/profile';

const OAUTH_TIMEOUT_MS = 10000;
const OAUTH_READINESS_TIMEOUT_MS = 5000;
const READINESS_CACHE_TTL_MS = 5 * 60 * 1000;
const GMAIL_API_TIMEOUT_MS = 15000;

let cachedAccessToken = null;
let cachedAccessTokenExpiryMs = 0;
let cachedReadinessVerifiedAtMs = 0;
let cachedReadinessConfigHash = null;
let inflightReadinessPromise = null;

let testEmailSender = null;
let testHttpsRequester = null;
let testHooksArmedInTestEnv = false;

function setEmailSenderForTesting(fn) {
  if (process.env.NODE_ENV === 'test') {
    testEmailSender = typeof fn === 'function' ? fn : null;
  }
}

function setHttpRequesterForTesting(fn) {
  if (process.env.NODE_ENV === 'test') {
    testHttpsRequester = typeof fn === 'function' ? fn : null;
    testHooksArmedInTestEnv = typeof fn === 'function';
  }
}

function clearTokenCacheForTesting() {
  if (process.env.NODE_ENV === 'test') {
    cachedAccessToken = null;
    cachedAccessTokenExpiryMs = 0;
    cachedReadinessVerifiedAtMs = 0;
    cachedReadinessConfigHash = null;
    inflightReadinessPromise = null;
  }
}

/**
 * Scrubs OAuth credentials, tokens, client secrets, and numeric OTP codes from any log/error text.
 */
function sanitizeEmailError(msg) {
  let out = String(msg || 'Email delivery failed');
  const sensitiveEnvVars = [
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REFRESH_TOKEN,
    cachedAccessToken,
  ].filter(Boolean);

  for (const secret of sensitiveEnvVars) {
    if (secret && secret.length > 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out.replace(/(ya29\.[A-Za-z0-9\-_]+|1\/\/[A-Za-z0-9\-_]+|GOCSPX-[A-Za-z0-9\-_]+)/g, '[REDACTED_SECRET]');
  out = out.replace(/((?:client_secret|refresh_token|access_token|Authorization)\s*[:=]\s*)([^\s,&'"]+)/gi, '$1[REDACTED]');
  out = out.replace(/\bOTP\b[^0-9]{0,12}\d{4,8}/gi, 'OTP [REDACTED]');
  return out;
}

/**
 * Validates Google Workspace Gmail OAuth2 configuration.
 * Fails closed when EMAIL_PROVIDER is missing, unsupported, or required Google env vars are absent.
 */
function validateGmailConfig(env = process.env) {
  const provider = String(env.EMAIL_PROVIDER || '').trim().toLowerCase();
  if (provider !== 'gmail') {
    const err = new Error(
      provider
        ? `Unsupported EMAIL_PROVIDER "${provider}". Production email requires EMAIL_PROVIDER=gmail.`
        : 'EMAIL_PROVIDER is not configured. Set EMAIL_PROVIDER=gmail with Google Workspace OAuth2 credentials.'
    );
    err.code = 'EMAIL_PROVIDER_INVALID';
    throw err;
  }

  const googleEmail = String(env.GOOGLE_EMAIL || '').trim().toLowerCase();
  const clientId = String(env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(env.GOOGLE_CLIENT_SECRET || '').trim();
  const refreshToken = String(env.GOOGLE_REFRESH_TOKEN || '').trim();

  const missing = [];
  if (!googleEmail) missing.push('GOOGLE_EMAIL');
  if (!clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!refreshToken) missing.push('GOOGLE_REFRESH_TOKEN');

  if (missing.length > 0) {
    const err = new Error(`Missing required Google Workspace OAuth2 configuration: ${missing.join(', ')}`);
    err.code = 'GMAIL_CONFIG_INCOMPLETE';
    throw err;
  }

  return {
    provider: 'gmail',
    googleEmail,
    clientId,
    clientSecret,
    refreshToken,
    scope: GOOGLE_OAUTH_SCOPE,
  };
}

function computeGmailConfigFingerprint(config) {
  return crypto
    .createHash('sha256')
    .update(`${config.googleEmail}|${config.clientId}|${config.clientSecret}|${config.refreshToken}`)
    .digest('hex');
}

function raceWithTimeout(promise, timeoutMs, errorCode = 'GMAIL_OAUTH_TIMEOUT') {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(`Google OAuth2 request timed out after ${timeoutMs}ms`);
      err.code = errorCode;
      err.retryable = true;
      reject(err);
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId) clearTimeout(timerId);
  });
}

/**
 * Verifies Google Workspace Gmail OAuth2 configuration AND live OAuth token refresh.
 * Caches successful readiness verifications to avoid hammering oauth2.googleapis.com
 * on every health check request. Never sends emails/OTPs and never exposes secrets or tokens.
 */
async function verifyGmailOAuthReadiness(env = process.env, { force = false, timeoutMs } = {}) {
  let config;
  try {
    config = validateGmailConfig(env);
  } catch (err) {
    cachedReadinessVerifiedAtMs = 0;
    cachedReadinessConfigHash = null;
    return {
      ready: false,
      provider: String(env.EMAIL_PROVIDER || '').trim().toLowerCase() || 'unconfigured',
      code: err.code || 'GMAIL_CONFIG_INCOMPLETE',
      message: sanitizeEmailError(err.message),
    };
  }

  const configHash = computeGmailConfigFingerprint(config);
  const now = Date.now();
  const effectiveTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : (Number(env.GMAIL_READINESS_TIMEOUT_MS) > 0 ? Number(env.GMAIL_READINESS_TIMEOUT_MS) : OAUTH_READINESS_TIMEOUT_MS);

  if (
    !force &&
    cachedReadinessConfigHash === configHash &&
    cachedReadinessVerifiedAtMs > 0 &&
    (now - cachedReadinessVerifiedAtMs) < READINESS_CACHE_TTL_MS &&
    cachedAccessToken &&
    (cachedAccessTokenExpiryMs - 60000) > now
  ) {
    return {
      ready: true,
      provider: 'gmail',
      scope: GOOGLE_OAUTH_SCOPE,
      cached: true,
      verifiedAt: new Date(cachedReadinessVerifiedAtMs).toISOString(),
    };
  }

  if (inflightReadinessPromise && !force) {
    return inflightReadinessPromise;
  }

  const runCheck = async () => {
    try {
      await raceWithTimeout(
        fetchGoogleAccessToken(config, cachedReadinessConfigHash !== configHash, effectiveTimeoutMs),
        effectiveTimeoutMs,
        'GMAIL_OAUTH_TIMEOUT'
      );
      cachedReadinessConfigHash = configHash;
      cachedReadinessVerifiedAtMs = Date.now();
      return {
        ready: true,
        provider: 'gmail',
        scope: GOOGLE_OAUTH_SCOPE,
        cached: false,
        verifiedAt: new Date(cachedReadinessVerifiedAtMs).toISOString(),
      };
    } catch (err) {
      cachedReadinessVerifiedAtMs = 0;
      cachedReadinessConfigHash = null;
      const msg = sanitizeEmailError(err?.message || 'Gmail OAuth2 verification failed');
      const isTimeout = err?.code === 'GMAIL_OAUTH_TIMEOUT' || /timed out/i.test(msg);
      return {
        ready: false,
        provider: 'gmail',
        code: isTimeout ? 'GMAIL_OAUTH_TIMEOUT' : (err?.code || 'GMAIL_TOKEN_REFRESH_FAILED'),
        message: msg,
      };
    } finally {
      if (inflightReadinessPromise === activeCheck) {
        inflightReadinessPromise = null;
      }
    }
  };

  const activeCheck = runCheck();
  if (!force) {
    inflightReadinessPromise = activeCheck;
  }
  return activeCheck;
}

async function getGmailReadinessStatus(env = process.env, options = {}) {
  return verifyGmailOAuthReadiness(env, options);
}

function httpsJsonRequest({ hostname, path, method = 'GET', headers = {}, body = null, timeoutMs = 15000 }) {
  if ((process.env.NODE_ENV === 'test' || testHooksArmedInTestEnv) && typeof testHttpsRequester === 'function') {
    return testHttpsRequester({ hostname, path, method, headers, body, timeoutMs });
  }

  return new Promise((resolve, reject) => {
    const bodyBuf = body ? Buffer.from(body, 'utf8') : null;
    const finalHeaders = { ...headers };
    if (bodyBuf && !finalHeaders['Content-Length']) {
      finalHeaders['Content-Length'] = bodyBuf.length;
    }

    const req = https.request(
      {
        hostname,
        path,
        method,
        headers: finalHeaders,
        minVersion: 'TLSv1.2',
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : {};
          } catch {
            parsed = { raw: raw.slice(0, 300) };
          }
          resolve({ statusCode: res.statusCode, data: parsed });
        });
      }
    );

    req.on('error', (err) => {
      reject(new Error(sanitizeEmailError(err?.message || 'HTTPS request failed')));
    });

    req.setTimeout(timeoutMs, () => {
      const timeoutErr = new Error(`Google request timed out after ${timeoutMs}ms`);
      timeoutErr.code = 'GMAIL_OAUTH_TIMEOUT';
      req.destroy(timeoutErr);
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function fetchGoogleAccessToken(config, forceRefresh = false, timeoutMs = OAUTH_TIMEOUT_MS) {
  const now = Date.now();
  const configHash = computeGmailConfigFingerprint(config);
  if (
    !forceRefresh &&
    cachedAccessToken &&
    cachedAccessTokenExpiryMs - 60000 > now &&
    (!cachedReadinessConfigHash || cachedReadinessConfigHash === configHash)
  ) {
    return cachedAccessToken;
  }

  const formBody = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: config.refreshToken,
    grant_type: 'refresh_token',
  }).toString();

  const tokenResp = await httpsJsonRequest({
    hostname: GOOGLE_TOKEN_HOST,
    path: GOOGLE_TOKEN_PATH,
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body: formBody,
    timeoutMs,
  });

  if (tokenResp.statusCode < 200 || tokenResp.statusCode >= 300 || !tokenResp.data?.access_token) {
    cachedAccessToken = null;
    cachedAccessTokenExpiryMs = 0;
    cachedReadinessVerifiedAtMs = 0;
    cachedReadinessConfigHash = null;

    const oauthErr = String(tokenResp.data?.error || '').toLowerCase();
    const isRevoked = oauthErr === 'invalid_grant' || oauthErr === 'invalid_client';
    const err = new Error(
      isRevoked
        ? 'Google OAuth2 refresh token is expired or revoked. Re-authorize Gmail OAuth2 in Render.'
        : `Google OAuth2 token refresh failed (HTTP ${tokenResp.statusCode})`
    );
    err.code = isRevoked ? 'GMAIL_TOKEN_REVOKED' : 'GMAIL_TOKEN_REFRESH_FAILED';
    err.retryable = !isRevoked && tokenResp.statusCode >= 500;
    throw err;
  }

  cachedAccessToken = tokenResp.data.access_token;
  const expiresInSec = Number(tokenResp.data.expires_in) || 3500;
  cachedAccessTokenExpiryMs = Date.now() + expiresInSec * 1000;
  return cachedAccessToken;
}

/**
 * Verifies the authorized Google Workspace sender account matches GOOGLE_EMAIL when
 * the token includes profile read capability; tolerates 403 when strictly scoped to gmail.send.
 */
async function verifyAuthorizedSenderIdentity(accessToken, expectedEmail) {
  try {
    const prof = await httpsJsonRequest({
      hostname: GMAIL_API_HOST,
      path: GMAIL_PROFILE_PATH,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      timeoutMs: OAUTH_TIMEOUT_MS,
    });

    if (prof.statusCode === 401) {
      const err = new Error('Google OAuth2 access token was rejected by Gmail API.');
      err.code = 'GMAIL_AUTH_FAILED';
      throw err;
    }

    if (prof.statusCode >= 200 && prof.statusCode < 300 && prof.data?.emailAddress) {
      const actual = String(prof.data.emailAddress).trim().toLowerCase();
      if (actual !== expectedEmail.trim().toLowerCase()) {
        const err = new Error('Configured GOOGLE_EMAIL does not match authorized Google Workspace account.');
        err.code = 'GMAIL_SENDER_MISMATCH';
        throw err;
      }
    }
  } catch (err) {
    if (err.code === 'GMAIL_AUTH_FAILED' || err.code === 'GMAIL_SENDER_MISMATCH') {
      throw err;
    }
  }
}

function encodeMimeHeader(value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function buildRawMimeMessage({ fromEmail, fromName = 'Hogo', replyTo, to, subject, html }) {
  const safeFrom = String(fromEmail).replace(/[\r\n<>]+/g, '').trim();
  const safeTo = String(to).replace(/[\r\n<>]+/g, '').trim();
  const safeReplyTo = String(replyTo || safeFrom).replace(/[\r\n<>]+/g, '').trim();

  const htmlStr = String(html || '');
  const htmlB64 = Buffer.from(htmlStr, 'utf8')
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n');

  const embedLogo = htmlStr.includes(`cid:${HOGO_LOGO_CID}`) && fs.existsSync(HOGO_LOGO_PATH);

  let mime;
  if (embedLogo) {
    const boundary = `hogo_rel_${crypto.randomBytes(12).toString('hex')}`;
    const logoB64 = fs.readFileSync(HOGO_LOGO_PATH)
      .toString('base64')
      .replace(/(.{76})/g, '$1\r\n');

    const headers = [
      `From: ${encodeMimeHeader(fromName)} <${safeFrom}>`,
      `To: ${safeTo}`,
      `Reply-To: ${safeReplyTo}`,
      `Subject: ${encodeMimeHeader(subject)}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/related; boundary="${boundary}"`,
    ];

    mime =
      `${headers.join('\r\n')}\r\n\r\n` +
      `--${boundary}\r\n` +
      'Content-Type: text/html; charset=UTF-8\r\n' +
      'Content-Transfer-Encoding: base64\r\n\r\n' +
      `${htmlB64}\r\n` +
      `--${boundary}\r\n` +
      'Content-Type: image/png; name="hogo-logo.png"\r\n' +
      'Content-Transfer-Encoding: base64\r\n' +
      `Content-ID: <${HOGO_LOGO_CID}>\r\n` +
      'Content-Disposition: inline; filename="hogo-logo.png"\r\n\r\n' +
      `${logoB64}\r\n` +
      `--${boundary}--`;
  } else {
    const headers = [
      `From: ${encodeMimeHeader(fromName)} <${safeFrom}>`,
      `To: ${safeTo}`,
      `Reply-To: ${safeReplyTo}`,
      `Subject: ${encodeMimeHeader(subject)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
    ];
    mime = `${headers.join('\r\n')}\r\n\r\n${htmlB64}`;
  }

  return Buffer.from(mime, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Sends a transactional email via Google Workspace Gmail OAuth2 REST API.
 * Retries at most once on transient 5xx/network failures; never retries revoked tokens or 4xx rejections.
 */
async function sendEmailViaGmail({ to, toName, subject, html, replyTo, fromName = 'Hogo' }) {
  if (process.env.NODE_ENV === 'test' && typeof testEmailSender === 'function') {
    return await testEmailSender({ to, toName, subject, html, replyTo, fromName });
  }

  const config = validateGmailConfig(process.env);
  const raw = buildRawMimeMessage({
    fromEmail: config.googleEmail,
    fromName,
    replyTo: replyTo || config.googleEmail,
    to,
    subject,
    html,
  });

  const payload = JSON.stringify({ raw });

  for (let attempt = 1; attempt <= 2; attempt++) {
    let accessToken;
    try {
      accessToken = await fetchGoogleAccessToken(config, attempt > 1);
    } catch (tokErr) {
      if (tokErr.retryable && attempt === 1) continue;
      throw tokErr;
    }

    if (attempt === 1) {
      await verifyAuthorizedSenderIdentity(accessToken, config.googleEmail);
    }

    const sendResp = await httpsJsonRequest({
      hostname: GMAIL_API_HOST,
      path: GMAIL_SEND_PATH,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: payload,
      timeoutMs: GMAIL_API_TIMEOUT_MS,
    });

    if (sendResp.statusCode >= 200 && sendResp.statusCode < 300) {
      return {
        accepted: true,
        provider: 'gmail',
        scope: GOOGLE_OAUTH_SCOPE,
        messageId: sendResp.data?.id || null,
        sender: config.googleEmail,
      };
    }

    if (sendResp.statusCode === 401) {
      cachedAccessToken = null;
      cachedAccessTokenExpiryMs = 0;
      if (attempt === 1) continue;
      const err = new Error('Gmail OAuth2 authentication failed (HTTP 401).');
      err.code = 'GMAIL_AUTH_FAILED';
      throw err;
    }

    if (sendResp.statusCode >= 500 && attempt === 1) {
      continue;
    }

    const err = new Error(`Gmail API delivery failed (HTTP ${sendResp.statusCode})`);
    err.code = 'GMAIL_SEND_FAILED';
    throw err;
  }

  const fallbackErr = new Error('Gmail API delivery failed after retry.');
  fallbackErr.code = 'GMAIL_SEND_FAILED';
  throw fallbackErr;
}

module.exports = {
  GOOGLE_OAUTH_SCOPE,
  OAUTH_READINESS_TIMEOUT_MS,
  READINESS_CACHE_TTL_MS,
  validateGmailConfig,
  verifyGmailOAuthReadiness,
  getGmailReadinessStatus,
  fetchGoogleAccessToken,
  sendEmailViaGmail,
  buildRawMimeMessage,
  sanitizeEmailError,
  setEmailSenderForTesting,
  setHttpRequesterForTesting,
  clearTokenCacheForTesting,
};
