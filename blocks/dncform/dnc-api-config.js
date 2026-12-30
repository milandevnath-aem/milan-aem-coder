/*
  Do Not Call form settings: the only file to edit when its endpoints, keys, lengths, payloads
  or messages change. The requests are in dnc-api.js; the form is dncform.js. Verify, Submit
  and the encryption follow the Service Request form (same logic, its own key and payloads).

  Everything here ships to the browser: never put API keys, secrets, passwords or private keys
  in this file (DNC_PUBLIC_KEYS are public keys, safe here on purpose).
*/

/**
 * The AEM page the DNC servlets are called on: every API is "<API_PAGE>.<selector>.json"
 * (POST, JSON body, cookies included). Any page under /content/kotakmahindraprime-aem works;
 * this is the page the captcha APIs use (lead-api-config.js), so the captcha pass cookie is
 * set for it. '' = the page the visitor is on (its path without .html).
 */
export const API_PAGE = '/content/kotakmahindraprime-aem/in/en/home';

/**
 * Selector of each API (a value starting with / is used as the full path instead):
 * - verify: { payload } (the NB001 XML, encrypted) -> NB001's status and XML, unchanged
 * - submit: { payload } (the KMPL DNC JSON, encrypted) -> KMPL's status and JSON, unchanged;
 *           needs the captcha pass cookie (kmp_captcha_ok)
 * Both are pass-throughs: AEM decrypts the payload, forwards it unchanged and returns the
 * upstream answer as it came. A bare status with an empty body is AEM's own error
 * (400 bad payload, 403 no captcha pass, 413 too large, 500, 502 no upstream, 504 timeout).
 * The captcha APIs are the lead form's (lead-api.js / lead-api-config.js).
 */
export const SELECTORS = {
  verify: 'dnc-verify',
  submit: 'dnc-submit',
};

/** How long a verified captcha lets the visitor submit (the pass cookie's lifetime). */
export const CAPTCHA_PASS_MS = 5 * 60 * 1000;

/** AEM waits 20 seconds for the upstream API: a little more here, so its 504 arrives. */
export const REQUEST_TIMEOUT_MS = 25000;

/** AEM refuses a request body over 10,000 characters (413). */
export const BODY_MAX = 10000;

/**
 * Payload encryption (same as the Service Request form): the request text (Verify XML, Submit
 * JSON) is encrypted in the browser with the DNC RSA public key; AEM decrypts it.
 *   1. the text's UTF-8 bytes, cut into pieces of at most RSA_BLOCK_BYTES
 *   2. each piece RSA-OAEP encrypted (SHA-256 digest and MGF1, no label): 256 bytes each with a
 *      2048-bit key; the ciphertexts joined in order
 *   3. those bytes in URL-safe Base64 without padding (RFC 4648 §5, "-" "_", no "="), once
 * AEM reverses it: Base64URL decode, then every 256 bytes is one block to decrypt, in order.
 *
 * The key of each environment: Base64 SPKI DER, i.e. the text between
 * "-----BEGIN PUBLIC KEY-----" and "-----END PUBLIC KEY-----" (line breaks are ignored). It is
 * not the SR or OTP key. Its private key is in AEM only, never here or in git. The environment
 * is picked by the page's host name (DNC_KEY_HOSTS); any other host has no key: Verify and
 * Submit then show their error and warn in the console.
 */
// TODO: the DNC public keys, one per environment, from the BE team
export const DNC_PUBLIC_KEYS = {
  dev: '',
  stage: '',
  prod: '',
};
/** host names of each environment (exact match) */
// TODO: the dev host name
export const DNC_KEY_HOSTS = {
  dev: [],
  stage: ['digital-uat.kotakprime.in'],
  prod: ['www.kotakprime.in', 'kotakprime.in'],
};
/** largest piece one RSA-OAEP SHA-256 block takes with a 2048-bit key (256 - 2 * 32 - 2) */
export const RSA_BLOCK_BYTES = 190;

/* ---------- field rules (validation sheet) ---------- */

/**
 * Agreement / APAC number: letters and digits, within this length (Verify is enabled within
 * it). An author can set another one in the field's Options ("1-15").
 */
// TODO: the real APAC length, from the client (up to 15 letters / digits for now)
export const APAC_LENGTH = { min: 1, max: 15 };

/** Longest first / last name (letters and spaces). */
// TODO: the maximum name length, from the client
export const NAME_MAX = 30;

/**
 * Landline number (digits, with its STD code: the form has no STD code field). An author can
 * set another length in the field's Options ("8-12").
 */
// TODO: the permitted landline length, from the client
export const LANDLINE_LENGTH = { min: 8, max: 12 };

/** Longest email address. */
export const EMAIL_MAX = 50;

/** A standard email address: name, "@", domain with a dot. */
export const EMAIL_PATTERN = '[A-Za-z0-9._%+\\-]+@[A-Za-z0-9\\-]+(\\.[A-Za-z0-9\\-]+)*\\.[A-Za-z]{2,}';

/* ---------- Verify (NB001) ---------- */

/** The NB001 values that never change. */
export const NB001_FIXED = {
  sourceappcode: 'KMPL-NB',
  message_type_cd: 'NB001',
};

