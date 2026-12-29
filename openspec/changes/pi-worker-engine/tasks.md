Write the failing test first for each item.

## 1. Prove it

- [x] Run one read-only worker and one writing worker on Pi with a scripted model, then with a real one.
- [ ] Compare one real stage on both engines: result, time, model calls, tokens.

## 2. Engine

- [x] Split `runWorker` into setup and loop. No change in behavior.
- [x] Add `packages/pi-engine`: the resource loader, the model provider, the event mapping.
- [x] Give Pi the rig's tools. The hook rules run in ProcessRig's `runTool`, which both engines share.
- [x] Add `engine` to the loader.
- [ ] Add `engine` to Studio. It is a line in `factory.yaml` or `worker.md` today.

## 3. Locked tools

- [x] Keep one container for a stage, and remove it on end, failure, cancel and restart.
- [x] Add `bash` and `edit_file`. They work on both engines.
- [x] Bring changes back through the path rules, all or nothing.

## 4. Parity

- [x] Run the whole test suite on both engines (`BSF_WORKER_ENGINE=pi node --test`).
- [x] Run every factory in process-rig-factories that has tests on Pi.
- [ ] Run one real card from start to draft pull request.

## 5. Switch

- [ ] Make Pi the default. Update the docs and release notes.
- [ ] Remove the old loop in a later release.
