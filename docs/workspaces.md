# Persistent workspaces

A persistent workspace is a folder that lives outside one run: a state file, a notes folder, a log. A run reads a pinned copy of it, edits that copy, and writes the changes back at a set point. A change that came from code, from a gate, or from a run never reaches the live folder without a check.

| Rule | What it means |
| --- | --- |
| The factory names, the host binds | `factory.yaml` declares a workspace ID, a purpose and the rules. The host maps that ID to a folder. A factory never holds a path. |
| A run reads a pinned copy | The run copies the included files when it starts. Changes to the live folder during the run do not reach it. |
| State changes are typed operations | A JSON or YAML state file changes through `set`, `merge`, `append`, `increment` and `remove` on JSON pointers, checked against a schema. |
| Write-back merges per key | A change to a key that nobody else changed applies. A change to a key that also changed live is a conflict, and nothing is written. |
| Values stay in the run folder | Events, audit rows and the thread record hold keys, sizes and digests. The values are only in the run folder, the live folder and its history. |

See the [workspace-tally example](../factories/examples/workspace-tally/factory.yaml).

## Declare a workspace

```yaml
x-blackarc:
  governance: { allowAutomaticDelivery: false }
  workspaces:
    - id: tally
      purpose: The counters this factory keeps.
      write: gate            # read | gate | auto
      readers: code          # all | code
      editors: code          # all | code | none
      state:
        - file: state.json
          schema: { type: object, required: [counters], properties: { counters: { type: object } } }
```

| Field | Values | Meaning |
| --- | --- | --- |
| `write` | `read` | The run reads the copy. Nothing is written back. `editors` must be `none`. |
| | `gate` | One stage writes back, behind an unconditional gate with `rejectTo`. The approval names the changeset ID. |
| | `auto` | Writes back without a gate, at a stage (`writeBack: { at: <stage> }`) or when the run completes (`at: end`, the default). |
| `readers` | `all`, `code` | `code` keeps worker stages away from the workspace. Only behaviors read it. |
| `editors` | `all`, `code`, `none` | Who may change the copy. `all` lets a worker stage edit with tools. |
| `state` | list | State files (`.json`, `.yaml`, `.yml`). Each needs a schema, inline or `{ file: schemas/x.json }`. |

A factory that declares a workspace must set `allowAutomaticDelivery: false`. `path`, `include`, `history` and the other host fields are refused in `factory.yaml`.

A schema file lives under `schemas/` in the factory folder (`.json`, `.yaml` or `.yml`, subfolders allowed). It is factory source like a worker file: an import through the API or Studio sends it, with the same limits (40,000 bytes a file). An import also sends the factory's own `behaviors/`, so the workspace-tally example works imported as well as from `BSF_FACTORY_DIR`. [Import a factory with its own behaviors](behaviors.md#import-a-factory-with-its-own-behaviors)

## Bind it on the host

`BSF_WORKSPACES` maps each ID to a folder:

```json
{
  "tally": { "path": "/srv/state/tally", "include": ["state.json"], "write": "gate",
             "history": "git", "private": true, "providers": ["local"] }
}
```

| Field | Meaning | Default |
| --- | --- | --- |
| `path` | The live folder. Not `/`, not a home folder root, and not inside or around `BSF_DATA_DIR`. The ID cannot also be a project ID. | Required |
| `include` | Globs (`*`, `**`, `?`) of files the run may copy and write. | Required |
| `write` | The highest mode the host allows. A run of a factory above it fails at thread create with 422. | `read` |
| `history` | `git` commits before and after each write-back, with only the written paths. `backup` copies the old bytes to `backupDir/<UTC time>-<run>/`. | Required for `gate` and `auto` |
| `backupDir` | Folder for backups, outside `path`. | Required for `backup` |
| `private` | Stage records and trace input of stages that use it show keys, size and digest only (`?reveal=1` on the thread shows values). Lifecycle hooks get no output. | `true` |
| `providers` | Model profiles that may read it. A worker stage on another profile fails at thread create. | Any |
| `content` | `false` copies names and sizes only. The workspace is then read-only. | `true` |
| `merge` | `key` merges state files per key. `file` treats any live change to the file as a conflict. | `key` |

