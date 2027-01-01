import { initBotFloors } from './bot-floor.js';
import { initBotVignettes } from './bot-vignettes.js';
import { initScreenFilms } from './screen-film.js';
import { initSimulator } from './simulator.js';
import { initScenes } from './scenes.js';
import { initFileExplorer } from './files.js';
import blueprintImage from './assets/workspace-blueprint.webp';
import approvalImage from './assets/workspace-approval.webp';
import traceImage from './assets/workspace-trace.webp';
import overviewImage from './assets/workspace-overview.webp';

initBotFloors();
initBotVignettes();
initScreenFilms();
initSimulator();
initScenes();
initFileExplorer();

const tourButtons = [...document.querySelectorAll('[data-view]')];
const tourScreens = [...document.querySelectorAll('[data-screen]')];
const tourLabel = document.querySelector('#tour-label');
const tourImages = { blueprint: blueprintImage, approval: approvalImage, trace: traceImage, overview: overviewImage };

tourScreens.forEach((screen) => { screen.src = tourImages[screen.dataset.screen]; });
tourButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const { view } = button.dataset;
    tourButtons.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    tourScreens.forEach((screen) => { screen.hidden = screen.dataset.screen !== view; });
    tourLabel.textContent = 'WORKSPACE / ' + view.toUpperCase();
  });
});

document.querySelector('#copy-install').addEventListener('click', async () => {
  const commands = document.querySelector('#install-commands');
  const status = document.querySelector('#copy-status');
  try {
    await navigator.clipboard.writeText(commands.textContent);
    status.textContent = 'Commands copied';
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(commands);
    selection.removeAllRanges();
    selection.addRange(range);
    status.textContent = 'Commands selected. Copy to use them.';
  }
});
