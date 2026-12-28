Write the failing test first for each item. Use the scripted model that `tests/stage-recovery.test.mjs` and `tests/typed-result.test.mjs` use.

## 1. Load the setting

- [x] Accept the short form, the object form, and `operator` on a stage. Reject an unknown worker, unknown keys, and the setting on a scope or a behavior stage.
- [x] Carry the resolved setting on each compiled stage, and keep it through a Studio edit and export.

## 2. Admit the worker

- [x] Add the answering workers to `admittedWorkers`, so their models are pinned and denied workers stop the thread at creation.

## 3. Answer in the stage

- [x] Add `answerInput` to `runWorker`. Return the answer as the tool result, or throw `WorkerInputRequired` when there is none.
- [x] Add a read-only mode to `runWorker` for the answering worker, with the host's typed result and decline rules.
- [x] Reserve a question before the answering worker starts, and check the limit on each call.
- [x] Save to `stageInputs` before the answer is returned. Cover retry, service restart, and two parallel branches that ask at once.

## 4. Fall back

- [x] Send declined, flagged, invalid, late, and failed answers to the operator, with the unused answer. Keep cancel as cancel.
- [x] Send questions from private stages, and from the answering worker itself, to the operator.

## 5. Record and show

- [x] Add the three trace events and `answeredInputs`, and count the model usage.
- [x] Add `run.answers` to the built-in data names, with an empty list when there are none.
- [x] Show answers in the thread, and **Use this answer** in **Needs input**.

## 6. Document and verify

- [x] Update the `x-blackarc` table in `docs/open-factory-spec.md`, "When a worker needs input" in `docs/operations.md`, and `docs/release-notes.md`.
- [x] Run `node --test`, `npm run build`, and one real-model thread in which a worker asks and the named worker answers.
