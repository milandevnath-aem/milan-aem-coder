import { loadCSS } from '../../scripts/aem.js';
import { moveInstrumentation } from '../../scripts/scripts.js';
import { createDropdown } from '../../scripts/dropdown.js';
import { slug } from '../../scripts/category-forms.js';
import {
  allowOnly, digitsOnly, fieldMessages, upperAlphanumeric,
} from '../../scripts/input-rules.js';
import {
  analyticsName, pushEvent, safely, trackFormStart,
} from '../../scripts/analytics.js';
import {
  captchaField, fieldError, parseOptions, rejected, textareaField, textField,
} from '../lead-form/lead-form.js';
import { errorMessage as captchaErrorMessage } from '../lead-form/lead-api.js';
import { setLoading } from '../lead-form/lead-form-otp.js';
import {
  generateServiceCaptcha, isSelfService, loadServiceData, requestErrorMessage, resetCaptchaPass,
  submitServiceRequest, verifyLoanAccount, verifyServiceCaptcha,
} from './service-request-api.js';
import {
  DESCRIPTION_MAX, LOAN_ACCOUNT_LENGTH, MESSAGES,
} from './service-request-api-config.js';

/*
  Service Request form (popup): Party ID, product, loan account number with Verify, subject,
  sub-type, city, description, captcha and Submit. Every field is an authored item (label,
  type, options, required, half width, required / invalid messages), in the authored order.

  Its logic and APIs are its own (service-request-api.js, service-request-api-config.js); the
  fields, captcha, messages and styles are the lead form's (lead-form.js, lead-form.css).
  The block gets the lead-form class, so the modal shows it as a form popup (modal.js).

  Submit:
  - subject done online ("Subjects that open the Login popup"): captcha-verify only (no
    service request), then the Login popup
  - any other subject: captcha-verify first (skipped while its pass is still valid); only once
    the captcha is accepted, the service request API, then the success step with its
    reference number
*/

/** "A, B, C" -> ["A", "B", "C"] */
const list = (text) => String(text || '').split(',').map((t) => t.trim()).filter(Boolean);

/** names -> dropdown options */
const asOptions = (names) => names.map((name) => ({ value: name, label: name }));

/** Dropdown types: authored options, or one of the sheet's lists */
const DROPDOWN_KINDS = ['select', 'search', 'product', 'subject', 'subtype', 'city'];

/** Value of each sheet / special field type in the request (see submitJson) */
const ROLE_KEYS = {
  product: 'product', subject: 'subject', subtype: 'subType', city: 'city', loan: 'loanAccount', party: 'partyId',
};

/** Loan account field types: digits only (default) or letters and numbers; both have Verify */
const LOAN_KINDS = ['loan', 'loan-alphanumeric'];

/**
 * The client's messages (validation sheet) for each field type: [empty, invalid]. Other
 * types get the shared defaults (fieldMessages); an authored message always wins.
 */
const SHEET_MESSAGES = {
  party: [MESSAGES.partyEmpty, MESSAGES.partyEmpty],
  product: [MESSAGES.productEmpty, MESSAGES.productEmpty],
  loan: [MESSAGES.loanEmpty, MESSAGES.loanInvalid],
  subject: [MESSAGES.subjectEmpty, MESSAGES.subjectEmpty],
  subtype: [MESSAGES.subTypeEmpty, MESSAGES.subTypeEmpty],
  city: [MESSAGES.cityEmpty, MESSAGES.cityEmpty],
  textarea: [MESSAGES.messageEmpty, MESSAGES.messageTooLong],
  captcha: [MESSAGES.captchaEmpty, MESSAGES.captchaInvalid],
};

/**
 * The loan account length: an authored "12-15" (or "12") in the field's Options, else
 * LOAN_ACCOUNT_LENGTH.
 * @param {string} optionsText
 * @returns {{ min: number, max: number }}
 */
