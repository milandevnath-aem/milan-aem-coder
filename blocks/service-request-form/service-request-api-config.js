/*
  Service Request form settings: the only file to edit when its endpoints, keys, sheet, payloads
  or messages change. The requests are in service-request-api.js; the form is
  service-request-form.js. The flow is described in SR-FLOW.md. The lead form (LAP, NCF, TWL...)
  has its own settings in ../lead-form/lead-api-config.js: nothing here is shared with it except
  the captcha APIs.

  Everything here ships to the browser: never put API keys, secrets or passwords in this file
  (SR_PUBLIC_KEYS are public keys, safe here on purpose).
*/

/**
 * The AEM page the Service Request servlets are called on: every API is
 * "<API_PAGE>.<selector>.json" (POST, JSON body, cookies included). Any page under
 * /content/kotakmahindraprime-aem works; this is the page the lead form's captcha uses, so the
 * captcha cookies are set for it. '' = the page the visitor is on (its path without .html).
 */
export const API_PAGE = '/content/kotakmahindraprime-aem/in/en/home';

/**
 * Selector of each API (a value starting with / is used as the full path instead):
 * - verifyLoan:      { payload } (the NB014 XML, encrypted) -> NB014's status and XML, unchanged
 * - captchaGenerate: {} -> { data: { image, audio } }, sets the kmp_captcha cookie
 * - captchaVerify:   { captcha } -> sets the kmp_captcha_ok pass cookie (valid CAPTCHA_PASS_MS)
 * - submit:          { payload } (the KMPL SR JSON, encrypted) -> KMPL's status and JSON,
 *                    unchanged; needs the pass
 * verifyLoan and submit are pass-throughs: AEM decrypts the payload, forwards it unchanged and
 * returns the upstream answer as it came. A bare status with an empty body is AEM's own error
 * (400 bad payload, 403 no captcha pass, 413 too large, 500, 502 no upstream, 504 timeout).
 */
export const SELECTORS = {
  verifyLoan: 'sr-verify',
  captchaGenerate: 'captcha-generate',
  captchaVerify: 'captcha-verify',
  submit: 'sr-submit',
};

/** How long a verified captcha lets the visitor submit (the pass cookie's lifetime). */
export const CAPTCHA_PASS_MS = 5 * 60 * 1000;

/** AEM waits 20 seconds for the upstream API: a little more here, so its 504 arrives. */
export const REQUEST_TIMEOUT_MS = 25000;

/** AEM refuses a request body over 10,000 characters (413). */
export const BODY_MAX = 10000;

/**
 * Payload encryption (SR-FLOW.md): the request text (Verify XML, Submit JSON) is encrypted in
 * the browser with the SR RSA public key; AEM decrypts it with the private key.
 *   1. the text's UTF-8 bytes, cut into pieces of at most RSA_BLOCK_BYTES
 *   2. each piece RSA-OAEP encrypted (SHA-256 digest and MGF1, no label): 256 bytes each with a
 *      2048-bit key; the ciphertexts joined in order
 *   3. those bytes in URL-safe Base64 without padding (RFC 4648 §5, "-" "_", no "="), once
 * AEM reverses it: Base64URL decode, then every 256 bytes is one block to decrypt, in order.
 * A text of RSA_BLOCK_BYTES or less is one block (342 characters).
 *
 * The key of each environment: Base64 SPKI DER, i.e. the text between
 * "-----BEGIN PUBLIC KEY-----" and "-----END PUBLIC KEY-----" (line breaks are ignored). It is
 * not the OTP key. A public key, safe in frontend code; its private key is in AEM only, never
 * here or in git. The environment is picked by the page's host name (SR_KEY_HOSTS); any other
 * host has no key: Verify and Submit then show their error and warn in the console.
 */
// TODO: the SR public keys, one per environment, from the BE team
export const SR_PUBLIC_KEYS = {
  dev: '',
  stage: '',
  prod: '',
};
/** host names of each environment (exact match) */
// TODO: the dev host name
export const SR_KEY_HOSTS = {
  dev: [],
  stage: ['digital-uat.kotakprime.in'],
  prod: ['www.kotakprime.in', 'kotakprime.in'],
};
/** largest piece one RSA-OAEP SHA-256 block takes with a 2048-bit key (256 - 2 * 32 - 2) */
export const RSA_BLOCK_BYTES = 190;

/**
 * The client's sheet (one sheet, columns as shared):
 * Product | Sr No | Subject | Sub-Subject | City
 * Product and City are lists of their own; Subject is written on the first row of each group
 * only (the rows below it with an empty Subject are its other Sub-Subjects). The Product values
 * are sent as NB014's `appl` code (e.g. CF).
 * Authors can point the block to another sheet ("Data sheet").
 */
export const SHEET = '/service-request.json';

/** Column names of the sheet (as written in its header row). */
export const COLUMNS = {
  product: 'Product',
  subject: 'Subject',
  subType: 'Sub-Subject',
  city: 'City',
};

/**
 * Subjects whose requests are done online: Submit calls no API and shows the "Complete Your
 * Request Online" popup (Login). Used when the block's "Subjects that open the Login popup"
 * is left empty. An entry is a subject (all its Sub-Subjects) or "Subject > Sub-Subject";
 * matched without case or extra spaces.
 */
