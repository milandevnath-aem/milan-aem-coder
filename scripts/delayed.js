// add delayed functionality here
import { loadScript } from './aem.js';
import { fetchPlaceholders } from './placeholders.js';
// Google Tag Manager is not loaded here: head.html loads it (first interaction or 3s after load)

window.dataLayer = window.dataLayer || [];

// gtag.js only processes the `arguments` object, not a plain array
function gtag() {
  // Google's gtag.js processes the values pushed into dataLayer according to its expected
  // command format. Replacing arguments with a regular array can change how the commands
  // are interpreted.
  // eslint-disable-next-line prefer-rest-params
  window.dataLayer.push(arguments);
}

/**
 * Loads GA4 (gtag.js) with the measurement ID of the placeholders sheet ("measurement-id",
 * e.g. G-XXXXXXXXXX). Only a GA4 ID (G-) is accepted: the GTM container (GTM-) is already
 * loaded by head.html, and loading it again would fire every tag twice.
 * Not on AEM author / Universal Editor, like the GTM snippet.
 */
async function loadGoogleAnalytics() {
  if (/\.adobeaemcloud\.com$/.test(window.location.hostname)) return;
  try {
    // const placeholders = await fetchPlaceholders();
    // const measurementId = (placeholders.measurementId || '').trim();
   
  const  measurementId  = 'GTM-P3Q4R2XM';

    if (!measurementId) {
      throw new Error('Google Analytics measurementId not found.');
    }
    if (!/^G-[A-Z0-9]+$/i.test(measurementId)) {
      throw new Error(`"${measurementId}" is not a GA4 measurement ID (G-XXXXXXXXXX).`);
    }

    gtag('js', new Date());
    gtag('config', measurementId);

    await loadScript(
      `https://www.googletagmanager.com/gtag/js?id=${measurementId}`,
      { async: true },
    );
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn('Failed to initialise Google Analytics:', error);
  }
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

loadGoogleAnalytics();
loadAccessibilityWidget();
