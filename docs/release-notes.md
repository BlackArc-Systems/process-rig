# ProcessRig release notes

What changed in each release, newest first.

| Release | Headline |
| --- | --- |
| [0.7.2](#072) | First downloadable Mac app, and notices when a new version is available |
| [0.7.1](#071) | Local MCP and terminal commands for factory authoring and runs, an agent guide, and a universal Mac app |
| [0.7.0](#070) | Named projects, repository registration, connection cards, richer approvals, live run directions, and GitHub and Jira delivery |
| [0.6.0](#060) | Behaviors (jobs in code), persistent workspaces, skill stacks, shared secrets, Claude and ChatGPT accounts, web research, workers that answer workers, no stage time limit by default |
| [0.5.0](#050) | Read and write access for Composio tools, approvals checked in code, worker automation levels |
| [0.4.0](#040) | Factory operations views, revision history and restore, blueprint navigation, rewritten guides |
| [0.3.0](#030) | Ticket and email intake, Factory Studio updates, business workflow templates, shared components |
| [0.2.0 preview](#020-preview) | Needs input, stage recovery, review and handoffs, starter workers |
| [0.1.0 preview](#010-preview) | First preview of the self-hosted factory runtime |

> [!TIP]
> Updating an existing install? Follow [Upgrade an existing checkout](#upgrade-an-existing-checkout).

## 0.7.2

- **Mac download.** The universal DMG is attached to the GitHub release. It is not signed with an Apple Developer ID, so the first launch needs one approval in System Settings. [Install ProcessRig on a Mac](macos.md)
- **New version notices.** The Mac app checks for updates at launch and every four hours. A notice at the bottom left opens the download page. A build signed with a Developer ID downloads the update and installs it when you quit.
- **Version number.** The bottom left of the window shows the ProcessRig version next to the Open Factory Spec version.
- **Bundle signature.** The app bundle now has a complete ad hoc signature. Earlier local builds failed macOS signature verification.

## 0.7.1

- **Local MCP.** Use Claude Code to validate and import factories, save revision-aware source edits, start runs, inspect the trace and review files, and answer worker questions. The operator handles approval gates in ProcessRig.
- **Terminal commands.** Use `factory validate`, `factory import`, `factory update`, and `factory run` from a source checkout or the bundled Mac launcher. [Setup and examples](mcp.md)
- **Agent guide.** Start with the [factory authoring map](../AGENTS.md) for the Open Factory Spec, ProcessRig extensions, and advanced patterns.
- **Mac desktop app.** The universal bundle includes the local server, UI, and MCP launcher. The public DMG and automatic updates depend on [Apple signing and notarization](macos.md#publish-a-release).

## 0.7.0

### Projects and connections

- **Named projects.** Group run history by project and select it when starting a run, setting a schedule, or configuring an automation. A project can use an empty workspace or a Git checkout. Changing its checkout applies to future runs.
- **Repository registration.** Add a checkout from **Projects → New project** or the **GitHub** connection card. Enter an ID and the path to an existing checkout on the ProcessRig host. Registrations persist across restarts. [Register repositories](operations.md#register-repositories)
- **Connection cards.** Open GitHub, Jira Cloud, and Composio settings in their own dialogs.

### Reviews, workers, and delivery

- **Edit what you approve.** At every gate, a review holds the changed deliverables and every other Markdown file the run changed. Markdown opens in a rich text editor, and your edit goes to the real file, also when you return the work for rework. `x-blackarc.reviewFiles` can choose the files.
- **A note goes through when you approve.** The next workers read an approval note as your message to the run.
- **Steer a running workflow.** A message box on a queued or running workflow sends a new direction to the current worker and every later one. The stage does not start again.
- **Workers on Pi.** Pi runs every worker in every factory. Long conversations are summarized instead of failing. ProcessRig still runs every tool under the factory's rules.
- **Provider prompt caching.** Model connections reuse eligible prompt prefixes through the provider's cache.
- **A shell for workers.** `bash` runs commands in a locked container that lasts for the stage, and `edit_file` changes several pieces of a file at once. Both must be listed in `tools`.
- **A Jira filter for each automation.** `x-blackarc.jql` lets several factories share one Jira connection and take different cards.
- **Bigger code steps.** A behavior can ask for more processors and memory with `instanceShape`, for full test suites.
- **Checks can take hours.** A check has a day instead of two minutes, and a behavior can set `timeoutSeconds` up to a day.
- **Files of any size.** A worker reads a large file in parts, and `write_file` with `replaces` changes one piece of it and leaves the rest. Files over 128 KiB used to fail.
- **Search.** `search_files` finds exact text in the whole repository, so a worker does not open folders one by one. Add it to a worker's `tools` list when the worker has one.
- **Readable results.** Questions, answers and other typed results show as headings, lists and labels, not JSON.
- **Clearer trace.** Each file tool shows its file or search text, and the reason when it fails.
- **Run again.** A finished run can start again with the same request or card and the current factory. Your messages and gate notes go with it.
- **Jira follows the pull request.** With `x-blackarc.ticketUpdates`, the ticket gets the pull request link and a new status when the pull request is created, and another status when it is merged.
- **The factory writes its pull request text.** `deliverables/PR.md`, or the file in `x-blackarc.pullRequestFile`, becomes the title and description. Without it, ProcessRig describes the run. Every pull request has a run record with your messages and approvals.
- **Runs start from GitHub.** A run on a mapped project fetches every branch first and starts on the newest base branch.
- **Optional behavior inputs.** A run with no event leaves out an input that the behavior does not require.
- **Larger workspaces.** Checks and behaviors can copy workspaces larger than 32 MiB. Copies use disk storage and have a separate time budget from command execution.
- **Reviewers in a parallel scope see the diff.** `read_diff` now shows the changes of the whole run there. It used to return "No changes."

### Upgrade notes

- Back up the existing data directory and follow [Upgrade an existing checkout](#upgrade-an-existing-checkout). The control plane creates the repository registry in its existing SQLite database.
- Existing repository IDs in `BSF_PROJECTS` continue to work. Console registration can use other IDs.
- Update any standalone verification runner alongside the control plane.

## 0.6.0

### Highlights

- **Behaviors.** A stage can run one job in code, in the locked runner, with typed input and output and no model. [Behaviors](behaviors.md)
- **Stage data.** Behavior and typed worker results are versioned records. Rework adds a version; nothing is overwritten. The run inspector lists them.
- **Routing in code.** `x-blackarc.if` tests data on edges and gates without the routing model.
- **Data scorers.** `x-blackarc.method: data` scores a run on a data test, at zero tokens.
- **run.git.** A behavior stage can read the workspace's changed paths and HEAD as `run.git`.
- **Write effects.** A behavior that writes to an outside system needs an unconditional human gate before it, and a retry never sends a write twice.
- **Persistent workspaces.** A run can read a pinned copy of a folder that lives outside it, edit the copy, and write the changes back at a set point. A change that conflicts with the live folder writes nothing. [Persistent workspaces](workspaces.md)
- **Skill stacks.** A worker can load an exported skill stack in a fixed order, checked by digest. [Skill stacks](skill-stacks.md)
- **Studio.** Code badges on behavior stages, behavior rows with input and output in the trace, workspace badges, and a write-back table.
- **No stage time limit by default.** A worker stage used to stop after 5 minutes. Now it runs until it finishes or you cancel it. To set a limit, use `x-blackarc.timeoutMinutes` on the stage or the worker, or `BSF_WORKER_TIMEOUT_MINUTES` on the host. The most specific one wins, and `0` means no limit. Studio shows the limit in the stage details.
- **No fixed cap on a worker's work.** A stage used to fail after 25 model calls, at 512 KB of conversation, or when one turn asked for more than 12 tools, and its final answer was cut at 32,000 characters. These caps are gone, so a worker can read a large codebase. A stage ends when the worker finishes, when you cancel it, at a time limit you set, or when the conversation is longer than the model's context window. Long streamed answers from Claude and ChatGPT accounts are no longer cut off. One update of a state file can hold any number of changes, not 50.
- **Model idle timeout.** One model request that sends no data for 10 minutes now fails (`BSF_MODEL_IDLE_TIMEOUT_MINUTES`). The timer restarts on every chunk, so a long streaming answer is never cut. ChatGPT plan answers no longer stop at 2 minutes.
- **Secrets.** Settings has one encrypted list of keys and values that every factory's tools share by name. [Secrets](operations.md#share-secrets-with-tools)
- **Your accounts and model servers.** Connect your own Claude or ChatGPT account, or add a LiteLLM or other compatible server by address. [Accounts](operations.md#connect-your-claude-or-chatgpt-account)
- **Workers answer workers.** Name a worker that answers other workers' questions, so an unattended run does not stop. Off by default. Doubtful answers and approvals still come to you. [Let a worker answer questions](operations.md#let-a-worker-answer-questions)
- **Web research.** Workers on any model can search the web and read pages through a connected provider. Off by default. [Web research](operations.md#give-workers-web-research)
- **Thinking switch.** A Chat Completions profile can turn model thinking on or off with `thinking`. [Profile fields](operations.md#profile-fields)
- **Calls with no answer.** A behavior can mark a planned HTTP call with `allowNoAnswer`, so a timeout or an unreachable host returns a result and the stage continues. [Behaviors](behaviors.md)

### Fixes

- A stored factory that no longer loads does not stop the server. Studio marks it **Unavailable**, and you can repair it there. [Import a factory](operations.md#import-a-factory)
- A factory import keeps the factory's own `behaviors/` and `schemas/` folders.
- Behaviors load from a folder that is reached through a symlink, such as the macOS temp folder.

### Upgrade notes

- Nothing changes for a factory that does not use the new keys, except that worker stages no longer stop at 5 minutes. To keep a cap, set `BSF_WORKER_TIMEOUT_MINUTES=5`.
- A worker that never finishes is no longer stopped after 25 model calls. To bound unattended runs, set `BSF_WORKER_TIMEOUT_MINUTES` or `x-blackarc.timeoutMinutes`.
- A missing `tokenEnv` or webhook secret no longer stops the server at startup. The call that needs it fails and names the secret.
- To use persistent workspaces, bind each workspace ID to a host folder in `BSF_WORKSPACES`. [Bind it on the host](workspaces.md#bind-it-on-the-host)
- To run behaviors for real, build the runner image and add it to `BSF_BEHAVIOR_RUNNERS` and `BSF_RUNNER_IMAGES`. [Run a behavior on the host](behaviors.md#run-a-behavior-on-the-host)
- To use shared behaviors, register the Git source in `BSF_OFS_SHARED_SOURCES`.
- Then follow [Upgrade an existing checkout](#upgrade-an-existing-checkout).

## 0.5.0

### Highlights

- **Read and write Composio tools.** A binding can now use `access: write` for Gmail drafts, Google Calendar events, Google Sheets rows, and Twilio texts. Each write binding names its stages and its approval. ProcessRig sends only values that match the approved file, once per thread, and never texts a number that sent STOP to the factory. [Let a factory write through Composio](operations.md#let-a-factory-write-through-composio)
- **More read tools.** Google Calendar free time, Google Sheets ranges, and Twilio messages. A read binding can be limited to stages.
- **Automation levels.** `x-blackarc.automationLevel` sets a worker from 0 (observe) to 4 (bounded autonomy). [Set a worker's automation level](operations.md#set-a-workers-automation-level)

### Upgrade notes

Existing bindings stay read-only. Follow [Upgrade an existing checkout](#upgrade-an-existing-checkout).

## 0.4.0

### Highlights

- **Factory operations.** **Projects** finds a repository's runs or starts one with that repository selected. **Metrics** shows run outcomes for a period, with project and workflow filters. **Workers** links to each worker's source, chat, and configuration. **Improve** lists failed, rejected, and input-blocked runs to investigate. These views use the latest 500 threads for the factory.
- **Factory revisions.** Compare saved source snapshots and import pins, then restore one. Restoring updates the active definition and scheduler configuration. Existing threads keep their pinned definitions.
- **Blueprint navigation.** Expand nested scopes, jump to a stage with the stage navigator, and see each stage's current threads and outgoing paths, including rework routes.
- **Quoting example.** The quoting factory now documents its read-only ERP cost lookup and Gmail intake. [Quoting factory integration example](../factories/examples/quoting/README.md)
- **Documentation.** Rewritten guides with a [documentation index](README.md), tables, step lists, and new diagrams.

See [Navigate the workspace](operations.md#navigate-the-workspace).

### Upgrade notes

Follow [Upgrade an existing checkout](#upgrade-an-existing-checkout).

## 0.3.0

### Highlights

- **Ticket and email intake.** Set up a Jira Cloud connection in Settings, or bind Composio Gmail reads for email-based workflows. Create and edit schedules with time zones, frequencies, and day checkboxes.
- **Factory Studio.** Browse worker folders with nested skills and tool notes, configure a later OpenSpec gate, select the stage for rejected work, and bind scripts to approved local Linux runners.
- **Business workflow templates.** Run quote and service requests through multiple workers, human review, and downloadable handoffs.
- **Shared components.** Use registered Git sources for reusable skills and other factory resources. [OFS compatibility boundaries](ofs-compatibility-ledger.md)

### Upgrade notes

Follow [Upgrade an existing checkout](#upgrade-an-existing-checkout).

## 0.2.0 preview

### Highlights

- **Needs input.** Model-backed workers can pause a thread for an operator answer or text attachment. Pending requests survive a restart and free the worker slot while waiting.
- **Stage recovery.** An operator can retry a failed stage from its workspace checkpoint in the same thread, with earlier approvals intact. The failed attempt’s trace and patch remain available for inspection.
- **Review and handoffs.** Draft revisions can be edited or returned for changes at approval gates. Required lifecycle hooks can pause a parent run until a linked child completes.
- **Starter workers.** The bundled workflow uses Plumb for design, Rivet for implementation, and Folio for handoff.

See [Worker input and stage recovery](operations.md#respond-to-a-worker-or-retry-a-stage).

### Upgrade notes

Follow [Upgrade an existing checkout](#upgrade-an-existing-checkout).

## 0.1.0 preview

ProcessRig by BlackArc combines a self-hosted factory runtime, a versioned operator workspace, and optional integrations. The application ships as source in this repository.

### Highlights

| Area | What you get |
| --- | --- |
| **Spec-driven work** | Plumb produces OpenSpec artifacts, an operator reviews the plan, Rivet implements and verifies approved work, and Folio prepares the handoff. Standalone worker conversations support follow-up. |
| **Factory Studio** | Create independent factories, import OFS trees and worker folders, edit blueprints visually or in YAML, and validate before activating a revision. Threads keep their intake revision. Starter workflows include V-model and agentic development lifecycle templates. |
| **Workflow controls** | Run semantic routes and gates, nested scopes, and dependency-aware parallel branches. The runtime reports conflicts before joining overlapping edits. |
| **Model profiles** | Route workers to OpenAI-compatible Chat Completions, OpenAI Responses, Anthropic, or Gemini. Discover model IDs, assign models in editable factories, and manage API keys for approved endpoint templates. |
| **ChatGPT plan inference** | Provision an externally authorized access token on the host for eligible use of the public OpenAI Responses API. [Setup](operations.md#use-an-authorized-chatgpt-plan-token) |
| **Automation and integrations** | Use calendar schedules, event feeds, read-only Jira search, authenticated intake, direct MCP, Composio, and registered HTTP endpoints. |
| **Governance and evaluation** | Apply approval and tool policies, inspect audit events, score completed work, and benchmark configurations against pinned Git checkouts. [OFS compatibility](ofs-compatibility-ledger.md) |
| **Delivery** | Record verification with a local or remote Docker runner. Download text deliverables and Git patches, or publish a draft pull request for an opted-in GitHub project. |

### Upgrade notes

#### Upgrade an existing checkout

1. Back up the configured data directory.
2. Install, check, and build.

   ```sh
   npm ci
   npm run validate
   npm test
   npm run build
   ```

3. Restart the control plane with its existing data directory and settings. Existing single-endpoint model configuration remains supported. Add optional provider, integration, or runner settings independently.
4. Update any schedules, lifecycle hooks, or API calls that target standalone workers in the bundled factory. Existing model and provider environment overrides still apply. [Worker model settings](operations.md#assign-models-to-workers)

   | Old worker ID | New worker ID |
   | --- | --- |
   | `astra` | `plumb` |
   | `sol` | `rivet` |
   | `luna` | `folio` |

5. Recheck a waiting gate, a model-backed thread, and each enabled integration before opening the instance to operators.

> [!IMPORTANT]
> The current deployment model is one control plane and one write-owning process per data directory. Verification can use a separate runner.

Release verification uses scripted demo runs, local model or provider fixtures, and isolated connector tests. Test your own credentials, provider account, network, and repositories before enabling external delivery.

See [Operations](operations.md) · [Enterprise evaluation](enterprise.md) · [OpenSpec change records](../openspec/changes/)
