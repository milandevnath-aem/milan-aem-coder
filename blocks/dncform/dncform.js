import { moveInstrumentation } from '../../scripts/scripts.js';
import { createDropdown } from '../../scripts/dropdown.js';
import { slug } from '../../scripts/category-forms.js';
import {
  allowOnly, digitsOnly, tidySpaces, upperAlphanumeric,
} from '../../scripts/input-rules.js';
import {
  CAPTCHA_LENGTH, errorMessage as captchaErrorMessage, generateCaptcha,
} from '../lead-form/lead-api.js';
import { setLoading, spinner } from '../lead-form/lead-form-otp.js';
import {
  requestErrorMessage, resetCaptchaPass, submitDnc, verifyDnc,
} from './dnc-api.js';
import {
  APAC_LENGTH, EMAIL_MAX, EMAIL_PATTERN, LANDLINE_LENGTH, MESSAGES, NAME_MAX,
} from './dnc-api-config.js';

/*
  Do Not Call form (popup): title, first and last name, mobile, landline, email, agreement /
  APAC number (checked on its own, no Verify button), captcha, notes and Apply now. Every
  field is an authored item (label, type, options, required), in the authored order.

  - Verify (NB001): checks the APAC number against the mobile number once both are entered
    (leaving either field, Enter, or Apply now) and gives the party ID; Submit is possible
    only once it is verified. Changing either number asks for a new check.
  - Submit (KMPL DNC): captcha-verify first (skipped while its pass is still valid), then the
    DNC request with the verified party ID; the Thank You popup opens on success only.
  Requests, encryption and settings: dnc-api.js, dnc-api-config.js.
*/

let idCount = 0;
const nextId = (name) => {
  idCount += 1;
  return `dncform-${name}-${idCount}`;
};

/**
 * A length from a field's Options ("1-15" or "12"), else the default.
 * @param {string} optionsText
 * @param {{ min: number, max: number }} fallback
 */
function lengthOf(optionsText, fallback) {
  const [, min, max] = String(optionsText).match(/^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/) || [];
  if (!min) return fallback;
  const low = parseInt(min, 10);
  const high = parseInt(max || min, 10);
  return { min: Math.max(1, Math.min(low, high)), max: Math.max(low, high) };
}

/** Tells the form that something typed or pasted was refused (see allowOnly). */
const rejected = (input) => () => input.dispatchEvent(new CustomEvent('input-rejected', { bubbles: true }));

function iconButton(name, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dncform-icon-button';
  button.setAttribute('aria-label', label);
  button.innerHTML = `<img src="${window.hlx.codeBasePath}/icons/${name}.svg" alt="" width="24" height="24">`;
  return button;
}

/**
 * A text input with its label inside the field (the label moves up once there is a value).
 * @param {string} label
 * @param {string} kind text, tel or landline
 * @param {boolean} required
 */
function textField(label, kind, required) {
  const field = document.createElement('label');
  field.className = `dncform-input dncform-${kind}`;
  const input = document.createElement('input');
  input.name = slug(label);
  input.placeholder = ' ';
  input.required = required;
  input.type = 'text';
  if (kind === 'tel') {
    const prefix = document.createElement('span');
    prefix.className = 'dncform-prefix';
    prefix.textContent = '+91';
    field.append(prefix);
  }
  const text = document.createElement('span');
  text.className = 'dncform-label';
  text.textContent = label;
  const control = document.createElement('span');
  control.className = 'dncform-control';
  control.append(input, text);
  field.append(control);
  return field;
}

/**
 * Agreement / APAC number. There is no Verify button: the number is checked on its own once
 * it is entered (see decorate); a spinner shows while it is checked, a check mark once it is
 * verified. It is checked only within the field's length.
 * @param {string} label
 * @param {boolean} required
 * @param {string} optionsText the length ("1-15"); empty for APAC_LENGTH
 */
