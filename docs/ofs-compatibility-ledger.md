# Open Factory Spec 0.2.0 compatibility ledger

What ProcessRig validates and runs from the Open Factory Spec, and where the operator must configure or accept a limit. The ledger follows upstream section numbers for commit `131a6e04ef01c287967a0470a55a9cf48b05b907`. See the [GitHub specification](https://github.com/warpdotdev/open-factory-spec/blob/131a6e04ef01c287967a0470a55a9cf48b05b907/SPEC.md) and the [Operator guide](open-factory-spec.md).

## Summary

| Question | Answer |
| --- | --- |
| What does `npm run validate` check? | The public specification combines JSON Schema rules, checks across files, and execution semantics. A successful `npm run validate` checks the first two for supported resources. |
| What else does a run need? | Its configured models, connections, and execution environment. |
| What fails runtime admission? | External harnesses, authored harness authentication and reasoning settings, worker secret injection, and unapproved MCP endpoints. See [Runtime admission](#runtime-admission). |
| What is unavailable? | Warp-hosted catalogs and shared model routers. macOS, Windows, GUI execution, and authored registry credentials in runners. |

## Sections

| Area | Sections |
| --- | --- |
| Files and loading | [§1 Version and extensions](#1-version-and-extensions) · [§2 Layout and identity](#2-layout-and-identity) · [§3 YAML and Markdown](#3-yaml-and-markdown) · [§4 Local inheritance](#4-local-inheritance) · [§4.1 Shared components](#41-shared-components) |
| Hooks | [§4 Hooks](#4-hooks) |
| Resources | [§5.1 Factory](#51-factory) · [§5.2 Workers](#52-workers) · [§5.3 Blueprints](#53-blueprints) · [§5.4 Automations](#54-automations) · [§5.5 Runners](#55-runners) · [§5.6 Webhooks](#56-webhooks) · [§5.7 Scorers](#57-scorers) · [§5.8 Benchmarks](#58-benchmarks) |

## Files and loading

### §1 Version and extensions

**Validated or executed by ProcessRig**

- Validates against the pinned public 0.2.0 JSON Schemas.
- Core objects reject unknown keys and permit `x-` extensions.

**Operator boundaries**

- ProcessRig's runtime extensions use `x-blackarc`.
- Behaviors, stage data, data tests, skill stacks, and stage time limits are extensions. A factory that uses them still validates against 0.2.0, and a behavior stage keeps `worker` and `prompt`. [Extension keys](open-factory-spec.md#extension-keys-for-behaviors-and-stacks)
- Historical 0.1 and Warp's `v1alpha1` runtime format require conversion.

### §2 Layout and identity

**Validated or executed by ProcessRig**

- Uses path-derived resource identities and enforces distinct names for scorers and benchmark suites.
- Factory reads reject referenced symlinks and paths outside the root.

**Operator boundaries**

- Factory Studio accepts recognized source paths and bounded uploads.

### §3 YAML and Markdown

**Validated or executed by ProcessRig**

- Rejects duplicate YAML keys.
- Validates resource frontmatter and passes Markdown prompts and rubrics as text.

**Operator boundaries**

- The loader accepts LF and CRLF and rejects YAML alias expansion.

### §4 Local inheritance

**Validated or executed by ProcessRig**

- Resolves worker defaults and automation overrides separately from scorer defaults.
- Explicitly clearing harness authentication removes the inherited value.
- Worker-local skills take precedence over factory skills with the same name.

**Operator boundaries**

- The operator configures available providers, runners, and service connections.

### §4.1 Shared components

**Validated or executed by ProcessRig**

- Resolves files from registered local Git trees.
- Supports selected components, named bundles, inheritance, canonical in-place overrides, and inspection of the resolved commit and source path.
- Saved editable revisions preserve the selected commits on restart.

**Operator boundaries**

- Unregistered sources and unresolved references fail validation.
- Warp-hosted catalogs and shared model routers are unavailable.

## Hooks

### §4 Hooks

**Validated or executed by ProcessRig**

- Supports the `processrig` profile and its `preToolUse` event.
- Resolves worker hooks before factory hooks.
- Strict sources fail closed, non-strict load failures produce diagnostics, and deny rules take precedence.

**Operator boundaries**

- Host paths require explicit approval.
- Repository policies read tracked files at checkout `HEAD`.
- `ask` can deny the call or fail the run.

## Resources

### §5.1 Factory

**Validated or executed by ProcessRig**

- Rejects ambiguous repository declarations when multiple forges are configured and validates `requiredRepos` against declared repositories.
- Prepares eager, requested, and required local repositories in model mode.

**Operator boundaries**

- Repository declarations identify dependencies.
- The host grants access by mapping them to registered local projects.
- Secondary checkouts are available to read/list tools.

### §5.2 Workers

**Validated or executed by ProcessRig**

- Requires exactly one foreman, validates worker runner references, and accepts factories with or without an inline blueprint.
- Model-backed workers in a factory without a blueprint can dispatch an allowed delegate.

**Operator boundaries**

- `spawnableBy` defines the allowance for a worker, with a foreman-only default for regular workers.
- The runtime bounds delegation and rejects recursive delegation within a chain.
- The `x-blackarc.timeoutMinutes` extension sets an optional time limit for the worker's stages. With none set, a stage has no time limit. Cancel stops a stage at once either way. A single model request still ends after `BSF_MODEL_IDLE_TIMEOUT_MINUTES` with no data.

### §5.3 Blueprints

**Validated or executed by ProcessRig**

- Checks global stage IDs, scope-local transitions, nested staffing, and a reachable end in each scope.
- Disconnected stages can be targeted directly.
- Model calls receive the authored input and output instructions and bounded prior results.

**Operator boundaries**

- Inline worker continuity uses recorded results.
- Approval gates collect the operator's decision and comments.
- The `x-blackarc.parallel` extension provides isolated branches and a conflict-checked join.
- The `x-blackarc.timeoutMinutes` extension on a worker stage overrides its worker's limit. `0` means no limit. A scope or behavior stage refuses it; a behavior uses its own `timeoutSeconds`.
- The `x-blackarc.reviewFiles` extension on a stage with a gate chooses and orders the changed files in its review. Without it, a review holds changed `deliverables/` files and all other changed Markdown. The operator can edit both.
- The `x-blackarc.answerInputWith` extension on a factory or a worker stage names the worker that answers `request_input`. A scope or behavior stage refuses it. The answering worker has read tools only and never decides a gate.
- The `x-blackarc.behavior` extension runs a stage in code in the locked runner, saves a versioned data record, and needs an approved runner image. [Behaviors](behaviors.md)
- The `x-blackarc.workspaces` extension on a factory declares persistent workspaces (ID, purpose, write mode, readers, editors, state files with schemas). The host binds each ID with `BSF_WORKSPACES`; a factory never names a path. On a stage, `x-blackarc.workspaces`, `writeBack` and `repin` choose what the stage reads, edits and writes back, and `behavior.mounts` mounts a workspace into a behavior. [Persistent workspaces](workspaces.md)
- The `x-blackarc.if` extension routes edges and gates on data in code. A behavior's conditional edges must all carry it, a worker field it reads must be an enum or a boolean, and only behavior data can skip a gate.
- A behavior with `effects: write` loads only behind an unconditional gate that no rejection can bypass. Writes are journaled so a retry does not repeat them.

### §5.4 Automations

**Validated or executed by ProcessRig**

- Validates worker and stage targets and UTC cron schedules.
- An automation may have at most one unnamed schedule.

**Operator boundaries**

- Webhook, configured feed, and tool-poll profiles determine the events ProcessRig can receive.
- The optional timezone extension can change the calendar schedule's timezone.

### §5.5 Runners

**Validated or executed by ProcessRig**

- Validates platform fields and runner references.
- A named Linux runner executes verification commands and declared runner scripts using an allowlisted local Docker image and a disposable, offline workspace copy.

**Operator boundaries**

- The standalone remote runner is an instance-level verification default. macOS, Windows, GUI execution, and authored registry credentials are unavailable.

### §5.6 Webhooks

**Validated or executed by ProcessRig**

- Implements bearer, query-token, and raw-body signature authentication.
- The sender supplies JSON and automation predicates use scalar comparisons.

**Operator boundaries**

- Signature profiles are `github` and `hmac-sha256`.
- Secret names resolve through server configuration.
- The operator controls proxy exposure.

### §5.7 Scorers

**Validated or executed by ProcessRig**

- Supports worker, stage, and task targets, including nested-stage evidence.
- Validates target references, labels, and passing thresholds.
- Scores eligible model runs automatically using configured sampling, or evaluates completed evidence on request.

**Operator boundaries**

- A judge uses a configured model without worker tools.
- The `verification` extension uses recorded exit codes.
- The `data` extension passes or fails on a stage data test, with no model.

### §5.8 Benchmarks

**Validated or executed by ProcessRig**

- Validates suite and task membership, targets, and worker model variants.
- Supports pinned commits for multiple registered projects and task-scope runs in factories with or without a blueprint.

**Operator boundaries**

- Each trial uses an isolated workspace.
- GitHub delivery and worker connectors are disabled for trials.
- A task can pin up to eight repositories, and each suite is limited to 48 trials.

## Runtime admission

The native harness uses ProcessRig model profiles and supports operator-registered Streamable HTTP MCP tools. External harnesses, authored harness authentication and reasoning settings, worker secret injection, and unapproved MCP endpoints fail runtime admission. Factory `cloudProviders` and `integrations` pass their upstream schema checks. Configure actual cloud identity and application connections separately on the host. See [Operations](operations.md).

## Verification

```sh
npm run validate -- /path/to/factory   # factory source check
npm test                               # runtime tests
```

The audit also used local fixtures for ambiguous and missing repository references, nested foreman and containment restrictions, disconnected stages, multiple unnamed cron schedules, and explicit authentication clearing. A loopback model verified that a run can read a required deferred repository and that a strict `processrig` policy denies a matching tool call before changes are made. A task benchmark without a blueprint delegated to an allowed worker, read two historical repository revisions, and stored the judge's result.
