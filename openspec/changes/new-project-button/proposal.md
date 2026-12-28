# Add projects from the screen

## Why

Projects come only from `BSF_PROJECTS`, a host setting that needs an edit and a restart. **Settings → GitHub** can link a project that exists, but nothing in the app can create one. The Projects page has no **New project** button.

A project is not always a GitHub repository. A health plan or a set of company documents is a folder on the host. A code project is often only `owner/repo`, and its copy on the host must stay current.

The factory list has the same gap: a factory can be created or imported, but not removed, and the built-in factory always shows.

## What Changes

- **New project** on the Projects page, with two kinds:
  - **Folder:** a name and a path on the host. No GitHub needed.
  - **GitHub:** a name, `owner/repo` and a base branch. ProcessRig makes and owns the copy, and fetches the base branch before each run.
- Edit, archive and restore a project. Archive never deletes a folder.
- Changes apply at once, with no restart. Projects from `BSF_PROJECTS` stay, marked "Set on the host".
- Archive and restore a factory. A host setting hides the built-in factory.

## Impact

- Affected code: `apps/server/src/config.mjs`, a new `services/projects.mjs`, `services/threads.mjs`, `services/integration-settings.mjs`, `services/factories.mjs`, `packages/github-delivery`, `packages/sandbox`, `apps/web`, `docs/operations.md`.
- Installs that use only `BSF_PROJECTS` behave as they do today.
