// backend/services/sms/sms.service.js
// Pluggable SMS Gateway Provider Abstraction for Emergency SOS & Alerts
const https = require('https');

class BaseSMSProvider {
  async sendSMS({ to, message, idempotencyKey }) {
    throw new Error('sendSMS must be implemented by provider');
  }
}

/**
 * Fallback provider when no SMS credentials are configured on the backend.
 * Explicitly marks status as 'client_action_required' and never pretends delivery occurred.
 */
class UnconfiguredSMSProvider extends BaseSMSProvider {
  constructor(reason = 'Backend SMS gateway credentials not configured.') {
    super();
    this.name = 'NOT_CONFIGURED';
    this.reason = reason;
  }

  async sendSMS({ to, message }) {
    return {
      success: false,
      status: 'client_action_required',
      provider: this.name,
      messageId: null,
      error: this.reason,
      notes: 'No backend SMS gateway configured; native client action required via device SMS composer',
      attempts: 1
    };
  }
}

function formatE164Phone(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('+')) return '+' + s.slice(1).replace(/\D/g, '');
  const digits = s.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return digits.startsWith('0') && digits.length === 11 ? `+91${digits.slice(1)}` : (digits ? `+${digits}` : '');
}

/**
 * Twilio SMS Provider (REST API)
 */
class TwilioSMSProvider extends BaseSMSProvider {
  constructor(accountSid, authToken, fromNumber) {
    super();
    this.name = 'TWILIO';
    this.accountSid = accountSid;
    this.authToken = authToken;
    this.fromNumber = fromNumber;
  }

  async sendSMS({ to, message }) {
    const formattedTo = formatE164Phone(to);
    const bodyParams = {
      To: formattedTo || to,
      From: this.fromNumber,
      Body: message
    };
    const explicitWebhook = process.env.TWILIO_WEBHOOK_URL;
    const baseWebhook = process.env.WEBHOOK_BASE_URL || process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
    if (explicitWebhook) {
      bodyParams.StatusCallback = explicitWebhook;
    } else if (baseWebhook) {
      bodyParams.StatusCallback = `${baseWebhook.replace(/\/$/, '')}/api/sos/webhook/twilio`;
    }
    const postData = new URLSearchParams(bodyParams).toString();

    const authHeader = 'Basic ' + Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64');

    return new Promise((resolve) => {
      const req = https.request({
        hostname: 'api.twilio.com',
        port: 443,
        path: `/2010-04-01/Accounts/${this.accountSid}/Messages.json`,
        method: 'POST',
        headers: {
          'Authorization': authHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData)
        },
        timeout: 8000
      }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (res.statusCode >= 200 && res.statusCode < 300) {
              const twilioStatus = parsed.status; // 'queued', 'sending', 'sent', 'delivered'
              const normalizedStatus = (twilioStatus === 'delivered') ? 'delivered' :
                                       (twilioStatus === 'sent') ? 'sent' : 'provider_accepted';
              resolve({
                success: true,
                status: normalizedStatus,
                provider: 'TWILIO',
                messageId: parsed.sid,
                error: null,
                notes: `Twilio initial status: ${twilioStatus} (provider_accepted)`
              });
            } else {
              resolve({
                success: false,
                status: 'failed',
                provider: 'TWILIO',
                messageId: parsed.sid || null,
                error: parsed.message || `Twilio HTTP error ${res.statusCode}`,
                notes: parsed.code ? `Error Code: ${parsed.code}` : null
              });
            }
          } catch (e) {
            resolve({
              success: false,
              status: 'failed',
              provider: 'TWILIO',
              messageId: null,
              error: `Invalid JSON response: ${e.message}`,
              notes: data.substring(0, 100)
            });
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({
          success: false,
          status: 'failed',
          provider: 'TWILIO',
          messageId: null,
          error: 'Twilio request timed out'
        });
      });

      req.on('error', (err) => {
        resolve({
          success: false,
          status: 'failed',
          provider: 'TWILIO',
          messageId: null,
          error: err.message
        });
      });

      req.write(postData);
      req.end();
    });
  }
}

/**
 * Fast2SMS Provider (Indian SMS Gateway — Quick SMS 'q' or DLT 'dlt')
 */
class Fast2SMSSMSProvider extends BaseSMSProvider {
  constructor(apiKey, senderId = 'TXTIND') {
    super();
    this.name = 'FAST2SMS';
    this.apiKey = apiKey;
    this.senderId = senderId;
    this.route = (process.env.FAST2SMS_ROUTE || 'q').trim().toLowerCase();
  }

