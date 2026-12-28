## Context

References are to `main` at `b1a9fc3`.

- `config.projects` is a plain map of ID to path, read once in `config.mjs`. `threads.mjs`, `integration-settings.mjs` and `index.mjs` read it directly.
- `prepareWorkspace` runs `git clone` of the project's committed HEAD. A folder that is not a Git repository fails.
- GitHub delivery uses the token from Settings and a destination for each project.
- `factories.mjs` always adds `default` from `BSF_FACTORY_DIR`, with `editable: false`.

## Goals / Non-Goals

**Goals:** Create, change and archive a project in the app. Support a folder that is not a Git repository. Start each GitHub run from current code.

**Non-Goals:** Creating a GitHub repository. Writing run results back into a folder project: persistent workspaces do that. Deleting files on the host.

## Decisions

1. **One registry.** `services/projects.mjs` holds the host projects and the saved ones, and answers `list`, `get`, `create`, `update`, `archive`, `restore`. Every reader of `config.projects` uses it. Save to `projects.json` in the data folder, written the way `integration-credentials.json` is, with no secrets in it.
2. **Record.** `{ id, name, kind: folder|github, path?, repo?, base?, archivedAt? }`. The ID is made from the name, follows the `BSF_PROJECTS` rule, and never changes. A saved project cannot reuse a host project's ID.
3. **Limit folders to allowed roots.** `BSF_PROJECT_ROOTS` lists the folders a project can live under. Resolve symbolic links first, then compare. Without the setting, the Folder kind is off and the form says which setting to add. The screen can be reached by everyone on the private network, so it must not open any folder on the host. Always refuse the ProcessRig data folder and anything that contains it.
4. **Choose the folder from a list.** The form shows the folders inside the allowed roots. The path can also be typed.
5. **Run on a plain folder.** For a folder with no Git repository, copy the files into the new workspace and make the first commit there. Leave out `.git` and symbolic links that point outside the folder. The original folder is only read. A folder that is a Git repository works as today.
6. **Own the GitHub copy.** Keep a bare mirror in the data folder, at `projects/<id>.git`. Fetch the base branch with the Settings token before each run and start from that commit. Pass the token through the Git credential helper, never in a URL, an argument or a log. If the fetch fails, the run fails with the reason. It does not start from old code.
7. **One place for the GitHub address.** A GitHub project's `repo` and `base` are its pull request destination. Settings → GitHub shows them and links to the project. Existing destinations for host projects keep working.
8. **Archive, do not delete.** An archived project leaves the pickers. Its past runs still open. Refuse to archive while a run is active or an enabled automation uses it, and name the automation.
9. **Factories.** `POST /factories/{id}/archive` and `/restore`, with the same rules as projects: automations stop, past runs still open. `BSF_HIDE_DEFAULT_FACTORY=true` leaves `default` out of the list when another factory exists, and the app opens the first factory in the list.
10. **Record who did what.** Add an audit entry for each create, change, archive and restore.

## Risks / Trade-offs

- A large folder is copied for each run. It costs disk and time; there is no size limit.
- A folder project has no commit to compare with, so two runs can start from different content. Record a digest of the copied files on the run.
