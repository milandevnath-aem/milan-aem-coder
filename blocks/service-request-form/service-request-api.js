/*
  Service Request form services: sheet data, loan account check and the request itself.
  Settings (API page and selectors, sheet, payload keys, rules, messages) are in
  service-request-api-config.js. The request handling (timeout, cancel, cookies,
  { status, code, message, data } answers, errors) and the captcha calls are the lead form's
  (../lead-form/lead-api.js), pointed at this form's endpoints; its LAP / NCF / TWL logic is
  not used here.
*/
import {
  generateCaptcha, LeadApiError, post, singleFlight, verifyCaptcha,
} from '../lead-form/lead-api.js';
import {
  API_PAGE, CAPTCHA_PASS_MS, COLUMNS, DESCRIPTION_MAX, MESSAGES, PARTY_ID_KEYS, RULES, SELECTORS,
  SELF_SERVICE_SUBJECTS, SHEET, submitPayload, verifyPayload,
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

/**
 * Checks a loan account number and gives its Party ID (party-validate).
 * @param {{ loanAccount: string, product: string }} values
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ partyId: string }>}
 * @throws {LeadApiError} `code` BAD_REQUEST, PARTY_NOT_FOUND, PARTY_LOOKUP_FAILED... with the
 *   API's `serverMessage`; bad-response when the answer has no Party ID
 */
export async function verifyLoanAccount(values, signal) {
  const data = await post(endpointOf('verifyLoan'), { data: verifyPayload(values) }, signal);
  const answer = data && typeof data === 'object' ? data : {};
  const key = PARTY_ID_KEYS.find((k) => text(answer[k]));
  if (!key) throw new LeadApiError('bad-response', 'party-validate: no partyId in the answer');
  return { partyId: text(answer[key]) };
}

// when the captcha was last accepted: its pass lets the visitor submit again for
// CAPTCHA_PASS_MS (e.g. after SERVICE_REQUEST_FAILED) without a new captcha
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
  if (!RULES.loanAccountNo.test(values.loanAccount)) return 'loanAccountNo';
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

/**
 * Sends a service request. The captcha is verified first (checkCaptcha); the service request
 * API is called only once it is accepted.
 * @param {Object} values see submitPayload in the config
 * @param {string} captcha what the visitor typed
 * @returns {Promise<{ referenceId: string }>}
 * @throws {LeadApiError} `step` is 'captcha' when the captcha is missing, refused or its pass
 *   expired (CAPTCHA_REQUIRED); otherwise `code` is the API's (BAD_REQUEST, PARTY_MISMATCH,
 *   SERVICE_REQUEST_FAILED...)
 */
export const submitServiceRequest = singleFlight(async (values, captcha) => {
  const invalid = invalidValue(values);
  if (invalid) {
    throw new LeadApiError('invalid-input', `service-request: ${invalid} is not valid`, { code: 'BAD_REQUEST' });
  }
  await checkCaptcha(captcha);
  try {
    const data = await post(endpointOf('submit'), { data: submitPayload(values) });
    captchaPassedAt = 0;
    return { referenceId: text(data?.referenceId) };
  } catch (error) {
    if (error?.code === 'CAPTCHA_REQUIRED') {
      captchaPassedAt = 0;
      error.step = 'captcha';
    }
    throw error;
  }
});

/**
 * Text for a failed request: the API's own message (written for visitors) when it has one.
 * @param {Error} error usually a LeadApiError
 * @param {string} fallback shown when there is nothing better
 * @returns {string} '' for a cancelled request
 */
export function requestErrorMessage(error, fallback) {
  if (error?.kind === 'cancelled') return '';
  // eslint-disable-next-line no-console
  console.error('service-request-api:', error?.kind, error?.code, error?.message);
  if (error?.kind === 'timeout') return MESSAGES.timeout;
  if (error?.kind === 'network') return MESSAGES.network;
  if (typeof error?.serverMessage === 'string' && error.serverMessage.trim()) {
    return error.serverMessage.trim();
  }
  if (error?.kind === 'invalid-input') return MESSAGES.invalidRequest;
  const code = typeof error?.code === 'string' ? error.code : '';
  if (/^[A-Z_]+$/.test(code) && Object.prototype.hasOwnProperty.call(MESSAGES, code)) {
    return MESSAGES[code];
  }
  return fallback;
}

export { LeadApiError };
