/*
  Lead API settings: the only file to edit when the endpoints, products or field names change.
  The logic lives in lead-api.js (requests) and lead-payload.js (form -> lead).

  The APIs are AEM servlets, POSTed to ENDPOINTS[name] (see api.md):
  captcha-generate -> captcha-verify -> otp-generate -> otp-verify.
  The paths are root-relative (no host, never localhost), so the APIs are called on the domain
  the site is served from, whatever it is. They rely on HttpOnly SameSite=Strict cookies, which
  only work on that same domain. The captcha APIs are on the `en/home` page, the OTP APIs on
  `en`: the captcha cookies must be set with a Path that covers both (e.g. Path=/) to reach
  otp-generate.

  Everything here ships to the browser: never put API keys, secrets or passwords in this file
  (OTP_PUBLIC_KEYS are public keys, safe here on purpose, see below).
*/

/** Path of each API, on the site's own domain. */
export const ENDPOINTS = {
  /**
   * {} -> { data: { image, audio } }, sets the kmp_captcha cookie. Both are Base64, as a
   * data URI or bare (the type is then read from the data); `audio` is optional: without
   * it the listen button is hidden.
   */
  captchaGenerate: '/content/kotakmahindraprime-aem/in/en/home.captcha-generate.json',
  /** { captcha } -> { data: { verified } }, sets the kmp_captcha_ok cookie */
  captchaVerify: '/content/kotakmahindraprime-aem/in/en/home.captcha-verify.json',
  /**
   * Send: { data: { name, mobileNo, mobCode, email, mode }, source, productType } (the fixed
   * values are OTP_GENERATE_FIXED) -> { data: { transactionId, token } }, needs kmp_captcha_ok.
   * Resend is the same endpoint with { data: { mobileNo }, transactionId, token } (the latest
   * pair; the token is what makes it a resend, so no captcha; `data` is required). Its answer's
   * pair replaces the old one: each token works for one resend only.
   */
  otpGenerate: '/content/kotakmahindraprime-aem/in/en.otp-generate.json',
  /**
   * { transactionId, otp, token, category, lead } -> KMPL's own answer, or an AEM envelope.
   * LAP, TWL and NewCarFinance: `lead` is the complete KMPL payload ({ requestId, source,
   * productType, data }, see buildLead); AEM encrypts it, forwards it unchanged to KMPL and
   * returns KMPL's HTTP status and decrypted body as they came back (no `code` field).
   * A body with a `code` field is an AEM envelope: an error, or the success of CarLease and
   * DealerFinance (no KMPL call for those).
   */
  otpVerify: '/content/kotakmahindraprime-aem/in/en.otp-verify.json',
};

/**
 * The fixed values of the first OTP request (otp-generate); only name, mobileNo and email change.
 * Not secrets: they ship to the browser.
 */
export const OTP_GENERATE_FIXED = {
  mobCode: '91',
  mode: 'B',
  source: 'AEM',
  productType: 'CR',
};

/**
 * The lead created by the last successful OTP validation, for analytics:
 * window[LEAD_RESULT_KEY] = { leadId, category, loanCategory, createdAt }, also sent as the
 * detail of a LEAD_CREATED_EVENT on document. No personal data (name, mobile, email, OTP).
 */
export const LEAD_RESULT_KEY = 'kmpLead';
export const LEAD_CREATED_EVENT = 'kmp:lead-created';

/**
 * OTP encryption (FE-OTP-ENCRYPTION-GUIDE.md): the OTP typed by the visitor is encrypted in
 * the browser with the bank's RSA public key; AEM forwards it unchanged to the bank's OTP
 * verify API, which decrypts it.
 * RSA-OAEP with SHA-256 (digest and MGF1), the OTP digits as UTF-8. The ciphertext is Base64
 * encoded twice, to match the bank (KMPL):
 *   1. ciphertext bytes -> standard Base64 text (RFC 4648 §4, "+" "/" "=", 344 characters)
 *   2. that text's UTF-8 bytes -> URL-safe Base64 without padding (RFC 4648 §5: "-" and "_"
 *      instead of "+" and "/", no "="), i.e. Java's
 *      Base64.getUrlEncoder().withoutPadding().encodeToString(base64Text.getBytes(UTF_8))
 * The bank reverses it: Base64.getUrlDecoder() -> standard Base64 text -> Base64.getDecoder()
 * -> RSA decrypt. 459 characters with a 2048-bit key, different every time.
 *
 * The key of each environment: Base64 SPKI DER, i.e. the text between
 * "-----BEGIN PUBLIC KEY-----" and "-----END PUBLIC KEY-----" (line breaks are ignored).
 * A public key, safe in frontend code; its private key is with the bank only, never here or
 * in git. One key pair per environment: the UAT key is never used for prod.
 * The environment is picked by the page's host name (OTP_KEY_HOSTS). Any other host (localhost,
 * *.aem.page, *.aem.live) has no key: the OTP cannot be verified there and the visitor sees
 * MESSAGES.submitFailed (the OTP APIs are AEM servlets, not served on those hosts anyway).
 * AEM only checks the shape (URL-safe Base64 characters, 16-2048 long) and forwards it unchanged
 * to the bank,
 * which decrypts it (backend docs/OTP-ENCRYPTION.md).
 */