A pin holds up to 4,000 files and 64 MiB.

## Use it in a stage

A worker stage lists the workspaces it reads and edits:

```yaml
intake:
  worker: lead
  prompt: Read the notes.
  x-blackarc:
    workspaces: [notes, { id: drafts, edit: true }]
```

It gets `workspace_list`, `workspace_read` (by lines, up to 128 KiB a part), `workspace_search` (exact text) and `state_get`. With `edit: true` it also gets `workspace_write`, `workspace_patch` and `state_update`. Each tool call shows in the trace with the path and digest.

A behavior stage mounts workspaces by name:

```yaml
count:
  worker: helper
  x-blackarc:
    behavior: { use: tally@1, mounts: { state: tally }, with: { by: 1 } }
```

The manifest lists the mounts it takes and the files it may edit (exact paths or globs such as `runs/**`):

```yaml
mounts:
  state: { edit: [state.json] }
```

Inside the container the copy is at `$BEHAVIOR_MOUNTS/<name>`. To change a state file, write `out/state.json` as a list of `{ mount, file, ops }`. To replace a plain file, write it to `out/mounts/<name>/<path>`. A path outside the edit list fails the stage. A stage that edits a mount always runs; it is never served from the cache. A behavior input can read a state value with `with: { runs: { state: tally, file: state.json, path: /counters/runs } }`. A data test (`if`) cannot read state; route on a stage record instead.

`repin: [tally]` on a stage takes a new pin before it runs. It is refused once the run has edits, except after a conflict or a rejected changeset. Without `repin`, rework after a rejection builds on the edited copy.

## Write back

The write-back stage freezes the diff of the copy into a changeset with an ID. State files list each changed key with its old and new value. Plain files carry a text diff.

- `gate`: the gate shows the per-key table in Studio. Approval applies that changeset ID. Rejection drops it, and the rework makes a new one. An empty changeset skips the gate.
- `auto` at a stage: applies when the stage completes. `writeBack: [{ id: tally, if: <data test> }]` skips it when the test is false.
- `auto` at `end`: applies when the run completes. A failed or canceled run writes nothing.

The result is in `run.writeback`, which a route can test:

```yaml
to:
  - stage: done
    x-blackarc: { if: { data: run.writeback, path: /tally/status, in: [applied, nothing] } }
  - stage: clash
    x-blackarc: { if: { data: run.writeback, path: /tally/status, equals: conflict } }
```

| Status | Meaning |
| --- | --- |
| `applied` | The files were written. `merged: true` means live changes to other keys were kept. |
| `nothing` | The changeset was empty. |
| `conflict` | A key or plain file changed live in the same place, or the merge broke the schema. Nothing was written. `conflicts` lists the keys. |
| `refused` | A secret shape, a missing approval, a path outside `include`, or a replaced plain file in `auto` mode. |
| `skipped` | The `if` test was false. |
| `rejected` | The gate returned the work. The next `repin` starts again from the live bytes. |

`increment` and `append` merge with live changes to the same key: two runs that each add 1 add 2. A retry after a crash finishes the write once, from a journal in the run folder. Each write-back adds one `workspace.writeback` audit row with the run ID, base version, changeset ID, paths and key paths, never values.

## From a shell

```sh
node apps/cli/src/index.mjs behavior run <dir> --input in.json --mount state=./my-state
node apps/cli/src/index.mjs behavior test <dir>            # uses fixtures/<case>/mounts/<name>/
node apps/cli/src/index.mjs workspace diff <thread-id> tally --data-dir .blackarc
```

A behavior fixture can hold `mounts/<name>/**` for the copy and `expected-state.json` for the state after the run: `{ "<mount>": { "<file>": <value> } }`.

## Limits

- One stage writes back a `gate` workspace. A write-back stage cannot sit in a parallel scope.
- In a parallel scope, the first branch that edits a workspace owns its copy. Another branch's edit fails.
- State files are created on the host, not by a run.
- The workspace lock is per process. Run one ProcessRig per live folder.
