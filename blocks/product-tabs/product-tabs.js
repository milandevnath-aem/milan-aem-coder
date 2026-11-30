import { moveInstrumentation } from '../../scripts/scripts.js';
import { addMobileSource, createPicture } from '../../scripts/images.js';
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
  const el = cell.querySelector('a[href], source[src], video[src]');
  const url = (el?.getAttribute('href') || el?.getAttribute('src') || cell.textContent).trim();
  return /^(https?:\/\/|\/)/.test(url) ? url : '';
}

/**
 * Two stacked video layers: the next clip loads and starts on the hidden layer and is only
 * shown once it is playing, so switching clips never flashes an empty frame.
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
  let controller;

  const load = (video, url) => {
    if (video.dataset.src === url) return;
    video.dataset.src = url;
    video.src = url;
  };

  const hide = () => {
    element.classList.remove('is-playing');
    videos.forEach((video) => video.pause());
  };

  // resolves true when the clip played to its end (or started, for loops)
  async function playClip(clip, preloadUrl, signal) {
    const video = videos[1 - front];
    load(video, clip.url);
    video.loop = !!clip.loop;
    video.currentTime = 0;
    try {
      await video.play();
    } catch {
      return false;
    }
    if (signal.aborted) return false;

    const previous = videos[front];
    front = 1 - front;
    video.classList.add('is-active');
    previous.classList.remove('is-active');
    previous.pause();
    element.classList.add('is-playing');
    clip.onStart?.();
    if (preloadUrl) load(previous, preloadUrl);
    if (clip.loop) return true;

    return new Promise((resolve) => {
      const listeners = new AbortController();
      const done = (ok) => {
        listeners.abort();
        resolve(ok);
      };
      const opts = { signal: listeners.signal };
      video.addEventListener('ended', () => done(true), opts);
      video.addEventListener('error', () => done(false), opts);
      signal.addEventListener('abort', () => done(false), opts);
    });
  }

  /**
   * Plays the clips one after another; a new call cancels the running sequence.
   * @param {{url: string, loop?: boolean, exit?: boolean, onStart?: Function}[]} clips
   */
  function run(clips) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    let shown = false;
    const step = async (i) => {
      if (i >= clips.length || signal.aborted) return;
      const ok = await playClip(clips[i], clips[i + 1]?.url || clips[i].preload, signal);
      if (ok && !clips[i].exit) shown = true;
      await step(i + 1);
    };
    // nothing of the new tab could play: reveal its image again
    return step(0).then(() => {
      if (!signal.aborted && !shown) hide();
    });
  }

  return {
    element,
    run,
    isPlaying: () => element.classList.contains('is-playing'),
    currentUrl: () => videos[front].dataset.src,
    cancel: () => controller?.abort(),
    pause: () => videos[front].pause(),
    resume: () => {
      const video = videos[front];
      if (element.classList.contains('is-playing') && !video.ended) video.play().catch(() => {});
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

function selectTab(tablist, tab, focus = false) {
  tablist.querySelectorAll('[role="tab"]').forEach((t) => {
    const selected = t === tab;
    t.setAttribute('aria-selected', selected);
    t.tabIndex = selected ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !selected;
  });
  if (focus) tab.focus();
  tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}

/**
 * Product tabs: one row per tab with label, image, a list of product links, an optional
 * mobile image and optional enter / idle (loop) / exit videos.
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
  const tabVideos = rows.map((row) => {
    const [enter, idle, exit] = [...row.children].slice(4, 7).map(getVideoUrl);
    return { enter, idle, exit };
  });
  const useVideo = !REDUCED_MOTION.matches
    && tabVideos.some(({ enter, idle }) => enter || idle);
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
  let active = 0;
  let onChange = () => {};
  const activate = (tab, focus = false) => {
    const index = tabs.indexOf(tab);
    selectTab(tablist, tab, focus);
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

  if (!useVideo || !tabs.length) return;

  const stage = createStage();
  mediaSlots[active].append(stage.element);
  let inView = false;
  let started = false;
  // tab whose vehicle is currently on screen (its exit video is the next to play)
  let shownTab = null;

  const enterClips = (index) => {
    const { enter, idle, exit } = tabVideos[index];
    const onStart = () => { shownTab = index; };
    return [
      enter && { url: enter, onStart, preload: idle || exit },
      idle && {
        url: idle, loop: true, onStart, preload: exit,
      },
    ].filter(Boolean);
  };

  const play = (index) => {
    started = true;
    stage.run(enterClips(index));
  };

  onChange = (previous, index) => {
    mediaSlots[index].append(stage.element);
    if (!inView && !started) return;
    started = true;
    if (shownTab === index) {
      // switched back before the exit started: drop the queued clips, keep this vehicle
      const { idle, exit } = tabVideos[index];
      if (idle && stage.currentUrl() !== idle) {
        stage.run([{ url: idle, loop: true, preload: exit }]);
      } else {
        stage.cancel();
      }
      return;
    }
    const exit = shownTab !== null && stage.isPlaying() && tabVideos[shownTab].exit;
    const clips = enterClips(index);
    if (exit) clips.unshift({ url: exit, exit: true, onStart: () => { shownTab = null; } });
    stage.run(clips);
  };

  new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    if (!inView) stage.pause();
    else if (!started) play(active);
    else stage.resume();
  }, { threshold: 0.25 }).observe(block);
}
