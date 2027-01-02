# ProcessRig documentation

ProcessRig is a self-hosted workspace that turns a request into a reviewed spec, a verified change, and a draft pull request, with a human approval at every point that matters. These guides cover how to run it, secure it, and define your own factories.

![A work order moves from intake, to a drafted spec, to a human approval gate, to implementation and verification, to a handoff with a Git patch or draft pull request](assets/how-it-works.svg)

## Start here

New to ProcessRig? Follow these steps in order.

1. Read [Why ProcessRig](../README.md#why-processrig) and [How it works](../README.md#how-it-works).
2. Run the [Quick start](../README.md#quick-start). No provider account is needed, because demo mode uses canned worker output.
3. Learn the screens in [Navigate the workspace](operations.md#navigate-the-workspace).
4. Connect real models with [Configure model-backed work](operations.md#configure-model-backed-work) and [Assign models to workers](operations.md#assign-models-to-workers).
5. Point ProcessRig at your code with [Register repositories](operations.md#register-repositories).
6. Define your own workflow with the [Open Factory Spec guide](open-factory-spec.md).

> [!TIP]
> Before you expose an instance to other people, read [Enterprise evaluation](enterprise.md), [systemd deployment](systemd.md), and the [security policy](../SECURITY.md).

## All guides

| Guide | What it covers | Who it is for |
| --- | --- | --- |
| [Operations](operations.md) | Workspace tour, models, workers, automations, hooks, runners, delivery | Operators |
| [systemd deployment](systemd.md) | Service accounts, private access, recovery | People who host ProcessRig |
| [Enterprise evaluation](enterprise.md) | Access, data flow, permissions, backups | Security and platform reviewers |
| [Open Factory Spec guide](open-factory-spec.md) | How ProcessRig reads and extends OFS | Factory authors |
| [Local MCP and CLI](mcp.md) | Create and run factories from Claude Code or a terminal | Factory authors and operators |
| [Behaviors](behaviors.md) | Jobs in code, stage data, routing on data, write effects | Factory authors |
| [Persistent workspaces](workspaces.md) | Folders a run reads, edits and writes back: state files, per-key merge, gates | Factory authors and operators |
| [Skill stacks](skill-stacks.md) | Ordered skill layers for a worker | Factory authors |
| [OFS compatibility ledger](ofs-compatibility-ledger.md) | Supported and extended spec features | Factory authors and reviewers |
| [Release notes](release-notes.md) | What changed in each release | Everyone, especially before an upgrade |
| [Security policy](../SECURITY.md) | How to report a vulnerability | Everyone |

## Common tasks

| I want to | Go to |
| --- | --- |
| Answer a waiting worker or retry a failed stage | [Respond to a worker or retry a stage](operations.md#respond-to-a-worker-or-retry-a-stage) |
| Run work on a schedule or event | [Schedule or trigger work](operations.md#schedule-or-trigger-work) |
| Run stages side by side | [Parallel branches](operations.md#parallel-branches) |
| Run checks in a container | [Verification runner](operations.md#verification-runner) |
| Use an eligible ChatGPT plan | [Use an authorized ChatGPT plan token](operations.md#use-an-authorized-chatgpt-plan-token) |
| Upgrade | [Upgrade an existing checkout](release-notes.md#upgrade-an-existing-checkout) |

## More in the project README

- [A quick tour](../README.md#a-quick-tour) with screenshots
- [Think in work orders](../README.md#think-in-work-orders): the core concepts
- [Architecture](../README.md#architecture)
- [Factories as code](../README.md#factories-as-code)
- [Security model](../README.md#security-model)
- [Run and deploy](../README.md#run-and-deploy)
