const stations = [
  { x: 106, name: 'Plumb', job: 'Draft', color: '#69a0f2', kind: 'scan' },
  { x: 271, name: 'Rivet', job: 'Build', color: '#0868dd', kind: 'build' },
  { x: 441, name: 'Gauge', job: 'Check', color: '#795cf1', kind: 'check' },
  { x: 610, name: 'Folio', job: 'Handoff', color: '#259b9b', kind: 'ship' },
];

const frames = [
  { start: 0, end: 2.2, x: [67, 112], shot: 'Plumb scans the incoming request.', actor: 0, mark: '' },
  { start: 2.2, end: 4.9, x: [112, 163], shot: 'The draft waits for an operator’s approval.', actor: -1, mark: 'spec', gate: true },
  { start: 4.9, end: 7, x: [163, 272], shot: 'The operator approves. Rivet builds the change.', actor: 1, mark: 'spec' },
  { start: 7, end: 9, x: [272, 442], shot: 'Gauge catches a missing test case.', actor: 2, mark: 'patch' },
  { start: 9, end: 11, x: [442, 272], shot: 'Rivet repairs the change and adds a check.', actor: 1, mark: 'issue' },
  { start: 11, end: 13.1, x: [272, 442], shot: 'Gauge rechecks the repaired patch.', actor: 2, mark: 'patch' },
  { start: 13.1, end: 15.2, x: [442, 634], shot: 'Folio packages the verified draft PR.', actor: 3, mark: 'pass' },
  { start: 15.2, end: 17, x: [634, 697], shot: 'The next request is already on the belt.', actor: 3, mark: 'done' },
];

export function bot({ x, name, color, kind }) {
  const tall = kind === 'scan' ? -12 : kind === 'ship' ? 9 : 0;
  const cap = {
    scan: '<path d="M22 -88v-12m-5 0h10" stroke="#173959" stroke-width="3"/><circle cx="22" cy="-104" r="4" fill="#78b4ff"/>',
    build: '<path d="M-22 -81H21v8h-43Z" fill="#78bbff"/><path d="M-17 -75h11m5 0h15" stroke="#123764" stroke-width="2"/>',
    check: '<path d="M-18 -85h36l-5 9h-26Z" fill="#b9aaff"/><circle cx="0" cy="-82" r="3" fill="#f5efff"/>',
    ship: '<path d="M-31 -52h-9v-19h9m62 19h9v-19h-9" fill="#75d3ce" stroke="#134e60" stroke-width="2.5"/>',
  }[kind];
  return `<g class="floor-bot" data-kind="${kind}" transform="translate(${x} 155)">
    <ellipse class="bot-shadow" cx="0" cy="5" rx="39" ry="7" fill="#07294a" opacity=".12"/>
    <g class="bot-body" transform="translate(0 ${tall})">
      <rect x="-31" y="-17" width="62" height="19" rx="8" fill="#183956"/>
      <circle cx="-18" cy="-8" r="5" fill="#5a7695"/><circle cx="18" cy="-8" r="5" fill="#5a7695"/>
      <path d="M-28 -22v-42l12 -12h38l12 12v42l-9 8h-44Z" fill="#113958"/>
      <path d="M-32 -23v-42l11 -12h41l11 12v42l-8 7h-47Z" fill="${color}" stroke="#183956" stroke-width="2.4"/>
      <path d="M-31 -61l11 -14h39l11 14Z" fill="#fff" opacity=".33"/>
      <rect x="-21" y="-59" width="42" height="23" rx="7" fill="#082a4b"/>
      <g class="bot-eyes" fill="#ecf6ff"><rect x="-12" y="-52" width="6" height="8" rx="2"/><rect x="6" y="-52" width="6" height="8" rx="2"/></g>
      <path d="M-12 -27H1m4 0h7" stroke="#def4ff" stroke-width="2.3" opacity=".8" stroke-linecap="round"/>
      ${cap}
      <g class="bot-tool">
        <path d="M28 -28h14v11h-14" fill="#d6e8fc" stroke="#173959" stroke-width="2"/>
        <path d="M42 -25h6v5h-6" fill="#8cb7e3" stroke="#173959" stroke-width="1.6"/>
      </g>
    </g>
    <title>${name}</title>
  </g>`;
}