function apacField(label, required, optionsText) {
  const field = document.createElement('div');
  field.className = 'dncform-input dncform-apac';
  // the label holds the input only: the status icons must not join the field's name
  const name = textField(label, 'text', required);
  name.className = 'dncform-apac-label';
  const input = name.querySelector('input');
  const { min, max } = lengthOf(optionsText, APAC_LENGTH);
  input.minLength = min;
  upperAlphanumeric(input, max, rejected(input));
  field.inRange = () => input.value.length >= min && input.value.length <= max;
  // the longest number: complete, checked right away (no need to leave the field)
  field.isFull = () => input.value.length === max;

  // shown while the number is checked (the state is announced separately)
  const checking = spinner();
  checking.classList.add('dncform-checking');
  checking.hidden = true;

  const done = document.createElement('span');
  done.className = 'dncform-verified';
  done.hidden = true;
  done.innerHTML = `<img src="${window.hlx.codeBasePath}/icons/check.svg" alt="" width="12" height="12"><span class="visually-hidden">Verified</span>`;

  field.append(name, checking, done);
  field.addEventListener('click', (e) => { if (e.target === field) input.focus(); });
  Object.assign(field, { input, checking, done });
  return field;
}

/** the captcha image's text alternative */
const CAPTCHA_HINT = 'Captcha: type the characters shown in this image (case-sensitive)';

/**
 * Captcha image with refresh and listen buttons and the code field.
 * `load()` asks for a new image (on opening, refresh and after every attempt: each captcha is
 * single-use); `onError(message)` shows a failed load.
 */
function captchaField(label) {
  const field = document.createElement('div');
  field.className = 'dncform-captcha';
  const image = document.createElement('img');
  image.className = 'dncform-captcha-image';
  image.alt = CAPTCHA_HINT;
  image.width = 168;
  image.height = 68;
  image.hidden = true;
  const frame = document.createElement('div');
  frame.className = 'dncform-captcha-frame';
  frame.append(image);
  const tools = document.createElement('div');
  tools.className = 'dncform-captcha-tools';
  const refresh = iconButton('refresh', 'Show a new captcha');
  const listen = iconButton('volume', 'Listen to the captcha');
  listen.disabled = true;
  listen.setAttribute('aria-pressed', 'false');
  tools.append(refresh, listen);
  const control = textField(label || 'Enter the code', 'text', true);
  const input = control.querySelector('input');
  // case-sensitive: no automatic capitals or corrections on phones
  Object.assign(input, {
    name: 'captcha', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, maxLength: CAPTCHA_LENGTH,
  });
  field.append(frame, tools, control);
  field.input = input;

  // the captcha's audio (from captcha-generate), played on "listen"
  const audio = new Audio();
  audio.preload = 'none';
  const setPlaying = (playing) => listen.setAttribute('aria-pressed', String(playing));
  field.stopAudio = () => {
    audio.pause();
    audio.currentTime = 0;
    setPlaying(false);
  };
  audio.addEventListener('ended', () => setPlaying(false));
  audio.addEventListener('error', () => {
    setPlaying(false);
    listen.disabled = true;
  });
  listen.addEventListener('click', () => {
    if (!audio.src) return;
    if (!audio.paused) {
      field.stopAudio();
      return;
    }
    audio.currentTime = 0;
    audio.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  });

  let request = null;
  field.load = async () => {
    // the newest request wins: only its captcha is valid
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    field.stopAudio();
    audio.removeAttribute('src');
    listen.disabled = true;
    field.classList.add('is-loading');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    try {
      const captcha = await generateCaptcha(signal);
      if (signal.aborted) return;
      image.src = captcha.image;
      image.hidden = false;
      if (captcha.audio) {
        audio.src = captcha.audio;
        listen.disabled = false;
      }
    } catch (error) {
      if (signal.aborted) return;
      image.hidden = true;
      field.onError?.(captchaErrorMessage(error, 'captcha-load'));
    }
    field.classList.remove('is-loading');
  };
  refresh.addEventListener('click', () => field.load());
  field.isValid = () => new RegExp(`^\\S{${CAPTCHA_LENGTH}}$`).test(input.value);
  return field;
}

