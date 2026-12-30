/*
  Do Not Call form services: APAC / mobile check (Verify, NB001) and the DNC request (Submit,
  KMPL). Settings (API page and selectors, keys, payloads, rules, messages) are in
  dnc-api-config.js.

  Same logic as the Service Request form (service-request-api.js): Verify and Submit are
  pass-throughs. The request text (NB001 XML, KMPL DNC JSON) is built and encrypted here
  (encryptPayload), sent as { payload }, and the upstream status and body come back unchanged
  (send). The captcha calls are the lead form's (../lead-form/lead-api.js).
  TODO: move the shared encryption / pass-through code into one module once the SR form is in main
*/
import { LeadApiError, verifyCaptcha } from '../lead-form/lead-api.js';
import {
  API_PAGE, BODY_MAX, CAPTCHA_PASS_MS, createRequestId, createRqUid, CUSTOMER_NAME_TAG,
  DNC_KEY_HOSTS, DNC_PUBLIC_KEYS, MESSAGES, PARTY_ID_TAG, REQUEST_TIMEOUT_MS, RSA_BLOCK_BYTES,
  SELECTORS, submitJson, verifyXml,
} from './dnc-api-config.js';

/**
 * The URL of an API: "<API_PAGE>.<selector>.json" (see SELECTORS).
 * @param {keyof SELECTORS} name
 */
function endpointOf(name) {
  const selector = SELECTORS[name];
  if (selector.startsWith('/')) return selector;
  const page = API_PAGE || window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/index';
  return `${page}.${selector}.json`;
}

/** A value from an answer as text ('' for anything else). */
const text = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

/**
 * One call at a time: a call made while one is pending gets the pending one's result.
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

/* ---------- payload encryption (see DNC_PUBLIC_KEYS in the config) ---------- */

/** Base64 -> bytes */
const fromBase64 = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