  async sendSMS({ to, message }) {
    // Sanitize phone number to trailing 10 digits for Indian Fast2SMS gateway
    const digits = String(to || '').replace(/\D/g, '');
    const cleanNumber = digits.length > 10 ? digits.slice(-10) : digits;
    const payload =
      this.route === 'dlt'
        ? {
            route: 'dlt',
            sender_id: this.senderId,
            message,
            flash: 0,
            numbers: cleanNumber,
          }
        : {
            route: this.route || 'q',
            message,
            flash: 0,
            numbers: cleanNumber,
          };
    const postData = JSON.stringify(payload);

    return new Promise((resolve) => {
      const req = https.request({
        hostname: 'www.fast2sms.com',
        port: 443,
        path: '/dev/bulkV2',
        method: 'POST',
        headers: {
          'authorization': this.apiKey,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData)
        },
        timeout: 8000
      }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            const msgText = Array.isArray(parsed.message)
              ? parsed.message.join(', ')
              : (parsed.message || '');
            if (parsed.return === true) {
              resolve({
                success: true,
                status: 'provider_accepted',
                provider: 'FAST2SMS',
                messageId: parsed.request_id || null,
                error: null,
                notes: msgText || 'Fast2SMS gateway accepted request'
              });
            } else {
              resolve({
                success: false,
                status: 'failed',
                provider: 'FAST2SMS',
                messageId: null,
                error: msgText || 'Fast2SMS request failed'
              });
            }
          } catch (e) {
            resolve({
              success: false,
              status: 'failed',
              provider: 'FAST2SMS',
              messageId: null,
              error: `Invalid JSON response: ${e.message}`
            });
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({
          success: false,
          status: 'failed',
          provider: 'FAST2SMS',
          messageId: null,
          error: 'Fast2SMS request timed out'
        });
      });

      req.on('error', (err) => {
        resolve({
          success: false,
          status: 'failed',
          provider: 'FAST2SMS',
          messageId: null,
          error: err.message
        });
      });

      req.write(postData);
      req.end();
    });
  }
}

/**
 * MSG91 Flow v5 Provider (Indian Transactional DLT SMS Gateway)
 * Docs: POST https://control.msg91.com/api/v5/flow with authkey + template_id + recipients
 */
class MSG91SMSProvider extends BaseSMSProvider {
  constructor(authKey, templateId, senderId = 'HOGOSM') {
    super();
    this.name = 'MSG91';
    this.authKey = authKey;
    this.templateId = templateId;
    this.senderId = senderId;
    this.flowUrl = (process.env.MSG91_FLOW_URL || 'https://control.msg91.com/api/v5/flow').trim();
  }

  async sendSMS({ to, message, variables = {} }) {
    const digits = String(to || '').replace(/\D/g, '');
    const tenDigit = digits.length > 10 ? digits.slice(-10) : digits;
    if (!/^[6-9]\d{9}$/.test(tenDigit)) {
      return {
        success: false,
        status: 'failed',
        provider: 'MSG91',
        messageId: null,
        error: 'Invalid Indian 10-digit mobile number for MSG91',
      };
    }

    const recipient = {
      mobiles: `91${tenDigit}`,
      VAR1: variables.name || 'HOGO Commuter',
      VAR2: variables.locationUrl || message,
      message,
      ...variables,
    };

    const payloadObj = {
      template_id: this.templateId,
      sender: this.senderId,
      short_url: '0',
      recipients: [recipient],
    };

    try {
      const parsedUrl = new URL(this.flowUrl);
      const postData = JSON.stringify(payloadObj);
      const transport = parsedUrl.protocol === 'http:' ? require('http') : https;

      return await new Promise((resolve) => {
        const req = transport.request(
          {
            hostname: parsedUrl.hostname,
            port: parsedUrl.port || (parsedUrl.protocol === 'http:' ? 80 : 443),
            path: parsedUrl.pathname + parsedUrl.search,
            method: 'POST',
            headers: {
              authkey: this.authKey,
              accept: 'application/json',
              'content-type': 'application/json',
              'Content-Length': Buffer.byteLength(postData),
            },
            timeout: 8000,
          },
          (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
              try {
                const parsed = JSON.parse(data);
                const accepted = res.statusCode >= 200 && res.statusCode < 300 && parsed.type === 'success';
                if (accepted) {
                  resolve({
                    success: true,
                    status: 'provider_accepted',
                    provider: 'MSG91',
                    messageId: parsed.request_id || parsed.message || null,
                    error: null,
                    notes: 'MSG91 Flow v5 accepted request (awaiting delivery report)',
                  });
                } else {
                  resolve({
                    success: false,
                    status: 'failed',
                    provider: 'MSG91',
                    messageId: null,
                    error: parsed.message || `MSG91 HTTP error ${res.statusCode}`,
                  });
                }
              } catch (e) {
                resolve({
                  success: false,
                  status: 'failed',
                  provider: 'MSG91',
                  messageId: null,
                  error: `Invalid MSG91 JSON response: ${e.message}`,
                });
              }
            });
          }
        );

        req.on('timeout', () => {
          req.destroy();
          resolve({ success: false, status: 'failed', provider: 'MSG91', messageId: null, error: 'MSG91 request timed out' });
        });
        req.on('error', (err) => {
          resolve({ success: false, status: 'failed', provider: 'MSG91', messageId: null, error: err.message });
        });

        req.write(postData);
        req.end();
      });
    } catch (err) {
      return { success: false, status: 'failed', provider: 'MSG91', messageId: null, error: err.message };
    }
  }
}

/**
 * Mock Provider for Unit/Integration Testing
 */