export const SELF_SERVICE_SUBJECTS = [
  'Change of Address',
  'Contact Number Updation',
  'Email Id Updation',
  'Repayment Schedule',
  'Statements',
];

/**
 * Loan account number length (Verify is enabled within it). An author can set another one in
 * the field's Options ("12-15").
 */
// TODO: the real length, from the client
export const LOAN_ACCOUNT_LENGTH = { min: 12, max: 15 };

/** Longest description (the "Enter your message here" field). */
export const DESCRIPTION_MAX = 200;

/** The NB014 (Verify) values that never change. */
export const NB014_FIXED = {
  sourceappcode: 'KMPSF',
  message_type_cd: 'NB014',
};

/** NB014's mobile number (`mdn`). */
// TODO: temporary value until the client confirms whether mdn is needed and where it comes from
export const MDN = '8983976663';

/** The KMPL SR (Submit) `source`. */
export const SR_SOURCE = 'SR';

/**
 * NB014's RqUID: 9 digits from the time (format and uniqueness rule not confirmed).
 * @returns {string}
 */
// TODO: confirm the RqUID format with Kotak (NB014)
export const createRqUid = () => String(Date.now()).slice(-9);

/**
 * KMPL's requestId: "SR-<time>-<6 letters / digits>" (format not confirmed).
 * @returns {string}
 */
// TODO: confirm the requestId format with KMPL
export function createRequestId() {
  const random = [...crypto.getRandomValues(new Uint8Array(6))]
    .map((n) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32]).join('');
  return `SR-${Date.now()}-${random}`;
}

/** text for XML: & < > " ' escaped */
const xml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The NB014 request (Verify), on one line to keep it small.
 * @param {{ rqUid: string, product: string, loanAccount: string }} values
 * @returns {string}
 */
export const verifyXml = ({ rqUid, product, loanAccount }) => [
  '<?xml version="1.0"?><request_xml>',
  `<sourceappcode>${xml(NB014_FIXED.sourceappcode)}</sourceappcode>`,
  `<RqUID>${xml(rqUid)}</RqUID>`,
  `<message_type_cd>${xml(NB014_FIXED.message_type_cd)}</message_type_cd>`,
  `<appl>${xml(product)}</appl>`,
  `<apac>${xml(loanAccount)}</apac>`,
  `<mdn>${xml(MDN)}</mdn>`,
  '</request_xml>',
].join('');

/** The element of NB014's answer that holds the party ID (and the customer name). */
export const PARTY_ID_TAG = 'party_id';
export const CUSTOMER_NAME_TAG = 'cust_name';

/**
 * KMPL's `message`: the description, then the subject and sub-type (format not confirmed).
 */
// TODO: confirm the message format and its maximum length with KMPL
export const messageOf = ({ description, subject, subType }) => `${description} Subject:${subject} SubSubject:${subType}`;

/**
 * The KMPL SR request (Submit): exactly its keys (other authored fields are not sent).
 * @param {Object} values the form's values by role (see service-request-form.js valuesOf)
 * @param {string} requestId
 * @returns {Object}
 */
export const submitJson = (values, requestId) => ({
  requestId,
  source: SR_SOURCE,
  partyId: values.partyId,
  loanNo: values.loanAccount,
  subject: values.subject,
  subType: values.subType,
  city: values.city,
  message: messageOf(values),
});

/** The API's rules for the values it is sent (checked before the request too). */
export const RULES = {
  product: /^[A-Za-z0-9_-]{1,20}$/,
  /** subject, subType, city */
  option: /^[\p{L}\p{N} .,&()/'-]{1,100}$/u,
};

/**
 * Texts of the form (authored messages, when given, win over these). The field messages are
 * the client's validation sheet.
 */
export const MESSAGES = {
  partyEmpty: 'Please enter Party Id',
  productEmpty: 'Please select the Product',
  loanEmpty: 'Please enter apac number',
  loanInvalid: 'Enter valid APAC number',
  subjectEmpty: 'Please select subject',
  subTypeEmpty: 'Please select sub-subject',
  cityEmpty: 'Please select city',
  messageEmpty: 'Please enter message',
  messageTooLong: `Message length cannot be more than ${DESCRIPTION_MAX} characters`,
  captchaEmpty: 'Please enter Captcha',
  captchaInvalid: 'Invalid Captcha',
  verifyNeeded: 'Please verify the loan account number to proceed!',
  verifyLabel: 'Verify',
  // used when a request fails
  PARTY_LOOKUP_FAILED: 'We couldn’t verify the loan account number right now. Please try again.',
  invalidRequest: 'Some details are not valid. Please check the form and try again.',
  submitFailed: 'We couldn’t submit your request. Please try again.',
  timeout: 'This is taking longer than usual. Please try again.',
  network: 'Check your internet connection and try again.',
  loginHeading: 'Complete Your Request Online',
  loginText: 'This request can be completed instantly through your Customer Portal. Please log in to update your details or download the required documents',
  loginLabel: 'Login',
  successHeading: 'Thank You!',
  successText: 'Your request has been submitted successfully.',
  successLabel: 'Got it',
};
