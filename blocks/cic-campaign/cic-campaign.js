import { loadCSS } from '../../scripts/aem.js';
import { moveInstrumentation } from '../../scripts/scripts.js';
import { slug } from '../../scripts/category-forms.js';
import { createDropdown } from '../../scripts/dropdown.js';
import {
  allowOnly, digitsOnly, emailRules, fieldMessages, mobileRules, tidySpaces, upperAlphanumeric,
} from '../../scripts/input-rules.js';

/*
  CIC Campaign form: loan account number, bank name, bank account number and IFSC code.
  Looks and validates like the lead form (lead-form.css, scripts/input-rules.js) without its
  OTP, category and city logic. The "campaign-component" class on the block adds a captcha,
  loaded from the lead form only then: the default variant never touches the captcha API.
*/

let count = 0;

/** "A, B: description, *C" -> options; a leading * marks the default (as in the lead form) */
function parseOptions(text) {
  let value = '';
  const options = text.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [label, ...rest] = part.replace(/^\*\s*/, '').split(':');
    const option = { value: label.trim(), label: label.trim(), description: rest.join(':').trim() };
    if (part.startsWith('*')) value = option.value;
    return option;
  });
  return { options, value };
}

const rejected = (input) => () => input.dispatchEvent(new CustomEvent('input-rejected', { bubbles: true }));

function textField(label, kind, required) {
  const field = document.createElement('label');
  field.className = `lead-form-input lead-form-${kind}`;
  const input = document.createElement('input');
  Object.assign(input, {
    type: 'text', name: slug(label), placeholder: ' ', required, autocomplete: 'off',
  });
  if (kind === 'tel') {
    const prefix = document.createElement('span');
    prefix.className = 'lead-form-prefix';
    prefix.textContent = '+91';
    field.append(prefix);
    mobileRules(input, rejected(input));
  } else if (kind === 'email') {
    emailRules(input);
  } else if (kind === 'alphanumeric') {
    upperAlphanumeric(input, 20, rejected(input));
  } else if (kind === 'number-only') {
    Object.assign(input, { inputMode: 'numeric', pattern: '[0-9]{1,18}' });
    digitsOnly(input, 18, rejected(input));
  } else {
    allowOnly(input, /[A-Za-z .&-]/, 60, rejected(input));
    tidySpaces(input);
  }
  const span = document.createElement('span');
  span.className = 'lead-form-label';
  span.textContent = label;
  const control = document.createElement('span');
  control.className = 'lead-form-control';
  control.append(input, span);
  field.append(control);
  return field;
}

/** Error text under a field, linked to its input (same markup as the lead form's) */
function fieldError(input, message) {
  count += 1;
  const el = document.createElement('p');
  el.className = 'lead-form-error';
  el.id = `cic-campaign-error-${count}`;
  el.hidden = true;
  el.textContent = message;
  input.setAttribute('aria-describedby', el.id);
  const show = (invalid, text = message) => {
    el.textContent = text;
    el.hidden = !invalid;
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  };
  return { el, show };
}

/** Same markup and Read More behaviour as the lead form's disclaimer */
function buildDisclaimer(cell) {
  const wrapper = document.createElement('div');
  wrapper.className = 'lead-form-disclaimer';
  while (cell.firstChild) wrapper.append(cell.firstChild);
  const label = wrapper.querySelector('p:first-child > strong:only-child');
  if (label) label.parentElement.classList.add('lead-form-disclaimer-label');
  const list = wrapper.querySelector('ol, ul');
  if (list && list.children.length > 1) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'lead-form-more';
    toggle.textContent = 'Read More';
    toggle.setAttribute('aria-expanded', 'false');
    wrapper.classList.add('is-collapsed');
    toggle.addEventListener('click', () => {
      const collapsed = wrapper.classList.toggle('is-collapsed');
      toggle.textContent = collapsed ? 'Read More' : 'Read Less';
      toggle.setAttribute('aria-expanded', !collapsed);
    });
    wrapper.append(toggle);
  }
  return wrapper;
}

