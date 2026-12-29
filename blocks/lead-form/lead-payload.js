/*
  Form -> `lead` object of the validate OTP request.

  Every named field of the form is read (except EXCLUDED_FIELDS). Keys come from
  LEAD_FIELD_KEYS, else the field name in PascalCase. The name is read as FirstName + LastName
  (and Name, the full name), whether the form asks for "First name" and "Last name" or one
  "Your name". The lead then keeps only the fields the category's API takes, under that API's
  keys (LEAD_KEYS_BY_PRODUCT in lead-api-config.js, see api.md).
*/
import {
  EXCLUDED_FIELDS, KMPL_DATA_KEYS, LEAD_FIELD_KEYS, LEAD_KEYS_BY_PRODUCT, PII_FIELDS,
  PRODUCT_BY_CATEGORY,
} from './lead-api-config.js';

/** "Two-Wheeler Loans", "two wheeler loan" -> "twowheelerloan" */
const normalize = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/loans$/, 'loan');

/**
 * The settings of a loan category (PRODUCT_BY_CATEGORY).
 * @param {string} category e.g. "New Car Finance"
 * @returns {{ api?: string, lead?: Object<string, string> }} e.g. { api: "NewCarFinance",
 *   lead: { Product: "New Car" } }; {} when the category is not listed
 */
export function categoryFields(category) {
  const wanted = normalize(category);
  if (!wanted) return {};
  const label = Object.keys(PRODUCT_BY_CATEGORY).find((l) => normalize(l) === wanted);
  return label ? PRODUCT_BY_CATEGORY[label] : {};
}

/**
 * The backend product of a loan category.
 * @param {string} category e.g. "Loan Against Property"
 * @returns {string} e.g. "LAP"; '' when the category is not listed
 */
export function productFor(category) {
  return categoryFields(category).api || '';
}

/**
 * API key of a form field: "email" -> "Email" (LEAD_FIELD_KEYS),
 * "zip-postal-code" -> "ZipPostalCode".
 * @param {string} name form field name
 * @returns {string}
 */
export function leadKey(name) {
  return LEAD_FIELD_KEYS[name]
    || name.split('-').filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join('');
}

/**
 * "Asha Rao Kulkarni" -> { FirstName: "Asha", LastName: "Rao Kulkarni" }.
 * A one-word name has an empty LastName.
 * @param {string} fullName
 * @returns {{ FirstName: string, LastName: string }}
 */
export function splitName(fullName) {
  const [first = '', ...rest] = String(fullName || '').trim().split(/\s+/);
  return { FirstName: first, LastName: rest.join(' ') };
}

/**
 * Every sent field of a filled-in form under its API key (leadKey), plus FirstName,
 * LastName and Name (the full name), see buildLead.
 * @param {HTMLFormElement} form
 * @returns {Object<string, string>}
 */
function readForm(form) {
  const fields = {};
  const name = { given: '', family: '', full: '' };
  [...form.elements].forEach((el) => {
    if (!el.name || el.disabled || EXCLUDED_FIELDS.includes(el.name)) return;
    if (['submit', 'button', 'reset', 'file'].includes(el.type)) return;
    if (['checkbox', 'radio'].includes(el.type) && !el.checked) return;
    const value = String(el.value || '').trim();
    if (el.autocomplete === 'given-name') name.given = value;
    else if (el.autocomplete === 'family-name') name.family = value;
    else if (el.autocomplete === 'name') name.full = value;
    else fields[leadKey(el.name)] = value;
  });
  const names = name.given || name.family
    ? { FirstName: name.given, LastName: name.family }
    : splitName(name.full);
  return { ...fields, ...names, Name: [names.FirstName, names.LastName].filter(Boolean).join(' ') };
}

/** text -> standard Base64 of its UTF-8 bytes (names can have non-ASCII letters) */
const encodeText = (value) => btoa(String.fromCharCode(...new TextEncoder().encode(String(value))));

/**
 * The KMPL lead with the PII fields of `data` (PII_FIELDS) Base64 encoded, e.g. mobile
 * "7283893639" -> "NzI4Mzg5MzYzOQ==". Other fields are untouched. A lead without `data`
 * (CarLease, DealerFinance) is returned as it is.
 * @param {Object} lead see buildLead; `data.mobile` must already be set
 * @returns {Object} a new lead, the given one is not changed
 */
