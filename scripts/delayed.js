// add delayed functionality here
import { loadScript } from './aem.js';
import { GTM_ID } from './analytics.js';
// Google Tag Manager itself is loaded by the client's snippet in head.html (and 404.html)

/**
 * Adds the GTM noscript tag as the first element of <body>, as the client's GTM install guide
 * asks (EDS generates <body>, so it is added here, not in head.html).
 * The iframe is set as text, which is how the browser parses <noscript> while JavaScript runs:
 * it is never created as a real iframe, so ns.html is not requested (no double tracking).
 * 404.html has the tag in <body> already: it is not added twice, only kept first.
 */
function addGtmNoscript() {
  let noscript = [...document.querySelectorAll('noscript')]
    .find((el) => el.textContent.includes('googletagmanager.com/ns.html'));
  if (!noscript) {
    noscript = document.createElement('noscript');
    noscript.textContent = `<iframe src="https://www.googletagmanager.com/ns.html?id=${GTM_ID}" `
      + 'height="0" width="0" style="display:none;visibility:hidden"></iframe>';
  }
  if (document.body.firstElementChild !== noscript) document.body.prepend(noscript);
}

/**
 * Adds the DWAO accessibility widget: the button container first, then the widget script,
 * which fills in the button's icon and label. Not tied to cookie consent on purpose.
 */
function loadAccessibilityWidget() {
  if (document.getElementById('accessibilityToggleBtn')) return;

  const container = document.createElement('div');
  container.className = 'accessibility-div';
  const button = document.createElement('button');
  button.id = 'accessibilityToggleBtn';
  container.append(button);
  document.body.append(container);

  loadScript(`${window.hlx.codeBasePath}/scripts/dwao-a11y-widget.js`, {
    'data-position': 'bottom-left',
  });
}

// DWAO accessibility widget is hidden for now: set to true to show it again
const SHOW_ACCESSIBILITY_WIDGET = false;

addGtmNoscript();
if (SHOW_ACCESSIBILITY_WIDGET) loadAccessibilityWidget();