/**
 * TODO: NB001 placeholder values. NB001 asks for these, but the form does not collect them and
 * their source is not known yet (BE guide Q11). Replace them here once the client confirms.
 */
export const NB001_PLACEHOLDERS = {
  party_id: '6315',
  appl: 'CF',
  dob: '06-MAR-1989',
  pan: 'AAL889965TR',
  from_date: '06-MAR-1989',
  to_date: '06-MAR-1989',
};

/** The elements of NB001's answer that hold the party ID and the customer name. */
export const PARTY_ID_TAG = 'party_id_out';
export const CUSTOMER_NAME_TAG = 'cust_name';

/**
 * NB001's RqUID: 9 digits from the time (format and uniqueness rule not confirmed).
 * @returns {string}
 */
// TODO: confirm the RqUID format with the NB001 API owner (BE guide Q7)
export const createRqUid = () => String(Date.now()).slice(-9);

/** text for XML: & < > " ' escaped */
const xml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The NB001 request (Verify), on one line to keep it small.
 * @param {{ rqUid: string, apac: string, mobile: string }} values
 * @returns {string}
 */
export const verifyXml = ({ rqUid, apac, mobile }) => [
  '<?xml version="1.0"?><request_xml>',
  `<sourceappcode>${xml(NB001_FIXED.sourceappcode)}</sourceappcode>`,
  `<RqUID>${xml(rqUid)}</RqUID>`,
  `<message_type_cd>${xml(NB001_FIXED.message_type_cd)}</message_type_cd>`,
  `<party_id>${xml(NB001_PLACEHOLDERS.party_id)}</party_id>`,
  `<appl>${xml(NB001_PLACEHOLDERS.appl)}</appl>`,
  `<apac>${xml(apac)}</apac>`,
  `<dob>${xml(NB001_PLACEHOLDERS.dob)}</dob>`,
  `<mdn>${xml(mobile)}</mdn>`,
  `<pan>${xml(NB001_PLACEHOLDERS.pan)}</pan>`,
  `<from_date>${xml(NB001_PLACEHOLDERS.from_date)}</from_date>`,
  `<to_date>${xml(NB001_PLACEHOLDERS.to_date)}</to_date>`,
  '</request_xml>',
].join('');

/* ---------- Submit (KMPL DNC) ---------- */

/** The KMPL DNC `source`. */
export const DNC_SOURCE = 'AEM';

/** What the sample request sends for an empty STD code / landline: one space. */
export const EMPTY_VALUE = ' ';

/**
 * KMPL's requestId: "DNC-<time>-<6 letters / digits>" (format not confirmed).
 * @returns {string}
 */
// TODO: confirm the requestId format with KMPL (BE guide Q7)
export function createRequestId() {
  const random = [...crypto.getRandomValues(new Uint8Array(6))]
    .map((n) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32]).join('');
  return `DNC-${Date.now()}-${random}`;
}

/**
 * The KMPL DNC request (Submit): exactly its keys. The form has no STD code field, so stdCode
 * is always empty (one space, as in the sample). partyId is the one Verify returned.
 * TODO: KMPL to confirm it accepts partyId (BE guide Q2), and the Title values (Q8)
 * @param {Object} values the form's values by role (see dncform.js valuesOf)
 * @param {string} requestId
 * @returns {Object}
 */
export const submitJson = (values, requestId) => ({
  requestId,
  source: DNC_SOURCE,
  title: values.title,
  firstName: values.firstName,
  lastName: values.lastName,
  mobileNo: values.mobile,
  stdCode: EMPTY_VALUE,
  landline: values.landline || EMPTY_VALUE,
  emailId: values.email,
  apacNo: values.apac,
  partyId: values.partyId,
});

/* ---------- texts ---------- */

/** Texts of the form. The mismatch text is the client's validation sheet. */
export const MESSAGES = {
  titleEmpty: 'Please select a title',
  firstNameEmpty: 'Please enter first name',
  firstNameInvalid: 'First name can contain letters and spaces only',
  lastNameEmpty: 'Please enter last name',
  lastNameInvalid: 'Last name can contain letters and spaces only',
  mobileEmpty: 'Please enter mobile number',
  mobileInvalid: 'Enter a valid 10-digit mobile number starting with 6, 7, 8 or 9',
  landlineInvalid: 'Enter a valid landline number (digits only)',
  emailInvalid: 'Enter a valid email address',
  apacEmpty: 'Please enter agreement number / APAC number',
  apacInvalid: 'Enter a valid agreement number / APAC number',
  apacMismatch: 'The APAC/Agreement Number and Mobile Number do not match our records. Please verify and try again.',
  verifyNeeded: 'Enter a valid mobile number to verify the agreement number / APAC number',
  captchaEmpty: 'Please enter the captcha',
  captchaInvalid: 'Invalid captcha, please try again',
  // AEM could not complete the call (empty body), timeout or network: there is no API text
  requestFailed: 'Something went wrong. Please try again.',
  successHeading: 'Thank You!',
  successText: 'Your request has been submitted successfully.',
  successLabel: 'Got it',
};
