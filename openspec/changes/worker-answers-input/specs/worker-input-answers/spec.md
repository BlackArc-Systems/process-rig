## ADDED Requirements

### Requirement: Name an answering worker

ProcessRig SHALL accept `x-blackarc.answerInputWith` on a factory and on a leaf worker stage, and SHALL validate it when the factory loads.

#### Scenario: Stage setting wins

- **WHEN** the factory names one worker and a stage names another
- **THEN** questions from that stage go to the worker the stage names

#### Scenario: Stage keeps the operator

- **WHEN** a stage sets `answerInputWith: operator`
- **THEN** its questions pause the thread at **Needs input**

#### Scenario: Unknown worker

- **WHEN** the setting names a worker the factory does not define
- **THEN** the factory does not load, and the error names the setting and the worker

#### Scenario: Answering worker cannot run

- **WHEN** the answering worker has no configured model or fails the runtime policy
- **THEN** thread creation fails with the reason before any stage starts

### Requirement: Answer without a pause

ProcessRig SHALL return the answering worker's answer to the worker that asked, in the same stage run.

#### Scenario: Question during a stage

- **WHEN** a worker calls `request_input` and the answering worker gives an answer that is not flagged
- **THEN** the asking worker receives the answer as the tool result and continues
- **AND** the thread status stays `running`

#### Scenario: Question in a parallel scope

- **WHEN** one branch asks and receives an answer
- **THEN** the other branches continue and no branch starts again

#### Scenario: Stage restarts after an answer

- **WHEN** a stage fails after an answer and the operator retries it
- **THEN** the worker receives the earlier answer in its input

#### Scenario: Limit reached

- **WHEN** a stage or parallel scope has used its six questions and a worker asks again
- **THEN** the tool returns an error that tells the worker to decide and record the choice
- **AND** the answering worker does not run

### Requirement: Limit the answering worker

ProcessRig SHALL run the answering worker with repository read tools only, and SHALL NOT let it decide an approval gate.

#### Scenario: Tools offered

- **WHEN** the answering worker runs
- **THEN** it is offered no write, verify, script, connector, web research, workspace, delegation, or `request_input` tool

#### Scenario: Gate reached

- **WHEN** a stage with an approval gate completes
- **THEN** the thread waits for the operator, whatever `answerInputWith` says

#### Scenario: Worker asks itself

- **WHEN** the asking worker is also the answering worker
- **THEN** the question goes to the operator

#### Scenario: Private workspace

- **WHEN** a stage that uses a private workspace asks a question
- **THEN** the question goes to the operator and the answering worker does not run

### Requirement: Fall back to the operator

ProcessRig SHALL raise the normal input request when no usable answer exists.

#### Scenario: Declined or failed

- **WHEN** the answering worker declines, returns an invalid result, times out, or fails
- **THEN** the thread shows **Needs input** with the original question

#### Scenario: Flagged answer with pause on

- **WHEN** the answer is flagged or has low confidence and `pauseWhenFlagged` is true
- **THEN** the thread shows **Needs input** with the question and the unused answer

#### Scenario: Flagged answer with pause off

- **WHEN** the answer is flagged and `pauseWhenFlagged` is false
- **THEN** the stage continues with the answer
- **AND** the thread marks the answer as flagged

#### Scenario: Thread canceled

- **WHEN** the operator cancels while the answering worker runs
- **THEN** the thread is canceled and no input request is raised

### Requirement: Record who answered

ProcessRig SHALL record every question, answer, and answering worker for the life of the thread.

#### Scenario: Read answers in a later stage

- **WHEN** a later stage reads `run.answers`
- **THEN** it receives each answer with its stage, asking worker, answering worker, reason, confidence, and flag

#### Scenario: No answers yet

- **WHEN** a stage reads `run.answers` and no question was asked
- **THEN** it receives an empty list

#### Scenario: Factory without the setting

- **WHEN** a factory does not set `answerInputWith`
- **THEN** a question pauses the thread as it does today
