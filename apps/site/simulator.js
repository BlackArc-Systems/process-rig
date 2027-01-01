import { createFactory } from './factory.js';

const samples = {
  export: {
    request: 'A request is queued to build a CSV export.',
    draft: 'Plumb is drafting an OpenSpec proposal for the export.',
    approval: 'The spec is ready. Review the decision in the trace or approve to continue.',
    action: 'Approve spec',
    result: 'The draft PR includes the spec, check results, and reviewer verdict.',
    output: 'DRAFT PR #104 · Export orders to CSV\n\nSample output\norder_id,status,total\nSO-1042,shipped,247.50',
    stages: ['Intake', 'Spec', 'Approval', 'Verify', 'Draft PR'],
    mark: 'PR',
  },
  repair: {
    request: 'A PR check needs a rerun after a timezone regression.',
    draft: 'Plumb is drafting a fix for date filters that cross midnight.',
    approval: 'Approve the repair plan to let the builder update the branch.',
    action: 'Approve repair plan',
    result: 'The corrected patch is on the draft PR with a fresh check and review.',
    output: 'DRAFT PR #106 · Fix date filters\n\nBefore: Jan 01 00:30 UTC → excluded\nAfter:  Jan 01 00:30 UTC → included\nRegression check: passed',
    stages: ['Intake', 'Plan', 'Approval', 'Verify', 'Draft PR'],
    mark: 'PR',
  },
  quote: {
    request: 'An RFQ arrived with a line-item spreadsheet attached.',
    draft: 'The quoting worker is looking up item costs and preparing the draft.',
    approval: 'The draft quote is ready. Review the pricing before handoff.',
    action: 'Approve quote',
    result: 'The quote and its internal cost review are ready for handoff.',
    output: 'QUOTE Q-1042 · Prepared for handoff\n\nSKU        QTY    UNIT      TOTAL\nGSK-210     12   $8.50    $102.00',
    stages: ['Intake', 'Draft', 'Approval', 'Verify', 'Quote'],
    mark: 'Q',
  },
};

export function initSimulator() {
  const factory = createFactory(
    document.querySelector('#factory'),
    window.matchMedia('(prefers-reduced-motion: reduce)'),
  );
  const rig = document.querySelector('.rig');
  const picker = document.querySelector('#sample-job');
  const button = document.querySelector('#run-demo');
  const label = document.querySelector('#run-label');
  const message = document.querySelector('#run-message');
  const stations = [...document.querySelectorAll('.stations li')];
  const trace = document.querySelector('.rig-trace');
  const events = document.querySelector('#run-events');
  const count = document.querySelector('#run-count');
  const output = document.querySelector('#run-output');

  function setStage(stage, state, text, action, busy = false) {
    rig.dataset.state = state;
    label.lastChild.textContent = ' ' + state.replaceAll('-', ' ').toUpperCase();
    message.textContent = text;
    button.firstChild.textContent = action + ' ';
    button.setAttribute('aria-disabled', String(busy));
    picker.disabled = busy;
    stations.forEach((station, index) => {
      station.toggleAttribute('data-complete', index < stage);
      if (index === stage) station.setAttribute('aria-current', 'step');
      else station.removeAttribute('aria-current');
    });
  }

  function record(actor, description) {
    const item = document.createElement('li');
    const source = document.createElement('strong');
    source.textContent = actor;
    item.append(source, document.createTextNode(description));
    events.append(item);
    count.textContent = String(events.childElementCount).padStart(2, '0') + ' events';
  }

  function clearTrace() {
    events.replaceChildren();
    count.textContent = '';
    output.textContent = '';
    output.hidden = true;
  }

  async function reset() {
    const sample = samples[picker.value];
    trace.open = false;
    clearTrace();
    const initial = document.createElement('li');
    initial.textContent = 'Start a run to see the event trail.';
    events.append(initial);
    sample.stages.forEach((name, index) => { stations[index].textContent = name; });
    setStage(0, 'ready', sample.request, 'Start run');
    await factory.show(0, { gateOpen: false, outputMark: sample.mark });
  }

  async function start(sample, type) {
    clearTrace();
    setStage(1, 'drafting', sample.draft, 'Running…', true);
    await factory.show(0, { gateOpen: false });
    if (type === 'quote') {
      record('Intake', 'RFQ-1042 entered with line-items.xlsx.');
    } else {
      record('Readiness', 'Repository instructions, runner, and checks are available.');
    }
    await factory.show(1, { duration: 900 });
    record(type === 'quote' ? 'Quoting worker' : 'Plumb', sample.draft);
    await factory.show(2, { duration: 800 });
    record('Operator', type === 'quote' ? 'Decide whether to release 12 units at $8.50 each.' : 'Review the proposed change before implementation.');
    setStage(2, 'approval', sample.approval, sample.action);
    label.lastChild.textContent = ' WAITING FOR APPROVAL';
  }

  async function approve(sample, type) {
    record('Operator', 'Approved the draft.');
    const verifying = type === 'quote' ? 'Checking quantities, unit costs, and totals.' : 'The builder is running checks on the change.';
    setStage(3, 'verifying', verifying, 'Running…', true);
    await factory.show(3, { duration: 1000, gateOpen: true });
    if (type === 'quote') {
      record('Verification', 'All line-item quantities, costs, and totals match the source.');
    } else {
      record('Independent review', 'Candidate passed local checks and review.');
    }

    await factory.show(4, { duration: 700 });
    if (type === 'repair') {
      record('Pull request CI', 'UTC-boundary regression failed. Sent back to the builder.');
      setStage(3, 'repairing', 'CI caught a timezone edge case. Rivet is repairing it.', 'Running…', true);
      await factory.show(1, { duration: 850 });
      record('Rivet', 'Repaired the date filter and added a boundary case.');
      setStage(3, 'verifying', 'Rechecking the repaired change.', 'Running…', true);
      await factory.show(3, { duration: 850 });
      record('Independent review', 'The repaired candidate passed verification and review.');
      await factory.show(4, { duration: 650 });
    }

    record('Handoff', sample.result);
    output.textContent = sample.output;
    output.hidden = false;
    trace.open = true;
    setStage(4, 'handoff-ready', sample.result, 'Run again');
  }

  picker.addEventListener('change', reset);
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    const type = picker.value;
    if (rig.dataset.state === 'approval') await approve(samples[type], type);
    else await start(samples[type], type);
  });
  void reset();
}
