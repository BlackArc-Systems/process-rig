import { films as catalog } from './film-data.js';

const sidebar = ['Overview', 'Threads', 'Blueprint', 'Worker Chat', 'Factory', 'Metrics', 'Evaluation'];

function rowsMarkup(rows) {
  return rows ? `<ul class="film-rows">${rows.map((row) => `<li${/^\+|^✓/.test(row) ? ' data-good' : /^!|^−/.test(row) ? ' data-warn' : ''}>${row}</li>`).join('')}</ul>` : '';
}

function tabsMarkup(tabs) {
  return tabs ? `<div class="film-tabs">${tabs.map((tab, i) => `<span${i === 1 ? ' data-chosen' : ''}>${tab}</span>`).join('')}</div>` : '';
}

function overlayMarkup(overlay) {
  if (!overlay) return '';
  return `<div class="film-scrim">
    <section class="film-overlay" aria-label="${overlay.title} preview">
      <header><div><small>${overlay.meta}</small><strong>${overlay.title}</strong></div><span aria-hidden="true">×</span></header>
      <div class="film-overlay-body">
        ${tabsMarkup(overlay.tabs)}
        ${rowsMarkup(overlay.rows || overlay.fields)}
        ${overlay.code ? `<pre><code>${overlay.code}</code></pre>` : ''}
      </div>
      ${overlay.button ? `<footer><span class="film-overlay-action">${overlay.button}</span></footer>` : ''}
    </section>
  </div>`;
}

