# A worker answers another worker's question

## Why

A worker can call `request_input` in the middle of a stage. Only a person can answer, so the thread stops at **Needs input** until someone opens it. A factory that runs overnight can lose hours on one small question.

Some factories already have a worker whose job is to decide the way the owner would. The first user is the `coding-workflow` factory, where `josh-coder` answers questions. Today that worker can only answer questions that have their own stage. It cannot answer one that comes up while code is being written.

## What Changes

- A factory can name the worker that answers questions: `x-blackarc.answerInputWith`. A stage can name a different one, or send its questions to the operator.
- When a worker calls `request_input`, ProcessRig runs the answering worker, returns the answer as the tool result, and the stage continues. The thread does not pause.
- The answer carries a reason, a confidence, and a flag for the operator. The thread shows who answered.
- The question goes to the operator, as it does today, when the answering worker declines, fails, or flags its answer and the factory asks to pause on flags.
- Later stages can read every answer of the run as `run.answers`.

Approval gates do not change. Only a person decides a gate.

## Impact

- Affected code: `packages/ofs-loader`, `packages/harness-api`, `packages/behaviors` (built-in data names), `apps/server/src/services/threads.mjs`, `apps/server/src/services/behavior-stage.mjs`, `apps/web`, `docs`.
- Factories without the setting behave as they do today. Stored threads load without changes.
- `threads.mjs` and `harness-api` are also being changed on `feat/secrets-providers-web-research`. Build this after that branch merges, or rebase on it.
