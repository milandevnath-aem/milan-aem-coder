import { moveInstrumentation } from '../../scripts/scripts.js';
import {
  addMobileSource, createPicture, preloadImage, preloadWhenIdle, whenImageReady,
} from '../../scripts/images.js';
import { MEDIA } from '../../scripts/viewport.js';

let idCounter = 0;

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

/**
 * Reads a video URL from an authored cell (asset link, or plain URL text).
 * @param {Element} cell
 * @returns {string}
 */
function getVideoUrl(cell) {
  if (!cell) return '';
  const el = cell.querySelector('a[href], source[src], video[src], img[src]');
  const url = (el?.getAttribute('href') || el?.getAttribute('src') || cell.textContent).trim();
  if (!/^(https?:\/\/|\/)/.test(url)) return '';
  // a Dynamic Media (OpenAPI) ".../adobe/assets/urn:aaid:aem:<id>/play" link is a player page
  // (HTML), which a <video> cannot play: use the asset's original MP4 binary instead
  const player = url.match(/^(https:\/\/[^/]+\/adobe\/assets\/urn:aaid:aem:([0-9a-f-]+))\/play\/?(?:[?#].*)?$/i);
  return player ? `${player[1]}/original/as/${player[2]}.mp4` : url;
}

/**
 * Two stacked video layers: the next transition loads and starts on the hidden layer and is
 * only shown once it is playing, so the previous vehicle never flashes away early. The last
 * frame of a finished transition stays on screen.
 */
function createStage() {
  const element = document.createElement('div');
  element.className = 'product-tabs-stage';
  element.setAttribute('aria-hidden', 'true');
  const videos = [0, 1].map(() => {
    const video = document.createElement('video');
    video.className = 'product-tabs-video';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    element.append(video);
    return video;
  });
  let front = 0;
  // paused because the block left the viewport (not by the user or the a11y widget)
  let suspended = false;

  const load = (video, url) => {
    if (video.dataset.src === url) return;
    video.dataset.src = url;
    video.src = url;
  };

  /**
   * Resolves once the video has painted a frame. play() resolves before the first frame is
   * on screen, and showing the layer then (while the previous one is hidden) flashes black.
   * Gives up after `timeout` ms, so a stalled clip cannot block the tabs.
   */
  const framePainted = (video, timeout = 600) => new Promise((resolve) => {
    const timer = setTimeout(resolve, timeout);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    if (video.requestVideoFrameCallback) {
      video.requestVideoFrameCallback(done);
      return;
    }
    // no requestVideoFrameCallback (old browsers): first time update, then the next paint
    video.addEventListener('timeupdate', () => requestAnimationFrame(() => requestAnimationFrame(done)), { once: true });
  });

  // bring the (already started) back layer to the front
  const swap = (video) => {
    const previous = videos[front];
    front = 1 - front;
    video.classList.add('is-active');
    previous.classList.remove('is-active');
    previous.pause();
    element.classList.add('is-playing');
  };

  /** resolves true once the transition has played to its last frame */
  async function play(url) {
    const video = videos[1 - front];
    load(video, url);
    video.currentTime = 0;
    try {
      await video.play();
    } catch {
      return false;
    }
    // keep the previous layer (last frame) on screen until this one has a frame to show
    await framePainted(video);
    swap(video);

    return new Promise((resolve) => {
      const listeners = new AbortController();
      const done = (ok) => {
        listeners.abort();
        resolve(ok);
      };
      const opts = { signal: listeners.signal };
      video.addEventListener('ended', () => done(true), opts);
      video.addEventListener('error', () => done(false), opts);
      // paused from outside (e.g. "pause media"): give up so the tabs keep working
      video.addEventListener('pause', () => {
        if (video.ended) done(true);
        else if (!suspended) done(false);
      }, opts);
    });
  }

  /**
   * Shows a still frame of a video (first frame, or last frame with atEnd) without
   * animating. Starting playback briefly is the only way mobile Safari renders a frame.
   */
  async function show(url, atEnd = false) {
    const video = videos[1 - front];
    load(video, url);
    try {
      await video.play();
    } catch {
      return false;
    }
    video.pause();
    const target = atEnd ? Math.max(0, video.duration - 0.05) : 0;
    await new Promise((resolve) => {
      video.addEventListener('seeked', resolve, { once: true });
      video.currentTime = target;
    });
    await framePainted(video, 300);
    swap(video);
    return true;
  }

  return {
    element,
    play,
    show,
    prime: (url) => load(videos[1 - front], url),
    hide: () => {
      element.classList.remove('is-playing');
      videos.forEach((video) => video.pause());
    },
    pause: () => {
      suspended = true;
      videos[front].pause();
    },
    resume: () => {
      suspended = false;
      const video = videos[front];
      if (element.classList.contains('is-playing') && video.paused && !video.ended) {
        video.play().catch(() => {});
      }
    },
  };
}

/**
 * Turns an authored list item ("<a>Title</a> description") into a product card.
 * @param {HTMLLIElement} li
 * @returns {HTMLLIElement}
 */
function buildCard(li) {
  const card = document.createElement('li');
  card.className = 'product-tabs-card';
  const link = li.querySelector('a');
  const titleEl = link || li.querySelector('strong');
  const title = titleEl?.textContent.trim() || '';
  const description = li.textContent.replace(title, '').trim();

  const wrapper = document.createElement(link ? 'a' : 'div');
  wrapper.className = 'product-tabs-card-link';
  if (link) {
    wrapper.href = link.getAttribute('href');
    if (link.title && link.title !== title) wrapper.title = link.title;
  }
  wrapper.innerHTML = `
    <span class="product-tabs-card-title"></span>
    <span class="product-tabs-card-arrow" aria-hidden="true"></span>
    <span class="product-tabs-card-text"></span>`;
  wrapper.querySelector('.product-tabs-card-title').textContent = title;
  wrapper.querySelector('.product-tabs-card-text').textContent = description;
  card.append(wrapper);
  return card;
}

/** shows the panel of `tab` and hides the others */
function showPanel(tablist, tab) {
  tablist.querySelectorAll('[role="tab"]').forEach((t) => {
    document.getElementById(t.getAttribute('aria-controls')).hidden = t !== tab;
  });
}

/** marks `tab` as selected; its panel is shown separately (showPanel) */
function selectTab(tablist, tab, focus = false) {
  tablist.querySelectorAll('[role="tab"]').forEach((t) => {
    const selected = t === tab;
    t.setAttribute('aria-selected', selected);
    t.tabIndex = selected ? 0 : -1;
  });
  if (focus) tab.focus();
  tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}

/**
 * Product tabs: one row per tab with label, image, a list of product links, an optional
 * mobile image and up to three transition videos from this tab to the other tabs (in tab
 * order, skipping this tab).
 * @param {Element} block The block element
 */
export default function decorate(block) {
  idCounter += 1;
  const tablist = document.createElement('div');
  tablist.className = 'product-tabs-list';
  tablist.setAttribute('role', 'tablist');
  const panels = document.createElement('div');
  panels.className = 'product-tabs-panels';

  const rows = [...block.children];
  // per tab: transition videos to the other tabs, in tab order, skipping the tab itself
  const transitions = rows.map((row) => [...row.children].slice(4, 7).map(getVideoUrl));
  const transitionUrl = (from, to) => transitions[from]?.[to < from ? to : to - 1] || '';
  const useVideo = transitions.some((urls) => urls.some(Boolean));
  const mediaSlots = [];

  rows.forEach((row, i) => {
    const [labelCell, imageCell, productsCell, mobileCell] = row.children;
    const id = `product-tabs-${idCounter}-${i}`;

    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'product-tabs-tab';
    tab.id = `${id}-tab`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `${id}-panel`);
    tab.textContent = labelCell?.textContent.trim() || `Tab ${i + 1}`;
    tablist.append(tab);

    const panel = document.createElement('div');
    panel.className = 'product-tabs-panel';
    panel.id = `${id}-panel`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    moveInstrumentation(row, panel);

    const img = imageCell?.querySelector('img');
    if (img || useVideo) {
      const media = document.createElement('div');
      media.className = 'product-tabs-media';
      mediaSlots[i] = media;
      panel.append(media);
    }
    if (img) {
      const picture = createPicture(img.src, img.alt, false, [
        { media: MEDIA.desktop, width: '2000' },
        { width: '750' },
      ]);
      const mobileImg = mobileCell?.querySelector('img');
      const mobileSource = mobileImg && addMobileSource(picture, mobileImg, '750');
      if (mobileSource) moveInstrumentation(mobileImg, mobileSource);
      moveInstrumentation(img, picture.querySelector('img'));
      picture.classList.add('product-tabs-image');
      mediaSlots[i].append(picture);
    }

    const cards = document.createElement('ul');
    cards.className = 'product-tabs-cards';
    productsCell?.querySelectorAll('li').forEach((li) => cards.append(buildCard(li)));
    if (productsCell) moveInstrumentation(productsCell, cards);
    panel.append(cards);
    panels.append(panel);
  });

  const tabs = [...tablist.children];
  const imageOf = (i) => mediaSlots[i]?.querySelector('.product-tabs-image img');
  let active = 0;
  let onChange = () => {};
  // the latest tab switch (an older one still waiting for its image must not win)
  let switchId = 0;
  const activate = async (tab, focus = false) => {
    const index = tabs.indexOf(tab);
    switchId += 1;
    const id = switchId;
    selectTab(tablist, tab, focus);
    // without videos: keep the current panel until the new tab's image is decoded, so the
    // switch never shows an empty image box (videos handle this with their own placeholder)
    if (!useVideo && index !== active) {
      await whenImageReady(imageOf(index));
      if (id !== switchId) return;
    }
    showPanel(tablist, tab);
    if (index === active) return;
    const previous = active;
    active = index;
    onChange(previous, index);
  };

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => activate(tab));
    tab.addEventListener('keydown', (e) => {
      const keys = {
        ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1,
      };
      if (!(e.key in keys)) return;
      e.preventDefault();
      activate(tabs[(keys[e.key] + tabs.length) % tabs.length], true);
    });
  });

  block.replaceChildren(tablist, panels);
  if (tabs.length) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', i === 0);
      tab.tabIndex = i === 0 ? 0 : -1;
      panels.children[i].hidden = i !== 0;
    });
  }

  // without videos: fetch the other tabs' images once the page is idle, and right away when
  // the visitor points at or focuses a tab, so a switch rarely has to wait for the network
  if (!useVideo) {
    preloadWhenIdle(block, () => tabs.map((_, i) => imageOf(i)));
    tabs.forEach((tab, i) => {
      const prime = () => preloadImage(imageOf(i));
      tab.addEventListener('pointerenter', prime);
      tab.addEventListener('focus', prime);
    });
  }

  if (!useVideo || !tabs.length) return;

  const stage = createStage();
  mediaSlots[active].append(stage.element);
  // tab whose vehicle is on screen; the next transition starts from it
  let shown = active;
  let busy = false;
  // the video could not be shown: fall back to the tab image. The image was hidden (has-video)
  // and is lazy, so it may never have loaded: it is shown under the stage and the stage is only
  // hidden once the image is ready, so the panel never flashes empty
  const showImage = async (index) => {
    const slot = mediaSlots[index];
    slot.classList.remove('has-video');
    const img = slot.querySelector('.product-tabs-image img');
    if (img) {
      img.loading = 'eager';
      const ready = img.decode().catch(() => {});
      await Promise.race([ready, new Promise((r) => { setTimeout(r, 3000); })]);
    }
    stage.hide();
  };

  // every transition is downloaded once and kept in memory (object URL), so a tab switch
  // never waits for the network; a clip not downloaded yet plays from its URL as before
  const clips = new Map();
  const clip = (url) => clips.get(url) || url;
  const preloadClips = async () => {
    // the transitions from the vehicle on screen first: those are the next ones to play
    const urls = [...new Set([...transitions[shown], ...transitions.flat()].filter(Boolean))];
    // one at a time, so the clip needed soonest is not slowed down by the others
    // eslint-disable-next-line no-restricted-syntax
    for (const url of urls) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const resp = await fetch(url);
        // eslint-disable-next-line no-await-in-loop
        if (resp.ok) clips.set(url, URL.createObjectURL(await resp.blob()));
      } catch {
        // not kept: that clip keeps playing from its URL
      }
    }
  };
  // start once the page has loaded and the block is close to the screen; skipped when the
  // visitor asked to save data
  if (!navigator.connection?.saveData) {
    const nearObserver = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      nearObserver.disconnect();
      const start = () => setTimeout(preloadClips, 0);
      if (document.readyState === 'complete') start();
      else window.addEventListener('load', start, { once: true });
    }, { rootMargin: '600px 0px' });
    nearObserver.observe(block);
  }

  // one transition at a time; clicks during a transition queue the latest tab
  const next = async () => {
    if (busy || shown === active) return;
    const to = active;
    const url = clip(transitionUrl(shown, to));
    busy = true;
    let ok = false;
    // hide the tab image so only the video (not the destination still) is seen
    if (url) mediaSlots[to].classList.add('has-video');
    // while the clip loads nothing would be on screen (black): keep the picture of the vehicle
    // that is shown now as a placeholder, removed once the video is visible (or failed)
    let placeholder;
    const source = mediaSlots[shown].querySelector('.product-tabs-image');
    if (url && source && !stage.element.classList.contains('is-playing')) {
      placeholder = source.cloneNode(true);
      placeholder.classList.replace('product-tabs-image', 'product-tabs-placeholder');
      placeholder.querySelectorAll('[data-aue-prop], [data-aue-resource]').forEach((el) => {
        el.removeAttribute('data-aue-prop');
        el.removeAttribute('data-aue-resource');
      });
      mediaSlots[to].append(placeholder);
    }
    // reduced motion: jump straight to the transition's last frame
    if (url) ok = REDUCED_MOTION.matches ? await stage.show(url, true) : await stage.play(url);
    // the placeholder stays until the fallback image is ready
    if (!ok) await showImage(to);
    placeholder?.remove();
    busy = false;
    shown = to;
    next();
  };

  onChange = (previous, index) => {
    mediaSlots[index].append(stage.element);
    next();
  };

  // start loading the likely transition as soon as the user points at or focuses a tab
  tabs.forEach((tab, i) => {
    const prime = () => {
      const url = !busy && i !== shown && transitionUrl(shown, i);
      if (url) stage.prime(clip(url));
    };
    tab.addEventListener('pointerenter', prime);
    tab.addEventListener('focus', prime);
  });

  // pause a running transition while the block is off screen
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) stage.resume();
    else stage.pause();
  }, { threshold: 0.25 }).observe(block);
}