function installFloor(root) {
  root.innerHTML = `
    <svg class="bot-floor" viewBox="0 0 720 213" aria-hidden="true">
      <path d="M22 158H697l-13 23H37Z" fill="#e7eef7" stroke="#b4c9e1"/>
      <path d="M37 181h647v8H37Z" fill="#cbd9eb"/>
      <path d="M23 157H697" stroke="#8aabce" stroke-width="2"/>
      <path class="belt-roller" d="M39 170h642" stroke="#a7bfd9" stroke-width="8" stroke-dasharray="2 12"/>
      <path d="M37 182H684" stroke="#006de9" stroke-width="2" opacity=".7"/>
      <g class="floor-gate" transform="translate(194 159)">
        <path d="M-7 4v-73h14v73Z" fill="#d6e8fc" stroke="#254a70" stroke-width="2"/>
        <path d="M-11 -70h22v-18h-22Z" fill="#235585"/>
        <circle class="floor-gate-light" cx="0" cy="-79" r="4" fill="#9ebcdb"/>
        <path class="floor-gate-beam" d="M0 -31h-27" stroke="#5385bb" stroke-width="7" stroke-linecap="round"/>
      </g>
      ${stations.map((station) => bot(station)).join('')}
      <g class="floor-packet">
        <path d="M-19 -34h28l11 10v24h-39Z" fill="#fdfdff" stroke="#254a70" stroke-width="2.25" stroke-linejoin="round"/>
        <path d="M9 -34v11h11" fill="#b6d9ff" stroke="#254a70" stroke-width="1.75" stroke-linejoin="round"/>
        <path class="packet-lines" d="M-12 -22H2m-14 6h22m-22 6H5" stroke="#3382de" stroke-width="2.4" stroke-linecap="round"/>
        <path class="packet-check" d="M-10 -16l7 6 13-15" stroke="#138271" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        <path class="packet-alert" d="M0 -25v9m0 5v1" stroke="#a6530c" stroke-width="4" stroke-linecap="round"/>
      </g>
      <g class="tool-flash" stroke="#0073fe" stroke-width="2.5" stroke-linecap="round">
        <path d="M0 -8v-5m8 13h5m-21 0h-5m19 -6 3-4m-15 4-3-4"/>
      </g>
    </svg>
    <div class="bot-names" aria-hidden="true">${stations.map(({ name, job }) => `<span><strong>${name}</strong><small>${job}</small></span>`).join('')}</div>
    <div class="floor-footer">
      <p class="floor-caption"></p>
      <button type="button" class="motion-control" aria-label="Pause factory animation">Pause</button>
    </div>`;

  const svg = root.querySelector('svg');
  const packet = root.querySelector('.floor-packet');
  const bots = [...root.querySelectorAll('.floor-bot')];
  const roller = root.querySelector('.belt-roller');
  const flash = root.querySelector('.tool-flash');
  const gateLight = root.querySelector('.floor-gate-light');
  const gateBeam = root.querySelector('.floor-gate-beam');
  const caption = root.querySelector('.floor-caption');
  const button = root.querySelector('button');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let time = motion.matches ? 14.5 : 0;
  let active = !motion.matches;
  let visible = true;
  let previous = 0;
  let id = 0;

  function draw() {
    const frame = frames.find((item) => time < item.end) || frames.at(-1);
    const ratio = (time - frame.start) / (frame.end - frame.start);
    const slide = Math.min(1, ratio / .71);
    const position = frame.x[0] + (frame.x[1] - frame.x[0]) * slide ** 2 * (3 - 2 * slide);
    const reaches = ratio > .56 && ratio < .94;
    const blink = time % 2.8;
    const opens = Math.max(0, Math.min(1, (time - 4.9) / .29));
    gateLight.setAttribute('fill', opens ? '#70d7b9' : frame.gate ? '#f6ad58' : '#9ebcdb');
    gateBeam.setAttribute('transform', `rotate(${90 * opens} 0 -31)`);
    bots.forEach((bot, index) => {
      const own = stations[index];
      const working = frame.actor === index && reaches;
      const lift = working ? Math.sin((ratio - .56) * Math.PI / .38) : 0;
      bot.setAttribute('transform', `translate(${own.x + (position > own.x ? 1 : -1) * lift * 11} ${157 + Math.sin(time * 3 + index) * 2 - lift * 9})`);
      bot.querySelector('.bot-eyes').setAttribute('transform', `translate(${position > own.x ? 2 : -2} 0) ${blink > 2.68 ? 'translate(0 -44) scale(1 .1)' : ''}`);
      const tool = bot.querySelector('.bot-tool');
      tool.setAttribute('transform', `translate(${position < own.x ? -14 * lift : 14 * lift} ${9 * lift}) rotate(${lift * 18} 28 -28)`);
    });

    roller.setAttribute('stroke-dashoffset', String(-position % 14));
    packet.setAttribute('transform', `translate(${position} ${170 - (reaches ? Math.sin((ratio - .56) * Math.PI / .38) * 6 : 0)})`);
    packet.setAttribute('data-mark', frame.mark);
    packet.setAttribute('opacity', String(frame === frames.at(-1) ? 1 - Math.max(0, ratio - .71) / .29 : 1));
    const pulses = frame.actor === 1 ? 14 : 7;
    const signal = reaches && !frame.gate ? .4 + .6 * Math.abs(Math.sin((ratio - .56) * Math.PI * pulses)) : 0;
    flash.setAttribute('transform', `translate(${position} 133) scale(${signal})`);
    flash.setAttribute('stroke', frame.mark === 'issue' ? '#bb6819' : frame.mark === 'pass' ? '#138271' : '#0073fe');
    if (caption.textContent !== frame.shot) caption.textContent = frame.shot;
  }

  function tick(now) {
    if (previous) time = (time + Math.min(.05, (now - previous) / 1000)) % frames.at(-1).end;
    previous = now;
    draw();
    id = requestAnimationFrame(tick);
  }

  function update() {
    cancelAnimationFrame(id);
    previous = 0;
    button.textContent = active ? 'Pause' : 'Play';
    button.setAttribute('aria-label', active ? 'Pause factory animation' : 'Play factory animation');
    draw();
    if (active && visible && !document.hidden) id = requestAnimationFrame(tick);
  }

  button.addEventListener('click', () => { active = !active; update(); });
  motion.addEventListener('change', () => {
    active = !motion.matches;
    if (!active) time = 14.5;
    update();
  });
  document.addEventListener('visibilitychange', update);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(svg);
  update();
}

export function initBotFloors() {
  document.querySelectorAll('[data-bot-floor]').forEach(installFloor);
}
