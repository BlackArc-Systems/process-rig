# Behaviors

A behavior is one job in code. It has typed input, typed output, a version, and test cases. It runs in the same locked container that ProcessRig uses for checks, with no model and no network. A blueprint stage can be a behavior stage.

Use a behavior for work that has one right answer: math, lookups, checks, file building, row counts. Keep a worker stage for work that needs judgment: read a messy email, write a draft, propose a decision.

| Rule | What it means |
| --- | --- |
| Code does what code can do | A model step exists only where a person would need judgment. |
| A model never picks the route | Routes after a behavior are data tests, run in code. |
| Stages pass data, not prose | Each stage saves a typed record. Nothing is overwritten. Rework adds version 2. |

See the [quoting-blocks example](../factories/examples/quoting-blocks/README.md) and its [before and after numbers](benchmarks/quoting-blocks.md).

## Write a behavior

A behavior is a folder.

```text
behaviors/quote-price/
├── behavior.yaml        manifest
├── run.py               the job
└── fixtures/
    ├── basic/input.json
    ├── basic/expected.json
    └── tiered/...       at least two cases
```

```yaml
# behavior.yaml
id: quote-price
version: 1.0.0                # semver. A breaking schema change is a new major.
description: Price RFQ lines from cost records at a target margin.
guidance:
  when: Use when cost records exist for every line and a quote needs unit prices and totals.
  notes: Money is in minor units. Never pass floats.
runner: behaviors-python      # a named runner; its image must be approved on the host
entry: [python3, run.py]
timeoutSeconds: 60            # up to 86400 (one day), for steps that run a full build or test suite
instanceShape: { vcpus: 2, memoryGb: 2 }  # optional, up to 16 and 32; the default is 2 processors and 768 MB
workspace: none               # none | read (read adds a copy of the run's workspace)
inputs: { type: object, ... } # JSON Schema
outputs: { type: object, ... }
files: [deliverables/quote.md]  # files it may write, optional; * matches inside one folder or file name
connections: []               # host tools it may ask for
secrets: []                   # secret names only
effects: none                 # none | read | write
```

The code reads `$BEHAVIOR_IN/input.json`, writes `$BEHAVIOR_OUT/output.json`, and puts files under `$BEHAVIOR_OUT/files/`. Exit 0 means success. Logs go to stderr. A `summary` string in the output is shown in the thread.

**Same input, same output.** The runtime sets `TZ=UTC` and a fixed hash seed, and gives no network. Pass dates in as input. `behavior test` runs each fixture twice and compares the bytes to `expected.json`.

**Fixtures.** Each case has `input.json` and `expected.json`. A behavior with connections also needs `responses.json` (and may have `plan.json`). A `workspace: read` behavior may have a `workspace/` folder, which `behavior test` hands to it as the workspace copy.

## Run and test from a shell

```sh
node apps/cli/src/index.mjs behavior test behaviors/quote-price --image processrig-behaviors-python:0.1.0
node apps/cli/src/index.mjs behavior run behaviors/quote-price --input in.json --no-sandbox
```

`--no-sandbox` runs on the host without isolation. Use it only for your own code.

## Where behaviors live

The loader looks in three places. The first match wins.

| Order | Place | For what |
| --- | --- | --- |
| 1 | `<factory>/behaviors/<id>/` | One factory only |
| 2 | A Git source named in `x-blackarc.behaviorSources` | A shared library, read at a pinned ref |
| 3 | `behaviors/` in this repository | Generic starters |

```yaml
# factory.yaml
x-blackarc:
  behaviorSources:
    blocks: { source: "github.com:blackarc/factories@v0.1.0", path: _shared/behaviors }
```

