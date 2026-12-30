/*
  Service Request form services: sheet data, loan account check (Verify) and the request
  (Submit). Settings (API page and selectors, keys, payloads, rules, messages) are in
  service-request-api-config.js; the flow is in SR-FLOW.md.

  Verify and Submit are pass-throughs: the request text (NB014 XML, KMPL SR JSON) is built and
  encrypted here (encryptPayload), sent as { payload }, and the upstream status and body come
  back unchanged (send). The captcha calls are the lead form's (../lead-form/lead-api.js),
  pointed at this form's endpoints; its LAP / NCF / TWL logic is not used here.
*/
import {
  generateCaptcha, LeadApiError, singleFlight, verifyCaptcha,
} from '../lead-form/lead-api.js';
import {
  API_PAGE, BODY_MAX, CAPTCHA_PASS_MS, COLUMNS, createRequestId, createRqUid,
  CUSTOMER_NAME_TAG, DESCRIPTION_MAX, MESSAGES, PARTY_ID_TAG, REQUEST_TIMEOUT_MS,
  RSA_BLOCK_BYTES, RULES, SELECTORS, SELF_SERVICE_SUBJECTS, SHEET, SR_KEY_HOSTS, SR_PUBLIC_KEYS,
  submitJson, verifyXml,
} from './service-request-api-config.js';

/** "  Change of  address " -> "change of address" */
const normalize = (text) => String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

const cell = (row, column) => String(row?.[column] ?? '').trim();

// sheet URL -> promise of its data, so a form opened again does not refetch
const sheets = {};

/**
 * Reads the client's sheet (see SHEET in the config).
 * @param {string} [path] sheet path from the block ("/service-request.json"), SHEET when empty
 * @returns {Promise<{ products: string[], subjects: Map<string, string[]>, cities: string[] }>}
 *   lists in sheet order without blanks or repeats; empty lists when it cannot be read
 */
export function loadServiceData(path) {
  let url = path || SHEET;
  // an authored page link ("/service-request") is the sheet's page: its data is the .json
  if (!/\.json(\?|$)/.test(url)) url = `${url.replace(/\.html$/, '')}.json`;
  // the city list is long: ask for every row, not the first page only
  if (!/[?&]limit=/.test(url)) url += `${url.includes('?') ? '&' : '?'}limit=10000`;
  sheets[url] ||= fetch(url)
    .then((resp) => (resp.ok ? resp.json() : {}))
    .then((json) => {
      // a single sheet ({ data }) or a multi-sheet workbook ({ <name>: { data } })
      const rows = Array.isArray(json?.data) ? json.data
        : Object.values(json || {})
          .flatMap((sheet) => (Array.isArray(sheet?.data) ? sheet.data : []));
      const products = [];
      const cities = [];
      const subjects = new Map();
      let subject = '';
      rows.forEach((row) => {
        const product = cell(row, COLUMNS.product);
        const city = cell(row, COLUMNS.city);
        const subType = cell(row, COLUMNS.subType);
        if (product && !products.includes(product)) products.push(product);
        if (city && !cities.includes(city)) cities.push(city);
        // a Subject is written once, on the first row of its group: the next rows with an
        // empty Subject belong to it
        if (cell(row, COLUMNS.subject)) subject = cell(row, COLUMNS.subject);
        if (!subject) return;
        if (!subjects.has(subject)) subjects.set(subject, []);
        const list = subjects.get(subject);
        if (subType && !list.includes(subType)) list.push(subType);
      });
      return { products, subjects, cities };
    })
    .catch(() => ({ products: [], subjects: new Map(), cities: [] }));
  return sheets[url].then((data) => {
    // tried again next time
    if (!data.products.length && !data.subjects.size && !data.cities.length) delete sheets[url];
    return data;
  });
}

/**
 * Whether a request is done online (Login popup, no API call). An entry is a subject (all its
 * sub-types: "Statements") or one sub-type of a subject ("Statements > Loan Statement").
 * @param {string} subject the picked subject
 * @param {string} subType the picked sub-type
 * @param {string[]} [authored] the block's "Subjects that open the Login popup";
 *   SELF_SERVICE_SUBJECTS when empty
 */