function loanLength(optionsText) {
  const [, min, max] = String(optionsText).match(/^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/) || [];
  if (!min) return LOAN_ACCOUNT_LENGTH;
  const low = parseInt(min, 10);
  const high = parseInt(max || min, 10);
  return { min: Math.min(low, high), max: Math.max(low, high) };
}

/**
 * Loan account number with an inline Verify button; a check mark replaces the button once
 * the number is verified. Verify is enabled once the number has the authored length.
 * @param {string} label
 * @param {boolean} required
 * @param {string} optionsText the length ("12-15"); empty for LOAN_ACCOUNT_LENGTH
 * @param {boolean} alphanumeric letters and numbers instead of digits only
 */
function loanField(label, required, optionsText, alphanumeric) {
  const field = document.createElement('div');
  field.className = 'lead-form-input service-request-loan';
  // the label holds the input only: the button text must not join the field's name
  const name = textField(label, 'text', required);
  name.className = 'service-request-loan-label';
  const input = name.querySelector('input');
  const { min, max } = loanLength(optionsText);
  Object.assign(input, {
    autocomplete: 'off', spellcheck: false, minLength: min, maxLength: max,
  });
  if (alphanumeric) {
    upperAlphanumeric(input, max, rejected(input));
  } else {
    input.inputMode = 'numeric';
    digitsOnly(input, max, rejected(input));
  }
  // a number of the right length can be verified
  field.inRange = () => input.value.length >= min && input.value.length <= max;

  const verify = document.createElement('button');
  verify.type = 'button';
  verify.className = 'service-request-verify';
  verify.textContent = MESSAGES.verifyLabel;
  verify.disabled = true;

  const done = document.createElement('span');
  done.className = 'service-request-verified';
  done.hidden = true;
  done.innerHTML = `<img src="${window.hlx.codeBasePath}/icons/check.svg" alt="" width="12" height="12"><span class="visually-hidden">Verified</span>`;

  field.append(name, verify, done);
  field.addEventListener('click', (e) => { if (e.target === field) input.focus(); });
  Object.assign(field, { input, verify, done });
  return field;
}

/**
 * One field of the form.
 * @param {string} label
 * @param {string} kind text, number, alphanumeric, select, search, product, subject, subtype,
 *   city, textarea, loan or captcha
 * @param {string} optionsText dropdown options; the maximum length of a number / alphanumeric
 *   field or the character limit of a text area; the Verify label of a loan account field
 * @param {boolean} required
 * @returns {{ field: HTMLElement, dropdown?: HTMLElement }}
 */
function buildField(label, kind, optionsText, required) {
  if (DROPDOWN_KINDS.includes(kind)) {
    const { options, value } = parseOptions(optionsText);
    const dropdown = createDropdown({
      label,
      name: slug(label),
      options,
      value,
      required,
      search: kind === 'search' || kind === 'city',
      searchPlaceholder: `Search ${label.toLowerCase().replace(/^select\s+/, '')}`,
      pinSelected: true,
    });
    return { field: dropdown, dropdown };
  }
  // the listen button is always shown (disabled while the captcha has no audio)
  if (kind === 'captcha') {
    return {
      field: captchaField(label, { alwaysShowAudio: true, generate: generateServiceCaptcha }),
    };
  }
  if (kind === 'textarea') {
    // an authored limit, never more than the API accepts
    const max = Math.min(parseInt(optionsText, 10) || DESCRIPTION_MAX, DESCRIPTION_MAX);
    const field = textareaField(label, required, max);
    const textarea = field.querySelector('textarea');
    // any text, up to max: a longer paste is refused with the "too long" message
    allowOnly(textarea, /[\s\S]/u, max, rejected(textarea));
    return { field };
  }
  if (LOAN_KINDS.includes(kind)) {
    return { field: loanField(label, required, optionsText, kind === 'loan-alphanumeric') };
  }
  if (kind === 'party') {
    // filled by the loan account check (Verify), never typed: disabled (greyed, not
    // focusable), like the Sub-Type before a subject is picked
    const field = textField(label, 'text', false);
    field.classList.add('service-request-party');
    const input = field.querySelector('input');
    Object.assign(input, { disabled: true, autocomplete: 'off' });
    return { field };
  }
  const field = textField(label, 'text', required);
  const input = field.querySelector('input');
  const max = parseInt(optionsText, 10) || 0;
  if (kind === 'number') {
    input.inputMode = 'numeric';
    digitsOnly(input, max || 20, rejected(input));
  } else if (kind === 'alphanumeric') {
    upperAlphanumeric(input, max || 20, rejected(input));
  } else if (max) {
    input.maxLength = max;
  }
  return { field };
}