/** bytes -> URL-safe Base64 without padding (RFC 4648 §5): only A-Z a-z 0-9 - _ */
function toBase64Url(bytes) {
  let binary = '';
  // in slices: a spread of many bytes can exceed the call stack
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** the DNC public key of this site's environment (DNC_KEY_HOSTS), '' when none is set */
function dncPublicKey() {
  const host = window.location.hostname;
  const env = Object.keys(DNC_KEY_HOSTS).find((e) => DNC_KEY_HOSTS[e].includes(host));
  return String((env && DNC_PUBLIC_KEYS[env]) || '').replace(/\s+/g, '');
}

// imported once, on the first request
let dncKey = null;

/**
 * A request text encrypted for AEM: its UTF-8 bytes in pieces of RSA_BLOCK_BYTES, each
 * RSA-OAEP SHA-256 encrypted with the DNC public key, the ciphertexts joined in order, then
 * URL-safe Base64 without padding (once). The text is never logged, plain or encrypted.
 * @param {string} plain the NB001 XML or the KMPL DNC JSON
 * @returns {Promise<string>} only A-Z a-z 0-9 - _ (342 characters a block, 2048-bit key)
 * @throws {LeadApiError} kind 'encryption' when this site has no key (DNC_KEY_HOSTS), Web
 *   Crypto is unavailable (http, old browser) or the key cannot be imported; nothing is sent
 */
export async function encryptPayload(plain) {
  const publicKey = dncPublicKey();
  if (!publicKey) {
    throw new LeadApiError('encryption', `dnc: no DNC public key for ${window.location.hostname} (DNC_KEY_HOSTS)`);
  }
  try {
    dncKey ||= crypto.subtle.importKey('spki', fromBase64(publicKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const key = await dncKey;
    const bytes = new TextEncoder().encode(plain);
    const blocks = [];
    for (let i = 0; i < bytes.length; i += RSA_BLOCK_BYTES) {
      blocks.push(crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, bytes.subarray(i, i + RSA_BLOCK_BYTES)));
    }
    const sealed = (await Promise.all(blocks)).map((block) => new Uint8Array(block));
    const joined = new Uint8Array(sealed.reduce((size, block) => size + block.length, 0));
    sealed.reduce((offset, block) => {
      joined.set(block, offset);
      return offset + block.length;
    }, 0);
    return toBase64Url(joined);
  } catch (error) {
    // a failed import is retried on the next attempt
    dncKey = null;
    throw new LeadApiError('encryption', `dnc: the payload could not be encrypted (${error.message})`);
  }
}

/* ---------- pass-through requests ---------- */

/**
 * Encrypts a request text and POSTs it as { payload } to a pass-through API.
 * @param {'verify'|'submit'} name
 * @param {string} plain the request text
 * @param {AbortSignal} [signal] cancels the request
 * @returns {Promise<{ status: number, ok: boolean, body: string }>} the upstream status and
 *   body as they came; an empty body with an error status is AEM's own error
 * @throws {LeadApiError} encryption, invalid-input (too large), timeout, network, cancelled
 */
async function send(name, plain, signal = new AbortController().signal) {
  const path = endpointOf(name);
  const label = path.split('/').pop();
  const body = JSON.stringify({ payload: await encryptPayload(plain) });
  if (body.length > BODY_MAX) {
    throw new LeadApiError('invalid-input', `${label}: the request is over ${BODY_MAX} characters`, { code: 'BAD_REQUEST' });
  }
  if (signal.aborted) throw new LeadApiError('cancelled', `${label}: cancelled`);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const response = await fetch(path, {
      method: 'POST',
      // the captcha pass cookie (HttpOnly) travels with the request
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, application/xml, text/plain' },
      body,
      signal: controller.signal,
    });
    const answer = await response.text();
    return { status: response.status, ok: response.ok, body: answer.trim() };
  } catch (error) {
    if (timedOut) throw new LeadApiError('timeout', `${label}: no answer in ${REQUEST_TIMEOUT_MS}ms`);
    if (signal.aborted) throw new LeadApiError('cancelled', `${label}: cancelled`);
    throw new LeadApiError('network', `${label}: ${error.message}`);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

/**
 * The error of an answer with an empty body: AEM could not complete the call (see SELECTORS).
 * @param {string} label for the console
 * @param {{ status: number }} answer
 */
function aemError(label, { status }) {
  let code = 'REQUEST_FAILED';
  if (status === 400 || status === 413) code = 'BAD_REQUEST';
  else if (status === 403) code = 'CAPTCHA_REQUIRED';
  else if (status === 504) code = 'UPSTREAM_TIMEOUT';
  return new LeadApiError('http', `${label}: AEM HTTP ${status}`, { status, code, fromAem: true });
}

/** The text of the first `tag` element of an XML document, '' when there is none. */
function xmlValue(xmlText, tag) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) return '';
  return text(doc.getElementsByTagName(tag)[0]?.textContent);
}

/**
 * Checks that an APAC number belongs to a mobile number with NB001 and gives its party ID.
 * @param {{ apac: string, mobile: string }} values
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ partyId: string, customerName: string }>}
 * @throws {LeadApiError} code MISMATCH (NB001 refused them, or no party_id_out in its answer),
 *   BAD_REQUEST, UPSTREAM_TIMEOUT or REQUEST_FAILED (AEM), kind timeout / network / encryption
 */
export async function verifyDnc({ apac, mobile }, signal) {
  const answer = await send('verify', verifyXml({ rqUid: createRqUid(), apac, mobile }), signal);
  if (!answer.ok && !answer.body) throw aemError('dnc-verify', answer);
  const partyId = answer.ok ? xmlValue(answer.body, PARTY_ID_TAG) : '';
  if (!partyId) {
    throw new LeadApiError('rejected', `dnc-verify: HTTP ${answer.status}, no ${PARTY_ID_TAG}`, { status: answer.status, code: 'MISMATCH' });
  }
  return { partyId, customerName: xmlValue(answer.body, CUSTOMER_NAME_TAG) };
}

/* ---------- captcha pass and Submit ---------- */

// when the captcha was last accepted: its pass lets the visitor submit again for
// CAPTCHA_PASS_MS (AEM gives it back after a failed request) without a new captcha
let captchaPassedAt = 0;
// a little before the cookie expires, so a pass is never used just as it runs out
const passIsValid = () => captchaPassedAt && Date.now() - captchaPassedAt < CAPTCHA_PASS_MS - 15000;

/** Forgets the captcha pass (a new opening of the form asks for a new captcha). */
export function resetCaptchaPass() {
  captchaPassedAt = 0;
}

/**
 * Checks the captcha (captcha-verify) unless it was accepted less than CAPTCHA_PASS_MS ago.
 * @param {string} captcha what the visitor typed
 * @throws {LeadApiError} with `step` 'captcha': missing (CAPTCHA_REQUIRED) or refused
 *   (INVALID_CAPTCHA)
 */
async function checkCaptcha(captcha) {
  if (passIsValid()) return;
  try {
    if (!String(captcha || '').trim()) {
      throw new LeadApiError('invalid-input', 'no captcha', { code: 'CAPTCHA_REQUIRED' });
    }
    await verifyCaptcha(captcha);
    captchaPassedAt = Date.now();
  } catch (error) {
    captchaPassedAt = 0;
    error.step = 'captcha';
    throw error;
  }
}

/** KMPL's answer as an object, {} when it is not JSON. */
function jsonOf(body) {
  try {
    const json = JSON.parse(body);
    return json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  } catch (e) {
    return {};
  }
}

/**
 * Sends a DNC request (Submit). The captcha is verified first (checkCaptcha); the KMPL DNC API
 * is called only once it is accepted.
 * @param {Object} values see submitJson in the config
 * @param {string} captcha what the visitor typed
 * @returns {Promise<{ requestId: string }>}
 * @throws {LeadApiError} `step` is 'captcha' when the captcha is missing, refused or its pass
 *   is gone (AEM's bare 403); kind 'kmpl' when KMPL did not save the request (`kmplText` is
 *   its own text, shown as it is); otherwise an AEM / network error
 */
export const submitDnc = singleFlight(async (values, captcha) => {
  if (!values.partyId) {
    throw new LeadApiError('invalid-input', 'dnc-submit: not verified', { code: 'BAD_REQUEST' });
  }
  await checkCaptcha(captcha);
  // a failed send (encryption, timeout, network) keeps the pass: AEM gives it back
  const requestId = createRequestId();
  const answer = await send('submit', JSON.stringify(submitJson(values, requestId)));
  // a 2xx uses the pass up; AEM gives it back after any other answer
  if (answer.ok) captchaPassedAt = 0;
  if (!answer.ok && !answer.body) {
    const error = aemError('dnc-submit', answer);
    if (error.code === 'CAPTCHA_REQUIRED') {
      captchaPassedAt = 0;
      error.step = 'captcha';
    }
    throw error;
  }
  const json = jsonOf(answer.body);
  const saved = answer.ok && text(json.status).toUpperCase() === 'SUCCESS'
    && !['Y', 'E', 'TRUE'].includes(text(json.errorFlag).toUpperCase());
  if (!saved) {
    throw new LeadApiError('kmpl', `dnc-submit: HTTP ${answer.status}, status ${text(json.status) || 'none'}`, {
      status: answer.status,
      kmplCode: text(json.errorCode),
      kmplText: text(json.errorDesc) || text(json.message),
    });
  }
  return { requestId: text(json.requestId) || requestId };
});

/**
 * Text for a failed Verify or Submit: the API's own text when it sent one (KMPL), the
 * mismatch text for a refused Verify, else one generic line (AEM sends no text).
 * @param {Error} error usually a LeadApiError
 * @returns {string} '' for a cancelled request
 */
export function requestErrorMessage(error) {
  if (error?.kind === 'cancelled') return '';
  // codes and statuses only: never the payload, party ID, APAC or mobile number
  // eslint-disable-next-line no-console
  console.error('dnc-api:', error?.kind, error?.status || '', error?.code || error?.kmplCode || '', error?.message);
  if (error?.code === 'MISMATCH') return MESSAGES.apacMismatch;
  if (error?.kind === 'kmpl' && error.kmplText) return error.kmplText;
  return MESSAGES.requestFailed;
}

export { LeadApiError };
