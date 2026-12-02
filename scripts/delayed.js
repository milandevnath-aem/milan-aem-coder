// add delayed functionality here
import { loadScript } from './aem.js';
import { GTM_ID } from './analytics.js';
// Google Tag Manager itself is loaded by the client's snippet in head.html (and 404.html), on the
// first interaction or 5s after load

/**
 * Puts the GTM noscript tag first in <body>, as the client's GTM install guide asks.
 * head.html writes it at the end of <head> (EDS generates <body>), which is what makes it
 * work without JavaScript; here it is only moved, after the page has loaded, so it costs
 * nothing on the LCP path. 404.html has it in <body> already: it is only kept first.
 * Created as text only if head.html lacks it. With JavaScript running, <noscript> holds text:
 * the iframe is never created, so ns.html is not requested (no double tracking).
 */
// eslint-disable-next-line no-unused-vars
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

// GTM temporarily disabled for PageSpeed test: re-enable together with head.html
// addGtmNoscript();
loadAccessibilityWidget();