/**
 * The value each field is sent as (see submitJson): by type, a name field by its label.
 * @returns {string} '' for a field that is not sent
 */
function roleOf(label, kind) {
  if (kind === 'select') return 'title';
  if (kind === 'tel') return 'mobile';
  if (['landline', 'email', 'apac', 'captcha'].includes(kind)) return kind;
  if (/\b(first|given)\s*name/i.test(label)) return 'firstName';
  if (/\b(last|sur|family)\s*name/i.test(label)) return 'lastName';
  return '';
}

/** [empty, invalid] message of each role (validation sheet) */
const ROLE_MESSAGES = {
  title: [MESSAGES.titleEmpty, MESSAGES.titleEmpty],
  firstName: [MESSAGES.firstNameEmpty, MESSAGES.firstNameInvalid],
  lastName: [MESSAGES.lastNameEmpty, MESSAGES.lastNameInvalid],
  mobile: [MESSAGES.mobileEmpty, MESSAGES.mobileInvalid],
  landline: [MESSAGES.landlineInvalid, MESSAGES.landlineInvalid],
  email: [MESSAGES.emailInvalid, MESSAGES.emailInvalid],
  apac: [MESSAGES.apacEmpty, MESSAGES.apacInvalid],
  captcha: [MESSAGES.captchaEmpty, MESSAGES.captchaInvalid],
};

/**
 * One field of the form, with the input rules of its role.
 * @returns {{ field: HTMLElement, dropdown?: HTMLElement }}
 */
function buildField(label, kind, role, optionsText, required) {
  if (kind === 'select') {
    const options = optionsText.split(',')
      .map((o) => o.trim()).filter(Boolean)
      .map((o) => ({ value: o, label: o }));
    const dropdown = createDropdown({
      label, name: slug(label), options, required,
    });
    return { field: dropdown, dropdown };
  }
  if (kind === 'captcha') return { field: captchaField(label) };
  if (kind === 'apac') return { field: apacField(label, required, optionsText) };

  const field = textField(label, kind === 'tel' ? 'tel' : kind, required);
  const input = field.querySelector('input');
  if (role === 'mobile') {
    // 10 digits starting with 6-9, sent without +91
    Object.assign(input, {
      type: 'tel', inputMode: 'numeric', pattern: '[6-9][0-9]{9}', autocomplete: 'tel-national',
    });
    digitsOnly(input, 10, rejected(input));
  } else if (role === 'landline') {
    // digits only, with its STD code (the form has no STD code field)
    const { min, max } = lengthOf(optionsText, LANDLINE_LENGTH);
    Object.assign(input, {
      type: 'tel', inputMode: 'numeric', pattern: `[0-9]{${min},${max}}`, autocomplete: 'tel-national',
    });
    digitsOnly(input, max, rejected(input));
  } else if (role === 'email') {
    // type "text": the browser's email field hides leading spaces from the value
    Object.assign(input, {
      inputMode: 'email', autocomplete: 'email', maxLength: EMAIL_MAX, pattern: EMAIL_PATTERN,
    });
    tidySpaces(input, true);
  } else if (role === 'firstName' || role === 'lastName') {
    // letters and spaces only
    Object.assign(input, {
      autocomplete: role === 'firstName' ? 'given-name' : 'family-name',
      pattern: `(?=.{1,${NAME_MAX}}$)[A-Za-z]+( [A-Za-z]+)* ?`,
    });
    allowOnly(input, /[A-Za-z ]/, NAME_MAX, rejected(input));
    tidySpaces(input);
  } else {
    input.maxLength = parseInt(optionsText, 10) || 100;
  }
  return { field };
}

/**
 * The Thank You popup's content: authored icon (verified.png by default), heading and text,
 * and an optional button (a page link, or "#" / "#close" to close the popup).
 */
