/*
  Lead form services (see api.md): captcha, OTP and the lead.
  Settings (endpoints, products, field keys, messages) are in lead-api-config.js.

  Usage (see lead-form.js):

    const { image, audio } = await generateCaptcha(signal); // on opening the form, and on
                                                        // refresh; audio is '' when not sent
    const product = productFor('New Car Finance');      // 'NewCarFinance'
    const lead = buildLead(form, 'New Car Finance');    // the API's fields + its Product
    const { name, email } = contactOf(form);           // sent with the first OTP only
    const session = createLeadSession({
      mobile: '8097475810', name, email, product, lead,
    });
    try {
      await session.submit('aB3dE');                    // verifies the captcha, texts the OTP
      await session.verifyOtp('214589');                // checks it, creates the lead
    } catch (error) {
      showError(errorMessage(error, 'verify'));         // LeadApiError -> visitor text
    }

  The OTP's transactionId and token are secrets of the journey: they are kept only in the
  session's closure (never on window, in Web Storage, cookies, the DOM, the URL or the
  console), sent only to otp-generate (on resend) and otp-verify, and wiped on cancel and
  once a lead is created. Each session has its own pair, so another form's journey is never
  sent, and an OTP that created a lead is not sent twice.
*/
import {
  ENDPOINTS, LEAD_CREATED_EVENT, LEAD_RESULT_KEY, MESSAGES, OTP_GENERATE_FIXED,
  OTP_KEY_HOSTS, OTP_LENGTH, OTP_PUBLIC_KEYS, REQUEST_HEADERS, REQUEST_TIMEOUT_MS,
  SERVER_MESSAGE_CODES,
} from './lead-api-config.js';
import { encodeLeadPii } from './lead-payload.js';

export {
  CAPTCHA_LENGTH, OTP_LENGTH, OTP_VALID_MS, RESEND_SECONDS,
} from './lead-api-config.js';

const MOBILE_PATTERN = /^[6-9]\d{9}$/;

/**
 * A failed lead request. `kind` says what went wrong:
 * - invalid-input: bad mobile, OTP or lead, nothing was sent
 * - timeout:       no answer within REQUEST_TIMEOUT_MS
 * - network:       offline, DNS, CORS...
 * - cancelled:     the visitor left the step (session.cancel())
 * - http:          the server answered with an error status (see `status`, `code`)
 * - bad-response:  the answer is not the expected JSON
 * - rejected:      the service said no (status is not "success"), e.g. a wrong OTP
 * - kmpl:          KMPL answered but did not create the lead (HTTP status not 2xx, Status not
 *                  SUCCESS or errorFlag E); see `status`, `kmplCode` (its errorCode), `requestId`
 * - encryption:    the OTP could not be encrypted (no public key for this site, no Web Crypto,
 *                  bad OTP_PUBLIC_KEYS key)
 * (a lead that was not created is an `http` error with status 502 and code LEAD_FAILED)
 * `code` is the API error code (INVALID_CAPTCHA, CAPTCHA_REQUIRED, INVALID_OTP, BAD_REQUEST...)
 * and `serverMessage` its message. `step` ('captcha' or 'otp') says which call of
 * session.submit failed.
 */
export class LeadApiError extends Error {
  /**
   * @param {string} kind see above
   * @param {string} message for developers (console), not shown to visitors
   * @param {Object} [details] e.g. { status, code, serverMessage }
   */
  constructor(kind, message, details = {}) {
    super(message);
    this.name = 'LeadApiError';
    this.kind = kind;
    Object.assign(this, details);
  }
}

/** A value from a response as text: '' for anything that is not a string or a number */
const text = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

/** A response field as an object: {} for anything else (null, a string, a list...) */
const record = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