export function isSelfService(subject, subType, authored = []) {
  const list = authored.length ? authored : SELF_SERVICE_SUBJECTS;
  const wanted = normalize(subject);
  const wantedType = normalize(subType);
  return Boolean(wanted) && list.some((entry) => {
    const [entrySubject, entryType] = String(entry).split('>').map(normalize);
    return entrySubject === wanted && (!entryType || entryType === wantedType);
  });
}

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
 * A new captcha from this form's captcha-generate (for captchaField's `generate`).
 * @param {AbortSignal} signal
 * @returns {Promise<{ image: string, audio: string }>}
 */
export const generateServiceCaptcha = (signal) => generateCaptcha(signal, endpointOf('captchaGenerate'));

/* ---------- payload encryption (see SR_PUBLIC_KEYS in the config) ---------- */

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

/** the SR public key of this site's environment (SR_KEY_HOSTS), '' when none is set */
function srPublicKey() {
  const host = window.location.hostname;
  const env = Object.keys(SR_KEY_HOSTS).find((e) => SR_KEY_HOSTS[e].includes(host));
  return String((env && SR_PUBLIC_KEYS[env]) || '').replace(/\s+/g, '');
}

// imported once, on the first request
let srKey = null;

/**
 * A request text encrypted for AEM: its UTF-8 bytes in pieces of RSA_BLOCK_BYTES, each
 * RSA-OAEP SHA-256 encrypted with the SR public key, the ciphertexts joined in order, then
 * URL-safe Base64 without padding (once). The text is never logged, plain or encrypted.
 * @param {string} plain the NB014 XML or the KMPL SR JSON
 * @returns {Promise<string>} only A-Z a-z 0-9 - _ (342 characters a block, 2048-bit key)
 * @throws {LeadApiError} kind 'encryption' when this site has no key (SR_KEY_HOSTS), Web
 *   Crypto is unavailable (http, old browser) or the key cannot be imported; nothing is sent
 */
export async function encryptPayload(plain) {
  const publicKey = srPublicKey();
  if (!publicKey) {
    throw new LeadApiError('encryption', `service-request: no SR public key for ${window.location.hostname} (SR_KEY_HOSTS)`);
  }
  try {
    srKey ||= crypto.subtle.importKey('spki', fromBase64(publicKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
    const key = await srKey;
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
    srKey = null;
    throw new LeadApiError('encryption', `service-request: the payload could not be encrypted (${error.message})`);
  }
}

/* ---------- pass-through requests ---------- */

/**
 * Encrypts a request text and POSTs it as { payload } to a pass-through API.
 * @param {'verifyLoan'|'submit'} name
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
 * The error of a failed pass-through answer.
 * @param {string} label for the console
 * @param {{ status: number, body: string }} answer
 * @param {string} upstreamCode code when the upstream API itself refused
 */
function answerError(label, { status, body }, upstreamCode) {
  // an empty body: AEM could not complete the call (see SELECTORS)
  if (!body) {
    let code = 'REQUEST_FAILED';
    if (status === 400 || status === 413) code = 'BAD_REQUEST';
    else if (status === 403) code = 'CAPTCHA_REQUIRED';
    else if (status === 504) code = 'UPSTREAM_TIMEOUT';
    return new LeadApiError('http', `${label}: AEM HTTP ${status}`, { status, code, fromAem: true });
  }
  return new LeadApiError('http', `${label}: upstream HTTP ${status}`, { status, code: upstreamCode });
}

/** The text of the first `tag` element of an XML document, '' when there is none. */
function xmlValue(xmlText, tag) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) return '';
  return text(doc.getElementsByTagName(tag)[0]?.textContent);
}

/**
 * Checks a loan account number with NB014 and gives its party ID (Verify).
 * @param {{ loanAccount: string, product: string }} values
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ partyId: string, customerName: string }>}
 * @throws {LeadApiError} code LOAN_INVALID (NB014 refused it, or no party_id in its answer),
 *   BAD_REQUEST, UPSTREAM_TIMEOUT or REQUEST_FAILED (AEM), kind timeout / network / encryption
 */