/**
 * The Login popup's content, or the success step shown in place of the form.
 * @param {string} name 'login' or 'success'
 * @param {Element} [cell] authored heading and text (richtext); defaults when empty
 * @param {{ heading: string, text: string }} defaults
 */
function buildStep(name, cell, defaults) {
  const view = document.createElement('div');
  view.className = `lead-form-step service-request-${name}`;
  view.hidden = true;
  const text = document.createElement('div');
  text.className = 'lead-form-intro service-request-step-text';
  if (cell?.textContent.trim()) {
    while (cell.firstChild) text.append(cell.firstChild);
  } else {
    const h2 = document.createElement('h2');
    h2.textContent = defaults.heading;
    const p = document.createElement('p');
    p.textContent = defaults.text;
    text.append(h2, p);
  }
  const heading = text.querySelector('h1, h2, h3, h4, h5, h6');
  if (heading) {
    heading.tabIndex = -1;
    heading.id ||= `service-request-${name}-${Math.random().toString(36).slice(2, 8)}`;
    view.titleId = heading.id;
  }
  view.append(text);
  return view;
}

/**
 * Service Request form. Block properties: heading and text, button label, data sheet,
 * subjects that open the Login popup, Login popup text, Login button link, thank-you image,
 * text and button, error message; each item is a field.
 * @param {Element} block The block element
 */
