import { moveInstrumentation } from '../../scripts/scripts.js';

// order of the block's single-cell rows (see _lead-consent-form.json)
const FIELDS = [
  'title', 'noticeTitle', 'noticeSubtitle', 'showLabel', 'hideLabel',
  'sharingLegend', 'marketingLegend', 'products',
  'btnDescriptionText', 'buttonLabel', 'buttonLink',
];

let uid = 0;

function icon(name, size) {
  const img = document.createElement('img');
  img.src = `${window.hlx.codeBasePath}/icons/${name}.svg`;
  img.alt = '';
  img.width = size;
  img.height = size;
  return img;
}

/** the first option is picked; `enables` marks an option that enables the products */
function radioGroup(name, legend, options) {
  const group = document.createElement('fieldset');
  group.className = 'lead-consent-form-group';
  const title = document.createElement('legend');
  title.textContent = legend;
  group.append(title);
  options.forEach(({ text, enables, row }, i) => {
    const choice = document.createElement('label');
    choice.className = 'lead-consent-form-choice lead-consent-form-radio';
    if (row) moveInstrumentation(row, choice);
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = text;
    input.dataset.enables = String(enables);
    input.checked = i === 0;
    const label = document.createElement('span');
    label.textContent = text;
    choice.append(input, label);
    group.append(choice);
  });
  return group;
}

/**
 * Consent form (disclaimer): a privacy notice that opens as an FAQ, two radio groups and the
 * products the visitor can be contacted about, which can be ticked only after the marketing
 * consent is given. Every text is authored.
 * Block rows: one single-cell row per FIELDS entry, then one row per notice point
 * (title, text) and one per consent option (group, text, enables products).
 * "Apply now" fires `lead-consent-submit` on the block with the choices.
 * @param {Element} block The block element
 */
