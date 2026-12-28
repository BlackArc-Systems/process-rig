## ADDED Requirements

### Requirement: Create a project in the app

ProcessRig SHALL let an operator create a Folder or a GitHub project on the Projects page and use it without a restart.

#### Scenario: Folder without Git

- **WHEN** the operator creates a Folder project for a folder of documents and starts a run
- **THEN** the run has a copy of the documents
- **AND** the original folder does not change

#### Scenario: GitHub project

- **WHEN** the operator enters a name, `owner/repo` and a base branch
- **THEN** ProcessRig checks that the token can read the repository, saves the project, and offers it for new runs

#### Scenario: No access

- **WHEN** the token cannot read the repository or the branch does not exist
- **THEN** nothing is saved and the form names the problem

#### Scenario: Folder outside the allowed roots

- **WHEN** the path, after symbolic links are resolved, is outside `BSF_PROJECT_ROOTS`
- **THEN** nothing is saved and the form names the allowed roots

### Requirement: Start from current code

ProcessRig SHALL fetch the base branch of a GitHub project before each run.

#### Scenario: New commit on GitHub

- **WHEN** a commit reaches the base branch and a run starts
- **THEN** the run starts from that commit and records it

#### Scenario: Fetch fails

- **WHEN** GitHub cannot be reached
- **THEN** the run fails with the reason and does not use an older copy

### Requirement: Archive without data loss

ProcessRig SHALL archive projects and factories, and SHALL NOT delete their files.

#### Scenario: Project in use

- **WHEN** an enabled automation uses the project
- **THEN** the archive is refused and the message names the automation

#### Scenario: Old run of an archived factory

- **WHEN** the operator opens a past run of an archived factory
- **THEN** the run, its trace and its files are shown

#### Scenario: Hidden built-in factory

- **WHEN** `BSF_HIDE_DEFAULT_FACTORY=true` and another factory exists
- **THEN** the built-in factory is not in the list and the app opens another factory
