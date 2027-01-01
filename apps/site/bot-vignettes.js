import { bot } from './bot-floor.js';

const plumb = { x: 0, name: 'Plumb', color: '#69a0f2', kind: 'scan' };
const rivet = { x: 0, name: 'Rivet', color: '#0868dd', kind: 'build' };
const gauge = { x: 0, name: 'Gauge', color: '#795cf1', kind: 'check' };
const ledger = { x: 0, name: 'Ledger', color: '#7254d5', kind: 'check' };
const folio = { x: 0, name: 'Folio', color: '#259b9b', kind: 'ship' };

const vignettes = {
  branches: {
    duration: 10.4,
    tracks: '<path d="M31 133H178L236 90H402L463 133H589M178 133l58 38h166l61-38" />',
    bots: [
      [rivet, [[0, 75, 132], [1.6, 151, 132], [2.95, 136, 132], [8, 136, 132]]],
      [gauge, [[0, 306, 83], [2.15, 306, 83], [3.6, 344, 83], [6.2, 355, 83]]],
      [plumb, [[0, 315, 174], [2.15, 315, 174], [3.9, 278, 174], [6.3, 300, 174]]],
      [folio, [[0, 523, 130], [6.35, 523, 130], [7.8, 470, 130], [9.25, 535, 130]]],
    ],
    items: [
      ['', [[0, 35, 129, 0], [.25, 54, 129], [1.85, 177, 129], [2.15, 177, 129, 0]]],
      ['✓', [[0, 177, 129, 0], [2, 177, 129], [3.6, 284, 86], [5.65, 363, 86], [7, 463, 129], [7.3, 463, 129, 0]]],
      ['✓', [[0, 177, 129, 0], [2, 177, 129], [3.7, 253, 168], [5.3, 355, 168], [7, 463, 129], [7.3, 463, 129, 0]]],
      ['✓', [[0, 463, 129, 0], [7.2, 463, 129], [9.1, 570, 129], [9.9, 570, 129, 0]]],
    ],
    states: [[0, 'Rivet hands off the patch.'], [2, 'Tests and the requirements check run at the same time.'], [7, 'The branches rejoin. Folio takes both results.']],
    labels: ['Rivet · Build', 'Gauge · Tests', 'Plumb · Requirements', 'Folio · Join'],
  },
  crew: {
    duration: 11.4,
    view: '0 -40 620 285',
    tracks: '<path d="M24 61h83L459 181h128M348 25l-94 86" />',
    structure: '<path d="M15 35h116l346 122h118M17 86h73l350 118h149M354 20l-99 83" fill="none" stroke="#9fbcdd" stroke-dasharray="2 7" opacity=".65"/><path d="M97 48l21 7m-16 8 20 8m120 43 20 7m167 48 20 7m13 12 22 0" stroke="#69a0d9" stroke-width="2" opacity=".65"/>',
    bots: [
      [plumb, [[0, 81, 57], [1.9, 142, 73], [3.05, 110, 60], [8.85, 103, 59], [11.4, 81, 57]]],
      [ledger, [[0, 348, 24, 0], [2, 348, 24, 0], [3.65, 268, 106], [4.7, 231, 100], [6.05, 289, 124], [7.2, 401, 160], [9.12, 302, 129], [11.4, 348, 24, 0]]],
      [folio, [[0, 537, 177], [6.15, 537, 177], [7.8, 448, 172], [9.4, 536, 177], [11.4, 537, 177]]],
    ],
    items: [
      ['$', [[0, 35, 58], [2.1, 128, 65], [3.85, 210, 93], [5.45, 286, 117], [5.88, 286, 117, 0]]],
      ['✓', [[0, 286, 117, 0], [5.9, 286, 117], [7.6, 428, 165], [9.45, 565, 178], [10.1, 565, 178, 0]]],
      ['', [[0, 20, 57, 0], [7.4, 20, 57, 0], [8.2, 49, 57, .68], [10.3, 139, 68, .68], [11.4, 157, 76, 0]]],
    ],
    states: [[0, 'Plumb sends a draft quote for a cost check.'], [2.5, 'Ledger, a custom worker, joins to check the cost.'], [6.1, 'Ledger hands the checked quote to Folio.']],
    labels: ['Plumb · Draft', 'Ledger · Custom cost reviewer', 'Folio · Handoff'],
  },
  scores: {
    duration: 10.8,
    tracks: '<path d="M35 132H161L236 94H385L459 132H585M161 132l75 39h149l74-39" />',
    bots: [
      [rivet, [[0, 96, 128], [1.8, 133, 128], [3.2, 93, 128]]],
      [gauge, [[0, 311, 122], [2.8, 311, 122], [4, 324, 107], [5.7, 334, 148], [7, 345, 118]]],
      [folio, [[0, 531, 126], [6.25, 531, 126], [7.65, 460, 126], [9.5, 520, 126]]],
    ],
    items: [
      ['A', [[0, 45, 125], [1.75, 158, 126], [3.3, 272, 92], [5.3, 377, 92], [6.85, 455, 125, 0]]],
      ['B', [[0, 54, 139, 0], [1.25, 77, 130], [2.85, 160, 130], [4.5, 299, 166], [6.1, 380, 166], [7.2, 455, 125, 0]]],
      ['✓', [[0, 450, 125, 0], [7, 450, 125], [9.3, 567, 125], [10, 567, 125, 0]]],
    ],
    states: [[0, 'Send a baseline and a revised configuration through the same tasks.'], [3.5, 'Gauge applies the same rubric to both sets of evidence.'], [7.1, 'Folio brings back the comparison.']],
    labels: ['Rivet · Two configurations', 'Gauge · Same rubric', 'Folio · Comparison'],
  },
};