A stage pins a major version, such as `blocks/quote-price@1`. The loader picks the highest `1.x.y`. Each run records the exact version, the source commit, and a SHA-256 of the behavior folder. Register the Git source on the host in `BSF_OFS_SHARED_SOURCES`. [Shared components](open-factory-spec.md#reuse-components-from-a-git-source)

### Import a factory with its own behaviors

An import through the API (`POST /api/v1/factories`, `PUT /api/v1/factories/<id>/source`) or Studio sends `behaviors/<id>/` with the rest of the source. The imported factory resolves its behaviors the same way as a factory loaded from disk, and each revision stores them. A re-import is a new revision with only the files it sends, so a dropped file is gone from it. The older revision keeps its copy, and a restore brings it back.

The import refuses the whole source with a 400 or 413, and stores nothing, when a behavior file breaks a rule:

| Rule | Limit |
| --- | --- |
| Path | `behaviors/<id>/...`, `<id>` lowercase. No `..`, no absolute path, no backslash, no hidden folder or file (`.git`, `.env`) except `.keep` and `.gitkeep`. Up to six folders under the behavior folder. A path cannot be both a file and a folder. |
| Type | UTF-8 text, no NUL bytes. `.py .mjs .cjs .js .ts .sh .json .jsonl .ndjson .yaml .yml .toml .md .txt .csv .tsv .html .xml .svg .sql .ipynb .ini .cfg .j2`, or a name with no extension (`VERSION`, `prepare`). |
| Size | 256 KiB a file, 600 behavior files and 4 MiB of behavior files in one import. The loader still limits one behavior folder to 1 MiB. |
| Secrets | A file with a key or token shape (private key, AWS, GitHub, Slack, OpenAI or Anthropic, Google API key, JWT) is refused. Name host secrets in `secrets` instead. |

The other source files keep their limits: 120 files of 40,000 bytes, 512 KB in all. The request body limit for an import is 6 MiB.

An imported behavior runs like any other: in the approved runner image, with no network and a read-only root. Studio and the API never run behavior code on the host.

To send a folder from a script, read it with `readFactorySource(<factory-dir>)` from `packages/ofs-loader/src/factory-source.mjs`. It returns `{ files, skipped }`: the source an import takes, and the behavior files it left out (a compiled `.pyc`, a file that is not UTF-8). Stop when `skipped` is not empty, because the behavior would arrive incomplete. It refuses a symlink anywhere in a source folder. `factorySourceProblem(files)` in `source-paths.mjs` runs the import checks before you send.

To test an imported behavior from a shell, point the CLI at the stored revision: `node apps/cli/src/index.mjs behavior test $BSF_DATA_DIR/factories/<factory>/revisions/<revision>/behaviors/<id> --image <runner image>`. `GET /api/v1/factories/<factory>/source` returns the live revision.

## Add a behavior stage

OFS requires `worker` and `prompt` on every leaf stage, so a behavior stage keeps both. In ProcessRig the prompt documents the step. Another OFS runtime runs the same stage as a worker stage.

```yaml
price:
  displayName: Price the lines
  worker: rivet
  prompt: {file: stages/price.md}
  x-blackarc:
    behavior:
      use: quote-price@1
      with:
        rfq: {from: intake.rfq}
        costs: {from: costs.result, path: /costs}
      save: result                   # data name; default result, saved as price.result
  to:
    - stage: resolve
      when: A line has no cost record.
      x-blackarc: {if: {data: price.result, path: /status, equals: needs_input}}
    - stage: verify
      when: Pricing is complete.
      x-blackarc: {if: {data: price.result, path: /status, equals: ok}}
```

A `with` value is a literal or a data reference (`from`, optional `path` as a JSON pointer, optional `version`). A reference to data that does not exist fails the stage before anything runs. Built-in data with no value, such as `run.event` in a run started by hand, is left out when the behavior's input schema does not require that input.

## Stage data

Every behavior result and every typed worker result is a record in the run store, named `<stage>.<save>`. Records are never updated: a second save is version 2. `{from: price.result}` reads the latest version and `{from: price.result, version: 1}` reads a fixed one. Data lives as long as the thread.

The host also gives built-in data: `run.request` (prompt and attachments), `run.event` (the webhook or feed payload), `run.gates` (each gate decision) and `run.answers` (each answered worker question, or an empty list). An answer you give to a stage on a private workspace is left out of `run.answers`. `run.git` is `{head, changed}`: the workspace's HEAD commit and every path that differs from it (changed, deleted or new), read when the behavior stage starts. A thread with no workspace (demo mode) has no `run.git`, so it reads as missing. Example: `with: { changed: { from: run.git, path: /changed } }`.

| Key | On | What it does |
| --- | --- | --- |
| `x-blackarc.produces` | worker stage | The worker returns a typed record through `submit_result`. One retry on a bad record, then the stage fails. |
| `x-blackarc.reads` | worker stage | Puts the named records into the model input as compact JSON. |

## Route on data

`x-blackarc.if` on an edge or a gate is a data test. The engine runs it in code and does not call the routing model. The `when` text stays for people and for other runtimes.

Tests: `equals`, `notEquals`, `in`, `gt`, `gte`, `lt`, `lte`, `exists`, plus `all` and `any`. No expressions.

| Loader rule | Why |
| --- | --- |
| A conditional edge after a behavior needs `if` on every edge | Code results route in code. |
| A test may read a worker field only if its schema makes it an enum or a boolean | The model classifies; a fixed rule routes. |
| A gate can be skipped only on data a behavior made | A model can never talk its way past a person. |

## Outside systems and secrets

The container never has the network and never sees a secret. A behavior that needs an outside system runs in two phases.

1. **Plan**, offline: `entry plan` writes a list of requests (`key`, `tool`, `args`, and optionally `allowNoAnswer`).
2. The **host** checks each request. The tool must be in `connections`, the args must match the tool's schema, the network policy must allow the host, and there are at most 50 calls. Then the host makes the calls with its own token.
3. **Run**, offline: `entry run` gets the input and the responses and writes the output.

By default any call that fails stops the stage. A request with `"allowNoAnswer": true` that gets no answer at all (a timeout, a refused connection, a DNS failure, an unreachable or offline host) gets `{"noAnswer": true, "reason": "timeout" | "refused" | "dns" | "unreachable"}` as its response instead, and the run phase decides what that means. An HTTP error status is an answer, so it still stops the stage, and so does a stage that is stopped while it waits. Use it for outside systems that may be asleep, such as a laptop.

`secrets` lists names only, from **Settings → Secrets** or the host environment. A missing secret stops the stage before the container starts.

## Write effects

`effects: write` (load into an ERP, publish, send) loads only when every way into the stage passes an unconditional human gate and no rejection can reach it.

| The loader refuses | Fix |
| --- | --- |
| The start goes straight to the write stage | Put a gated stage first. |
| A stage that leads to it has no gate, or only a conditional gate | Add a gate with no `when` and no `if`. |
| A rejection at that stage could still route onward | Add `x-blackarc.rejectTo`, or use a single `to`. |
| Another stage rejects into the write stage | Point `rejectTo` elsewhere. |

At run time the write stage must come right after an approved gate. Each answer is journaled as `<stage>.<save>.writes` when it arrives, so a stage retry never sends a write twice.

## Score with data

A scorer with `x-blackarc.method: data` passes when its data test passes. It uses no model.

```markdown
---
name: Rows reconcile
stages: [reconcile]
labels:
  - value: match
    score: 1
  - value: mismatch
    score: 0
passingScore: 1
x-blackarc:
  method: data
  if: {data: reconcile.result, path: /pass, equals: true}
---
Pass when the load file has every source row.
```

## Run a behavior on the host

| Setting | Example |
| --- | --- |
| `BSF_BEHAVIOR_RUNNERS` | `{"behaviors-python":"processrig-behaviors-python:0.1.0"}` |
| `BSF_RUNNER_IMAGES` | Must also list the image. An unapproved image is never used. |

Build the starter image with `docker build -t processrig-behaviors-python:0.1.0 behaviors/_images/python`. In demo mode with no approved runner, a behavior stage returns its first fixture and marks the record `demo`.

## Mount a persistent workspace

A behavior can read and edit the run copy of a persistent workspace. The manifest lists `mounts: { <name>: { edit: [files] } }`; the stage binds each name with `behavior.mounts: { <name>: <workspace id> }`. The copy is at `$BEHAVIOR_MOUNTS/<name>`. State changes go to `out/state.json` as typed operations; replaced files go to `out/mounts/<name>/`. A fixture can hold `mounts/<name>/**` and `expected-state.json`. See [Persistent workspaces](workspaces.md).

## See it in Studio

Behavior stages carry a **Code** badge on the blueprint. The trace has a **Code** filter, and each behavior row shows its input and its output record. The run inspector lists every stage data version.

![The trace of a quoting-blocks run, filtered to code steps, with the input and output of the pricing behavior open](images/behavior-trace.png)
