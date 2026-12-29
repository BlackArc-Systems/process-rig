## Context

References are to `main` at `3073c04` and Pi 1.12.0.

- `runWorker` in `packages/harness-api/src/index.mjs` first builds the system prompt, the user message and the tool list from the factory, then runs a loop: call the model, run the tools, repeat. Only the loop and the file tools move to Pi.
- `createAgentSession()` takes a `resourceLoader`, `customTools`, `tools`, `sessionManager`, `settingsManager` and `modelRuntime`. The `full control` example replaces all discovery.
- Pi's file tools and `bash` take an `operations` object, so they can act somewhere other than the host. `grep` always starts the host's `rg`, so its `execute` must be replaced.
- Pi has no sandbox and no approval step. Its docs say to supply both.
- Pi's docs list API keys and tokens for Anthropic, and no Claude plan sign-in.

A trial on 2026-12-28 ran the coding-workflow factory's `principled-coder` through `createAgentSession` with a provider that calls `requestModel`. With Claude Sonnet on the Claude account it edited one line of a 40,001-line file, ran one check in the locked container and called `submit_result`: 5 model calls, 15 seconds. The model saw only the factory's tools, a call to an unlisted `bash` was refused, and no planted project instruction reached it. The trial used the current file tools, not Pi's, and did not test `bash`, pausing, delegation, compaction or cancel.

## Goals / Non-Goals

**Goals:** One generic Pi agent for each worker, fully described by the factory. The same result, or better, for every factory feature. The same safety as today.

**Non-Goals:** Pi's terminal screens, extensions, packages or saved sessions. Replacing the stage engine. Letting a repository change how a worker behaves.

## Decisions

As built, ProcessRig runs every tool and Pi runs the conversation. Both engines share one `runTool`, so decisions 4 to 7 hold without Pi's own file tools or `beforeToolCall`: the file tools keep their checked access to the workspace, and only `bash` uses the container's copy.

1. **The factory is the only source.** Supply a `ResourceLoader` that returns the compiled system prompt and skills and nothing else. No `AGENTS.md`, `.pi` folder, user settings, extension, theme or default prompt is read. Settings and sessions are in memory. A test puts an `AGENTS.md`, `CLAUDE.md` and `.pi/` in the project and checks that no text from them reaches the model. Pi 1.12.0 still adds a `<model>` and a `<cwd>` block, with the host path, to a supplied prompt. Remove both in the model provider, and test that the prompt sent equals the compiled prompt.
2. **Tools are listed, never assumed.** Pass exactly the tools the factory and the worker allow. A tool that is not listed does not exist for that worker.
3. **Keep the factory's tool names.** `list_files`, `search_files`, `read_file`, `write_file`, `delete_file`, `verify` and `read_diff` keep working in `tools:`. Hook rules, protected paths and the Studio picker use these names. Add two: `edit_file` and `bash`.
4. **Run tools in the locked container.** One container for each worker stage: no network, read-only root, no capabilities, user 65534, no secrets. It holds a copy of the workspace without `.git`. All file tools and `bash` act on that copy.
5. **Bring changes back through the rules.** After each call that can write, compare the copy with the workspace. Check every changed path against protected paths, the spec lock, hook rules and the worker's write level. If one is refused, undo the whole call in the copy and tell the worker which path. A worker that cannot write gets `bash` with a copy that is thrown away.
6. **Keep ProcessRig's model connections.** Register one Pi provider whose `streamSimple` calls `requestModel`. Local models, API keys, the ChatGPT account and the Claude account then work as they do now, with the model pinned to the run. Move single providers to Pi's own adapters later, only if it helps.
7. **Rig tools are Pi custom tools.** `submit_result`, `request_input`, `delegate_worker`, runner tools, web, HTTP, Composio, MCP and persistent workspace tools keep their code and get a thin Pi wrapper. Hook rules run in `beforeToolCall`.
8. **Ending a stage.** `submit_result` and an unanswered `request_input` return `terminate: true`. For a typed stage, plain text gets one reminder, as today.
9. **Trace.** Map Pi's events to the current records, so the screens and measurements do not change. Record a compaction as an event.
10. **One tool at a time.** Use sequential tool execution first, because the copy is shared.

## Parity

Each row has a test that runs on both engines. The Pi engine becomes the default only when all pass.

| Factory feature | How Pi gets it |
| --- | --- |
| `systemPrompt`, worker prompt, stage prompt, inputs, outputs | Compiled system prompt |
| Skills and skill stacks | In the prompt as today, with digests checked by the loader |
| `tools` on factory and worker | Exact tool list |
| Worker `model`, provider pins | Provider in decision 6 |
| `automationLevel`, protected paths, hook policies | Write check in decision 5, `beforeToolCall` |
| `runners`, setup commands, `runnerTools` | The container image and custom tools |
| `produces` and `stageData` | `submit_result` and the user message |
| `answerInputWith`, needs input | `request_input` |
| Delegates and dynamic workers | `delegate_worker` |
| Web, HTTP, Composio, MCP, network policy | Custom tools, filtered as today |
| Persistent workspaces | Custom tools |
| Attached repositories | Read-only folders in the container |
| Parallel scopes | One container and copy for each branch |
| Draft revision and OpenSpec preparation | Same limits on paths that can change |
| Time limit, idle limit, cancel | `session.abort()`, then remove the container |
| Stage retry | A new session from the workspace checkpoint |
| Secret redaction | On model text, tool results and trace |

Behaviors, gates, routing and delivery do not use a worker loop, so they do not change.

## Risks / Trade-offs

- **Claude account.** Each turn starts the Claude program again with the whole conversation as text. Pi does not fix that. It is a limit of the connection, so measure it on its own.
- **Remote runner.** `BSF_RUNNER_URL` only runs a check. A host without local Docker keeps the current loop.
- **Pi changes fast.** Pin the version, and run the parity tests before each update.
- **Memory.** One container for each running worker. The concurrency settings already limit how many run.
