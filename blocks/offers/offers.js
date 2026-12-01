import { moveInstrumentation } from '../../scripts/scripts.js';
import { addMobileSource, createPicture } from '../../scripts/images.js';
import { MEDIA } from '../../scripts/viewport.js';

/**
 * Promotional offer banners. Each row: image, text, disclaimer, style (width + text colour),
 * optional mobile image.
 * @param {Element} block The block element
 */
export default function decorate(block) {
  const list = document.createElement('ul');
  [...block.children].forEach((row) => {
    const [imageCell, textCell, disclaimerCell, styleCell, mobileCell] = row.children;
    const item = document.createElement('li');
    item.className = 'offers-item';
    moveInstrumentation(row, item);

    const style = styleCell
      ? [...styleCell.querySelectorAll('p')].map((p) => p.textContent).join(' ') || styleCell.textContent
      : '';
    const layout = /\bhalf\b/i.test(style) ? 'half' : 'full';
    item.classList.add(`offers-${layout}`);
    if (/\bshort\b/i.test(style)) item.classList.add('offers-short');
    if (/\bfixed-height\b/i.test(style)) item.classList.add('offers-fixed-height');
    if (/\bdark\b/i.test(style)) item.classList.add('offers-dark-text');
    if (/\bno-bg-color\b/i.test(style)) item.classList.add('no-bg-color');
    if (/\bcareers-cta-250width\b/i.test(style)) item.classList.add('careers-cta-250width');

    const img = imageCell?.querySelector('img');
    if (img) {
      const picture = createPicture(img.src, img.alt, false, [
        { media: MEDIA.desktop, width: layout === 'half' ? '1400' : '2000' },
        { width: '750' },
      ]);
      const mobileImg = mobileCell?.querySelector('img');
      const mobileSource = mobileImg && addMobileSource(picture, mobileImg, '750');
      if (mobileSource) moveInstrumentation(mobileImg, mobileSource);
      moveInstrumentation(img, picture.querySelector('img'));
      picture.classList.add('offers-image');
      item.prepend(picture);
    }

    if (textCell) {
      textCell.className = 'offers-content';
      // plain (non-bold) links are not buttonised globally; they render as white CTAs here
      textCell.querySelectorAll(':scope > p').forEach((p) => {
        const [a] = p.children;
        if (p.children.length === 1 && a.matches('a[href]:not(.button)')
          && p.textContent.trim() === a.textContent.trim()) {
          p.className = 'button-wrapper';
          a.className = 'button';
        }
      });
      const eyebrow = textCell.querySelector('p:first-child:not(.button-wrapper)');
      if (eyebrow && eyebrow.nextElementSibling?.matches('h1, h2, h3, h4')) {
        eyebrow.classList.add('offers-eyebrow');
        // the card's product ("Two-wheeler loan"): its apply link opens the form for it
        item.dataset.loanCategory = eyebrow.textContent.trim();
      }
      // several call-to-action paragraphs sit side by side
      const buttons = [...textCell.querySelectorAll(':scope > .button-wrapper')];
      if (buttons.length > 1) {
        const group = document.createElement('div');
        group.className = 'offers-buttons';
        buttons[0].before(group);
        group.append(...buttons);
      }
      item.prepend(textCell);
    }

    if (disclaimerCell?.textContent.trim()) {
      const disclaimer = document.createElement('p');
      disclaimer.className = 'offers-disclaimer';
      disclaimer.textContent = disclaimerCell.textContent.trim();
      moveInstrumentation(disclaimerCell, disclaimer);
      item.prepend(disclaimer);
    }

    list.prepend(item);
  });
  block.replaceChildren(list);
}
