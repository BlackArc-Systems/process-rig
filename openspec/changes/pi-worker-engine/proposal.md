# Run each worker as a Pi agent

## Why

`harness-api` has its own agent loop and its own file tools. It works, but every basic tool has to be built and kept up here: search and partial reads were missing until `3073c04`, and there is still no shell. Pi (`@earendil-works/pi-coding-agent`, MIT) already has a maintained loop, `read`, `write`, `edit`, `bash`, `grep`, `find` and `ls`, retries, and compaction for long conversations.

ProcessRig should own the factory: what a worker is told, what it can use, where it can look, and who approves. Pi should own how one agent works through a task.

## What Changes

- A worker can run on Pi: `x-blackarc.engine: pi` on the factory or the worker. The current loop stays the default until every row of the parity table in `design.md` passes.
- The factory spec drives everything. Pi gets only what the compiled factory gives it: prompt, skills, tools, folder, model, limits.
- Pi's file and shell tools run in the locked container on a copy of the workspace. File changes pass the same rules as `write_file` today.
- Stages, gates, hooks, typed results, delegation, worker answers, connected tools, secrets, the trace and stage recovery stay in ProcessRig.

## Impact

- Affected code: `packages/harness-api` (split the loop from the setup), a new `packages/pi-engine`, `packages/sandbox`, `packages/ofs-loader`, `apps/web` (engine and tool pickers), docs.
- New dependency: `@earendil-works/pi-coding-agent`, pinned to an exact version.
- Existing factories do not change.