export default function decorate(block) {
  uid += 1;
  const id = `lead-consent-form-${uid}`;
  const rows = [...block.children];
  const config = rows.filter((row) => row.children.length <= 1);
  const points = rows.filter((row) => row.children.length === 2);
  const optionRows = rows.filter((row) => row.children.length === 3);
  const optionsOf = (group) => optionRows
    .filter((row) => row.children[0].textContent.trim() === group)
    .map((row) => ({
      row,
      text: row.children[1].textContent.trim(),
      enables: row.children[2].textContent.trim() === 'true',
    }));
  const rowOf = (key) => config[FIELDS.indexOf(key)];
  const text = (key) => rowOf(key)?.textContent.trim() || '';
  const place = (key, el) => {
    const row = rowOf(key);
    if (row) moveInstrumentation(row, el);
  };

  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'lead-consent-form-back';
  back.setAttribute('aria-label', 'Go back');
  back.append(icon('arrow-left', 24));
  back.addEventListener('click', () => {
    const dialog = block.closest('dialog');
    if (dialog) dialog.close();
    else window.history.back();
  });

  const heading = document.createElement('h2');
  heading.id = `${id}-title`;
  heading.textContent = text('title');
  place('title', heading);

  // privacy notice
  const notice = document.createElement('div');
  notice.className = 'lead-consent-form-notice';
  const noticeTitle = document.createElement('p');
  noticeTitle.className = 'lead-consent-form-notice-title';
  noticeTitle.textContent = text('noticeTitle');
  place('noticeTitle', noticeTitle);
  const noticeSubtitle = document.createElement('p');
  noticeSubtitle.className = 'lead-consent-form-notice-subtitle';
  noticeSubtitle.textContent = text('noticeSubtitle');
  place('noticeSubtitle', noticeSubtitle);
  notice.append(noticeTitle, noticeSubtitle);

  if (points.length) {
    const list = document.createElement('div');
    list.className = 'lead-consent-form-notice-list';
    list.id = `${id}-notice`;
    list.hidden = true;
    points.forEach((row) => {
      const [titleCell, textCell] = row.children;
      const item = document.createElement('details');
      item.className = 'lead-consent-form-notice-item';
      // same name: opening one closes the other
      item.name = `${id}-points`;
      moveInstrumentation(row, item);
      const summary = document.createElement('summary');
      const label = document.createElement('span');
      label.textContent = titleCell.textContent.trim();
      summary.append(label, icon('chevron-down', 16));
      const body = document.createElement('div');
      body.className = 'lead-consent-form-notice-text';
      while (textCell.firstChild) body.append(textCell.firstChild);
      item.append(summary, body);
      list.append(item);
    });

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'lead-consent-form-notice-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', list.id);
    const toggleLabel = document.createElement('span');
    toggle.append(toggleLabel, icon('chevron-down', 16));
    const showLabel = text('showLabel') || 'Read full notice';
    const hideLabel = text('hideLabel') || 'Read less';
    toggleLabel.textContent = showLabel;
    toggle.addEventListener('click', () => {
      const open = list.hidden;
      list.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggleLabel.textContent = open ? hideLabel : showLabel;
      // closing the notice closes its points too
      if (!open) list.querySelectorAll('details').forEach((item) => { item.open = false; });
    });
    notice.append(list, toggle);
  }

  // consents
  const groups = document.createElement('div');
  groups.className = 'lead-consent-form-groups';
  const sharing = radioGroup(`${id}-sharing`, text('sharingLegend'), optionsOf('sharing'));
  place('sharingLegend', sharing);
  const marketing = radioGroup(`${id}-marketing`, text('marketingLegend'), optionsOf('marketing'));
  place('marketingLegend', marketing);

  const products = document.createElement('div');
  products.className = 'lead-consent-form-products is-disabled';
  text('products').split(',').map((name) => name.trim()).filter(Boolean)
    .forEach((name) => {
      const choice = document.createElement('label');
      choice.className = 'lead-consent-form-choice lead-consent-form-check';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = `${id}-product`;
      input.value = name;
      input.disabled = true;
      const label = document.createElement('span');
      label.textContent = name;
      choice.append(input, label);
      products.append(choice);
    });
  place('products', products);
  marketing.append(products);
  groups.append(sharing, marketing);

  // the products are enabled only while a marketing option that enables them is picked
  const marketingRadios = [...marketing.querySelectorAll('input[type="radio"]')];
  const productInputs = [...products.querySelectorAll('input')];
  const consented = () => marketingRadios
    .some((radio) => radio.checked && radio.dataset.enables === 'true');
  marketing.addEventListener('change', () => {
    const enabled = consented();
    products.classList.toggle('is-disabled', !enabled);
    productInputs.forEach((input) => {
      input.disabled = !enabled;
      if (!enabled) input.checked = false;
    });
  });

  // closing text and button
  const actions = document.createElement('div');
  actions.className = 'lead-consent-form-actions';
  const closingCell = rowOf('btnDescriptionText')?.firstElementChild;
  if (closingCell?.textContent.trim()) {
    const closing = document.createElement('div');
    closing.className = 'lead-consent-form-text';
    place('btnDescriptionText', closing);
    while (closingCell.firstChild) closing.append(closingCell.firstChild);
    actions.append(closing);
  }
  // a link makes the button an anchor, so it opens the page or modal like any other link
  const href = rowOf('buttonLink')?.querySelector('a')?.getAttribute('href');
  const apply = document.createElement(href ? 'a' : 'button');
  if (href) apply.href = href;
  else apply.type = 'button';
  apply.className = 'button primary lead-consent-form-apply';
  apply.textContent = text('buttonLabel');
  place('buttonLabel', apply);
  apply.addEventListener('click', () => {
    block.dispatchEvent(new CustomEvent('lead-consent-submit', {
      bubbles: true,
      detail: {
        sharing: sharing.querySelector('input[type="radio"]:checked')?.value || '',
        marketing: marketing.querySelector('input[type="radio"]:checked')?.value || '',
        products: productInputs.filter((input) => input.checked).map((input) => input.value),
      },
    }));
  });
  actions.append(apply);

  block.replaceChildren(back, heading, notice, groups, actions);
}
