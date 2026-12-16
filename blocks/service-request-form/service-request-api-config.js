/*
  Service Request form settings: the only file to edit when its endpoints, sheet, payload keys
  or messages change. The requests are in service-request-api.js; the form is
  service-request-form.js. The lead form (LAP, NCF, TWL...) has its own settings in
  ../lead-form/lead-api-config.js: nothing here is shared with it except the captcha APIs.

  Everything here ships to the browser: never put API keys, secrets or passwords in this file.
*/

/**
 * The AEM page the Service Request servlets are called on: every API is
 * "<API_PAGE>.<selector>.json" (POST, JSON body, cookies included). It is the page the lead
 * form's captcha uses, so it is routed to AEM on the live domain and the captcha is the same
 * API. '' = the page the visitor is on (its path without .html), as in the integration guide.
 */
export const API_PAGE = '/content/kotakmahindraprime-aem/in/en/home';

/**
 * Selector of each API (a value starting with / is used as the full path instead):
 * - verifyLoan:      { data: verifyPayload(...) } -> { data: { partyId } }
 * - captchaGenerate: {} -> { data: { image, audio } }, sets the captcha cookie
 * - captchaVerify:   { captcha } -> sets the captcha pass cookie (valid CAPTCHA_PASS_MS)
 * - submit:          { data: submitPayload(...) } -> { data: { referenceId } }, needs the pass
 * Every answer is { status: 'success' | 'error', code, message, data }; an error's message is
 * written for visitors and is shown as it is.
 */
export const SELECTORS = {
  verifyLoan: 'party-validate',
  captchaGenerate: 'captcha-generate',
  captchaVerify: 'captcha-verify',
  submit: 'service-request',
};

/** How long a verified captcha lets the visitor submit (the pass cookie's lifetime). */
export const CAPTCHA_PASS_MS = 5 * 60 * 1000;

/**
 * The client's sheet (one sheet, columns as shared):
 * Product | Sr No | Subject | Sub-Subject | City
 * Product and City are lists of their own; Subject is written on the first row of each group
 * only (the rows below it with an empty Subject are its other Sub-Subjects).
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
 * is left empty. Matched without case or extra spaces, for all their Sub-Subjects.
 */
export const SELF_SERVICE_SUBJECTS = [
  'Change of Address',
  'Contact Number Updation',
  'Email Id Updation',
  'Repayment Schedule',
  'Statements',
];

/** Loan account number: letters, digits, / and -, up to LOAN_ACCOUNT_MAX. */
export const LOAN_ACCOUNT_MAX = 30;
export const LOAN_ACCOUNT_CHARACTER = /[A-Za-z0-9/-]/;

/** Longest description accepted by the API. */
export const DESCRIPTION_MAX = 150;

/** The API's rules for the values it is sent (checked before the request too). */
export const RULES = {
  product: /^[A-Za-z0-9_-]{1,20}$/,
  loanAccountNo: /^[A-Za-z0-9/-]{1,30}$/,
  /** subject, subType, city */
  option: /^[\p{L}\p{N} .,&()/'-]{1,100}$/u,
};

/**
 * Body of the loan account check (party-validate).
 * @param {{ loanAccount: string, product: string }} values
 */
export const verifyPayload = ({ loanAccount, product }) => ({
  product,
  loanAccountNo: loanAccount,
});

/**
 * Where the Party ID is in the loan account check's answer (`data`), first match wins.
 */
export const PARTY_ID_KEYS = ['partyId', 'PartyId', 'partyID', 'party_id', 'PARTY_ID'];

/**
 * Body of the service request: exactly the API's keys (other authored fields are not sent).
 * @param {Object} values the form's values by role (see service-request-form.js valuesOf)
 */
export const submitPayload = ({
  partyId, product, loanAccount, subject, subType, city, description,
}) => ({
  partyId,
  product,
  loanAccountNo: loanAccount,
  subject,
  subType,
  city,
  description,
});

/** Texts of the form (authored messages, when given, win over these). */
export const MESSAGES = {
  verifyNeeded: 'Please verify the loan account number to proceed!',
  loanInvalid: 'Loan account number is invalid',
  // used when the API's answer has no message of its own
  PARTY_NOT_FOUND: 'Loan account not found. Please check and try again.',
  PARTY_LOOKUP_FAILED: 'We couldn’t verify the loan account number right now. Please try again.',
  PARTY_MISMATCH: 'Please verify the loan account number again.',
  invalidRequest: 'Some details are not valid. Please check the form and try again.',
  submitFailed: 'We couldn’t submit your request. Please try again.',
  timeout: 'This is taking longer than usual. Please try again.',
  network: 'Check your internet connection and try again.',
  loginHeading: 'Complete Your Request Online',
  loginText: 'This request can be completed instantly through your Customer Portal. Please log in to update your details or download the required documents',
  loginLabel: 'Login',
  successHeading: 'You’re All Set!',
  successText: 'Thank you for choosing Kotak Mahindra Prime! Our team will contact you shortly.',
  successLabel: 'Got it',
};