// the start of bare Base64 data says what it is (the first bytes of each file format)
const SIGNATURES = {
  image: [
    ['iVBORw0KGgo', 'image/png'], ['/9j/', 'image/jpeg'], ['R0lGOD', 'image/gif'],
    ['UklGR', 'image/webp'], ['PHN2Zy', 'image/svg+xml'], ['PD94bWwg', 'image/svg+xml'],
  ],
  audio: [
    ['SUQz', 'audio/mpeg'], ['//', 'audio/mpeg'], ['UklGR', 'audio/wav'], ['T2dnUw', 'audio/ogg'],
    ['GkXfo', 'audio/webm'], ['ZkxhQw', 'audio/flac'], ['AAAA', 'audio/mp4'],
  ],
};

/**
 * Base64 media from the API as a data URI: a data URI of the right kind as it is, bare
 * Base64 with the type read from its first bytes.
 * @param {*} value e.g. "data:image/png;base64,iVBOR..." or "iVBOR..."
 * @param {'image'|'audio'} kind
 * @returns {string} data URI, '' when the value is missing or not Base64 of that kind
 */
export function toDataUri(value, kind) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (raw.startsWith('data:')) {
    return new RegExp(`^data:${kind}/[\\w.+-]+(;[\\w=.+-]+)*;base64,[A-Za-z0-9+/]+=*$`).test(raw.replace(/\s/g, '')) ? raw.replace(/\s/g, '') : '';
  }
  // bare Base64 (URL-safe characters allowed); line breaks are ignored
  const data = raw.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+=*$/.test(data) || data.length < 16) return '';
  const [, type] = SIGNATURES[kind].find(([start]) => data.startsWith(start))
    || [null, kind === 'image' ? 'image/png' : 'audio/mpeg'];
  return `data:${type};base64,${data}`;
}

/**
 * POSTs JSON to a servlet and returns the `data` of a { status: "success", data } answer.
 * @param {string} endpoint key of ENDPOINTS
 * @param {Object} body
 * @param {AbortSignal} signal cancels the request
 * @returns {Promise<Object>}
 * @throws {LeadApiError}
 */