export const OTP_PUBLIC_KEYS = {
  stage: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtyWM5RoeBQU0sqCNm7qRezFFhTZmPdmeEOhsy4+OYAwSDsMfqLuC+O5A3672UP8AeBWHHuSNxOrkPlldzd12gr8Qw91WBtQp9jAAcd+Br/JNLIWqClLe1lVUnViH18vNAApCgOwwN7IxodtSC1kE8ynC/60baXqDRoAIS13D+p9n4zVMd2Ny02e/0LapujYkPAu3KvUOF93QrOqlDkgPzH5S8ifJu3/nVhsKGUJJcMK4iwE9oVNUYXE3YMFvzW0fRr/Rh9V2RZRo97MLQ0BGOaubkkU4u9Q2EU4nhn8yMNFHYnWQdbckSKD/jYpqh5oyIpxPMhd/JIeB9498M4f01QIDAQAB',
  prod: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAr9jhKnnvO8ee9OEg9rNAN19+2RTJQK13bDzNaolLtkzazjlQRC5HqGCdVwWrPALeYalRorZRT/cq31ONfflrDLLsIqo8AVWuCu/aBzjmOmRWeHMz1WpZ0sToZc4tePq2Q++IaDWuzd08aEH30dtMWR3EvXT7Pc/8jc2bfdWF6xbyeIk5yTyMWIvdyuPwBxMox0UPmom6mVYdCuMmxoIlVgobLRtAH7UBWJR0cxGkDVgMpxK430MLQ847i5YiXX9gSiQ4zf2fOR6TxkouHE4XQgtBKyK4NN87RSe1OMfLH1S49Y0XuR1f2FfNQ3P72/Ru40JHOd1aWxpSgso7EMbjqQIDAQAB',
};
/** host names of the stage and prod sites (exact match) */
export const OTP_KEY_HOSTS = {
  stage: ['digital-uat.kotakprime.in'],
  prod: ['www.kotakprime.in', 'kotakprime.in'],
};

/** A request still pending after this long is cancelled and shown as an error. */
export const REQUEST_TIMEOUT_MS = 15000;

/** Headers sent with every request. */
export const REQUEST_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json',
};

export const CAPTCHA_LENGTH = 5;
export const OTP_LENGTH = 6;
export const RESEND_SECONDS = 30;
/** how long an OTP is valid: a refused OTP entered later is shown as expired */
export const OTP_VALID_MS = 5 * 60 * 1000;

/**
 * Resends allowed on one OTP screen. The click after the last one sends nothing: it shows
 * MESSAGES.resendExhausted (the backend does not limit resends itself).
 */
export const MAX_RESENDS = 3;
/**
 * Wrong OTPs allowed on one OTP screen. The last one switches the boxes and Validate off;
 * Resend stays but sends nothing, it shows MESSAGES.resendExhausted instead. Going back to
 * the form (new captcha) starts a new OTP screen with fresh counts.
 */
export const MAX_WRONG_OTPS = 3;

/**
 * KMPL's `source` and `consentCode` are still to be confirmed (productType and portfolio are
 * set per category below). Until they are set in PRODUCT_BY_CATEGORY they are empty: buildLead
 * warns in the console and KMPL will refuse the lead. An empty portfolio (LAP) is left out.
 */
const KMPL_TO_CONFIRM = {
  source: '', productType: '', portfolio: '', consentCode: '',
};

/**
 * Loan category (as shown in "Select loan category") -> its API and its fixed lead values,
 * all in one place:
 * - api: the API the backend calls (NewCarFinance, TWL, LAP), sent as the `category` of the
 *   OTP validation (not part of `lead`)
 * - kmpl: LAP, TWL and NewCarFinance only: the fixed values of the KMPL lead (`source`,
 *   `productType`, `data.portfolio`, `data.consentCode`), see KMPL_TO_CONFIRM
 * - lead: fixed values added to `lead` as they are, after the form fields (so no form field
 *   can override them); only for a category without `kmpl`.
 * Matching ignores case, spaces and punctuation ("Two-Wheeler Loans" = "two wheeler loan").
 * A category that is not listed has no api, so the server refuses its lead. To connect one,
 * add a line here (and its keys in LEAD_KEYS_BY_PRODUCT); no other change is needed.
 */