function buildSuccess(textRow, imageRow, linkRow) {
  const view = document.createElement('div');
  view.className = 'dncform-success';
  view.setAttribute('role', 'status');
  const picture = imageRow?.querySelector('picture');
  if (picture) {
    moveInstrumentation(imageRow, picture);
    picture.classList.add('dncform-success-image');
    picture.querySelector('img')?.removeAttribute('loading');
    view.append(picture);
  } else {
    const icon = document.createElement('img');
    Object.assign(icon, {
      src: `${window.hlx.codeBasePath}/icons/verified.png`, alt: '', width: 48, height: 48,
    });
    icon.className = 'dncform-success-image';
    view.append(icon);
  }
  const text = document.createElement('div');
  text.className = 'dncform-success-text';
  const cell = textRow?.firstElementChild;
  if (cell?.textContent.trim()) {
    moveInstrumentation(textRow, text);
    while (cell.firstChild) text.append(cell.firstChild);
  } else {
    const h2 = document.createElement('h2');
    h2.textContent = MESSAGES.successHeading;
    const p = document.createElement('p');
    p.textContent = MESSAGES.successText;
    text.append(h2, p);
  }
  const heading = text.querySelector('h1, h2, h3, h4, h5, h6');
  if (heading) {
    heading.tabIndex = -1;
    heading.id ||= nextId('success');
  }
  view.append(text);

  const link = linkRow?.querySelector('a');
  const href = link?.getAttribute('href');
  if (href) {
    const button = document.createElement('a');
    button.className = 'button primary dncform-success-button';
    // "#" closes the popup (modal.js)
    button.href = href === '#close' ? '#' : href;
    button.textContent = link.textContent.trim() || MESSAGES.successLabel;
    if (link.target) button.target = link.target;
    moveInstrumentation(link, button);
    view.append(button);
  }
  return view;
}

/**
 * Do Not Call form. Block properties: heading, notes, button label, Thank You text, icon and
 * button; each item is a field (label, type, options, required).
 * @param {Element} block The block element
 */
