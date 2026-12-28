## ADDED Requirements

### Requirement: The factory drives the worker

ProcessRig SHALL give a Pi worker only the prompt, skills, tools, folder, model and limits from its compiled factory.

#### Scenario: Instructions in the project

- **WHEN** the project holds `AGENTS.md`, `CLAUDE.md` or a `.pi` folder
- **THEN** none of their text is added to the worker's prompt
- **AND** the prompt sent to the model equals the compiled prompt

#### Scenario: Unlisted tool

- **WHEN** a worker's `tools` list leaves out `bash`
- **THEN** the model is not offered `bash`, and a call to it is refused

### Requirement: Locked tools

ProcessRig SHALL run file and shell tools in a container with no network, no secrets and only a copy of the workspace.

#### Scenario: Protected path

- **WHEN** a `bash` command changes a protected path and another file
- **THEN** neither change reaches the workspace, and the worker is told which path was refused

#### Scenario: Read-only worker

- **WHEN** a worker without write access runs a command that changes files
- **THEN** the workspace does not change

### Requirement: Same factory features

ProcessRig SHALL run every feature in the parity table on the Pi engine with the same result as the current loop.

#### Scenario: Typed result

- **WHEN** a Pi worker ends a typed stage with plain text
- **THEN** it is asked once to call `submit_result`, and a second failure fails the stage

#### Scenario: Question

- **WHEN** a Pi worker calls `request_input` and an answering worker is set
- **THEN** the answer returns to the same session and the stage goes on

#### Scenario: Cancel

- **WHEN** the operator cancels a run
- **THEN** the session stops and its container is removed
