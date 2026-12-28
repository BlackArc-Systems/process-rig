Write the failing test first for each item.

## 1. Registry

- [ ] Add `services/projects.mjs` with host and saved projects. Move every reader of `config.projects` to it.
- [ ] Validate names, IDs, repositories, branches and allowed roots, with tests for symbolic links and the data folder.
- [ ] Add the API: list, create, update, archive, restore, and the folder list. Add audit entries.

## 2. Runs

- [ ] Copy a folder without Git into a new workspace, and record its digest.
- [ ] Mirror and fetch a GitHub project before a run. Test a new commit, a failed fetch, and that no token reaches a log or an argument.
- [ ] Use the project's `repo` and `base` for pull requests.

## 3. Screens

- [ ] **New project** on the Projects page, with Folder and GitHub.
- [ ] Edit, archive and restore. Show "Set on the host" for `BSF_PROJECTS`.
- [ ] Link Settings → GitHub to the project.

## 4. Factories

- [ ] Archive and restore a factory. Stop its automations.
- [ ] `BSF_HIDE_DEFAULT_FACTORY`, and open the first listed factory.

## 5. Document and verify

- [ ] Update `docs/operations.md` and `docs/release-notes.md`.
- [ ] Run `node --test` and `npm run build`. In the app, create a Folder project from a documents folder and a GitHub project, and start one run on each.
