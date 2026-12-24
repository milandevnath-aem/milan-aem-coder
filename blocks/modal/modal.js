import { loadCSS } from '../../scripts/aem.js';
import { loadFragment } from '../fragment/fragment.js';

/*
  Modal: not authored as a block. Links pointing to a page below a /modals/ folder
  open that page (a fragment) in a dialog: centered card on desktop, full screen on
  mobile. Pass className "modal-sheet" for a bottom sheet on mobile or
  "modal-compact" for a small centered dialog. Text-only pages (e.g. "Read more")
  get "modal-details": a fixed size card (bottom sheet on mobile) where only the
  content scrolls.
*/

let cssLoaded;
let modalCount = 0;

function loadModalCss() {
  cssLoaded = cssLoaded || loadCSS(`${window.hlx.codeBasePath}/blocks/modal/modal.css`);
  return cssLoaded;
}

/**
 * Plays the close animation (.modal-closing), then closes the dialog.
 * Closes right away when there is no animation (e.g. reduced motion).
 * @param {HTMLDialogElement} dialog
 */
function animateClose(dialog) {
  if (!dialog.open || dialog.classList.contains('modal-closing')) return;
  dialog.classList.add('modal-closing');
  const animations = dialog.getAnimations?.() || [];
  Promise.allSettled(animations.map((animation) => animation.finished))
    .then(() => dialog.close());
}

/**
 * Creates a modal dialog around the given content.
 * @param {Node[]} contentNodes content to show in the dialog
 * @param {Object} options { className, label }
 * @returns {Promise<{ dialog: HTMLDialogElement, showModal: Function, close: Function }>}
 */
export async function createModal(contentNodes, { className = '', label = '' } = {}) {
  await loadModalCss();
  const dialog = document.createElement('dialog');
  dialog.className = `modal ${className}`.trim();
  // Esc and clicks outside the card close the dialog
  dialog.setAttribute('closedby', 'any');
  const heading = contentNodes
    .map((node) => node.querySelector?.('h1, h2')).find(Boolean);
  if (heading) {
    modalCount += 1;
    heading.id = heading.id || `modal-title-${modalCount}`;
    dialog.setAttribute('aria-labelledby', heading.id);
  } else if (label) dialog.setAttribute('aria-label', label);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'modal-close';
  close.setAttribute('aria-label', 'Close');
  close.innerHTML = `<img src="${window.hlx.codeBasePath}/icons/close.svg" alt="" width="24" height="24">`;
  close.addEventListener('click', () => animateClose(dialog));

  const content = document.createElement('div');
  content.className = 'modal-content';
  content.append(...contentNodes);
  dialog.append(close, content);

  // click on the backdrop (or the dialog area around the card) closes the dialog
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) animateClose(dialog);
  });
  // Homepage:Whatsapp card cancel cta link to "#" (e.g. a Cancel button) dismisses the dialog
  dialog.addEventListener('click', (e) => {
    if (!e.target.closest?.('a[href="#"]')) return;
    e.preventDefault();
    animateClose(dialog);
  });
  // Esc / light dismiss: play the close animation first (if the browser lets us)
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    animateClose(dialog);
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    // a modal swapped in for this one keeps the page locked
    if (!document.querySelector('dialog.modal[open]')) document.body.classList.remove('modal-open');
  });

  document.body.append(dialog);
  // forms on small screens open below the header (it stays visible, the page is inert);
  // re-measured on resize since iOS Safari's toolbar can collapse/expand after the tap
  // that opened the modal, leaving the first measurement stale
  const updateTop = () => {
    const nav = document.querySelector('header nav');
    const top = nav ? Math.max(0, Math.round(nav.getBoundingClientRect().bottom)) : 0;
    dialog.style.setProperty('--modal-top', `${top}px`);
  };
  // iOS Safari ignores overflow:hidden on the page: a drag that scrolls nothing inside the
  // modal (e.g. the short OTP step) would scroll the page behind it
  const isIos = CSS.supports('-webkit-touch-callout: none');
  const blockPageScroll = (e) => {
    let el = e.target instanceof Element ? e.target : null;
    while (el && el !== dialog) {
      if (el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return;
      el = el.parentElement;
    }
    e.preventDefault();
  };
  return {
    dialog,
    showModal: () => {
      // lock the page first: on iPhone / iPad the sticky header shifts when the scroll is
      // locked, so a measurement taken before that leaves a gap under the header
      document.body.classList.add('modal-open');
      updateTop();
      dialog.showModal();
      content.scrollTop = 0;
      // measure again once iOS has settled (toolbar, scroll lock, sticky header)
      requestAnimationFrame(updateTop);
      const settle = setTimeout(updateTop, 350);
      const vv = window.visualViewport;
      window.addEventListener('resize', updateTop);
      vv?.addEventListener('resize', updateTop);
      vv?.addEventListener('scroll', updateTop);
      if (isIos) document.addEventListener('touchmove', blockPageScroll, { passive: false });
      dialog.addEventListener('close', () => {
        clearTimeout(settle);
        document.removeEventListener('touchmove', blockPageScroll);
        window.removeEventListener('resize', updateTop);
        vv?.removeEventListener('resize', updateTop);
        vv?.removeEventListener('scroll', updateTop);
      }, { once: true });
    },
    close: () => animateClose(dialog),
  };
}

/**
 * Loads a fragment page and shows it in a modal.
 * @param {string} url link to the modal page
 * @param {Object} [options]
 * @param {Object} [options.prefill] values for a form in the modal (see lead-form prefill),
 *   e.g. the loan category of the button that opened it
 */
export async function openModal(url, { prefill } = {}) {
  const path = new URL(url, window.location).pathname;
  const fragment = await loadFragment(path);
  if (!fragment) return null;
  const previous = [...document.querySelectorAll('dialog.modal[open]')];
  // each modal page gets its own class (e.g. "apply-now-car-lease-modal") for its layout
  const name = path.split('/').pop().replace(/(\.plain)?\.html$/, '');
  const type = (fragment.querySelector('.lead-form') && 'modal-form')
    || (fragment.querySelector('.block') ? '' : 'modal-details');
  // opened over another modal (e.g. another category's form): swapped without the entry animation
  const swap = previous.length ? 'modal-swap' : '';
  const modal = await createModal([...fragment.childNodes], {
    className: [type, name && `${name}-modal`, swap].filter(Boolean).join(' '),
    label: fragment.querySelector('h1, h2')?.textContent.trim() || '',
  });
  modal.dialog.dataset.modalPath = path;
  if (prefill) modal.dialog.querySelector('form')?.prefill?.(prefill);
  // the old one goes only once the new one is on screen, so there is no empty frame
  const show = () => {
    modal.showModal();
    previous.forEach((open) => open.close());
  };
  const smooth = swap && document.startViewTransition
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // a swapped form cross-fades into the next one instead of blinking
  if (smooth) await document.startViewTransition(show).updateCallbackDone;
  else show();
  return modal;
}
