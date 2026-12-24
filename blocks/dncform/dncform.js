import { moveInstrumentation } from '../../scripts/scripts.js';
import { createDropdown } from '../../scripts/dropdown.js';
import { slug } from '../../scripts/category-forms.js';
import {
  CAPTCHA_LENGTH, errorMessage as apiErrorMessage, generateCaptcha, isDemo,
} from '../lead-form/lead-api.js';

let idCount = 0;

/** Keeps an input to digits only, up to a length (typed, pasted or autofilled). */
function digitsOnly(input, max) {
  input.addEventListener('input', () => {
    const clean = input.value.replace(/\D/g, '').slice(0, max);
    if (clean !== input.value) input.value = clean;
  });
}

function iconButton(name, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dncform-icon-button';
  button.setAttribute('aria-label', label);
  button.innerHTML = `<img src="${window.hlx.codeBasePath}/icons/${name}.svg" alt="" width="24" height="24">`;
  return button;
}

function errorMessage(label, kind) {
  if (kind === 'tel') return 'Enter a valid 10-digit mobile number';
  if (kind === 'landline') return 'Enter a valid landline number';
  if (kind === 'email') return 'Enter a valid email address';
  if (kind === 'select') return `Select ${label.toLowerCase()}`;
  if (kind === 'captcha') return 'Enter the characters shown in the image';
  return `Enter ${label.toLowerCase()}`;
}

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
    Object.assign(input, {
      type: 'tel', inputMode: 'numeric', pattern: '[6-9][0-9]{9}', autocomplete: 'tel-national',
    });
    digitsOnly(input, 10);
  } else if (kind === 'landline') {
    Object.assign(input, {
      type: 'tel', inputMode: 'numeric', pattern: '[0-9]{8,12}', autocomplete: 'tel-national',
    });
    digitsOnly(input, 12);
  } else if (kind === 'email') {
    Object.assign(input, { type: 'email', autocomplete: 'email' });
  } else if (/\b(first|given)\b.*name/i.test(label)) {
    input.autocomplete = 'given-name';
  } else if (/\b(last|sur|family)\s*name/i.test(label)) {
    input.autocomplete = 'family-name';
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

/** "aB3" -> "small a, capital B, 3" (the captcha is case-sensitive) */
const spell = (code) => [...code].map((c) => {
  if (/[A-Z]/.test(c)) return `capital ${c}`;
  if (/[a-z]/.test(c)) return `small ${c}`;
  return c;
}).join(', ');

/**
 * Captcha image with refresh and listen buttons and the code field.
 * `load()` asks for a new image; `onError(message)` shows a failed load.
 */
function captchaField(label) {
  const field = document.createElement('div');
  field.className = 'dncform-captcha';
  const image = document.createElement('img');
  image.className = 'dncform-captcha-image';
  image.alt = 'Captcha: type the characters shown in this image';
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
  tools.append(refresh, listen);
  const control = textField(label || 'Enter the code', 'text', true);
  const input = control.querySelector('input');
  // case-sensitive: no automatic capitals or corrections on phones
  Object.assign(input, {
    name: 'captcha', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, maxLength: CAPTCHA_LENGTH,
  });
  field.append(frame, tools, control);
  field.input = input;

  let code = ''; // demo mode only
  let request = null;
  field.load = async () => {
    // the newest request wins: only its captcha is valid
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    code = '';
    field.classList.add('is-loading');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    try {
      const captcha = await generateCaptcha(signal);
      if (signal.aborted) return;
      image.src = captcha.image;
      image.hidden = false;
      code = captcha.code;
    } catch (error) {
      if (signal.aborted) return;
      image.hidden = true;
      field.onError?.(apiErrorMessage(error, 'captcha-load'));
    }
    field.classList.remove('is-loading');
  };
  refresh.addEventListener('click', () => field.load());
  listen.addEventListener('click', () => {
    // only the demo captcha is known in the browser until the audio API exists
    if (!isDemo() || !code || !window.speechSynthesis) return;
    const utterance = new SpeechSynthesisUtterance(spell(code));
    utterance.rate = 0.7;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  });
  field.isValid = () => new RegExp(`^\\S{${CAPTCHA_LENGTH}}$`).test(input.value);
  return field;
}

/**
 * Do Not Call form. Block properties: heading, notes, button label and success message;
 * each item is a field (label, type, options, required).
 * Submitting fires a `dncform:submit` event on the block with the form values in `detail`.
 * @param {Element} block The block element
 */
export default function decorate(block) {
  const rows = [...block.children];
  const config = rows.filter((row) => row.children.length <= 1);
  const fieldRows = rows.filter((row) => row.children.length > 1);
  const [textRow, notesRow, submitRow, successRow] = config;

  const intro = document.createElement('div');
  intro.className = 'dncform-intro';
  const textCell = textRow?.firstElementChild;
  if (textCell?.textContent.trim()) {
    moveInstrumentation(textRow, intro);
    while (textCell.firstChild) intro.append(textCell.firstChild);
  }

  const form = document.createElement('form');
  form.noValidate = true;
  form.className = 'dncform-form';
  const fields = document.createElement('div');
  fields.className = 'dncform-fields';
  const dropdowns = [];
  const checks = [];
  let captcha;

  fieldRows.forEach((row) => {
    const [labelCell, kindCell, ...rest] = [...row.children].map((cell) => cell.textContent.trim());
    const label = labelCell || 'Field';
    const kind = kindCell || 'text';
    // empty cells are not delivered, so the options and required cells are found by content
    const isFlag = (value) => value === 'true' || value === 'false';
    const required = rest.find(isFlag) !== 'false';
    const optionsText = kind === 'select' ? rest.find((value) => !isFlag(value)) || '' : '';
    const item = document.createElement('div');
    item.className = 'dncform-item';

    let field;
    if (kind === 'select') {
      const options = optionsText.split(',')
        .map((o) => o.trim()).filter(Boolean)
        .map((o) => ({ value: o, label: o }));
      field = createDropdown({
        label, name: slug(label), options, required,
      });
      dropdowns.push(field);
    } else if (kind === 'captcha') {
      field = captchaField(label);
      captcha = field;
    } else {
      field = textField(label, kind, required);
    }
    moveInstrumentation(row, field);
    item.append(field);

    const control = field.querySelector('.dropdown-field') || field.querySelector('input:not([type="hidden"])');
    if (control) {
      idCount += 1;
      const error = document.createElement('p');
      error.className = 'dncform-error';
      error.id = `dncform-error-${idCount}`;
      error.hidden = true;
      error.textContent = errorMessage(label, kind);
      control.setAttribute('aria-describedby', error.id);
      let valid = () => control.checkValidity();
      if (field === captcha) valid = () => captcha.isValid();
      if (dropdowns.includes(field)) valid = () => !required || Boolean(field.value);
      checks.push({
        field, control, error, valid, message: error.textContent,
      });
      item.append(error);
    }
    fields.append(item);
  });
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
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'button primary dncform-submit';
  submit.textContent = submitRow?.textContent.trim() || 'Apply now';
  if (submitRow) moveInstrumentation(submitRow, submit);
  footer.append(submit);
  form.append(footer);

  // message: an API error shown instead of the field's default one
  const show = (check, invalid, message) => {
    check.error.textContent = message || check.message;
    check.error.hidden = !invalid;
    if (invalid) check.control.setAttribute('aria-invalid', 'true');
    else check.control.removeAttribute('aria-invalid');
    const box = check.field.matches('.dncform-input, .dropdown')
      ? check.field : check.field.querySelector('.dncform-input');
    box?.classList.toggle('is-invalid', invalid);
  };

  const isValid = () => checks.every((check) => check.valid());
  // aria-disabled keeps the button focusable; submitting lists what is missing
  const refresh = () => submit.setAttribute('aria-disabled', !isValid());
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  refresh();

  form.addEventListener('focusout', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (check && e.target.value) show(check, !check.valid());
  });
  form.addEventListener('input', (e) => {
    const check = checks.find((c) => c.control === e.target);
    if (check) show(check, false);
  });
  dropdowns.forEach((d) => d.addEventListener('change', () => {
    const check = checks.find((c) => c.field === d);
    if (check) show(check, false);
  }));
  if (captcha) {
    const check = checks.find((c) => c.field === captcha);
    captcha.onError = (message) => show(check, true, message);
  }

  const successText = successRow?.textContent.trim()
    || 'Your request has been submitted successfully.';
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!isValid()) {
      const invalid = checks.filter((check) => !check.valid());
      checks.forEach((check) => show(check, invalid.includes(check)));
      invalid[0]?.control.focus();
      return;
    }
    const detail = Object.fromEntries(new FormData(form));
    delete detail.captcha;
    block.dispatchEvent(new CustomEvent('dncform:submit', { bubbles: true, detail }));
    const success = document.createElement('div');
    success.className = 'dncform-success';
    success.setAttribute('role', 'status');
    idCount += 1;
    const titleId = `dncform-success-${idCount}`;
    success.innerHTML = `<img src="${window.hlx.codeBasePath}/icons/verified.png" alt="" width="48" height="48">
      <h2 id="${titleId}" tabindex="-1">Thank You!</h2>
      <p></p>`;
    success.querySelector('p').textContent = successText;
    block.replaceChildren(success);
    // the dialog was named after the form heading that is now gone
    block.closest('dialog')?.setAttribute('aria-labelledby', titleId);
    success.querySelector('h2').focus();
  });

  block.textContent = '';
  block.append(intro, form);
  captcha?.load();
}