export function encodeLeadPii(lead) {
  const { data } = lead || {};
  if (!data || typeof data !== 'object') return lead;
  const encoded = { ...data };
  PII_FIELDS.forEach((key) => {
    if (typeof encoded[key] === 'string' && encoded[key]) encoded[key] = encodeText(encoded[key]);
  });
  return { ...lead, data: encoded };
}

/**
 * A request id that is new for every submission (KMPL echoes it back, AEM logs it). The format
 * is to be confirmed with KMPL.
 * @returns {string} e.g. "REQ-1766917200000-1f3a9c2e"
 */
export function createRequestId() {
  const random = typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(16).slice(2).padEnd(8, '0');
  return `REQ-${Date.now()}-${random.slice(0, 8)}`;
}

/**
 * The complete KMPL lead (LAP, TWL, NewCarFinance), sent as it is by AEM. `data.mobile` is
 * added by createLeadSession, which knows the number that receives the OTP.
 * @param {Object<string, string>} all the form's values, see readForm
 * @param {{ source: string, productType: string, portfolio: string, consentCode: string }} kmpl
 *   the category's fixed values (PRODUCT_BY_CATEGORY)
 * @returns {{ requestId: string, source: string, productType: string, data: Object }}
 */
function buildKmplLead(all, kmpl) {
  const { source, productType, ...fixed } = kmpl;
  // an empty value is left out: LAP has no portfolio (an unset consentCode is warned about below)
  const data = Object.fromEntries(Object.entries(fixed).filter(([, value]) => value));
  Object.entries(KMPL_DATA_KEYS).forEach(([from, to]) => {
    // a blank field is left out
    if (all[from]) data[to] = all[from];
  });
  const missing = Object.entries({ source, productType, consentCode: fixed.consentCode })
    .filter(([, value]) => !value).map(([key]) => key);
  if (missing.length) {
    // eslint-disable-next-line no-console
    console.warn(`lead-form: KMPL values still to be confirmed (PRODUCT_BY_CATEGORY): ${missing.join(', ')}`);
  }
  return {
    requestId: createRequestId(), source, productType, data,
  };
}

/**
 * The lead of a filled-in form.
 * Name fields are recognised by their autocomplete value, set from the label in lead-form.js:
 * "First name" = given-name, "Last name" = family-name, "Your name" = name. An "Account name"
 * is a company (organization), so it is sent as a field of its own.
 * Only the fields the category's API takes are kept, under its keys (LEAD_KEYS_BY_PRODUCT).
 * @param {HTMLFormElement} form
 * @param {string} category the picked loan category: its `api` picks the field keys (and is
 *   sent next to the lead as its `category`, see lead-api.js), its `lead` values are added
 * @returns {Object} LAP, TWL, NewCarFinance: the KMPL lead { requestId, source, productType,
 *   data: { portfolio, firstName, lastName, email, city, pincode, consentCode } }; Car Lease and
 *   Dealer Finance: the form's fields under LEAD_KEYS_BY_PRODUCT
 */
export function buildLead(form, category) {
  const all = readForm(form);
  // the category's fixed values last, so no form field can override them
  const { api, lead: fixed = {}, kmpl } = categoryFields(category);
  if (kmpl) return buildKmplLead(all, kmpl);
  const keys = LEAD_KEYS_BY_PRODUCT[api];
  if (!keys) return { ...all, ...fixed };
  const lead = {};
  Object.entries(keys).forEach(([from, to]) => {
    // a blank field is left out (the API treats it as missing either way)
    if (all[from]) lead[to] = all[from];
  });
  return { ...lead, ...fixed };
}

/**
 * The name and email sent with the first OTP request (otp-generate), whatever the product:
 * the backend keeps them with the OTP's token, so a resend does not send them again.
 * @param {HTMLFormElement} form
 * @returns {{ name: string, email: string }} '' for a field the form does not have
 */
export function contactOf(form) {
  const all = readForm(form);
  return { name: all.Name || '', email: all.Email || '' };
}
