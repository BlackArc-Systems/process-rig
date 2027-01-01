export const people = {
  plumb: { name: 'Plumb', role: 'Planner' },
  rivet: { name: 'Rivet', role: 'Builder' },
  folio: { name: 'Folio', role: 'Handoff' },
  you: { name: 'You', role: 'Operator' },
  reviewer: { name: 'Reviewer', role: 'Independent check' },
  clerk: { name: 'Quoting worker', role: 'Operations' },
};

export const scenes = [
  {
    id: 'intake', label: 'Intake', title: 'Give the team a work order.', type: 'inbox',
    intro: 'Start with a request and a blueprint. Each run gets a thread where the team can read the brief, ask for input, and leave the work it produces.',
    facts: [
      ['Bring the source material', 'Attach an Excel workbook, CSV, PDF, or text file at intake or when a worker asks for it.'],
      ['Start work automatically', 'Use schedules, webhooks, Jira or a JSON feed, and supported email intake. Lifecycle hooks can start related runs.'],
    ],
    crew: ['you', 'plumb', 'rivet'],
    steps: [
      { actor: 'you', title: 'New request', detail: 'Add a CSV export to activity reports.', lines: ['Coding workflow', 'OpenSpec planning stage', 'No repository files changed'] },
      { actor: 'plumb', title: 'Which columns belong in the export?', detail: 'Plumb pauses the thread and asks for the source layout.', action: 'Attach sample workbook', lines: ['Waiting for input', 'Requested: activity-export.xlsx'] },
      { actor: 'plumb', title: 'Workbook received', detail: 'The same thread resumes with the workbook and the original brief.', lines: ['activity-export.xlsx attached', 'Columns: date, account, activity', 'Next: draft the spec'] },
    ],
  },
  {
    id: 'worker-chat', label: 'Worker Chat', title: 'Pull a worker aside.', type: 'chat',
    intro: 'Open Worker Chat and pick a specialist. Ask a question, send a follow-up, or reopen the conversation later from Past conversations.',
    facts: [
      ['A worker has a job', 'Its instructions, model, skills, and approved tools define the role. A workplace can have several workers with different model assignments.'],
      ['Conversations have a thread', 'Pick up a past conversation. You can also reply in a running workflow when a worker requests input.'],
    ],
    crew: ['you', 'rivet', 'folio'],
    steps: [
      { actor: 'you', title: 'Direct chat with Rivet', detail: 'Ask the builder how the CSV should handle large reports.', action: 'Send question', lines: ['You', 'Can we export a large report without loading it all into memory?'] },
      { actor: 'rivet', title: 'Rivet replies', detail: 'Rivet suggests a design and explains where it would fit.', action: 'Ask a follow-up', lines: ['Rivet', 'Yes. Stream the CSV one row at a time and reuse the report filters.'] },
      { actor: 'rivet', title: 'Continue the conversation', detail: 'The follow-up stays with the original context in Past conversations.', lines: ['You', 'Include the date filter.', 'Rivet', 'I’ll carry the same date range into the export.'] },
    ],
  },
  {
    id: 'approval', label: 'Draft review', title: 'Review the plan. Send it back. Sign off.', type: 'document',
    intro: 'Plumb drafts an OpenSpec proposal, design, requirements, and tasks. Open the files at the gate, edit them or leave feedback, then approve the revision you want the builder to use.',
    facts: [
      ['Keep the decision with the draft', 'Save a revision or request changes. Earlier versions and decision notes stay attached to the run.'],
      ['Keep the builder waiting', 'An approval gate pauses the thread. You can approve, reject, or send it along a configured rework path.'],
    ],
    crew: ['plumb', 'you', 'rivet'],
    steps: [
      { actor: 'plumb', title: 'OpenSpec draft · v1', detail: 'Plumb passes the proposed requirements to your desk.', lines: ['proposal.md', 'design.md', 'specs/activity-export/spec.md', 'tasks.md'] },
      { actor: 'you', title: 'Review requirements', detail: 'Change the sample requirement or use the suggested edit, then send the draft back to Plumb.', action: 'Request changes', editable: true, lines: ['Exclude accounts the operator cannot see.'] },
      { actor: 'plumb', title: 'OpenSpec draft · v2', detail: 'Plumb saves the revision and returns it for a second look.', showRevision: true, lines: ['Added: enforce account visibility'] },
      { actor: 'you', title: 'Approve revision 2', detail: 'The gate is waiting. Approve this revision to give Rivet the work.', action: 'Approve v2', showRevision: true, lines: ['Revision 1 retained'] },
      { actor: 'rivet', title: 'Approved spec received', detail: 'Rivet can now start implementation against the reviewed requirements.', lines: ['Operator approval recorded', 'OpenSpec revision 2 pinned', 'Implementation can begin'] },
    ],
  },
  {
    id: 'handoffs', label: 'Build and verify', title: 'Pass the work, with evidence.', type: 'pipeline',
    intro: 'A blueprint can run stages in order, split work into parallel branches, and route on results. A builder works in an isolated Git workspace. Verification and review travel with the output.',
    facts: [
      ['Check the exact change', 'Use configured checks in an isolated Docker runner. Independent review and CI follow-through can send the work back for repair and another check.'],
      ['Make handoff tangible', 'Folio can assemble notes, files, and verification evidence. A Git patch or draft GitHub PR gives the next person something concrete to inspect.'],
    ],
    crew: ['rivet', 'reviewer', 'folio'],
    steps: [
      { actor: 'rivet', title: 'Build from the approved spec', detail: 'Rivet opens an isolated worktree, changes the export, and runs the checks.', lines: ['Worktree created', 'CSV export added', 'Unit tests passed'] },
      { actor: 'reviewer', title: 'Review finds a missed case', detail: 'A test missed a report that spans midnight. The blueprint sends it back to Rivet.', mood: 'issue', lines: ['Independent review', 'Finding: date boundary omitted', 'Route: repair and recheck'] },
      { actor: 'rivet', title: 'Repair and recheck', detail: 'Rivet fixes the date boundary and attaches a check for the new patch.', lines: ['Boundary test added', 'Verification passed', 'Review passed on updated change'] },
      { actor: 'folio', title: 'Draft PR ready', detail: 'Folio attaches the reviewed spec, evidence, and handoff notes.', lines: ['Draft PR #104 · CSV export', 'Spec v2 linked', 'Checks and verdict attached'] },
    ],
  },
  {
    id: 'routing', label: 'Routing and automation', title: 'Run steps together. Join when both are ready.', type: 'pipeline',
    intro: 'A blueprint can split independent steps into separate workspaces and join them before review. Route on a result, run a deterministic behavior, or use a lifecycle hook to start another workflow.',
    facts: [
      ['Choose what starts the next run', 'Use a cron schedule, a signed webhook, or an event feed. A lifecycle hook can start a follow-up and make the original run wait for its result.'],
      ['Route on evidence', 'A behavior can validate or transform typed inputs without a model. Its output can choose the next stage.'],
    ],
    crew: ['plumb', 'rivet', 'reviewer'],
    steps: [
      { actor: 'plumb', title: 'Nightly check starts the blueprint', detail: 'A schedule opens one thread and kicks off two independent branches.', lines: ['Nightly schedule → intake', 'Branch A: verify the change', 'Branch B: check export requirements'] },
      { actor: 'rivet', title: 'The two branches run in parallel', detail: 'Each branch has a separate working copy. The join is waiting for both results.', lanes: true, lines: ['A · Unit tests running', 'B · Requirements check running', 'Join · Waiting for both'] },
      { actor: 'reviewer', title: 'Both results reach the join', detail: 'A typed result routes the run to review. A hook can hand it to another factory.', lanes: true, lines: ['A · Unit tests passed', 'B · Requirements matched', 'Join · Route to review'] },
    ],
  },
  {
    id: 'operations', label: 'Beyond coding', title: 'Put the same workflow to work elsewhere.', type: 'document',
    intro: 'A factory can produce a quote or service handoff just as it can produce a patch. Workers follow the same pattern of intake, evidence, review, and delivery.',
    facts: [
      ['Sales quoting', 'Start from a labeled Gmail request, look up costs through a read-only ERP API, and put the draft quote and internal costing in front of a reviewer.'],
      ['Service intake', 'Classify a request, propose the response and next action, and keep the operator’s decision with the handoff.'],
    ],
    crew: ['clerk', 'you', 'folio'],
    steps: [
      { actor: 'clerk', title: 'RFQ received', detail: 'The quoting worker reads the attached line items and looks up the costs.', lines: ['12 × GSK-210', 'ERP item and cost records found', 'Source: customer RFQ'] },
      { actor: 'clerk', title: 'Quote and cost review', detail: 'The draft separates the customer price from the internal costing.', lines: ['Customer quote: $102.00', 'Internal review: sourcing and margin', 'Waiting for operator'] },
      { actor: 'you', title: 'Review the price', detail: 'Check the quote against the original request before releasing the handoff.', action: 'Approve quote', lines: ['12 units at $8.50', 'Total verified: $102.00'] },
      { actor: 'folio', title: 'Handoff package ready', detail: 'The approved quote and internal cost review are available as separate artifacts.', lines: ['Q-1042 · Customer quote', 'Q-1042 · Internal review'] },
    ],
  },
  {
    id: 'studio', label: 'Factory Studio', title: 'Set up how the team works.', type: 'pipeline',
    intro: 'Factory Studio is where you edit the blueprint, add workers, assign models, and connect tools. The definition lives in YAML and Markdown and can be reviewed like code.',
    facts: [
      ['Design the path', 'Use stages, nested scopes, parallel branches, gates, and hooks. Save a revision or restore one. Existing runs keep their pinned definitions.'],
      ['Share the building blocks', 'Reuse worker skills, import pinned components, run deterministic behaviors with typed data, and govern what gets written back to persistent workspaces.'],
    ],
    crew: ['you', 'plumb', 'reviewer'],
    steps: [
      { actor: 'you', title: 'Edit the blueprint', detail: 'Add an independent check between implementation and handoff.', lines: ['Build → Verify → Handoff', 'New stage: Review' ] },
      { actor: 'plumb', title: 'Give the reviewer a playbook', detail: 'Assign a model and attach the team’s shared review skill.', lines: ['Worker: Reviewer', 'Skill: release-checklist', 'Tools: read-only for review'] },
      { actor: 'you', title: 'Save the factory revision', detail: 'Review the definition, then make it available to new work orders.', action: 'Save revision', lines: ['Build → Verify → Review → Handoff', 'Current threads keep their original pins'] },
      { actor: 'reviewer', title: 'New runs get the new step', detail: 'The reviewer receives the change and its evidence on the next run.', lines: ['Factory revision saved', 'Review step active for new work'] },
    ],
  },
  {
    id: 'connections', label: 'Models and tools', title: 'Give each worker what the job needs.', type: 'inbox',
    intro: 'Assign a model per worker and bind only the tools that role needs. Use hosted providers or a supported local endpoint. Connections and secrets belong to the instance and the factory’s policy.',
    facts: [
      ['Choose the endpoint', 'Use OpenAI, Anthropic, Gemini, eligible Claude or ChatGPT accounts, or an OpenAI-compatible endpoint, including local models.'],
      ['Connect approved tools', 'Use MCP, HTTP, Composio, or web research. Scope credentials, tool access, and writes to the work you want to permit.'],
    ],
    crew: ['you', 'plumb', 'clerk'],
    steps: [
      { actor: 'you', title: 'Assign models by role', detail: 'Choose a planning model for Plumb and an endpoint for the quoting worker.', lines: ['Plumb → planning model', 'Quoting worker → approved endpoint'] },
      { actor: 'you', title: 'Bind an inventory lookup', detail: 'Attach a read-only ERP tool while keeping its credential in the instance.', lines: ['Allowed: read item and unit cost', 'Bound secret: ERP credential'] },
      { actor: 'clerk', title: 'Use the tool in context', detail: 'The quoting worker reads an item record and puts the source in its handoff.', lines: ['Item lookup completed', 'Source recorded in the trace'] },
    ],
  },
  {
    id: 'observability', label: 'Trace and recovery', title: 'See the work. Fix the step that broke.', type: 'log',
    intro: 'The thread trace records stages, routing, tool activity, artifacts, and decisions. When a stage fails, inspect the failed attempt and resume from its checkpoint.',
    facts: [
      ['Operate across runs', 'Filter outcomes in Metrics, inspect failed or blocked work in Improve, and compare behavior with scorers and benchmarks in Evaluation.'],
      ['Trace the evidence', 'Open a single run to see tool calls, verification results, approval decisions, and what the workers handed off.'],
    ],
    crew: ['rivet', 'you', 'reviewer'],
    steps: [
      { actor: 'rivet', title: 'A check failed', detail: 'The thread records the failed stage and preserves its attempt.', mood: 'issue', lines: ['Verification failed', 'Failed attempt patch available', 'Checkpoint retained'] },
      { actor: 'you', title: 'Inspect the attempted change', detail: 'Read the evidence and retry the failed stage after addressing the issue.', action: 'Retry from checkpoint', lines: ['Open event trace', 'Inspect failed attempt', 'Retry: verification stage'] },
      { actor: 'reviewer', title: 'Verification completed', detail: 'The new attempt has its own evidence. Earlier events remain in the trace.', lines: ['Retry recorded', 'Verification passed', 'Handoff resumed'] },
      { actor: 'you', title: 'Compare how the workflow runs', detail: 'Open Metrics for run outcomes or Evaluation to compare versions against a benchmark.', lines: ['Metrics · filter by project and workflow', 'Improve · inspect blocked and failed runs', 'Evaluation · compare scored runs'] },
    ],
  },
  {
    id: 'runtime', label: 'Self-hosting', title: 'Run it on your own infrastructure.', type: 'pipeline',
    intro: 'ProcessRig runs as a Node.js control plane with a local SQLite data directory. Keep the host private, choose where models run, and use a local or standalone runner for verification.',
    facts: [
      ['Set the boundary', 'Use operator authentication and a private deployment. Configure protected paths, allowed tools, connections, and runner access.'],
      ['Keep work across runs', 'Persistent workspaces can carry approved state forward. A run works from a copy and routes write-back through the configured policy.'],
    ],
    crew: ['you', 'rivet', 'folio'],
    steps: [
      { actor: 'you', title: 'Start the control plane', detail: 'The workspace, scheduler, and thread history run on your host.', lines: ['Local Node.js service', 'SQLite on your infrastructure'] },
      { actor: 'rivet', title: 'Run verification separately', detail: 'The runner executes the configured check and returns its result to the thread.', lines: ['Isolated worktree', 'Container verification', 'Result returned to ProcessRig'] },
      { actor: 'folio', title: 'Keep the evidence', detail: 'The artifacts and decision trail stay with the run for the next operator.', lines: ['Thread history retained', 'Artifacts tracked', 'Approved state can carry forward'] },
    ],
  },
];
