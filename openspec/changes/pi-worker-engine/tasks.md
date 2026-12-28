Write the failing test first for each item.

## 1. Prove it

- [ ] Run one read-only worker and one writing worker on Pi with a scripted model, then with a real one.
- [ ] Compare one real stage on both engines: result, time, model calls, tokens.

## 2. Engine

- [ ] Split `runWorker` into setup and loop. No change in behavior.
- [ ] Add `packages/pi-engine`: the resource loader, the model provider, the event mapping.
- [ ] Wrap the rig's tools. Add `beforeToolCall` rules and `terminate`.
- [ ] Add `engine` to the loader and Studio.

## 3. Locked tools

- [ ] Keep one container for a stage, and remove it on end, failure, cancel and restart.
- [ ] Point Pi's `read`, `write`, `edit` and `bash` at it. Replace `grep`.
- [ ] Bring changes back through the path rules, all or nothing.

## 4. Parity

- [ ] Run each row of the parity table on both engines.
- [ ] Run every factory in process-rig-factories that has tests on Pi.
- [ ] Run one real card from start to draft pull request.

## 5. Switch

- [ ] Make Pi the default. Update the docs and release notes.
- [ ] Remove the old loop in a later release.
