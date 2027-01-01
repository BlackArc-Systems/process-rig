import blueprint from '../../factories/minimal/factory.yaml?raw';
import worker from '../../factories/minimal/workers/rivet/worker.md?raw';
import runner from '../../factories/minimal/runners/node-linux.yaml?raw';
import intake from '../../factories/minimal/webhooks/change-intake.yaml?raw';

const files = {
  blueprint: ['factory.yaml', blueprint],
  worker: ['workers/rivet/worker.md', worker],
  runner: ['runners/node-linux.yaml', runner],
  intake: ['webhooks/change-intake.yaml', intake],
};

export function initFileExplorer() {
  const buttons = [...document.querySelectorAll('[data-source]')];
  const path = document.querySelector('#file-path');
  const content = document.querySelector('#file-content');

  function show(button) {
    const [name, source] = files[button.dataset.source];
    path.textContent = name;
    content.textContent = source.trimEnd();
    content.parentElement.scrollTop = 0;
    content.parentElement.scrollLeft = 0;
    buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  }

  buttons.forEach(button => button.addEventListener('click', () => show(button)));
  show(buttons[0]);
}
