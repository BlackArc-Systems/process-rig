## Context

References are to `main` at `438a4fd`. The change is built on `feat/secrets-providers-web-research`.

- `request_input` throws `WorkerInputRequired` (`packages/harness-api/src/index.mjs:270-275`). The pump catches it, stores `inputRequest`, and sets the status to `needs-input` (`apps/server/src/services/threads.mjs`, end of the run function).
- `respondToInput` adds the response to `stageInputs` and queues the thread. The stage starts again with its workspace kept and reads the responses as `operatorInputs`. In a parallel scope, the whole scope starts again from its checkpoint.
- `stageInputs` allows six entries and is cleared when the stage or the parallel scope completes.
- `dispatch` in `threads.mjs` can already run a second worker inside a stage for `delegate_worker`. That tool is offered only when `dynamicWorkers` is true, which means a factory with no blueprint.
- A model is pinned when the thread is created, and only for workers the blueprint uses.

## Goals / Non-Goals

**Goals:** Answer a question without a person and without a restart. Keep a full record of who decided what. Fall back to the operator when the answer is missing or doubtful.

**Non-Goals:** Answering approval gates. Answering in benchmark runs, where questions are already off. A setting for each skill, because the runtime does not know which skill led to a question. Changing an answer after the stage has used it.

## Configuration

```yaml
# factory.yaml
x-blackarc:
  answerInputWith:
    worker: josh-coder
    pauseWhenFlagged: true   # default
```

`answerInputWith: josh-coder` is the short form. A leaf worker stage can set `x-blackarc.answerInputWith` to a worker ID, the same object, or `operator`. The stage value wins over the factory value.

## Decisions

1. **Answer inside the running stage.** `runWorker` takes an optional `answerInput(question, reason, signal)`. When it returns an answer, the harness gives it to the model as the tool result and the loop continues. When it returns nothing, the harness throws `WorkerInputRequired` as it does today. The alternative is to pause and queue the thread with the answer already filled in. That needs less harness code, but it repeats work, and in a parallel scope it restarts every branch.
2. **Store the answer before using it.** Add it to `stageInputs` with `answeredBy`, then return it. A stage that later fails, pauses, or restarts sees the answer in `operatorInputs` and does not ask again. Pass `answeredBy` through, so the model can tell a stand-in from the operator.
3. **Share the limit of six.** Reserve a place before the answering worker starts, because parallel branches can ask at the same time. Today the limit is checked once, when the stage starts. It must now be checked on each call. At the limit, the tool returns an error that tells the worker to make a reasonable choice and record it.
4. **Give the answering worker read-only tools.** It gets the repository read tools that its own `tools` list allows. It gets no write, verify, runner script, HTTP, MCP, Composio, web research, or workspace tools, and it cannot delegate or ask. A question can quote project details, and a web search would send them out. A question must not become a way around the policy of the stage that asked.
5. **Use a typed result.** The host supplies the schema and reuses `submit_result`:

   | Field | Type | Meaning |
   | --- | --- | --- |
   | `answer` | string, up to 4,000 | The decision. Empty when declined |
   | `why` | string, up to 1,000 | The rule or fact behind it |
   | `confidence` | `high`, `medium`, `low` | How sure the worker is |
   | `flag` | boolean | The operator should look at this. The host sets it to true when confidence is low |
   | `declined` | boolean | Only the operator can answer this |

6. **Tell the answering worker when to decline.** The host adds to its prompt: decline when the question asks for a credential, a file, or a fact that only the operator has, or asks for approval of money, production, deletion, or contact with another person. Do not guess a fact.
7. **Fail toward the operator.** An error, an invalid result, a time limit, or a declined answer raises the normal **Needs input** request. A canceled thread stays canceled. The request shows the answer that was not used, so the operator can accept it.
8. **Check the setting early.** The loader rejects an unknown worker. Thread creation treats the answering worker as admitted, so its model is pinned and `runtimeDenial` runs before any stage starts.
9. **Keep private stages with the operator.** When `stageIsPrivate` is true, the setting is ignored. A question can quote private workspace text, and the answering worker can use another model provider.
10. **Keep the answers for the run.** `stageInputs` is cleared after each stage. Add `answeredInputs` to the thread: stage, asking worker, answering worker, question, answer, why, confidence, flag, time. Keep the last 100. Expose it as the built-in record `run.answers`, so a write-up stage can list the decisions in a pull request.

## Trace events

| Event | Data |
| --- | --- |
| `input.answering` | `inputId`, `stageId`, `worker`, `answeredBy`, `question`, `reason` |
| `input.answered` | `inputId`, `stageId`, `worker`, `answeredBy`, `answer`, `why`, `confidence`, `flag` |
| `input.escalated` | `inputId`, `stageId`, `answeredBy`, `cause`: `declined`, `flagged`, or `failed` |

`input.requested` and `input.received` keep their meaning. Redact all text the same way the harness redacts a question today. Model requests from the answering worker count in the thread's usage.

## Interface

- The thread shows each answer in the stage where it was asked: question, answer, "Answered by josh-coder", confidence, and a mark when flagged.
- **Needs input** shows the unused answer, if there is one, with **Use this answer**. That button fills the response box. The operator still selects **Send and resume**.
- The thread list does not count an answered question as needing attention.

## Risks / Trade-offs

- A confident wrong answer goes into the work. The flag, the trace, `run.answers`, and the approval gates limit this. The operator can cancel or send a follow-up.
- The asking stage waits for the answer, and the wait counts toward its time limit.
- With `pauseWhenFlagged: false`, a low-confidence answer does not stop the run. That suits unattended runs that end at a gate or a draft pull request.