class MockSMSProvider extends BaseSMSProvider {
  constructor(shouldFail = false, shouldQueue = false) {
    super();
    this.name = 'MOCK';
    this.shouldFail = shouldFail;
    this.shouldQueue = shouldQueue;
    this.sentLog = [];
  }

  async sendSMS({ to, message, idempotencyKey }) {
    const record = {
      to,
      message,
      idempotencyKey,
      timestamp: new Date()
    };
    this.sentLog.push(record);

    if (this.shouldFail) {
      return {
        success: false,
        status: 'failed',
        provider: 'MOCK',
        messageId: null,
        error: 'Simulated SMS provider gateway error',
        notes: 'Mock provider failure simulation'
      };
    }

    return {
      success: true,
      status: this.shouldQueue ? 'queued' : 'sent',
      provider: 'MOCK',
      messageId: `mock-msg-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
      error: null,
      notes: 'Delivered via mock provider'
    };
  }
}

/**
 * Central SMS Service with Retry Logic & Dynamic Provider Selection
 */
class SMSService {
  constructor() {
    this.customProvider = null;
    this.provider = this._resolveProvider();
  }

  _resolveProvider() {
    const providerName = (process.env.SMS_PROVIDER || '').toLowerCase().trim();
    const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
    const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
    const from = (process.env.TWILIO_PHONE_NUMBER || '').trim();
    const fastKey = (process.env.FAST2SMS_API_KEY || '').trim();
    const msg91Key = (process.env.MSG91_AUTH_KEY || '').trim();
    const msg91Template = (process.env.MSG91_TEMPLATE_ID || '').trim();
    const msg91Sender = (process.env.MSG91_SENDER_ID || 'HOGOSM').trim();

    if (providerName === 'mock') {
      return new MockSMSProvider(
        process.env.MOCK_SMS_FAIL === 'true',
        process.env.MOCK_SMS_QUEUE === 'true'
      );
    }

    if (providerName === 'msg91') {
      if (msg91Key && msg91Template) {
        return new MSG91SMSProvider(msg91Key, msg91Template, msg91Sender);
      }
      return new UnconfiguredSMSProvider('MSG91 provider selected but MSG91_AUTH_KEY/MSG91_TEMPLATE_ID missing.');
    }

    if (providerName === 'twilio') {
      if (sid && token && from) {
        return new TwilioSMSProvider(sid, token, from);
      }
      return new UnconfiguredSMSProvider('Twilio provider selected but TWILIO_ACCOUNT_SID/AUTH_TOKEN/PHONE_NUMBER missing.');
    }

    if (providerName === 'fast2sms') {
      if (fastKey) {
        return new Fast2SMSSMSProvider(fastKey);
      }
      return new UnconfiguredSMSProvider('Fast2SMS provider selected but FAST2SMS_API_KEY missing.');
    }

    // Auto-detect configured gateway even if SMS_PROVIDER env var was not explicitly set
    if (!providerName) {
      if (msg91Key && msg91Template) {
        return new MSG91SMSProvider(msg91Key, msg91Template, msg91Sender);
      }
      if (sid && token && from) {
        return new TwilioSMSProvider(sid, token, from);
      }
      if (fastKey) {
        return new Fast2SMSSMSProvider(fastKey);
      }
    }

    // Default: Unconfigured provider
    return new UnconfiguredSMSProvider('No backend SMS provider configured. Environment SMS_PROVIDER is empty or unsupported.');
  }

  /**
   * Set custom provider (useful for testing)
   */
  setProvider(provider) {
    this.customProvider = provider || null;
    this.provider = provider || this._resolveProvider();
  }

  /**
   * Send SMS with retry policy and exponential backoff
   * @param {Object} options { to, message, idempotencyKey, maxRetries }
   * @returns {Promise<Object>} Notification result with status, provider, attempts, error
   */
  async sendSMS({ to, message, idempotencyKey, maxRetries = 2 }) {
    let attempts = 0;
    let lastResult = null;
    const activeProvider = this.customProvider || this._resolveProvider();
    this.provider = activeProvider;

    // Unconfigured provider doesn't need retries
    if (activeProvider instanceof UnconfiguredSMSProvider) {
      return await activeProvider.sendSMS({ to, message, idempotencyKey });
    }

    while (attempts <= maxRetries) {
      attempts++;
      try {
        lastResult = await activeProvider.sendSMS({ to, message, idempotencyKey });
        lastResult.attempts = attempts;
        if (lastResult.success || lastResult.status === 'client_action_required') {
          return lastResult;
        }
      } catch (err) {
        lastResult = {
          success: false,
          status: 'failed',
          provider: activeProvider.name,
          messageId: null,
          error: err.message,
          attempts
        };
      }

      if (attempts <= maxRetries) {
        // Exponential backoff: 200ms, 400ms...
        const delay = Math.pow(2, attempts) * 100;
        await new Promise(r => setTimeout(r, delay));
      }
    }

    return lastResult;
  }
}

const smsServiceInstance = new SMSService();

module.exports = {
  smsService: smsServiceInstance,
  SMSService,
  UnconfiguredSMSProvider,
  TwilioSMSProvider,
  Fast2SMSSMSProvider,
  MSG91SMSProvider,
  MockSMSProvider
};