export const PRODUCT_BY_CATEGORY = {
  // productType and portfolio: KMPL's table. The PV campaign portfolio ("PV" instead of "CF"
  // for NCF_CAR_FINANCE and OCF_CAR_FINANCE) is not wired yet: how a campaign is told is open
  'New Car Finance': {
    api: 'NewCarFinance', kmpl: { ...KMPL_TO_CONFIRM, productType: 'NCF_CAR_FINANCE', portfolio: 'CF' },
  },
  'Used Car & Re-finance': {
    api: 'NewCarFinance', kmpl: { ...KMPL_TO_CONFIRM, productType: 'OCF_CAR_FINANCE', portfolio: 'CF' },
  },
  'Top-Up Loan': {
    api: 'NewCarFinance', kmpl: { ...KMPL_TO_CONFIRM, productType: 'CAR_TOP_UP_LOAN', portfolio: 'CF' },
  },
  'Two-Wheeler Loan': {
    api: 'TWL',
    kmpl: { ...KMPL_TO_CONFIRM, productType: 'TWO_WHEELER', portfolio: 'TW' },
  },
  // "Top-Up Loan" above is the car top-up; the two-wheeler one is its own category
  'Two-Wheeler Top-Up Loan': {
    api: 'TWL',
    kmpl: { ...KMPL_TO_CONFIRM, productType: 'TWO_WHEELER_TOP_UP', portfolio: 'TW' },
  },
  // LAP has no portfolio in KMPL's table: it is left out of the lead
  'Loan Against Property': { api: 'LAP', kmpl: { ...KMPL_TO_CONFIRM, productType: 'LAP' } },
  // no KMPL call for these two: their lead is the form's fields, as before
  // (the form's "Select loan category" is sent as LoanCategory)
  'Car Lease': { api: 'CarLease' },
  'Dealer Finance': { api: 'DealerFinance' },
};

/**
 * The cities each API takes: product -> sheet (JSON) with one CITY_COLUMN column. The form's
 * City dropdown lists that sheet as is; a product that is not listed keeps the authored options.
 */
export const CITY_LISTS = {
  LAP: '/lap-cities.json',
  NewCarFinance: '/ncf-cities.json',
  TWL: '/tw-cities.json',
  // no city sheet of their own yet: the New Car Finance cities for now
  CarLease: '/ncf-cities.json',
  // same city master as LAP (no pincode check)
  DealerFinance: '/lap-cities.json',
};
// city column of a sheet without CITY_SHEET_COLUMNS
export const CITY_COLUMN = 'SUB_CITY_NAME';
/**
 * Sheets that also hold the pincodes of each city: sheet -> its city and pincode columns. The
 * Pincode field must then belong to the selected city (MESSAGES.pincodeMismatch). Column names
 * are matched ignoring case and any "_" / "." (Pincode__c = Pincode_c), so the sheet can be
 * re-exported without a code change. A sheet that is not listed has no pincode check.
 */
export const CITY_SHEET_COLUMNS = {
  '/tw-cities.json': { city: 'Geological_Location__c', pincode: 'Pincode__c' },
  '/ncf-cities.json': { city: 'Business_Location__r.VLOS_Code__c', pincode: 'Zip_Code__c' },
};

/**
 * The `lead` fields each API takes (api.md, "Lead requests and responses"):
 * form value -> key in `lead`. Only these are sent, so an API never receives a field it does
 * not know. Form values are named as in LEAD_FIELD_KEYS, plus FirstName, LastName and Name
 * (the full name). The mobile number is never sent: the server adds the number verified by
 * the OTP. A product that is not listed sends every form field.
 */
export const LEAD_KEYS_BY_PRODUCT = {
  // AccountName is the form's "Account name" (a company)
  CarLease: {
    LoanCategory: 'LoanCategory',
    AccountName: 'AccountName',
    FirstName: 'FirstName',
    LastName: 'LastName',
    Name: 'Name',
    Email: 'Email',
    Mobile: 'Mobile',
    Location: 'Location',
    Pincode: 'Pincode',
  },
  DealerFinance: {
    LoanCategory: 'LoanCategory',
    DealershipName: 'DealershipName',
    Manufacturer: 'Manufacturer',
    FundingAmountRequired: 'FundingAmountRequired',
    NatureOfFunding: 'NatureOfFunding',
    FirstName: 'FirstName',
    LastName: 'LastName',
    Name: 'Name',
    Email: 'Email',
    Mobile: 'Mobile',
    Location: 'Location',
    Pincode: 'Pincode',
  },
};

/**
 * The `lead.data` of the KMPL lead (LAP, TWL, NewCarFinance): form value -> KMPL key. portfolio
 * and consentCode come from PRODUCT_BY_CATEGORY (`kmpl`); mobile is the OTP's number, set by
 * createLeadSession. A blank form field is left out.
 */