export async function verifyLoanAccount({ loanAccount, product }, signal) {
  const answer = await send('verifyLoan', verifyXml({ rqUid: createRqUid(), product, loanAccount }), signal);
  if (!answer.ok) throw answerError('sr-verify', answer, 'LOAN_INVALID');
  const partyId = xmlValue(answer.body, PARTY_ID_TAG);
  if (!partyId) {
    throw new LeadApiError('rejected', 'sr-verify: no party_id in the answer', { code: 'LOAN_INVALID' });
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

/** The first value the API would refuse (its rules), '' when all are fine. */
function invalidValue(values) {
  if (!values.partyId) return 'partyId';
  if (!RULES.product.test(values.product)) return 'product';
  if (!/^[A-Za-z0-9]+$/.test(values.loanAccount)) return 'loanAccount';
  const option = ['subject', 'subType', 'city'].find((key) => !RULES.option.test(values[key] || ''));
  if (option) return option;
  const description = values.description || '';
  if (!description.trim() || description.length > DESCRIPTION_MAX) return 'description';
  return '';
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
    await verifyCaptcha(captcha, undefined, endpointOf('captchaVerify'));
    captchaPassedAt = Date.now();
  } catch (error) {
    captchaPassedAt = 0;
    error.step = 'captcha';
    throw error;
  }
}

/**
 * The captcha check alone, for the subjects done online (Login popup): their Submit verifies
 * the captcha but sends no service request.
 */
export const verifyServiceCaptcha = singleFlight(checkCaptcha);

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
 * Sends a service request (Submit). The captcha is verified first (checkCaptcha); the KMPL
 * SR API is called only once it is accepted.
 * @param {Object} values see submitJson in the config
 * @param {string} captcha what the visitor typed
 * @returns {Promise<{ caseNumber: string }>}
 * @throws {LeadApiError} `step` is 'captcha' when the captcha is missing, refused or its pass
 *   is gone (AEM's bare 403); otherwise kind 'kmpl' (KMPL did not create the case, see
 *   `status`, `kmplCode`) or an AEM / network error
 */
export const submitServiceRequest = singleFlight(async (values, captcha) => {
  const invalid = invalidValue(values);
  if (invalid) {
    throw new LeadApiError('invalid-input', `sr-submit: ${invalid} is not valid`, { code: 'BAD_REQUEST' });
  }
  await checkCaptcha(captcha);
  // a failed send (encryption, timeout, network) keeps the pass: AEM gives it back
  const answer = await send('submit', JSON.stringify(submitJson(values, createRequestId())));
  // a 2xx uses the pass up; AEM gives it back after any other answer
  if (answer.ok) captchaPassedAt = 0;
  if (!answer.ok && !answer.body) {
    const error = answerError('sr-submit', answer);
    if (error.code === 'CAPTCHA_REQUIRED') {
      captchaPassedAt = 0;
      error.step = 'captcha';
    }
    throw error;
  }
  const json = jsonOf(answer.body);
  const caseNumber = text(json.data?.CaseNumber);
  const created = answer.ok && text(json.status).toUpperCase() === 'SUCCESS'
    && text(json.errorFlag).toUpperCase() !== 'E' && caseNumber;
  if (!created) {
    throw new LeadApiError('kmpl', `sr-submit: HTTP ${answer.status}, status ${text(json.status) || 'none'}`, {
      status: answer.status, kmplCode: text(json.errorCode), kmplDescription: text(json.errorDesc),
    });
  }
  return { caseNumber };
});

/**
 * Text for a failed request (never KMPL's or NB014's own text: their format is not known).
 * @param {Error} error usually a LeadApiError
 * @param {string} fallback shown when there is nothing better
 * @returns {string} '' for a cancelled request
 */
export function requestErrorMessage(error, fallback) {
  if (error?.kind === 'cancelled') return '';
  // codes and statuses only: never the payload, party ID or account number
  // eslint-disable-next-line no-console
  console.error('service-request-api:', error?.kind, error?.code || error?.kmplCode || '', error?.message);
  if (error?.kind === 'timeout' || error?.code === 'UPSTREAM_TIMEOUT') return MESSAGES.timeout;
  if (error?.kind === 'network') return MESSAGES.network;
  if (error?.kind === 'invalid-input') return MESSAGES.invalidRequest;
  return fallback;
}

export { LeadApiError };