export default async function decorate(block) {
  // the fields, captcha and errors are the lead form's; the modal opens it as a form popup
  block.classList.add('lead-form');
  const styles = loadCSS(`${window.hlx.codeBasePath}/blocks/lead-form/lead-form.css`);

  const rows = [...block.children];
  const config = rows.filter((row) => row.children.length <= 1);
  const fieldRows = rows.filter((row) => row.children.length > 1);
  const [
    textRow, submitRow, sheetRow, subjectsRow, loginRow, loginLinkRow,
    successImageRow, successRow, successLinkRow, errorRow, loginImageRow,
  ] = config;
  const textOf = (row) => row?.textContent.trim() || '';
  const sheetPath = sheetRow?.querySelector('a')?.getAttribute('href') || textOf(sheetRow);
  const loginSubjects = list(textOf(subjectsRow));
  const submitErrorText = textOf(errorRow) || MESSAGES.submitFailed;

  // heading and text
  const intro = document.createElement('div');
  intro.className = 'lead-form-intro service-request-intro';
  const textCell = textRow?.firstElementChild;
  if (textCell?.textContent.trim()) {
    moveInstrumentation(textRow, intro);
    while (textCell.firstChild) intro.append(textCell.firstChild);
  }
  const heading = intro.querySelector('h1, h2, h3');
  if (heading && !heading.id) heading.id = `service-request-title-${Math.random().toString(36).slice(2, 8)}`;

  const form = document.createElement('form');
  form.noValidate = true;
  form.method = 'post';
  form.className = 'lead-form-form service-request-form';
  if (heading) form.setAttribute('aria-labelledby', heading.id);

  // fields, in the authored order
  const fields = document.createElement('div');
  fields.className = 'lead-form-fields';
  const checks = [];
  // the first field of each sheet / special type
  const roles = {};
  const addField = ({
    row, label, kind: fieldKind, optionsText = '', required = true, half = false, emptyText = '', invalidText = '',
  }) => {
    const { field, dropdown } = buildField(label, fieldKind, optionsText, required);
    // both loan account types are the form's loan account field
    const kind = LOAN_KINDS.includes(fieldKind) ? 'loan' : fieldKind;
    const item = document.createElement('div');
    item.className = 'lead-form-item';
    if (half) item.classList.add('is-half');
    if (row) moveInstrumentation(row, field);
    item.append(field);

    const control = field.querySelector('.dropdown-field')
      || field.querySelector('input:not([type="hidden"]), textarea');
    if (control) {
      const [sheetEmpty, sheetInvalid] = SHEET_MESSAGES[kind] || [];
      const defaults = fieldMessages(label, kind);
      const messages = {
        empty: emptyText || sheetEmpty || defaults.empty,
        invalid: invalidText || sheetInvalid || defaults.invalid,
      };
      const error = fieldError(control, messages.empty);
      const check = {
        item, field, control, dropdown, error, messages, label, kind, required,
      };
      check.invalidAuthored = Boolean(invalidText);
      if (kind === 'captcha') check.valid = () => field.isValid();
      // filled by Verify: valid once the loan account number is verified (set below)
      else if (kind === 'party') check.valid = () => true;
      else if (dropdown) check.valid = () => !required || Boolean(dropdown.value);
      else check.valid = () => control.checkValidity();
      check.isEmpty = dropdown ? () => !dropdown.value : () => !control.value.trim();
      checks.push(check);
      item.append(error.el);
      roles[kind] ||= check;
    }
    fields.append(item);
  };

  fieldRows.forEach((row) => {
    const [
      labelCell, kindCell, optionsCell, requiredCell, halfCell, emptyCell, invalidCell,
    ] = row.children;
    const label = labelCell?.textContent.trim() || 'Field';
    let kind = (kindCell?.textContent.trim() || 'text').toLowerCase();
    // a field left as text / number is recognised by its label: the loan account number gets
    // Verify, the Party ID is filled by Verify, a description is multi-line
    if (['text', 'number', 'alphanumeric'].includes(kind)) {
      if (/\bloan\s*(account|a\/c|acc)/i.test(label)) kind = 'loan';
      else if (/\bparty\s*id\b/i.test(label)) kind = 'party';
      else if (kind === 'text' && /descri/i.test(label)) kind = 'textarea';
    }
    addField({
      row,
      label,
      kind,
      optionsText: optionsCell?.textContent.trim() || '',
      required: requiredCell?.textContent.trim() !== 'false',
      half: halfCell?.textContent.trim() === 'true',
      emptyText: emptyCell?.textContent.trim() || '',
      invalidText: invalidCell?.textContent.trim() || '',
    });
  });
  // the captcha is always part of the form: Submit verifies it before any request
  if (!roles.captcha) addField({ label: 'Enter the code', kind: 'captcha' });
  form.append(fields);

  // submit, and the error of a failed request
  const submitError = document.createElement('p');
  submitError.className = 'lead-form-error service-request-submit-error';
  submitError.setAttribute('role', 'alert');
  submitError.hidden = true;
  const showSubmitError = (message) => {
    submitError.textContent = message;
    submitError.hidden = !message;
  };
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'button primary lead-form-submit service-request-submit';
  submit.textContent = textOf(submitRow) || 'Submit';
  if (submitRow) moveInstrumentation(submitRow, submit);
  form.append(submitError, submit);

  // polite messages for screen readers (verified, loading)
  const status = document.createElement('p');
  status.className = 'visually-hidden';
  status.setAttribute('aria-live', 'polite');
  const announce = (message) => {
    status.textContent = '';
    setTimeout(() => { status.textContent = message; }, 100);
  };

  // loan account: verified once the API accepts it; any change asks for a new check
  const loanCheck = roles.loan;
  const loan = loanCheck?.field;
  let verified = false;
  let verifyRequest = null;
  // the verified account's Party ID: sent with the request (the Party ID field only shows it)
  let partyId = '';
  const partyCheck = roles.party;
  if (loanCheck) {
    loanCheck.valid = () => (loanCheck.isEmpty() ? !loanCheck.required : verified);
    // the Party ID comes from Verify only: it is missing until the number is verified
    if (partyCheck) partyCheck.valid = () => !partyCheck.required || verified;
  }

  const messageOf = (check) => {
    if (check.isEmpty()) return check.messages.empty;
    if (check === loanCheck && !verified) {
      // a number of the right length still has to be verified
      return loan.inRange() ? MESSAGES.verifyNeeded : check.messages.invalid;
    }
    return check.messages.invalid;
  };
  const setState = (check, invalid, message) => {
    check.error.show(invalid, message || messageOf(check));
    const box = check.dropdown || check.field.closest('.lead-form-input')
      || check.field.querySelector('.lead-form-input') || check.field;
    box.classList.toggle('is-invalid', invalid);
  };
  const isValid = () => checks.every((check) => check.valid());
  // the button stays focusable while the form is incomplete; submitting lists what is missing
  const refresh = () => submit.setAttribute('aria-disabled', String(!isValid()));

  // Party ID: the account's, from the loan account check
  const partyInput = roles.party?.control;
  const setVerified = (state, id = '') => {
    verified = state;
    partyId = state ? id : '';
    loan.classList.toggle('is-verified', state);
    loan.verify.hidden = state;
    loan.done.hidden = !state;
    if (partyInput) partyInput.value = partyId;
    if (state && partyCheck) setState(partyCheck, false);
  };
  const resetVerification = () => {
    verifyRequest?.abort();
    verifyRequest = null;
    setLoading(loan.verify, false);
    loan.input.readOnly = false;
    setVerified(false);
  };

  if (loan) {
    const { input, verify } = loan;
    input.addEventListener('input', () => {
      if (verified || verifyRequest) resetVerification();
      // enabled once the number has the field's length (LOAN_ACCOUNT_LENGTH or authored)
      verify.disabled = !loan.inRange();
    });
    // the check is for one product: another product asks for a new check
    roles.product?.dropdown.addEventListener('change', () => {
      if (verified || verifyRequest) resetVerification();
      refresh();
    });
    verify.addEventListener('click', async () => {
      if (!loan.inRange() || verifyRequest) return;
      // the account is checked for a product: pick it first
      const productCheck = roles.product;
      if (productCheck && !productCheck.dropdown.value) {
        setState(productCheck, true, productCheck.messages.empty);
        productCheck.control.focus();
        return;
      }
      verifyRequest = new AbortController();
      const { signal } = verifyRequest;
      setState(loanCheck, false);
      setLoading(verify, true, 'Verifying the loan account number');
      // the number being checked cannot change while it is checked
      input.readOnly = true;
      try {
        const result = await verifyLoanAccount({
          loanAccount: input.value.trim(),
          product: roles.product?.dropdown.value || '',
        }, signal);
        if (signal.aborted) return;
        verifyRequest = null;
        input.readOnly = false;
        setLoading(verify, false);
        setVerified(true, result.partyId);
        announce('Loan account number verified');
      } catch (error) {
        if (signal.aborted) return;
        verifyRequest = null;
        input.readOnly = false;
        setLoading(verify, false);
        // NB014 refused the number (or gave no party_id): the field's invalid message ("Enter
        // valid APAC number"); AEM, network or key failures: a "try again" message
        const message = error?.code === 'LOAN_INVALID'
          ? loanCheck.messages.invalid
          : requestErrorMessage(error, MESSAGES.PARTY_LOOKUP_FAILED);
        if (message) {
          setState(loanCheck, true, message);
          input.focus();
        }
      }
      refresh();
    });
  }

  // sheet lists: product, subject (-> sub-type) and city; authored options stay when the
  // sheet cannot be read
  let subjectMap = new Map();
  const subTypeCheck = roles.subtype;
  const updateSubTypes = () => {
    const sub = subTypeCheck?.dropdown;
    if (!sub) return;
    const subject = roles.subject?.dropdown.value || '';
    if (subjectMap.size) {
      const names = subjectMap.get(subject) || [];
      sub.setOptions(asOptions(names));
      // a subject with one sub-type (e.g. Change of Address) picks it
      if (names.length === 1 && sub.value !== names[0]) sub.setValue(names[0]);
    }
    // nothing to pick before a subject
    sub.querySelector('.dropdown-field').disabled = Boolean(roles.subject) && !subject;
  };
  roles.subject?.dropdown.addEventListener('change', () => {
    updateSubTypes();
    refresh();
  });
  updateSubTypes();
  const dataReady = loadServiceData(sheetPath).then(({ products, subjects, cities }) => {
    if (roles.product && products.length) roles.product.dropdown.setOptions(asOptions(products));
    if (roles.subject && subjects.size) {
      roles.subject.dropdown.setOptions(asOptions([...subjects.keys()]));
    }
    if (roles.city && cities.length) roles.city.dropdown.setOptions(asOptions(cities));
    subjectMap = subjects;
    updateSubTypes();
    refresh();
  });

  // field messages: shown when a field is left wrong, cleared while correcting
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  form.addEventListener('focusout', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (!check || !e.target.value) return;
    // a loan account number is checked with Verify, not on leaving the field
    if (check === loanCheck && loan.inRange()) return;
    setState(check, !check.valid());
  });
  form.addEventListener('input', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (check) setState(check, false);
  });
  form.addEventListener('input-rejected', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (check) setState(check, true, check.messages.invalid);
  });
  checks.filter((check) => check.dropdown).forEach((check) => {
    check.dropdown.addEventListener('change', () => {
      setState(check, false);
      refresh();
    });
  });
  const captchaCheck = roles.captcha;
  const captcha = captchaCheck?.field;
  if (captcha) captcha.onError = (message) => setState(captchaCheck, true, message);

  // steps: form -> success; the dialog is named after the visible step. The Login popup is a
  // popup of its own over the form (bottom sheet on small screens, small card on desktop)
  const main = document.createElement('div');
  main.className = 'lead-form-step service-request-main lead-form-main';
  main.append(intro, form);

  const login = buildStep('login', loginRow?.firstElementChild, {
    heading: MESSAGES.loginHeading, text: MESSAGES.loginText,
  });
  if (loginRow) moveInstrumentation(loginRow, login);
  login.className = 'service-request-login';
  login.hidden = false;
  // authored icon above the heading (none by default)
  const loginPicture = loginImageRow?.querySelector('picture');
  if (loginPicture) {
    moveInstrumentation(loginImageRow, loginPicture);
    loginPicture.classList.add('service-request-login-image');
    loginPicture.querySelector('img')?.removeAttribute('loading');
    login.prepend(loginPicture);
  }
  const loginLink = loginLinkRow?.querySelector('a');
  if (loginLink?.getAttribute('href')) {
    const button = document.createElement('a');
    button.className = 'button primary service-request-login-button';
    button.href = loginLink.getAttribute('href');
    button.textContent = loginLink.textContent.trim() || MESSAGES.loginLabel;
    if (loginLink.target) button.target = loginLink.target;
    moveInstrumentation(loginLink, button);
    login.append(button);
  }

  // thank-you step (shown in place of the form after a request): the lead form's success
  // step - authored image, heading and text, and an optional button
  const success = document.createElement('div');
  success.className = 'lead-form-step lead-form-success service-request-success';
  success.dataset.step = 'success';
  success.hidden = true;
  const successStatus = buildStep('success', successRow?.firstElementChild, {
    heading: MESSAGES.successHeading, text: MESSAGES.successText,
  });
  if (successRow) moveInstrumentation(successRow, successStatus);
  successStatus.className = 'lead-form-success-status';
  successStatus.hidden = false;
  // heading and text sit right in the status (no wrapper), so the lead form's styles apply
  const successStatusText = successStatus.querySelector('.service-request-step-text');
  successStatusText.replaceWith(...successStatusText.childNodes);
  success.titleId = successStatus.titleId;
  const picture = successImageRow?.querySelector('picture');
  if (picture) {
    if (successImageRow) moveInstrumentation(successImageRow, picture);
    picture.classList.add('service-request-success-image');
    successStatus.prepend(picture);
  } else {
    const icon = document.createElement('img');
    Object.assign(icon, {
      src: `${window.hlx.codeBasePath}/icons/verified.png`, alt: '', width: 48, height: 48,
    });
    successStatus.prepend(icon);
  }
  success.append(successStatus);

  // the case number, where the author wrote {caseNumber} (or {referenceId}, the older name)
  const referenceSlots = [];
  const REFERENCE = /\{(caseNumber|referenceId)\}/g;
  const walker = document.createTreeWalker(successStatus, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (/\{(caseNumber|referenceId)\}/.test(walker.currentNode.nodeValue)) {
      referenceSlots.push({ node: walker.currentNode, template: walker.currentNode.nodeValue });
    }
  }
  const showReference = (id) => referenceSlots.forEach(({ node, template }) => {
    node.nodeValue = template.replace(REFERENCE, id);
  });

  const dialog = () => block.closest('dialog');
  const close = () => {
    const d = dialog();
    if (d) d.close();
    else window.history.back();
  };

  // optional button: a page link, or "#" / "#close" to close the popup
  const successLink = successLinkRow?.querySelector('a');
  if (successLink?.getAttribute('href')) {
    const href = successLink.getAttribute('href');
    const actions = document.createElement('div');
    actions.className = 'lead-form-success-actions';
    const closes = href === '#' || href === '#close';
    const button = document.createElement(closes ? 'button' : 'a');
    button.className = 'button primary service-request-done';
    button.textContent = successLink.textContent.trim() || MESSAGES.successLabel;
    if (closes) {
      button.type = 'button';
      button.addEventListener('click', close);
    } else {
      button.href = href;
      if (successLink.target) button.target = successLink.target;
    }
    moveInstrumentation(successLink, button);
    actions.append(button);
    success.append(actions);
  }

  const showStep = (step) => {
    [main, success].forEach((view) => { view.hidden = view !== step; });
    block.dataset.step = step === main ? 'main' : 'success';
    dialog()?.setAttribute('aria-labelledby', step === main ? heading?.id : step.titleId);
    dialog()?.querySelector('.modal-content')?.scrollTo(0, 0);
    if (step !== main) step.querySelector('[tabindex="-1"]')?.focus();
  };

  /** the Login popup, over the form: closing it goes back to the form */
  const openLogin = async () => {
    const { createModal } = await import('../modal/modal.js');
    const modal = await createModal([login], {
      className: 'modal-compact service-request-login-modal',
      label: login.querySelector('h1, h2, h3, h4, h5, h6')?.textContent.trim()
        || MESSAGES.loginHeading,
    });
    modal.showModal();
    login.querySelector('[tabindex="-1"]')?.focus();
  };

  // analytics: never the Party ID, account number or description
  const formName = () => {
    const page = (dialog()?.dataset.modalPath || '').split('/').filter(Boolean).pop() || '';
    return analyticsName(page.replace(/(\.plain)?\.html$/, ''))
      || analyticsName(heading?.textContent) || 'service_request';
  };
  trackFormStart(form, formName, () => roles.product?.dropdown.value || '');

  /** the form's values by role (see submitPayload in the config) */
  const valuesOf = () => {
    const values = {
      partyId: '', product: '', loanAccount: '', subject: '', subType: '', city: '', description: '', extra: {},
    };
    checks.forEach((check) => {
      if (check.kind === 'captcha' || check.kind === 'party') return;
      const value = check.dropdown ? check.dropdown.value : check.control.value.trim();
      const role = ROLE_KEYS[check.kind]
        || (check.kind === 'textarea' && !values.description && 'description');
      if (role && !values[role]) values[role] = value;
      else values.extra[slug(check.label)] = value;
    });
    values.partyId = partyId;
    return values;
  };

  form.addEventListener('submit', async (e) => {
    // never a native submit: the details must not end up in a URL
    e.preventDefault();
    if (submit.classList.contains('is-loading')) return;
    showSubmitError('');
    if (!isValid()) {
      const invalid = checks.filter((check) => !check.valid());
      checks.forEach((check) => setState(check, invalid.includes(check)));
      // the Party ID cannot take focus (filled by Verify): its loan account number does
      const first = invalid[0] === partyCheck && loanCheck ? loanCheck : invalid[0];
      first?.control.focus();
      return;
    }
    const values = valuesOf();
    captcha?.stopAudio();
    const online = isSelfService(values.subject, values.subType, loginSubjects);
    const track = () => pushEvent('service_request_submit', safely(() => ({
      form_name: formName(),
      product: analyticsName(values.product),
      subject: analyticsName(values.subject),
      sub_type: analyticsName(values.subType),
      city: analyticsName(values.city),
      request_type: online ? 'self_service' : 'submitted',
    }), {}));

    setLoading(submit, true, 'Submitting your request');
    try {
      if (online) {
        // done online: the captcha is checked, no service request is sent; the visitor logs
        // in to the Customer Portal
        await verifyServiceCaptcha(captcha?.input.value || '');
        track();
        openLogin();
        return;
      }
      const { caseNumber } = await submitServiceRequest(values, captcha?.input.value || '');
      track();
      showReference(caseNumber);
      showStep(success);
    } catch (error) {
      if (error?.step === 'captcha') {
        // wrong, missing or expired captcha: each is single-use, a new one (input cleared)
        captcha?.load();
        // the client's messages: blank (or the pass is gone: a new captcha to enter) and wrong
        let message = captchaErrorMessage(error, 'captcha');
        if (error?.code === 'CAPTCHA_REQUIRED') message = captchaCheck?.messages.empty || message;
        else if (error?.code === 'INVALID_CAPTCHA' || error?.kind === 'rejected'
          || (error?.kind === 'http' && error.status < 500)) {
          message = captchaCheck?.messages.invalid || message;
        }
        if (captchaCheck) {
          if (message) setState(captchaCheck, true, message);
          captchaCheck.control.focus();
        } else if (message) {
          showSubmitError(message);
        }
      } else {
        // the captcha pass is still valid: Submit again works without a new captcha
        const message = requestErrorMessage(error, submitErrorText);
        if (message) showSubmitError(message);
      }
    } finally {
      setLoading(submit, false);
      refresh();
    }
  });

  // small screens: the form is a page of its own below the header, with "Go back"
  const goBack = document.createElement('button');
  goBack.type = 'button';
  goBack.className = 'lead-form-goback';
  goBack.innerHTML = `<img src="${window.hlx.codeBasePath}/icons/chevron-left.svg" alt="" width="16" height="16"><span>Go back</span>`;
  goBack.addEventListener('click', close);

  block.dataset.step = 'main';
  // a new opening of the form asks for a new captcha
  resetCaptchaPass();
  refresh();
  block.replaceChildren(goBack, main, success, status);
  // the modal decorates the form on every opening, so this is a captcha per opening
  captcha?.load();
  // the sheet lists fill in when loaded: the popup does not wait for them
  dataReady.catch(() => {});
  await styles;
}