export const KMPL_DATA_KEYS = {
  FirstName: 'firstName',
  LastName: 'lastName',
  Email: 'email',
  Location: 'city',
  Pincode: 'pincode',
};

/**
 * The PII fields of `lead.data` (KMPL lead) that are Base64 encoded (UTF-8, standard Base64)
 * before they are sent; the rest of the lead stays plain and the BE AES-encrypts the lead.
 * Base64 only hides the text, it is not encryption: the BE decodes these (it needs `mobile`
 * for its MOBILE_MISMATCH check) and the encryption is the BE's.
 */
export const PII_FIELDS = ['firstName', 'lastName', 'mobile', 'email', 'city', 'pincode'];

/**
 * Form field name -> key in `lead`. The field name is the label in lower case with dashes
 * ("Mobile number" -> "mobile-number"). Fields not listed are still sent, under their name in
 * PascalCase ("Zip / Postal code" -> "ZipPostalCode"), so new fields need no code change.
 * Name fields are not listed: they always become FirstName and LastName (see lead-payload.js).
 */
export const LEAD_FIELD_KEYS = {
  email: 'Email',
  city: 'Location',
  'mobile-number': 'Mobile',
  'select-loan-category': 'LoanCategory',
  'zip-postal-code': 'Pincode',
};

/** Form fields that are never sent (checked on the page only). */
export const EXCLUDED_FIELDS = ['captcha'];

/**
 * What the visitor sees when a request fails. Upper case keys are API error codes; a code
 * that is not listed shows the API's own message.
 */
export const MESSAGES = {
  INVALID_CAPTCHA: 'Invalid captcha please try again!',
  CAPTCHA_REQUIRED: 'Captcha cannot be blank',
  pincodeMismatch: 'PIN code doesn’t match the selected city. Please correct the PIN code or city.',
  INVALID_OTP: 'The OTP you have entered is incorrect.',
  OTP_EXPIRED: 'OTP expired. Please regenerate.',
  RESEND_TOO_SOON: 'Please wait a little before asking for a new OTP.',
  RESEND_LIMIT: 'You have reached the limit of OTP resends. Please try again later.',
  captchaLoadFailed: 'We couldn’t load the captcha. Tap refresh to try again.',
  captchaAudioFailed: 'We couldn’t play the audio. Tap refresh for a new captcha.',
  resendNeedsCaptcha: 'Captcha expired. Please enter the captcha again to get a new OTP.',
  wrongOtp: 'The OTP you have entered is incorrect.',
  // Send OTP / Resend failed without a more specific message (the client's wording)
  sendFailed: 'You have exhausted your limit to resend OTP. If you have not received OTP, please contact the bank OR try again later.',
  submitFailed: 'We couldn’t submit your details. Please try again.',
  formFailed: 'Something went wrong. Please refresh the page and try again.',
  timeout: 'This is taking longer than usual. Please try again.',
  network: 'Check your internet connection and try again.',
  // the OTP step's own codes (fallbacks: the backend's message is shown when it sends one)
  OTP_ATTEMPTS_EXCEEDED: 'Too many incorrect attempts. Please tap Resend OTP to get a new OTP.',
  // OTP screen, top message; {mobile} is the masked number (******9244)
  otpSent: 'Please enter the OTP that was sent to your mobile number {mobile}',
  otpResent: 'Please enter the OTP which was re-sent to your mobile number {mobile}.',
  // after the last allowed resend (MAX_RESENDS)
  otpResentLast: 'Please enter the OTP that was re-sent to your mobile number {mobile}. Please note this is your last attempt to resend the OTP.',
  // no resend left: in red at the top after MAX_RESENDS or RESEND_LIMIT from the API; under
  // the boxes (replacing otpLocked) when Resend is tapped after MAX_WRONG_OTPS
  resendExhausted: 'You have exhausted your limit to resend OTP. If you have not received OTP, please contact the bank OR try again later.',
  // OTP screen, under the boxes: a wrong OTP before the last one; {attempts} is how many are left
  wrongOtpAttemptsLeft: 'The OTP you have entered is incorrect. You have {attempts} attempts remaining to enter the new OTP post which your access to generate a new one will be locked.',
  // the last wrong OTP (MAX_WRONG_OTPS)
  otpLocked: 'You have exceeded maximum number of attempts to generate OTP. Please try again after 30 Minutes.',
};

/**
 * API error codes whose `message` is written for visitors (e.g. "Incorrect OTP. 2 attempts
 * left."): it is shown as it is, before MESSAGES.
 */
export const SERVER_MESSAGE_CODES = [
  'INVALID_OTP', 'OTP_ATTEMPTS_EXCEEDED', 'RESEND_TOO_SOON', 'RESEND_LIMIT', 'BAD_REQUEST',
  'OTP_SEND_FAILED', 'OTP_VERIFY_FAILED', 'LEAD_FAILED',
];
