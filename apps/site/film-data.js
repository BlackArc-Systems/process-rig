const graph = ['Intake', 'Spec gate', 'Build', 'Unit tests', 'Policy scan', 'Join', 'Review', 'Draft PR'];
const specTabs = ['proposal.md', 'spec.md', 'tasks.md'];
const chat = [
  'Can we stream large CSV exports?',
  'Yes. We can write one row at a time.',
  'Keep the date filter, too.',
  'I’ll reuse the report filters in the export.',
];
const artifact = { kind: 'artifact', title: 'activity-export.csv', meta: 'CSV · Handoff artifact', code: 'date,account,activity\n2026-12-01,Northwind,Report viewed\n2026-12-02,Northwind,Export created' };
const rubric = ['Verified output · pass', 'Requirements covered · pass', 'Handoff evidence · pass'];

export const films = [
  {
    id: 'intake', name: 'Start a run', page: 'Overview', duration: 10.4,
    description: 'Choose a workflow, attach the source workbook, and open the resulting thread.',
    frames: [
      { at: 0, title: 'Start a workflow', select: ['Workflow', 'Coding workflow', 'Sales quoting', 'Service intake'], button: 'Start run', cursor: [27, 38], target: '.film-options' },
      { at: 1.5, title: 'Start a workflow', input: 'Add CSV export to activity reports', label: 'Coding workflow', button: 'Attach file', cursor: [33, 42], target: '.film-pretend-button' },
      { at: 3.3, title: 'Start a workflow', input: 'Add CSV export to activity reports', label: 'Coding workflow', file: 'activity-export.xlsx', button: 'Start run', cursor: [74, 79], target: '.film-pretend-button' },
      { at: 5.1, title: 'Add CSV export to activity reports', page: 'Threads', badge: 'QUEUED', rows: ['Workbook attached', 'Worker assigned · Plumb'], cursor: [27, 48] },
      { at: 6.7, title: 'Add CSV export to activity reports', page: 'Threads', badge: 'RUNNING', rows: ['Plumb opened activity-export.xlsx', 'Accepted columns · date, account, activity', 'Drafting the OpenSpec package'], cursor: [32, 58] },
      { at: 8.4, title: 'Review the OpenSpec change', page: 'Threads', badge: 'NEEDS APPROVAL', file: 'OpenSpec change · v1', rows: ['Proposal, design, specs, tasks'], button: 'Review draft', cursor: [68, 79], target: '.film-pretend-button' },
    ],
  },
  {
    id: 'review', name: 'Review a draft', page: 'Threads', duration: 16.3,
    description: 'Open the draft, request a revision, approve v2, then open the resulting CSV artifact.',
    frames: [
      { at: 0, title: 'Add CSV export to activity reports', badge: 'NEEDS APPROVAL', rows: ['Plumb prepared the OpenSpec change'], file: 'OpenSpec change · v1', button: 'Review draft', target: '.film-pretend-button', cursor: [70, 74] },
      { at: 1.7, title: 'Review the export spec', badge: 'NEEDS APPROVAL', overlay: { kind: 'artifact', title: 'OpenSpec change', meta: 'Revision 1', tabs: specTabs, code: 'Export report rows to CSV.\nInclude all activity records.', button: 'Request changes' }, target: '.film-overlay-action', cursor: [64, 65] },
      { at: 3.85, title: 'Request changes', badge: 'REVISING', input: 'Use the selected dates and visible accounts.', button: 'Send feedback', target: '.film-pretend-button', cursor: [68, 77] },
      { at: 5.85, title: 'Plumb is revising the draft', badge: 'REVISING', rows: ['Feedback sent to Plumb', 'Revision 1 retained'], cursor: [24, 43] },
      { at: 7.2, title: 'Compare draft revisions', badge: 'REVISION 2', overlay: { kind: 'artifact', title: 'OpenSpec change', meta: 'Revision 2 · Requirement diff', tabs: specTabs, rows: ['− Include all activity records.', '+ Respect date filters and account visibility.'], button: 'Approve v2' }, target: '.film-overlay-action', cursor: [72, 80] },
      { at: 9.65, title: 'Implementation can begin', badge: 'APPROVED', toast: 'Revision 2 approved', rows: ['Decision saved to the trace', 'Rivet started implementation'], cursor: [32, 52] },
      { at: 11.5, title: 'Review the output', badge: 'HANDOFF READY', rows: ['✓ Verification passed', 'Folio attached the sample export'], file: 'activity-export.csv · CSV', button: 'Open artifact', target: '.film-pretend-button', cursor: [70, 74] },
      { at: 13.25, title: 'Review the output', badge: 'HANDOFF READY', overlay: artifact, cursor: [46, 46] },
    ],
  },
  {
    id: 'chat', name: 'Chat with a worker', page: 'Worker Chat', duration: 11,
    description: 'Choose Rivet, ask about the export, send a second message, and reopen the conversation.',
    frames: [
      { at: 0, title: 'Worker Chat', select: ['Choose a worker', 'Rivet · Builder', 'Plumb · Planner', 'Folio · Handoff'], target: '.film-options', cursor: [33, 51] },
      { at: 1.3, title: 'Rivet', badge: 'BUILDER', input: chat[0], button: 'Send', target: '.film-pretend-button', cursor: [80, 80] },
      { at: 3.1, title: 'Rivet', badge: 'BUILDER', chat: chat.slice(0, 1), rows: ['Rivet is replying…'], cursor: [36, 49] },
      { at: 4.2, title: 'Rivet', badge: 'BUILDER', chat: chat.slice(0, 2), input: chat[2], button: 'Send follow-up', target: '.film-pretend-button', cursor: [75, 78] },
      { at: 6.4, title: 'Rivet', badge: 'BUILDER', chat, cursor: [60, 74] },
      { at: 8.8, title: 'Past conversations', badge: 'CONTINUED WITH RIVET', chat: chat.slice(2), file: 'CSV export design', cursor: [36, 47] },
    ],
  },
  {
    id: 'blueprint', name: 'Follow the blueprint', page: 'Blueprint', duration: 12.4,
    description: 'Follow a nested parallel scope, inspect the join, and see a rejected review route to repair.',
    frames: [
      { at: 0, title: 'Coding workflow', badge: 'LIVE BLUEPRINT', graph, active: [0, 1], cursor: [25, 49] },
      { at: 1.8, title: 'Coding workflow', badge: 'IMPLEMENTING', graph, active: [2], cursor: [52, 51] },
      { at: 3.6, title: 'Verification scope', badge: 'CHECKS RUNNING IN PARALLEL', graph, active: [3, 4], cursor: [60, 54] },
      { at: 5.25, title: 'Verification scope', badge: 'JOIN READY', graph, active: [5], file: 'Unit tests ✓ · Policy scan ✓', cursor: [68, 52] },
      { at: 6.85, title: 'Review routes back to Build', badge: 'CHANGES REQUIRED', graph, active: [6], rework: true, cursor: [72, 66] },
      { at: 8.7, title: 'Verification scope', badge: 'RECHECKS PASS', graph, active: [3, 4, 5], cursor: [56, 50] },
      { at: 10.35, title: 'Coding workflow', badge: 'READY FOR HANDOFF', graph, active: [7], cursor: [75, 60] },
    ],
  },
  {
    id: 'trace', name: 'Inspect the trace', page: 'Threads', duration: 11.2,
    description: 'Filter the trace, inspect the failed attempt, retry its checkpoint, and open the handoff.',
    frames: [
      { at: 0, title: 'Run trace', tabs: ['Conversation', 'Trace'], rows: ['Revision 2 approved', 'Rivet produced a patch', '! Check failed · midnight boundary'], button: 'Inspect attempt', target: '.film-pretend-button', cursor: [72, 79] },
      { at: 1.75, title: 'Run trace', tabs: ['Conversation', 'Trace'], overlay: { kind: 'artifact', title: 'Failed attempt', meta: 'Verification log · attempt 1', code: 'FAIL activity-export.test\nExpected date bucket: 00:00\nReceived date bucket: 23:59', button: 'Close' }, target: '.film-overlay-action', cursor: [72, 66] },
      { at: 4, title: 'Retry verification', badge: 'CHECKPOINT READY', rows: ['Rivet added the missing regression test', 'Verification checkpoint retained'], button: 'Retry stage', target: '.film-pretend-button', cursor: [70, 76] },
      { at: 5.8, title: 'Run trace', badge: 'RECHECKING', tabs: ['Conversation', 'Trace'], rows: ['Retry recorded', 'Unit tests running', 'Independent review queued'], cursor: [36, 44] },
      { at: 7.5, title: 'Run trace', badge: 'HANDOFF READY', rows: ['✓ Check passed on retry', '✓ Reviewer approved the new patch', 'Draft PR #104 prepared'], button: 'Open artifact', target: '.film-pretend-button', cursor: [72, 75] },
      { at: 9.05, title: 'Run trace', badge: 'HANDOFF READY', overlay: { kind: 'artifact', title: 'Handoff notes', meta: 'Draft PR #104', rows: ['OpenSpec v2 referenced', 'Regression and policy checks passed', 'Independent review accepted'] }, cursor: [55, 45] },
    ],
  },
  {
    id: 'workers', name: 'Create a worker', page: 'Factory', duration: 12.5,
    description: 'Create a specialist in Factory Studio, give it a job, and save a revision with the new handoff.',
    frames: [
      { at: 0, title: 'Factory Studio', tabs: ['Blueprint & files', 'Workers'], rows: ['Plumb · Planner', 'Rivet · Builder', 'Folio · Handoff'], button: 'New worker', target: '.film-pretend-button', cursor: [68, 82] },
      { at: 1.7, title: 'Add a worker', overlay: { kind: 'form', title: 'New worker', meta: 'Factory Studio', fields: ['Name · Ledger', 'Role · Cost reviewer', 'Model · Factory default'], button: 'Add to draft' }, target: '.film-overlay-action', cursor: [62, 66] },
      { at: 4.15, title: 'Configure Ledger', file: 'workers/ledger/worker.md', rows: ['Review prices against approved ERP data.', 'Tools · read-only item lookup', 'Skill · cost review checklist'], button: 'Open blueprint', target: '.film-pretend-button', cursor: [72, 79] },
      { at: 6.15, title: 'Sales quoting blueprint', graph: ['Intake', 'Draft quote', 'Cost check', 'Approval'], active: [2], file: 'Assigned to Ledger', button: 'Save factory revision', target: '.film-pretend-button', cursor: [62, 75] },
      { at: 8.15, title: 'Factory revision saved', toast: 'Ledger available to new runs', rows: ['Cost review stage ready', 'Existing runs keep their pinned definition'], cursor: [52, 65] },
      { at: 10.05, title: 'Ledger receives the draft quote', page: 'Threads', rows: ['Quoting worker → Ledger', 'Ledger verified the cost basis', 'Folio received the quote and cost review'], cursor: [37, 55] },
    ],
  },
  {
    id: 'metrics', name: 'Explore metrics', page: 'Metrics', duration: 11.6,
    description: 'Filter run outcomes by time and workflow, surface failures, and drill into an individual run.',
    frames: [
      { at: 0, title: 'Run metrics', filters: ['Last 30 days', 'All projects', 'All workflows'], stats: [['42','Runs'],['35','Completed'],['4','Failed'],['3','Open']], bars: [['Completed',35,42],['Failed',4,42],['Open',3,42]], target: '.film-filters', cursor: [33, 42] },
      { at: 1.7, title: 'Run metrics', filters: ['Last 7 days', 'All projects', 'Coding workflow'], stats: [['16','Runs'],['13','Completed'],['2','Failed'],['1','Open']], bars: [['Completed',13,16],['Failed',2,16],['Open',1,16]], cursor: [52, 51] },
      { at: 4.1, title: 'Recent failed runs', filters: ['Last 7 days', 'Coding workflow'], rows: ['! CSV export · Verification failed', '! Date filter · Checkpoint retained'], button: 'Open run', target: '.film-pretend-button', cursor: [67, 79] },
      { at: 6.2, title: 'CSV export · Run details', page: 'Threads', overlay: { kind: 'artifact', title: 'Failed run', meta: 'Verification · midnight boundary', rows: ['Stage checkpoint retained', 'Failed attempt patch available', 'Open the run trace to follow the repair'] }, cursor: [61, 55] },
      { at: 9, title: 'Run metrics', filters: ['Last 7 days', 'Coding workflow'], stats: [['16','Runs'],['13','Completed'],['2','Failed'],['1','Open']], file: 'Filtered to the coding workflow', cursor: [58, 52] },
    ],
  },
  {
    id: 'evaluation', name: 'Score and compare', page: 'Evaluation', duration: 16,
    description: 'Score a completed thread with a rubric, inspect the rationale, then compare two benchmark configurations.',
    frames: [
      { at: 0, title: 'Scorers', tabs: ['Scores', 'Benchmarks'], filters: ['Change evidence', 'CSV export · completed'], button: 'Score thread', target: '.film-pretend-button', cursor: [72, 81] },
      { at: 1.9, title: 'Scorers', badge: 'SCORING', rows: ['Reading verification evidence', 'Checking the requirements and handoff'], cursor: [44, 57] },
      { at: 3.65, title: 'Score results', tabs: ['Scores', 'Benchmarks'], stats: [['100%','Score'],['Pass','Outcome']], rows: ['CSV export · Change evidence'], button: 'Evaluation rationale', target: '.film-pretend-button', cursor: [68, 78] },
      { at: 5.9, title: 'Score results', overlay: { kind: 'artifact', title: 'Evaluation rationale', meta: 'Change evidence rubric', rows: rubric }, cursor: [59, 65] },
      { at: 8.05, title: 'Benchmarks', tabs: ['Scores', 'Benchmarks'], filters: ['Release notes suite', 'Baseline vs. revised'], button: 'Run benchmark', target: '.film-pretend-button', cursor: [72, 78] },
      { at: 10.25, title: 'Benchmark runs', badge: 'TRIALS RUNNING', rows: ['Baseline · 3 tasks', 'Revised · Same 3 tasks'], cursor: [38, 61] },
      { at: 12.05, title: 'Benchmark comparison', badge: 'SAMPLE RESULTS', table: [['Configuration','Score','Time'],['Baseline','67%','48 s'],['Revised','100%','52 s']], button: 'Inspect trial', target: '.film-pretend-button', cursor: [69, 78] },
      { at: 14.05, title: 'Benchmark comparison', overlay: { kind: 'artifact', title: 'Revised · trial evidence', meta: 'Release notes suite', rows: ['Acceptance criteria covered', 'Verification cited in release notes', 'Score, elapsed time, and token usage recorded'] }, cursor: [50, 60] },
    ],
  },
];