/**
 * CIC Campaign form. Block properties: heading, disclaimer, note and button label;
 * each item is a field (label, type, required).
 * @param {Element} block The block element
 */
export default async function decorate(block) {
  const campaign = block.classList.contains('campaign-component');
  // the lead form's look; the captcha code is loaded for the campaign variant only
  block.classList.add('lead-form');
  const styles = loadCSS(`${window.hlx.codeBasePath}/blocks/lead-form/lead-form.css`);
  const captchaCode = campaign ? Promise.all([
    import('../lead-form/lead-form.js'),
    import('../lead-form/lead-api.js'),
  ]) : null;

  const rows = [...block.children];
  const config = rows.filter((row) => row.children.length <= 1);
  const fieldRows = rows.filter((row) => row.children.length > 1);
  const [textRow, disclaimerRow, noteRow, submitRow, captchaLabelRow] = config;

  const intro = document.createElement('div');
  intro.className = 'lead-form-intro';
  const textCell = textRow?.firstElementChild;
  if (textCell?.textContent.trim()) {
    moveInstrumentation(textRow, intro);
    while (textCell.firstChild) intro.append(textCell.firstChild);
  }

  const form = document.createElement('form');
  form.noValidate = true;
  form.className = 'lead-form-form';
  const fields = document.createElement('div');
  fields.className = 'lead-form-fields';
  const checks = [];
  const dropdowns = [];
  let captcha;
  let captchaCheck;

  // the authored fields, with the lead form's field cells (label, type, required, half width)
  const items = fieldRows.map((row) => {
    const [labelCell, typeCell, optionsCell, requiredCell, halfCell] = row.children;
    const type = typeCell?.textContent.trim() || 'text';
    const label = labelCell?.textContent.trim() || 'Field';
    const kind = ['number-only', 'alphanumeric', 'tel', 'email', 'select', 'search'].includes(type) ? type : 'text';
    return {
      row,
      label,
      kind,
      options: optionsCell?.textContent.trim() || '',
      half: type === 'text-half' || halfCell?.textContent.trim() === 'true',
      required: requiredCell?.textContent.trim() !== 'false',
    };
  });

  const addField = (field, {
    row, label, kind, half,
  }, control, valid, isEmpty = () => !control.value.trim()) => {
    const item = document.createElement('div');
    item.className = 'lead-form-item';
    if (half) item.classList.add('is-half');
    if (row) moveInstrumentation(row, field);
    const messages = fieldMessages(label, kind);
    const error = fieldError(control, messages.empty);
    const check = {
      field, control, error, valid, messages, isEmpty,
    };
    checks.push(check);
    item.append(field, error.el);
    fields.append(item);
    return check;
  };

  items.forEach((item) => {
    if (['select', 'search'].includes(item.kind)) {
      const { options, value } = parseOptions(item.options);
      const dropdown = createDropdown({
        label: item.label,
        name: slug(item.label),
        options,
        value,
        required: item.required,
        search: item.kind === 'search',
        searchPlaceholder: `Search ${item.label.toLowerCase()}`,
        pinSelected: true,
      });
      const control = dropdown.querySelector('.dropdown-field');
      addField(
        dropdown,
        item,
        control,
        () => !dropdown.dataset.required || Boolean(dropdown.value),
        () => !dropdown.value,
      );
      dropdowns.push(dropdown);
      return;
    }
    const field = textField(item.label, item.kind, item.required);
    const input = field.querySelector('input');
    addField(field, item, input, () => input.checkValidity());
  });
  form.append(fields);

  const legal = document.createElement('div');
  legal.className = 'lead-form-legal';
  const disclaimerCell = disclaimerRow?.firstElementChild;
  if (disclaimerCell?.textContent.trim()) {
    const disclaimer = buildDisclaimer(disclaimerCell);
    moveInstrumentation(disclaimerRow, disclaimer);
    legal.append(disclaimer);
  }
  const noteText = noteRow?.textContent.trim();
  if (noteText) {
    const note = document.createElement('p');
    note.className = 'lead-form-note';
    note.textContent = noteText;
    moveInstrumentation(noteRow, note);
    legal.append(note);
  }
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'button primary lead-form-submit';
  submit.textContent = submitRow?.textContent.trim() || 'Submit';
  if (submitRow) moveInstrumentation(submitRow, submit);
  legal.append(submit);
  form.append(legal);

  const isValid = () => checks.every((check) => check.valid());
  const setState = (check, invalid, message) => {
    const { empty, invalid: wrong } = check.messages;
    const blank = check.isEmpty();
    check.error.show(invalid, message || (blank ? empty : wrong));
    const box = check.field.closest('.lead-form-input')
      || check.field.querySelector('.lead-form-input') || check.field;
    box.classList.toggle('is-invalid', invalid);
  };
  const refresh = () => { submit.disabled = !isValid(); };
  const checkOf = (target) => checks.find((c) => c.control === target);
  dropdowns.forEach((dropdown) => dropdown.addEventListener('change', () => {
    setState(checks.find((c) => c.field === dropdown), false);
    refresh();
  }));

  form.addEventListener('input', (e) => {
    const check = checkOf(e.target);
    if (check) setState(check, false);
    refresh();
  });
  form.addEventListener('focusout', (e) => {
    const check = checkOf(e.target);
    // a blank optional field stays quiet
    if (!check || (!e.target.value && !e.target.required)) return;
    setState(check, !check.valid());
  });
  form.addEventListener('input-rejected', (e) => {
    const check = checkOf(e.target);
    if (check) setState(check, true, check.messages.invalid);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.classList.contains('is-loading')) return;
    if (!isValid()) {
      const invalid = checks.filter((check) => !check.valid());
      checks.forEach((check) => setState(check, invalid.includes(check)));
      invalid[0]?.control.focus();
      return;
    }
    if (captcha) {
      captcha.stopAudio();
      submit.classList.add('is-loading');
      try {
        const [, { verifyCaptcha }] = await captchaCode;
        await verifyCaptcha(captcha.input.value);
      } catch (error) {
        if (error?.kind === 'cancelled') return;
        const [, { errorMessage }] = await captchaCode;
        // the captcha is single-use: a new one, then the error
        captcha.load();
        setState(captchaCheck, true, errorMessage(error, 'captcha'));
        captchaCheck.control.focus();
        return;
      } finally {
        submit.classList.remove('is-loading');
      }
    }
    // no CIC submission endpoint exists yet: the confirmation is shown on the page only
    const thanks = document.createElement('div');
    thanks.className = 'lead-form-thanks';
    thanks.setAttribute('role', 'status');
    thanks.innerHTML = '<h3 tabindex="-1">Thank you!</h3><p>Your details have been submitted.</p>';
    form.replaceWith(thanks);
    thanks.querySelector('h3').focus();
  });

  // an empty intro is left out: it would still add a gap above the fields
  block.replaceChildren(...(intro.childNodes.length ? [intro, form] : [form]));
  refresh();

  // the captcha belongs to the campaign variant only: its code is loaded and its API called
  // there and nowhere else
  if (campaign) {
    const [{ captchaField }] = await captchaCode;
    const label = captchaLabelRow?.textContent.trim() || 'Enter the captcha shown';
    captcha = captchaField(label);
    captchaCheck = addField(
      captcha,
      { row: captchaLabelRow, label, kind: 'captcha' },
      captcha.input,
      () => captcha.isValid(),
    );
    captcha.onError = (message) => setState(captchaCheck, true, message);
    captcha.load();
    refresh();
  }
  await styles;
}
