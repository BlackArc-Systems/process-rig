<div align="center">

# ProcessRig

**A self-hosted workspace for agent workflows.**

Send a request to a team of workers, review the plan, and follow the evidence from the first draft to the handoff.

[![Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-0055bc?style=flat-square&labelColor=002550)](LICENSE)
[![Node.js 22.13+](https://img.shields.io/badge/Node.js-22.13%2B-0055bc?style=flat-square&labelColor=002550)](https://nodejs.org)
[![Open Factory Spec 0.2](https://img.shields.io/badge/Open%20Factory%20Spec-0.2-0055bc?style=flat-square&labelColor=002550)](docs/open-factory-spec.md)
[![Public previews](https://img.shields.io/badge/public%20previews-releases-0055bc?style=flat-square&labelColor=002550)](https://github.com/BlackArc-Systems/process-rig/releases)
[![macOS installer](https://img.shields.io/badge/macOS-installer-0055bc?style=flat-square&labelColor=002550&logo=apple&logoColor=white)](#download-for-mac)

[Quick start](#quick-start) · [Watch it work](#how-it-works) · [Workspace tour](#a-quick-tour) · [Build a factory](#factories-as-code) · [Documentation](#documentation)

</div>

![ProcessRig’s updated BlackArc workspace. The overview shows a new work-order composer, factory navigation, and recent activity.](docs/assets/readme-overview.webp)

## Quick start

### Download for Mac

Download [ProcessRig-0.7.2-universal.dmg](https://github.com/BlackArc-Systems/process-rig/releases/download/v0.7.2/ProcessRig-0.7.2-universal.dmg), or pick a version from the [latest GitHub release](https://github.com/BlackArc-Systems/process-rig/releases/latest).

Open the DMG and drag ProcessRig into Applications. The app supports macOS 13 or later on Apple silicon and Intel Macs. Node.js comes bundled.

This release is not signed with an Apple Developer ID, so macOS blocks the first launch. Open ProcessRig once, then go to **System Settings → Privacy & Security** and select **Open Anyway**.

ProcessRig checks for a new version at launch and every four hours. When it finds one, a notice appears at the bottom left. Select it to download the new version, then replace the app in Applications.

[Mac installation and release setup](docs/macos.md)

### Use ProcessRig MCP with Claude Code

With the Mac app open, register its local MCP server from Terminal.

```sh
claude mcp add --scope user --transport stdio process-rig -- \
  '/Applications/ProcessRig.app/Contents/Resources/processrig' mcp
```

If you’re running from a source checkout, register the Node entry point from the repository root.

```sh
claude mcp add --scope user --transport stdio process-rig -- \
  "$(command -v node)" "$PWD/apps/mcp/src/index.mjs"
```

With ProcessRig running, start Claude Code and try either prompt:

- **Create a factory.** “Read the ProcessRig factory guide. Create a `release-review` factory with a worker that checks release notes and a human approval gate. Validate the factory, then import it.”
- **Run a factory.** “Find the `release-review` blueprint and start a run titled ‘Review CSV export release notes’. Ask the reviewer to check the installation and rollback instructions. Report the run ID and show me what’s waiting for approval.”

You can also create and run a factory directly from a terminal. With the source server running, try the public service-intake example from the checkout:

```sh
node apps/cli/src/index.mjs factory validate ./factories/examples/service-intake
node apps/cli/src/index.mjs factory import support-intake ./factories/examples/service-intake
node apps/cli/src/index.mjs factory show support-intake
node apps/cli/src/index.mjs factory run support-intake --blueprint coding-workflow \
  --title 'Triage a support request' --prompt 'Draft a reply to a customer requesting an order status update.'
node apps/cli/src/index.mjs factory runs support-intake
```

Use `factory status RUN_ID` to inspect the run. Review approvals in the ProcessRig app. [MCP and command-line setup](docs/mcp.md) · [Factory authoring map](AGENTS.md)

### Run from source

Install **Node.js 22.13 or newer**, npm, and Git.

```sh
git clone https://github.com/BlackArc-Systems/process-rig.git
cd process-rig
npm ci
npm run build
npm start
```

Open [ProcessRig at 127.0.0.1:7310](http://127.0.0.1:7310). With no model connected, the bundled factory runs in **demo mode** with scripted worker output.

1. Select **Try a sample**, then **Start run**. The coding factory starts with a request to add a CSV export.
2. Open **Review draft** when Plumb reaches the approval gate. Read the proposal, design, requirements, and tasks. Save an edit, request changes, or approve the revision.
3. Watch Rivet implement and check the work, then open the **Trace** and Folio's handoff. Demo mode illustrates the flow. With a model and a repository configured, a run can produce files, verification evidence, and a Git patch.

[Configure a model](docs/operations.md#configure-model-backed-work) · [Register a repository](docs/operations.md#register-repositories) · [Configure a verification runner](docs/operations.md#verification-runner)

## What’s new in 0.7.2

- Download ProcessRig as a universal Mac app with Node.js and the local MCP launcher included.
- The Mac app shows a notice at the bottom left when a new version is available. Select it to open the download page.

[Full release notes and upgrade steps](docs/release-notes.md#072)

### Also in 0.7

- Build, validate, and run factories from Claude Code through the local ProcessRig MCP server or directly from a terminal.
- Use the agent authoring map for Open Factory Spec conventions and advanced patterns.

## How it works

![Animated ProcessRig factory. Plumb drafts the request, the packet pauses at a human approval gate, Rivet builds it, a check sends it back for repair, and Folio prepares the handoff.](docs/assets/readme-factory.gif)

The **factory** defines how the team works. Its **blueprint** names the stages, workers, and decision points. A **thread** holds one work order, from intake through its decisions and artifacts.

| Stage | What happens |
| --- | --- |
| **Intake** | Write a request, attach source files, or start from a schedule, webhook, or connected event feed. |
| **Plan** | Plumb turns the brief into an [OpenSpec](https://github.com/Fission-AI/OpenSpec) proposal, design, requirements, and tasks. A worker can pause the run to ask for information or a file. |
| **Decide** | Review the draft at the gate, edit it when available, send it back with feedback, or approve the revision you want the builder to use. |
| **Build and check** | Rivet implements the approved work in an isolated Git workspace. A configured runner can execute checks and attach their results. |
| **Hand off** | Folio summarizes the change, verification, and open items. Download the artifacts or patch, or publish a draft pull request to an enabled GitHub project. |

The bundled coding factory provides Plumb, Rivet, and Folio. Add a specialist or an independent review stage when your workflow calls for one. Define parallel checks, joins, and rework routes in the blueprint.

<details>
<summary>Watch a draft go through revision, approval, and artifact review</summary>
<br>

![An animated sample workspace opens the OpenSpec artifact, requests a change, shows the revision diff, approves version 2, and opens the resulting CSV.](docs/assets/readme-review-flow.gif)

The animations are scripted product-site examples. The workspace screenshots below come from the running application.

</details>

## A quick tour

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/assets/readme-review.webp"><img src="docs/assets/readme-review.webp" alt="A BlackArc thread with the OpenSpec draft and revision controls open in the review drawer"></a>
      <p><b>Review the work.</b> Open the artifact at a gate, inspect its files, and keep the revision and your decision together.</p>
    </td>
    <td width="50%" valign="top">
      <a href="docs/assets/readme-blueprint.webp"><img src="docs/assets/readme-blueprint.webp" alt="The coding blueprint with stages, an approval gate, and the selected stage’s routing details"></a>
      <p><b>Follow the blueprint.</b> See current runs, nested scopes, parallel paths, and where a review can send work back.</p>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <a href="docs/assets/readme-worker-chat.webp"><img src="docs/assets/readme-worker-chat.webp" alt="Worker Chat showing the Plumb, Rivet, and Folio roles and a message composer"></a>
      <p><b>Talk to a worker.</b> Choose a specialist in Worker Chat, ask a question, and reopen the conversation later.</p>
    </td>
    <td valign="top">
      <a href="docs/assets/readme-studio.webp"><img src="docs/assets/readme-studio.webp" alt="Factory Studio showing the bundled factory’s source files and YAML blueprint"></a>
      <p><b>Build your team.</b> Create or import workers, give them skills and tools, assign models, and activate a validated factory revision.</p>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <a href="docs/assets/readme-trace.webp"><img src="docs/assets/readme-trace.webp" alt="A completed coding thread with its event trace, run details, and artifacts"></a>
      <p><b>Inspect the evidence.</b> See tool calls, stage results, approvals, and retries. Open the failed attempt and resume from its checkpoint.</p>
    </td>
    <td valign="top">
      <a href="docs/assets/readme-metrics.webp"><img src="docs/assets/readme-metrics.webp" alt="Metrics with period, project, and workflow filters and a summary of run outcomes"></a>
      <p><b>Find runs that need attention.</b> Filter outcomes by period, project, or workflow. Open the failed run from its list or investigate blocked work in Improve.</p>
    </td>
  </tr>
</table>

### Evaluate and improve a factory

![The Evaluation page showing the Release notes benchmark suite, configuration choices, and benchmark run history.](docs/assets/readme-evaluation.webp)

- **Score a completed thread.** Select a scorer, run it against the thread, and inspect the result and its rationale. A configured scorer can use a model judge or test recorded stage data directly.
- **Compare configurations.** Run the same benchmark tasks against multiple configurations. Inspect scores, elapsed time, and token usage for the trials that produced the result.
- **Keep the history.** Compare factory revisions or restore a saved revision. Existing threads retain the definition they started with. Use **Improve** to investigate failures, rejections, and runs that need input.

[Evaluation and workspace navigation](docs/operations.md#navigate-the-workspace) · [Data scorers](docs/behaviors.md#score-with-data) · [Bundled benchmark suite](factories/minimal/benchmarks/release-notes/)

## What you can build with it

| Capability | How it fits into a run |
| --- | --- |
| **File intake and worker questions** | Supply Excel `.xlsx`, CSV, TSV, PDFs with selectable text, or text and structured files when starting a thread or answering a worker. Workbook context includes worksheet rows and cell fill colors. |
| **Models by worker** | Assign OpenAI, Anthropic, Gemini, a supported Claude or ChatGPT account, or an OpenAI-compatible endpoint. Different workers can use different models, including local ones. |
| **Custom workers and reusable skills** | Define a role in Markdown, attach a playbook or ordered skill stack, and specify the tools that worker may use. A dedicated worker can answer routine questions from other workers when configured. |
| **Automation and integrations** | Start work on a schedule, from signed webhooks, from Jira or a JSON feed, or from supported email intake. Connect approved MCP, HTTP, Composio, or web research tools. |
| **Branches, gates, and hooks** | Run independent steps in parallel workspaces, join the results, route on typed outputs, or start a related workflow when a stage finishes. An approval can pause work for a human. |
| **Deterministic behaviors** | Run a lookup, calculation, or check in a locked runner with typed input and output. Its result can determine the next stage without a model call. |
| **Durable recovery and workspaces** | Keep waiting requests and run history across restarts. Retry a failed stage from its checkpoint. Persistent workspaces can carry pinned state across runs with controlled write-back. |
| **Review and delivery** | Edit changed Markdown at gates and inspect revisions, approval notes, tool activity, and verification results. Download files or a Git patch, or publish a draft PR with the run record. |

The checked-out workspace uses the **BlackArc theme** by default. Pick a theme under **Settings → Appearance** and use the top-bar control to switch light and dark mode. See [release notes](docs/release-notes.md) for the distinction between the current checkout and prior releases.

## Business workflow examples

Create a factory under **Factory → Blueprint & files → New factory**, or import an example folder.

| Factory | A typical run | Output |
| --- | --- | --- |
| [Software delivery](factories/minimal/) | Turn a request into an OpenSpec change, approve it, implement it, and record the checks. | Reviewed spec, verification evidence, and a Git patch or configured draft PR. |
| [Sales quoting](factories/examples/quoting/) | Read a labeled Gmail request, look up item costs in a read-only ERP connection, and send the price through review. | Customer quote and separate internal cost review. |
| [Service intake](factories/examples/service-intake/) | Classify a request, draft a reply, and review the proposed action before handoff. | Approved handoff and draft response. |

## Think in work orders

| Concept | Meaning |
| --- | --- |
| **Factory** | The long-lived definition of the team, its workflows, models, tools, and policies. |
| **Blueprint** | The executable graph for one kind of work, including stages, transitions, branches, and gates. |
| **Worker** | A specialist with role instructions, a model assignment, skills, and an allowed set of tools. |
| **Project** | A named group of runs that can start from an empty workspace or a registered Git checkout. |
| **Thread** | One run or standalone worker conversation, with a pinned factory definition and a history of events. |
| **Artifact** | A piece of work you can inspect, approve, or download. Examples include an OpenSpec draft, a report, and a patch. |
| **Behavior** | A deterministic step with a typed input and output. Its stored result can route or score a run. |

[Open Factory Spec](docs/open-factory-spec.md) describes the factory. [OpenSpec](https://github.com/Fission-AI/OpenSpec) describes an individual software change.

## Factories as code

A factory is a directory of YAML and Markdown. The [bundled software factory](factories/minimal/) includes worker instructions, stage prompts, a runner definition, a webhook, a scorer, and a benchmark suite. The planning gate lives in the blueprint.

```yaml
blueprint:
  worker: plumb
  start:
    to: research
  stages:
    research:
      worker: plumb
      prompt: { file: stages/research.md }
      gates:
        implementation-approval:
          prompt: Approve the OpenSpec change for implementation?
      to: implement
    implement:
      worker: rivet
      prompt: { file: stages/implement.md }
      to: document
    document:
      worker: folio
      prompt: { file: stages/document.md }
      to: end
```

In Factory Studio, create an editable factory, add a file such as `workers/release-reviewer/worker.md`, and assign that worker to a stage. Save to validate and activate the revision. You can also import a complete factory folder or a worker folder with its skills and tool notes.

[Create a worker](docs/operations.md#create-a-worker-or-attach-a-specification) · [Author a blueprint](docs/operations.md#author-a-blueprint) · [Schedule work](docs/operations.md#schedule-or-trigger-work)

## Architecture

ProcessRig runs as a Node.js control plane with a browser workspace and a local SQLite data directory. The control plane executes the blueprint, manages thread state, calls the model endpoints and tools you configure, and hands off verification to a local or standalone runner.

| Location | Responsibility |
| --- | --- |
| [`apps/server`](apps/server/) and [`apps/web`](apps/web/) | API, scheduling, event stream, workspace, and Factory Studio |
| [`packages/engine`](packages/engine/) and [`packages/harness-api`](packages/harness-api/) | Workflow routing, worker runtime, tool calls, and checkpoints |
| [`packages/sandbox`](packages/sandbox/) and [`packages/run-store`](packages/run-store/) | Verification and behavior runners, SQLite state |
| [`factories/`](factories/) | Bundled workflows and public examples |

[Architecture diagram](docs/assets/architecture.svg) · [Run lifecycle](docs/assets/run-lifecycle.svg) · [Thread states](docs/assets/thread-states.svg)

## Security model

ProcessRig is designed for a trusted operator group per instance. It binds to loopback by default. Configure operator authentication and a trusted TLS proxy before exposing it. Model and integration credentials are managed on the host, and the factory controls worker tool access and allowed writes. Docker verification can run without network access. GitHub delivery is opt-in for a project and creates draft pull requests after an approved gate.

[Access and data](docs/operations.md#access-and-data) · [Enterprise evaluation](docs/enterprise.md) · [Security reporting](SECURITY.md)

## Run and deploy

Use [`.env.example`](.env.example) to configure the host, port, and local data directory. Register checkouts in **Projects → New project** or from the **GitHub** card under **Settings → Connections**. Back up the data directory and deployment configuration. Set up the model accounts, tools, and GitHub destinations you intend to use. For always-on hosting, see the [systemd deployment guide](docs/systemd.md).

```sh
npm run validate      # Validate bundled factory definitions
npm test              # Run the application tests
npm run build         # Build the workspace application
```

## Documentation

| Guide | Use it for |
| --- | --- |
| [Documentation index](docs/README.md) | Finding the right guide for a task |
| [Operations](docs/operations.md) | Models, tools, approvals, runners, automations, and GitHub delivery |
| [Open Factory Spec guide](docs/open-factory-spec.md) and [compatibility ledger](docs/ofs-compatibility-ledger.md) | Implemented spec features and ProcessRig extensions |
| [Behaviors](docs/behaviors.md), [persistent workspaces](docs/workspaces.md), and [skill stacks](docs/skill-stacks.md) | Building reusable jobs, state, and worker instructions |
| [Release notes](docs/release-notes.md) | Version history and upgrade steps |

## License

[Apache License 2.0](LICENSE). Vendored references retain their own licenses.

<div align="center"><sub>Built by <b>BlackArc</b>.</sub></div>
