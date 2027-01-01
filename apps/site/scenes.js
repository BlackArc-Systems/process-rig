import { people, scenes } from './scene-data.js';

function sceneMarkup(scene, index) {
  return `<details class="feature-topic" id="${scene.id}">
    <summary><span class="eyebrow">${scene.label}</span><strong>${scene.title}</strong></summary>
    <div class="feature-scene">
    <div class="scene-copy">
      <p class="scene-intro">${scene.intro}</p>
      <dl>${scene.facts.map(([term, definition]) => `<div><dt>${term}</dt><dd>${definition}</dd></div>`).join('')}</dl>
    </div>
    <div class="workbench" data-type="${scene.type}">
      <div class="bench-header micro"><span>${scene.label}</span><span>SCENE ${String(index + 1).padStart(2, '0')}</span></div>
      <div class="bench-app">
        <div class="bench-rail" aria-hidden="true">
          <strong>ProcessRig</strong>
          ${scene.crew.map((id) => `<span class="bench-worker" data-person="${id}">${people[id].name}</span>`).join('')}
        </div>
        <div class="scene-proof" role="group" aria-label="${scene.label} sample output">
          <div class="proof-heading"><span class="actor-name micro"></span><strong class="beat-title"></strong></div>
          <p class="beat-description"></p>
          ${scene.steps.some(step => step.editable) ? '<label class="scene-edit" hidden><span class="micro">spec.md · requirement</span><textarea rows="2" maxlength="160"></textarea></label>' : ''}
          <ul class="beat-lines"></ul>
        </div>
      </div>
      <div class="bench-controls">
        <span class="scene-count micro"></span>
        <button type="button" class="bench-button step-back" aria-label="Previous step in ${scene.label}" title="Previous step">←</button>
        <button type="button" class="bench-button play-scene">Play</button>
        <button type="button" class="bench-button bench-next step-next">Next <span aria-hidden="true">→</span></button>
      </div>
      <span class="visually-hidden scene-announcer" role="status"></span>
    </div>
    </div>
  </details>`;
}

function initScene(element, scene, motion) {
  const bench = element.querySelector('.workbench');
  const proof = bench.querySelector('.scene-proof');
  const workers = [...bench.querySelectorAll('.bench-worker')];
  const output = bench.querySelector('.beat-lines');
  const counter = bench.querySelector('.scene-count');
  const previous = bench.querySelector('.step-back');
  const play = bench.querySelector('.play-scene');
  const next = bench.querySelector('.step-next');
  const announce = bench.querySelector('.scene-announcer');
  const edit = bench.querySelector('.scene-edit');
  const requirement = 'Include the selected date range.';
  let revision = requirement;
  let stepIndex = 0;
  let timer;
  let playing = false;
  let visible = false;
  let started = false;

  const current = () => scene.steps[stepIndex];
  const atEnd = () => stepIndex === scene.steps.length - 1;

  function controls() {
    const step = current();
    counter.textContent = `${stepIndex + 1} / ${scene.steps.length}`;
    previous.setAttribute('aria-disabled', String(stepIndex === 0));
    play.textContent = playing ? 'Pause' : atEnd() ? 'Replay' : 'Play';
    // Only the explicit operator action advances a gate.
    play.setAttribute('aria-disabled', String(Boolean(step.action)));
    next.firstChild.textContent = (step.action || (atEnd() ? 'Restart' : 'Next')) + ' ';
    next.classList.toggle('has-action', Boolean(step.action));
  }

  function render(manual = false) {
    const step = current();
    bench.dataset.mood = step.mood || (step.action ? 'waiting' : 'working');
    output.classList.toggle('branch-lanes', Boolean(step.lanes));
    workers.forEach((worker) => worker.toggleAttribute('data-active', worker.dataset.person === step.actor));
    proof.querySelector('.actor-name').textContent = people[step.actor].name;
    proof.querySelector('.beat-title').textContent = step.title;
    proof.querySelector('.beat-description').textContent = step.detail;
    if (edit) {
      edit.hidden = !step.editable;
      if (step.editable) edit.querySelector('textarea').value = revision;
    }
    const lines = step.showRevision ? ['+ ' + revision, ...step.lines] : step.lines;
    output.replaceChildren(...lines.map((line) => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }));
    controls();

    if (!motion.matches && visible) {
      proof.getAnimations().forEach(animation => animation.cancel());
      proof.animate([{ opacity: .6, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], {
        duration: 260, easing: 'ease-out',
      });
    }
    if (manual) announce.textContent = `Step ${stepIndex + 1} of ${scene.steps.length}. ${step.title}. ${step.detail}`;
  }

  function pause() {
    clearTimeout(timer);
    playing = false;
    controls();
  }

  function schedule() {
    clearTimeout(timer);
    if (!visible || current().action || atEnd()) {
      pause();
      return;
    }
    playing = true;
    controls();
    timer = setTimeout(() => {
      stepIndex += 1;
      render();
      schedule();
    }, 2750);
  }

  previous.addEventListener('click', () => {
    if (!stepIndex) return;
    started = true;
    pause();
    stepIndex -= 1;
    render(true);
  });

  next.addEventListener('click', () => {
    started = true;
    pause();
    const operatorAction = Boolean(current().action);
    if (current().editable) revision = edit.querySelector('textarea').value.trim() || requirement;
    if (atEnd()) revision = requirement;
    stepIndex = atEnd() ? 0 : stepIndex + 1;
    render(true);
    if (operatorAction && !motion.matches) schedule();
  });

  play.addEventListener('click', () => {
    if (current().action) return;
    if (playing) {
      pause();
      return;
    }
    started = true;
    if (atEnd()) {
      stepIndex = 0;
      revision = requirement;
      render(true);
    }
    schedule();
  });

  motion.addEventListener('change', () => {
    if (motion.matches) {
      pause();
      proof.getAnimations().forEach(animation => animation.cancel());
    }
  });
  render();

  return (inView) => {
    visible = inView;
    if (!visible) {
      pause();
    } else if (!started && !motion.matches) {
      started = true;
      schedule();
    }
  };
}

export function initScenes() {
  const list = document.querySelector('#scene-list');
  list.innerHTML = scenes.map(sceneMarkup).join('');

  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const update = new Map();
  const observer = 'IntersectionObserver' in window && new IntersectionObserver((entries) => {
    entries.forEach((entry) => update.get(entry.target)(entry.isIntersecting));
  }, { threshold: .42 });

  scenes.forEach((scene) => {
    const element = document.getElementById(scene.id);
    const bench = element.querySelector('.workbench');
    update.set(bench, initScene(element, scene, motion));
    if (observer) observer.observe(bench);
    else update.get(bench)(true);
  });

  function openLinkedTopic() {
    const topic = document.getElementById(location.hash.slice(1));
    if (topic?.classList.contains('feature-topic')) {
      topic.open = true;
      requestAnimationFrame(() => topic.scrollIntoView({ block: 'start' }));
    }
  }

  window.addEventListener('hashchange', openLinkedTopic);
  openLinkedTopic();
}