function stageMarkup(frame) {
  const tag = frame.badge ? `<span class="film-badge">${frame.badge}</span>` : '';
  const file = frame.file ? `<p class="film-file"><span aria-hidden="true">▤</span> ${frame.file}</p>` : '';
  const graph = frame.graph ? `<div class="film-graph${frame.graph.length > 4 ? ' film-graph-nested' : ''}" aria-label="Blueprint stages">${frame.graph.map((node, i) => `<span${frame.active.includes(i) ? ' data-active' : ''}>${node}</span>`).join('')}</div>${frame.rework ? '<p class="film-rework">↶ Reviewer → Build · Rework required</p>' : ''}` : '';
  const chat = frame.chat ? `<div class="film-chat">${frame.chat.map((message, i) => `<p><strong>${i % 2 ? 'Rivet' : 'You'}</strong>${message}</p>`).join('')}</div>` : '';
  const input = frame.input ? '<div class="film-input"><span></span><i aria-hidden="true"></i></div>' : '';
  const hint = frame.label ? `<p class="film-hint">${frame.label}</p>` : '';
  const button = frame.button ? `<span class="film-pretend-button">${frame.button}</span>` : '';
  const options = frame.select ? `<div class="film-options"><strong>${frame.select[0]}</strong>${frame.select.slice(1).map((option) => `<span>${option}</span>`).join('')}</div>` : '';
  const filters = frame.filters ? `<div class="film-filters">${frame.filters.map((filter) => `<span>${filter} <i aria-hidden="true">⌄</i></span>`).join('')}</div>` : '';
  const stats = frame.stats ? `<div class="film-stats">${frame.stats.map(([value, label]) => `<span><strong>${value}</strong><small>${label}</small></span>`).join('')}</div>` : '';
  const bars = frame.bars ? `<ul class="film-bars">${frame.bars.map(([label, count, total]) => `<li><span>${label}</span><i style="--measure:${count / total}" aria-hidden="true"></i><strong>${count}</strong></li>`).join('')}</ul>` : '';
  const table = frame.table ? `<table class="film-table"><thead><tr>${frame.table[0].map((entry) => `<th scope="col">${entry}</th>`).join('')}</tr></thead><tbody>${frame.table.slice(1).map((row) => `<tr>${row.map((entry) => `<td>${entry}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '';
  const toast = frame.toast ? `<p class="film-toast">✓ ${frame.toast}</p>` : '';
  return `<div class="film-heading">${tag}<strong>${frame.title}</strong></div>${tabsMarkup(frame.tabs)}${file}${options}${filters}${stats}${bars}${table}${rowsMarkup(frame.rows)}${graph}${chat}${input}${hint}${button}${toast}${overlayMarkup(frame.overlay)}`;
}

function installFilm(root) {
  const story = root.closest('[data-scroll-story]');
  const chapters = story ? [...story.querySelectorAll('[data-chapter]')] : [];
  const films = chapters.length ? chapters.map((chapter) => catalog.find((film) => film.id === chapter.dataset.chapter)) : catalog;
  root.innerHTML = `
    <nav class="film-select" aria-label="Workspace animation">
      ${films.map(({ id, name }) => `<button type="button" data-film="${id}" aria-pressed="false">${name}</button>`).join('')}
    </nav>
    <div class="film-window">
      <div class="film-rail" aria-hidden="true">
        <strong><i></i> ProcessRig</strong>
        ${sidebar.map((name) => `<span data-page="${name}">${name}</span>`).join('')}
      </div>
      <div class="film-view">
        <div class="film-topline"><span></span><span>Demo mode</span></div>
        <div class="film-content"></div>
        <svg class="film-pointer" viewBox="0 0 22 24" aria-hidden="true"><path d="M2 2v17l5-4 4 7 4-2-4-7 6-1Z" fill="white" stroke="#0c365e" stroke-width="2" stroke-linejoin="round"/></svg>
      </div>
    </div>
    <div class="floor-footer">
      <p class="film-description"></p>
      <button class="motion-control" type="button" data-film-toggle aria-label="Pause workspace animation">Pause</button>
    </div>`;

  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const buttons = [...root.querySelectorAll('[data-film]')];
  const pages = [...root.querySelectorAll('[data-page]')];
  const content = root.querySelector('.film-content');
  const view = root.querySelector('.film-view');
  const crumb = root.querySelector('.film-topline span');
  const description = root.querySelector('.film-description');
  const pointer = root.querySelector('.film-pointer');
  const pause = root.querySelector('[data-film-toggle]');
  const sticky = matchMedia('(min-width: 861px), (min-height: 660px)');
  let selection = 0;
  let frameId = -1;
  let time = 0;
  let play = !motion.matches;
  let visible = true;
  let automatic = true;
  let last = 0;
  let request = 0;
  let scrollRequest = 0;
  let storyVisible = false;
  let typed = '';

  const followsScroll = () => chapters.length > 0 && sticky.matches;

  function showPage(name) {
    pages.forEach((page) => page.toggleAttribute('data-active', page.dataset.page === name));
    crumb.textContent = 'Workspace / ' + name;
  }

  function renderFilm() {
    const film = films[selection];
    buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === selection)));
    chapters.forEach((chapter) => chapter.toggleAttribute('data-current', chapter.dataset.chapter === film.id));
    description.textContent = film.description;
    frameId = -1;
    time = play ? 0 : film.frames.at(-1).at;
    draw();
  }

  function draw() {
    const film = films[selection];
    const index = film.frames.findLastIndex(({ at }) => time >= at);
    const frame = film.frames[index];
    if (frameId !== index) {
      content.innerHTML = stageMarkup(frame);
      showPage(frame.page || film.page);
      frameId = index;
      typed = '';
      pointTo(frame);
      pointer.classList.remove('film-click');
      if (play) {
        requestAnimationFrame(() => pointer.classList.add('film-click'));
      }
    }
    if (frame.input) {
      const value = play && !motion.matches ? frame.input.slice(0, Math.floor((time - frame.at) * 30)) : frame.input;
      if (value !== typed) {
        typed = value;
        content.querySelector('.film-input span').textContent = value;
      }
    }
  }

  function pointTo(frame) {
    const target = frame.target && content.querySelector(frame.target);
    let [x, y] = frame.cursor;
    if (target && view.clientWidth && view.clientHeight) {
      const bounds = target.getBoundingClientRect();
      const surface = view.getBoundingClientRect();
      x = (bounds.right - surface.left - 11) / view.clientWidth * 100;
      y = (bounds.top - surface.top + bounds.height / 2) / view.clientHeight * 100;
    }
    pointer.style.setProperty('--cursor-x', Math.min(93, x) + '%');
    pointer.style.setProperty('--cursor-y', Math.min(93, y) + '%');
  }

  function tick(now) {
    if (last) time += Math.min(.06, (now - last) / 1000);
    last = now;
    if (time >= films[selection].duration) {
      if (automatic && !followsScroll()) selection = (selection + 1) % films.length;
      renderFilm();
    } else {
      draw();
    }
    request = requestAnimationFrame(tick);
  }

  function update() {
    cancelAnimationFrame(request);
    last = 0;
    pause.textContent = play ? 'Pause' : 'Play';
    pause.setAttribute('aria-label', play ? 'Pause workspace animation' : 'Play workspace animation');
    root.toggleAttribute('data-paused', !play);
    if (play && visible && !document.hidden) request = requestAnimationFrame(tick);
  }

  function syncChapter() {
    scrollRequest = 0;
    if (!storyVisible || !followsScroll()) return;
    const line = innerWidth <= 860
      ? Math.min(innerHeight - 58, root.offsetHeight + 55)
      : innerHeight * .56;
    const chapter = chapters.findLast((item) => item.getBoundingClientRect().top <= line) || chapters[0];
    const next = films.findIndex(({ id }) => id === chapter.dataset.chapter);
    if (next >= 0 && next !== selection) {
      selection = next;
      renderFilm();
      update();
    }
  }

  function scheduleChapter() {
    if (!scrollRequest && storyVisible && followsScroll()) {
      scrollRequest = requestAnimationFrame(syncChapter);
    }
  }

  buttons.forEach((button, index) => button.addEventListener('click', () => {
    if (followsScroll()) {
      chapters.find(({ dataset }) => dataset.chapter === films[index].id)?.scrollIntoView({
        block: innerWidth <= 860 ? 'end' : 'center',
        behavior: 'instant',
      });
    } else {
      automatic = false;
    }
    selection = index;
    renderFilm();
    update();
  }));
  pause.addEventListener('click', () => { play = !play; update(); });
  motion.addEventListener('change', () => {
    play = !motion.matches;
    renderFilm();
    update();
  });
  document.addEventListener('visibilitychange', update);
  if (story) {
    new IntersectionObserver(([entry]) => {
      storyVisible = entry.isIntersecting;
      scheduleChapter();
    }).observe(story);
    window.addEventListener('scroll', scheduleChapter, { passive: true });
    window.addEventListener('resize', scheduleChapter, { passive: true });
    sticky.addEventListener('change', scheduleChapter);
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(root.querySelector('.film-window'));
  new ResizeObserver(() => {
    if (frameId >= 0) pointTo(films[selection].frames[frameId]);
  }).observe(view);
  renderFilm();
  update();
}

export function initScreenFilms() {
  document.querySelectorAll('[data-screen-film]').forEach(installFilm);
}