async function post(endpoint, body, signal = new AbortController().signal) {
  const path = ENDPOINTS[endpoint];
  if (typeof path !== 'string' || !path) {
    throw new LeadApiError('bad-response', `lead-api: no endpoint "${endpoint}" in lead-api-config.js`);
  }
  // e.g. "home.captcha-generate.json", for the console
  const name = path.split('/').pop();
  if (signal.aborted) throw new LeadApiError('cancelled', `${name}: cancelled`);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });

  try {
    let response;
    try {
      // absolute path: the request goes to the domain the page is served from
      response = await fetch(path, {
        method: 'POST',
        // the captcha cookies (HttpOnly) travel with the requests (api.md)
        credentials: 'same-origin',
        headers: REQUEST_HEADERS,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (e) {
      if (timedOut) throw new LeadApiError('timeout', `${name}: no answer in ${REQUEST_TIMEOUT_MS}ms`);
      if (signal.aborted) throw new LeadApiError('cancelled', `${name}: cancelled`);
      throw new LeadApiError('network', `${name}: ${e.message}`);
    }

    // an HTML page ("Content modified") means the selector was not matched
    const json = await response.json().catch(() => null);
    // the body was cut off by the timeout or a cancel
    if (timedOut) throw new LeadApiError('timeout', `${name}: no answer in ${REQUEST_TIMEOUT_MS}ms`);
    if (signal.aborted) throw new LeadApiError('cancelled', `${name}: cancelled`);
    const answer = record(json);
    // otp-verify: a body without a `code` field is KMPL's own answer, forwarded as it came (any
    // HTTP status); a body with one is an AEM envelope and is handled below
    if (endpoint === 'otpVerify' && typeof answer.code !== 'string') {
      return { kmpl: true, httpStatus: response.status, body: answer };
    }
    // code and message are shown or looked up: only text is kept
    const code = text(answer.code).toUpperCase();
    const serverMessage = text(answer.message);
    if (!response.ok) {
      throw new LeadApiError('http', `${name}: HTTP ${response.status} ${code}`, {
        status: response.status, code, serverMessage,
      });
    }
    if (json !== answer) {
      throw new LeadApiError('bad-response', `${name}: the answer is not a JSON object`);
    }
    if (text(answer.status).toLowerCase() !== 'success') {
      throw new LeadApiError('rejected', `${name}: ${code || text(answer.status) || 'no status'}`, {
        code, serverMessage,
      });
    }
    // anything else must be an object (CarLease and DealerFinance: { Result, message })
    return answer.data ?? {};
  } catch (error) {
    // anything unexpected still reaches the caller as a LeadApiError
    if (!(error instanceof LeadApiError)) {
      throw new LeadApiError(timedOut ? 'timeout' : 'network', `${name}: ${error.message}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

/** Base64 -> bytes */
const fromBase64 = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

/** bytes -> standard Base64 (RFC 4648 §4: "+", "/", "=" padding), as Java's Base64.getEncoder() */
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));

/**
 * bytes -> URL-safe Base64 without padding (RFC 4648 §5), as Java's
 * Base64.getUrlEncoder().withoutPadding(): only A-Z a-z 0-9 - _
 */
const toBase64Url = (bytes) => toBase64(bytes)
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** the bank public key of this site's environment (OTP_KEY_HOSTS), '' when none is set */
function otpPublicKey() {
  const host = window.location.hostname;
  const env = Object.keys(OTP_KEY_HOSTS).find((e) => OTP_KEY_HOSTS[e].includes(host));
  return String((env && OTP_PUBLIC_KEYS[env]) || '').replace(/\s+/g, '');
}

// imported once, on the first OTP verification
let otpKey = null;

/**
 * The OTP encrypted for otp-verify (see lead-api-config.js): RSA-OAEP SHA-256 with the bank
 * public key of the environment, the ciphertext in standard Base64, and that Base64 text
 * (its UTF-8 bytes) in URL-safe Base64 without padding, i.e. encoded twice, as the bank does:
 * Base64.getUrlEncoder().withoutPadding().encodeToString(base64Ciphertext.getBytes(UTF_8)).
 * The OTP is never logged, in plain text or encrypted.
 * @param {string} otp e.g. "214589" (already checked: OTP_LENGTH digits)
 * @returns {Promise<string>} only A-Z a-z 0-9 - _, no "=" (459 characters, 2048-bit key)
 * @throws {LeadApiError} kind 'encryption' when this site has no public key (OTP_KEY_HOSTS),
 *   Web Crypto is unavailable (http, old browser) or the key cannot be imported; nothing is sent
 */
async function encryptOtp(otp) {
  const publicKey = otpPublicKey();
  if (!publicKey) {
    throw new LeadApiError('encryption', `otp-verify: no OTP public key for ${window.location.hostname} (OTP_KEY_HOSTS)`);
  }
  try {
    otpKey ||= crypto.subtle.importKey('spki', fromBase64(publicKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const sealed = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, await otpKey, new TextEncoder().encode(otp));
    // ciphertext -> standard Base64 text -> URL-safe Base64 of that text's UTF-8 bytes
    return toBase64Url(new TextEncoder().encode(toBase64(new Uint8Array(sealed))));
  } catch (error) {
    // a failed import is retried on the next attempt
    otpKey = null;
    throw new LeadApiError('encryption', `otp-verify: the OTP could not be encrypted (${error.message})`);
  }
}

/**
 * Runs `task` once at a time: calls while it is pending get the same promise
 * (double clicks never send two requests).
 * @param {Function} task async function
 * @returns {Function}
 */
function singleFlight(task) {
  let pending = null;
  return (...args) => {
    if (!pending) pending = task(...args).finally(() => { pending = null; });
    return pending;
  };
}

/**
 * A new captcha, as an image and (when the API sends it) audio; replaces the previous one
 * (only the newest can be verified).
 * @param {AbortSignal} signal cancels the request
 * @returns {Promise<{ image: string, audio: string }>} data URIs for <img src> and audio;
 *   audio is '' when the answer has none or it is not valid Base64 audio
 * @throws {LeadApiError} bad-response when the image is missing or not a Base64 image
 */
export async function generateCaptcha(signal) {
  const data = record(await post('captchaGenerate', {}, signal));
  const image = toDataUri(data.image, 'image');
  if (!image) throw new LeadApiError('bad-response', 'captcha-generate: image missing or not Base64');
  const audio = toDataUri(data.audio, 'audio');
  if (data.audio && !audio) {
    // eslint-disable-next-line no-console
    console.warn('lead-api: captcha-generate: audio is not Base64 audio, the listen button is hidden');
  }
  return { image, audio };
}

/**
 * Checks the captcha (case-sensitive). Every captcha gets one attempt, right or wrong.
 * @param {string} captcha what the visitor typed
 * @param {AbortSignal} signal
 * @throws {LeadApiError} code INVALID_CAPTCHA when wrong or expired
 */
export async function verifyCaptcha(captcha, signal) {
  const data = record(await post('captchaVerify', { captcha }, signal));
  // a "success" that says the captcha is wrong is still a wrong captcha
  if (data.verified === false || text(data.verified).toLowerCase() === 'false') {
    throw new LeadApiError('rejected', 'captcha-verify: not verified', { code: 'INVALID_CAPTCHA' });
  }
}

/**
 * Whether KMPL created the lead: an HTTP 2xx status, Status SUCCESS and an errorFlag that is
 * not E (an error even on a 2xx).
 * @param {{ httpStatus: number, body: Object }} answer KMPL's forwarded answer
 * @returns {boolean}
 */
const kmplCreated = ({ httpStatus, body }) => httpStatus >= 200 && httpStatus < 300
  && text(body.Status).toUpperCase() === 'SUCCESS'
  && text(body.errorFlag).toUpperCase() !== 'E';

/**
 * Keeps a created lead for analytics: window[LEAD_RESULT_KEY] and a LEAD_CREATED_EVENT on
 * document (see lead-api-config.js).
 * @param {{ leadId: string, category: string, loanCategory: string }} lead
 * @returns {{ leadId: string, category: string, loanCategory: string, createdAt: string }}
 */
function keepCreatedLead(lead) {
  const created = { ...lead, createdAt: new Date().toISOString() };
  // analytics only: a failure here must not turn a created lead into an error
  try {
    window[LEAD_RESULT_KEY] = created;
    document.dispatchEvent(new CustomEvent(LEAD_CREATED_EVENT, { detail: created }));
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn('lead-api: the created lead could not be kept for analytics', error);
  }
  return created;
}

/**
 * The KMPL lead with the number that received the OTP as its `data.mobile` (AEM refuses the
 * lead, 400 MOBILE_MISMATCH, when they differ). A lead without `data` (CarLease, DealerFinance)
 * is returned as it is.
 * @param {Object} [lead] see buildLead in lead-payload.js
 * @param {string} mobile ten-digit mobile number
 * @returns {Object}
 */
function withMobile(lead, mobile) {
  if (!lead) return {};
  const { data } = lead;
  return data && typeof data === 'object' ? { ...lead, data: { ...data, mobile } } : lead;
}

/**
 * One OTP journey of one form submission. Create a new session for every submit.
 * @param {Object} options
 * @param {string} options.mobile ten-digit mobile number
 * @param {string} [options.name] full name, sent with the first OTP request (not on resend:
 *   the backend reads it from the token)
 * @param {string} [options.email] sent with the first OTP request, like the name
 * @param {string} options.product backend product (LAP, TWL, NewCarFinance, CarLease,
 *   DealerFinance), '' when the category has no API (sent as is: the server refuses the lead)
 * @param {Object<string, string>} options.lead see buildLead in lead-payload.js
 * @param {string} [options.loanCategory] the loan category picked in the form, e.g.
 *   "Used Car & Re-finance", kept with the created lead for analytics
 * @returns {{
 *   submit: (captcha: string|null) => Promise<void>,
 *   sendOtp: () => Promise<void>, // the first OTP, then a resend with its transactionId/token
 *   verifyOtp: (otp: string) => Promise<{ leadId: string, category: string,
 *     loanCategory: string, createdAt: string, stage: string, data: Object }>,
 *   cancel: () => void,
 * }}
 */
export function createLeadSession({
  mobile, name = '', email = '', product, lead, loanCategory = '',
}) {
  if (!product) {
    // eslint-disable-next-line no-console
    console.warn('lead-api: this category has no api in PRODUCT_BY_CATEGORY (lead-api-config.js)');
  }
  const controller = new AbortController();
  // the OTP's credentials { transactionId, token }: only in this closure, so no other script,
  // extension-readable storage or later page can read them
  let otpCredentials = null;

  /** The transactionId and token of an otp-generate/resend answer ('' when missing). */
  const credentialsOf = (data) => ({
    transactionId: text(data.transactionId), token: text(data.token),
  });

  const sendOtp = singleFlight(async () => {
    if (!MOBILE_PATTERN.test(mobile)) {
      throw new LeadApiError('invalid-input', 'mobile must be 10 digits starting with 6-9');
    }
    const previous = otpCredentials;
    // first send: mobile, name and email; resend: the mobile and the latest pair (the token
    // tells the backend it is a resend, and it holds the name, email and fixed values).
    // `data` is required on a resend too: without it the backend answers 400 BAD_REQUEST.
    const body = previous
      ? { data: { mobileNo: mobile }, transactionId: previous.transactionId, token: previous.token }
      : {
        data: {
          name: text(name),
          mobileNo: mobile,
          mobCode: OTP_GENERATE_FIXED.mobCode,
          email: text(email),
          mode: OTP_GENERATE_FIXED.mode,
        },
        source: OTP_GENERATE_FIXED.source,
        productType: OTP_GENERATE_FIXED.productType,
      };
    const data = record(await post('otpGenerate', body, controller.signal));
    // cancelled or used meanwhile: nothing is kept
    if (otpCredentials !== previous) return;
    // both are needed for otp-verify and the next resend; the old token is used up by a resend
    const fresh = credentialsOf(data);
    if (!fresh.transactionId || !fresh.token) {
      throw new LeadApiError('bad-response', 'otp-generate: transactionId or token missing');
    }
    otpCredentials = Object.freeze(fresh);
  });

  // the form's submit: captcha first, the OTP only once it is accepted
  const submit = singleFlight(async (captcha) => {
    // no captcha field (null): the OTP API answers CAPTCHA_REQUIRED
    if (captcha !== null) {
      try {
        await verifyCaptcha(captcha, controller.signal);
      } catch (error) {
        error.step = 'captcha';
        throw error;
      }
    }
    try {
      await sendOtp();
    } catch (error) {
      error.step = 'otp';
      throw error;
    }
  });

  const verifyOtp = singleFlight(async (otp) => {
    if (!new RegExp(`^\\d{${OTP_LENGTH}}$`).test(otp)) {
      throw new LeadApiError('invalid-input', `the OTP must be ${OTP_LENGTH} digits`);
    }
    // none before an OTP was generated, after a cancel or once it created a lead
    const credentials = otpCredentials;
    if (!credentials) {
      throw new LeadApiError('invalid-input', 'no OTP was generated');
    }
    const answer = await post('otpVerify', {
      transactionId: credentials.transactionId,
      token: credentials.token,
      // encrypted with the bank public key; AEM forwards it unchanged, the bank decrypts it
      otp: await encryptOtp(otp),
      category: product,
      // the mobile is set first, then the PII fields are Base64 encoded (the BE decodes them)
      lead: encodeLeadPii(withMobile(lead, mobile)),
    }, controller.signal);
    let leadId = '';
    let data = record(answer);
    if (answer.kmpl) {
      // KMPL's own answer: a created lead only when the status, Status and errorFlag all say so.
      // Anything else is an error; the credentials are kept, so a retry (same requestId, as the
      // lead is built once per session) can verify again (a KMPL rejection may not need a new OTP)
      if (!kmplCreated(answer)) {
        const { body, httpStatus } = answer;
        throw new LeadApiError('kmpl', `otp-verify: KMPL refused the lead (HTTP ${httpStatus} ${text(body.Status)} ${text(body.errorCode)} ${text(body.errorDesc)})`, {
          status: httpStatus, kmplCode: text(body.errorCode), requestId: text(body.requestId),
        });
      }
      data = record(answer.body.data);
      // can be null: the success step still shows
      leadId = text(data.referenceNumber);
    }
    // this OTP is used up: its credentials are wiped, a second validate is refused here
    if (otpCredentials === credentials) otpCredentials = null;
    const created = keepCreatedLead({ leadId, category: product, loanCategory });
    return { ...created, stage: text(data.leadStatus), data };
  });

  return {
    submit,
    sendOtp,
    verifyOtp,
    cancel: () => {
      controller.abort();
      otpCredentials = null;
    },
  };
}

/**
 * The text to show for a failed request.
 * @param {Error} error usually a LeadApiError
 * @param {'captcha-load'|'captcha'|'send'|'resend'|'verify'} action the request that failed
 * @returns {string} '' for a cancelled request (nothing to show)
 */
export function errorMessage(error, action) {
  if (error?.kind === 'cancelled') return '';
  const { kind, status } = error || {};
  // only text can be looked up or shown (any Error may get here, not just a LeadApiError)
  const code = typeof error?.code === 'string' ? error.code : '';
  const serverMessage = typeof error?.serverMessage === 'string' ? error.serverMessage.trim() : '';
  if (kind !== 'invalid-input') {
    // eslint-disable-next-line no-console
    console.error('lead-api:', kind, error?.message);
  }
  if (action === 'captcha-load') return MESSAGES.captchaLoadFailed;
  if (action === 'resend' && code === 'CAPTCHA_REQUIRED') return MESSAGES.resendNeedsCaptcha;
  // a refused OTP whose message mentions expiry ("Invalid or expired OTP.") is shown as
  // expired, before the server's own text; the OTP step does not count it as a wrong OTP
  if (action === 'verify' && /expire/i.test(serverMessage)) return MESSAGES.OTP_EXPIRED;
  // the backend's messages for these are written for visitors ("Incorrect OTP. 2 attempts
  // left."): the backend counts the attempts, so its text is shown as it is
  if (serverMessage && SERVER_MESSAGE_CODES.includes(code)) return serverMessage;
  // the visitor's input was refused (4xx or status "error"), not a server failure
  const refused = kind === 'rejected' || (kind === 'http' && status < 500);
  // a refused OTP shows the API's own message (expiry messages are handled above)
  if (action === 'verify' && refused && serverMessage) return serverMessage;
  // an expired OTP: said so by the code, or refused after OTP_VALID_MS (error.expired, set
  // by the OTP step) when the server does not tell expired from wrong
  const expired = /EXPIRED/i.test(code) || (refused && error.expired === true);
  if (action === 'verify' && expired) return MESSAGES.OTP_EXPIRED;
  // API codes are upper case keys of MESSAGES; the others are this file's own texts
  if (/^[A-Z_]+$/.test(code) && Object.prototype.hasOwnProperty.call(MESSAGES, code)) return MESSAGES[code];
  if (kind === 'timeout') return MESSAGES.timeout;
  if (kind === 'network') return MESSAGES.network;
  if (refused && action === 'captcha') return MESSAGES.INVALID_CAPTCHA;
  if (refused && action === 'verify' && !serverMessage) return MESSAGES.wrongOtp;
  if (refused && serverMessage) return serverMessage;
  return action === 'verify' ? MESSAGES.submitFailed : MESSAGES.sendFailed;
}