export default function decorate(block) {
  const rows = [...block.children];
  const config = rows.filter((row) => row.children.length <= 1);
  const fieldRows = rows.filter((row) => row.children.length > 1);
  const [textRow, notesRow, submitRow, successRow, successImageRow, successLinkRow] = config;

  const intro = document.createElement('div');
  intro.className = 'dncform-intro';
  const textCell = textRow?.firstElementChild;
  if (textCell?.textContent.trim()) {
    moveInstrumentation(textRow, intro);
    while (textCell.firstChild) intro.append(textCell.firstChild);
  }
  const heading = intro.querySelector('h1, h2, h3');
  if (heading && !heading.id) heading.id = nextId('title');

  const form = document.createElement('form');
  form.noValidate = true;
  form.method = 'post';
  form.className = 'dncform-form';
  if (heading) form.setAttribute('aria-labelledby', heading.id);
  const fields = document.createElement('div');
  fields.className = 'dncform-fields';
  const checks = [];
  // the first field of each role
  const roles = {};

  const addField = (row, label, kindText, optionsText, required) => {
    let kind = kindText;
    // a text field labelled as the agreement / APAC number gets Verify
    if (kind === 'text' && /\b(agreement|apac)\b/i.test(label)) kind = 'apac';
    const role = roleOf(label, kind);
    const { field, dropdown } = buildField(label, kind, role, optionsText, required);
    const item = document.createElement('div');
    item.className = 'dncform-item';
    if (row) moveInstrumentation(row, field);
    item.append(field);

    const control = field.querySelector('.dropdown-field') || field.querySelector('input:not([type="hidden"])');
    if (control) {
      const error = document.createElement('p');
      error.className = 'dncform-error';
      error.id = nextId('error');
      error.hidden = true;
      control.setAttribute('aria-describedby', error.id);
      const [empty, invalid] = ROLE_MESSAGES[role] || [`Please enter ${label.toLowerCase()}`, `Enter a valid ${label.toLowerCase()}`];
      const check = {
        field, control, dropdown, error, role, required, messages: { empty, invalid },
      };
      if (role === 'captcha') check.valid = () => field.isValid();
      else if (dropdown) check.valid = () => !required || Boolean(dropdown.value);
      else check.valid = () => control.checkValidity();
      check.isEmpty = dropdown ? () => !dropdown.value : () => !control.value.trim();
      checks.push(check);
      if (role) roles[role] ||= check;
      item.append(error);
    }
    fields.append(item);
  };

  fieldRows.forEach((row) => {
    const [labelCell, kindCell, ...rest] = [...row.children].map((cell) => cell.textContent.trim());
    // empty cells are not delivered, so the options and required cells are found by content
    const isFlag = (value) => value === 'true' || value === 'false';
    addField(
      row,
      labelCell || 'Field',
      (kindCell || 'text').toLowerCase(),
      rest.find((value) => value && !isFlag(value)) || '',
      rest.find(isFlag) !== 'false',
    );
  });
  // the captcha is always part of the form: Submit verifies it before any request
  if (!roles.captcha) addField(null, 'Enter the code', 'captcha', '', true);
  form.append(fields);

  const footer = document.createElement('div');
  footer.className = 'dncform-footer';
  const notesCell = notesRow?.firstElementChild;
  if (notesCell?.textContent.trim()) {
    const notes = document.createElement('div');
    notes.className = 'dncform-notes';
    moveInstrumentation(notesRow, notes);
    while (notesCell.firstChild) notes.append(notesCell.firstChild);
    footer.append(notes);
  }
  // the error of a failed request (the API's own text when it sent one)
  const submitError = document.createElement('p');
  submitError.className = 'dncform-error dncform-submit-error';
  submitError.setAttribute('role', 'alert');
  submitError.hidden = true;
  const showSubmitError = (message) => {
    submitError.textContent = message;
    submitError.hidden = !message;
  };
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'button primary dncform-submit';
  submit.textContent = submitRow?.textContent.trim() || 'Apply now';
  if (submitRow) moveInstrumentation(submitRow, submit);
  footer.append(submitError, submit);
  form.append(footer);

  // polite messages for screen readers (verified)
  const status = document.createElement('p');
  status.className = 'visually-hidden';
  status.setAttribute('aria-live', 'polite');
  const announce = (message) => {
    status.textContent = '';
    setTimeout(() => { status.textContent = message; }, 100);
  };

  // APAC number: verified once NB001 accepts it with the mobile number; any change of either
  // asks for a new check
  const apacCheck = roles.apac;
  const apac = apacCheck?.field;
  const mobileCheck = roles.mobile;
  let verified = false;
  let verifyRequest = null;
  // the verified number's party ID, sent with the request
  let partyId = '';
  if (apacCheck) apacCheck.valid = () => (apacCheck.isEmpty() ? !apacCheck.required : verified);

  const messageOf = (check) => {
    if (check.isEmpty()) return check.messages.empty;
    // a number of the right length still has to be verified
    if (check === apacCheck && !verified && apac.inRange()) return MESSAGES.verifyNeeded;
    return check.messages.invalid;
  };
  const show = (check, invalid, message) => {
    check.error.textContent = message || messageOf(check);
    check.error.hidden = !invalid;
    if (invalid) check.control.setAttribute('aria-invalid', 'true');
    else check.control.removeAttribute('aria-invalid');
    const box = check.field.matches('.dncform-input, .dropdown')
      ? check.field : check.field.querySelector('.dncform-input');
    box?.classList.toggle('is-invalid', invalid);
  };

  const isValid = () => checks.every((check) => check.valid());
  // aria-disabled keeps the button focusable; submitting lists what is missing
  const refresh = () => submit.setAttribute('aria-disabled', String(!isValid()));

  // the pair that NB001 last refused (apac|mobile) and its message: not sent again unchanged
  let refused = null;
  const pairOf = () => `${apac.input.value.trim()}|${mobileCheck?.control.value.trim() || ''}`;

  const setVerified = (state, id = '') => {
    verified = state;
    partyId = state ? id : '';
    apac.classList.toggle('is-verified', state);
    apac.done.hidden = !state;
  };
  const setChecking = (state) => {
    apac.checking.hidden = !state;
    apac.classList.toggle('is-checking', state);
    apac.input.setAttribute('aria-busy', String(state));
  };
  const resetVerification = () => {
    verifyRequest?.abort();
    verifyRequest = null;
    setChecking(false);
    setVerified(false);
  };

  /**
   * Checks the APAC number with the mobile number (NB001). No Verify button: it runs once
   * both are entered (leaving either field) and before Submit. A check already running is
   * shared; a pair NB001 refused is not sent again until one of the numbers changes.
   * @returns {Promise<boolean>} whether the number is verified
   */
  const runVerify = () => {
    if (verified) return Promise.resolve(true);
    if (verifyRequest) return verifyRequest.promise;
    if (!apac.inRange() || (mobileCheck && !mobileCheck.valid())) return Promise.resolve(false);
    if (refused?.pair === pairOf()) {
      show(apacCheck, true, refused.message);
      return Promise.resolve(false);
    }
    const controller = new AbortController();
    const { signal } = controller;
    const pair = pairOf();
    show(apacCheck, false);
    setChecking(true);
    announce('Verifying the agreement number');
    controller.promise = (async () => {
      try {
        const result = await verifyDnc({
          apac: apac.input.value.trim(),
          mobile: mobileCheck?.control.value.trim() || '',
        }, signal);
        if (signal.aborted) return false;
        setVerified(true, result.partyId);
        show(apacCheck, false);
        announce('Agreement number verified');
        return true;
      } catch (error) {
        if (signal.aborted) return false;
        // refused: the sheet's mismatch text; AEM, network or key failures: a generic line
        // (those may be tried again unchanged)
        const message = requestErrorMessage(error);
        if (error?.code === 'MISMATCH') refused = { pair, message };
        if (message) show(apacCheck, true, message);
        return false;
      } finally {
        if (!signal.aborted) {
          verifyRequest = null;
          setChecking(false);
          refresh();
        }
      }
    })();
    verifyRequest = controller;
    return controller.promise;
  };

  if (apac) {
    // a change of either number asks for a new check
    [apac.input, mobileCheck?.control].filter(Boolean).forEach((control) => {
      control.addEventListener('input', () => {
        if (verified || verifyRequest) resetVerification();
        // checked right away once the APAC number has its full length (or the mobile number
        // is completed after it); after the form's own input listener, which clears messages
        if (!apac.isFull()) return;
        setTimeout(() => {
          if (mobileCheck && !mobileCheck.valid()) {
            // typing the APAC number: say what is missing; typing the mobile: not yet
            if (control === apac.input) show(apacCheck, true, MESSAGES.verifyNeeded);
            return;
          }
          runVerify();
        });
      });
      // once both are entered, leaving either field checks them (a shorter APAC number)
      control.addEventListener('change', () => runVerify());
    });
    apac.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !apac.inRange()) return;
      // Enter checks the number instead of submitting the form
      e.preventDefault();
      runVerify();
    });
  }

  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  // field messages: shown when a field is left wrong, cleared while correcting
  form.addEventListener('focusout', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (!check || !e.target.value) return;
    // an APAC number of the right length is checked with NB001 (runVerify), not here
    if (check === apacCheck && apac.inRange()) return;
    show(check, !check.valid());
  });
  form.addEventListener('input', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (check) show(check, false);
  });
  form.addEventListener('input-rejected', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (check) show(check, true, check.messages.invalid);
  });
  checks.filter((check) => check.dropdown).forEach((check) => {
    check.dropdown.addEventListener('change', () => {
      show(check, false);
      refresh();
    });
  });
  const captchaCheck = roles.captcha;
  const captcha = captchaCheck?.field;
  if (captcha) captcha.onError = (message) => show(captchaCheck, true, message);

  const success = buildSuccess(successRow, successImageRow, successLinkRow);

  /** the Thank You popup in place of the form popup */
  const showSuccess = async () => {
    const formDialog = block.closest('dialog');
    const { createModal } = await import('../modal/modal.js');
    const modal = await createModal([success], {
      className: 'modal-compact dncform-success-modal',
      label: success.querySelector('h1, h2, h3, h4, h5, h6')?.textContent.trim() || MESSAGES.successHeading,
    });
    modal.showModal();
    formDialog?.close();
    success.querySelector('[tabindex="-1"]')?.focus();
  };

  /** the form's values by role (see submitJson in the config) */
  const valuesOf = () => {
    const values = {};
    checks.forEach((check) => {
      if (!check.role || check.role === 'captcha' || values[check.role] !== undefined) return;
      values[check.role] = check.dropdown ? check.dropdown.value : check.control.value.trim();
    });
    ['title', 'firstName', 'lastName', 'mobile', 'landline', 'email', 'apac'].forEach((key) => {
      values[key] ||= '';
    });
    values.partyId = partyId;
    return values;
  };

  /** back to an empty form (the form stays on screen when it is not in a popup) */
  const resetForm = () => {
    form.reset();
    checks.forEach((check) => {
      check.dropdown?.setValue?.('');
      show(check, false);
    });
    if (apac) {
      resetVerification();
    }
    captcha?.load();
    refresh();
  };

  form.addEventListener('submit', async (e) => {
    // never a native submit: the details must not end up in a URL
    e.preventDefault();
    if (submit.classList.contains('is-loading')) return;
    showSubmitError('');
    // no Verify button: a number that is not checked yet is checked now
    let verifyFailed = false;
    if (apac && !verified && apac.inRange() && (!mobileCheck || mobileCheck.valid())) {
      setLoading(submit, true, 'Verifying the agreement number');
      verifyFailed = !(await runVerify());
      setLoading(submit, false);
    }
    if (!isValid()) {
      const invalid = checks.filter((check) => !check.valid());
      // runVerify already shows why the number was not verified
      checks.forEach((check) => {
        if (check !== apacCheck || !verifyFailed) show(check, invalid.includes(check));
      });
      invalid[0]?.control.focus();
      refresh();
      return;
    }
    captcha?.stopAudio();
    setLoading(submit, true, 'Submitting your request');
    try {
      await submitDnc(valuesOf(), captcha?.input.value || '');
      setLoading(submit, false);
      await showSuccess();
      if (!block.closest('dialog')) resetForm();
    } catch (error) {
      if (error?.step === 'captcha') {
        // wrong, missing or expired captcha: each is single-use, a new one (input cleared)
        captcha?.load();
        let message = captchaErrorMessage(error, 'captcha');
        if (error?.code === 'CAPTCHA_REQUIRED') message = MESSAGES.captchaEmpty;
        else if (error?.code === 'INVALID_CAPTCHA' || error?.kind === 'rejected'
          || (error?.kind === 'http' && error.status < 500)) {
          // the captcha API's own text when it sent one
          message = error?.serverMessage || MESSAGES.captchaInvalid;
        }
        if (captchaCheck && message) {
          show(captchaCheck, true, message);
          captchaCheck.control.focus();
        }
      } else {
        // the captcha pass is still valid: Apply now again works without a new captcha
        const message = requestErrorMessage(error);
        if (message) showSubmitError(message);
      }
    } finally {
      setLoading(submit, false);
      refresh();
    }
  });

  // a new opening of the form asks for a new captcha
  resetCaptchaPass();
  refresh();
  block.replaceChildren(intro, form, status);
  // the modal decorates the form on every opening, so this is a captcha per opening
  captcha?.load();
}