function interpolate(keys, time) {
  const right = keys.findIndex(([at]) => at > time);
  if (right < 0) return keys.at(-1).slice(1);
  if (!right) return keys[0].slice(1);
  const [start, x, y, alpha = 1] = keys[right - 1];
  const [end, nx, ny, nextAlpha = 1] = keys[right];
  const p = (time - start) / (end - start);
  const t = p * p * (3 - 2 * p);
  return [x + (nx - x) * t, y + (ny - y) * t, alpha + (nextAlpha - alpha) * t];
}

function renderVignette(root, scene) {
  root.innerHTML = `
    <svg viewBox="${scene.view || '0 -32 620 227'}" class="vignette-floor" aria-hidden="true">
      ${scene.structure || ''}
      <g fill="none" stroke="#abc2dc" stroke-width="8" stroke-linecap="round" stroke-linejoin="round">${scene.tracks}</g>
      <g fill="none" stroke="#e9f2fc" stroke-width="3" stroke-dasharray="3 8" stroke-linecap="round" stroke-linejoin="round">${scene.tracks}</g>
      ${scene.bots.map(([worker]) => `<g class="vignette-worker">${bot(worker).replace('translate(0 155)', 'scale(.76)')}</g>`).join('')}
      ${scene.items.map(([mark]) => `<g class="vignette-item"><path d="M-13 -22h17l9 8v14h-26z" fill="#fff" stroke="#2c5b8a" stroke-width="1.7"/><path d="M4 -22v8h9" fill="#e3f0ff" stroke="#2c5b8a" stroke-width="1.2"/><text x="-6" y="-5" fill="#12745e" font-size="12" font-weight="700">${mark}</text></g>`).join('')}
    </svg>
    <p class="vignette-names">${scene.labels.map((label) => `<span>${label}</span>`).join('')}</p>
    <div class="floor-footer"><p class="floor-caption"></p><button class="motion-control" type="button">Pause</button></div>`;

  const workers = [...root.querySelectorAll('.vignette-worker')];
  const items = [...root.querySelectorAll('.vignette-item')];
  const button = root.querySelector('button');
  const caption = root.querySelector('.floor-caption');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let playing = !motion.matches;
  let elapsed = playing ? 0 : scene.duration * .66;
  let visible = false;
  let frame = 0;
  let prior = 0;

  function paint() {
    workers.forEach((node, index) => {
      const [x, y, alpha = 1] = interpolate(scene.bots[index][1], elapsed);
      const bounce = motion.matches ? 0 : 3 * Math.sin(elapsed * 5 + index * 2);
      node.setAttribute('transform', `translate(${x} ${y + bounce})`);
      node.setAttribute('opacity', alpha);
      const eyes = node.querySelector('.bot-eyes');
      const blink = (elapsed + index * .43) % 3 > 2.88;
      eyes.setAttribute('transform', blink ? 'translate(0 -44) scale(1 .1)' : '');
    });
    items.forEach((node, index) => {
      const [x, y, alpha = 1] = interpolate(scene.items[index][1], elapsed);
      node.setAttribute('transform', `translate(${x} ${y})`);
      node.setAttribute('opacity', alpha);
    });
    const label = scene.states.findLast(([start]) => elapsed >= start)[1];
    if (caption.textContent !== label) caption.textContent = label;
  }

  function tick(now) {
    if (prior) elapsed = (elapsed + Math.min(.05, (now - prior) / 1000)) % scene.duration;
    prior = now;
    paint();
    frame = requestAnimationFrame(tick);
  }

  function update() {
    cancelAnimationFrame(frame);
    prior = 0;
    button.textContent = playing ? 'Pause' : 'Play';
    button.setAttribute('aria-label', (playing ? 'Pause ' : 'Play ') + root.dataset.botVignette + ' animation');
    paint();
    if (visible && playing && !document.hidden) frame = requestAnimationFrame(tick);
  }

  button.addEventListener('click', () => { playing = !playing; update(); });
  motion.addEventListener('change', () => {
    playing = !motion.matches;
    if (!playing) elapsed = scene.duration * .66;
    update();
  });
  document.addEventListener('visibilitychange', update);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(root.querySelector('svg'));
  update();
}

export function initBotVignettes() {
  document.querySelectorAll('[data-bot-vignette]').forEach((root) => renderVignette(root, vignettes[root.dataset.botVignette]));
}
