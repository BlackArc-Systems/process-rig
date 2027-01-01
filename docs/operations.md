# ProcessRig operations

This guide is for the person who runs ProcessRig. It covers setup, models, verification, factories, intake, and delivery. The control plane runs on one host.

> [!TIP]
> New here? Start with the [README](../README.md) for the big picture, then come back to this guide.

## On this page

- **Get running:** [Start the application](#start-the-application) · [Navigate the workspace](#navigate-the-workspace)
- **Models:** [Configure model-backed work](#configure-model-backed-work) · [Choose an adapter](#choose-an-adapter) · [Assign models to workers](#assign-models-to-workers) · [Manage API credentials in Studio](#manage-api-credentials-in-studio) · [Claude and ChatGPT accounts](#connect-your-claude-or-chatgpt-account) · [ChatGPT plan token](#use-an-authorized-chatgpt-plan-token)
- **Host setup:** [Register repositories](#register-repositories) · [Environment variables](#environment-variables) · [Verification runner](#verification-runner) · [Access and data](#access-and-data)
- **Factories:** [Create and edit factories](#create-and-edit-factories) · [Workers and specifications](#create-a-worker-or-attach-a-specification) · [Review drafts](#review-and-revise-a-draft) · [Input and retries](#respond-to-a-worker-or-retry-a-stage) · [Scope](#set-factory-and-worker-scope) · [Files and deliverables](#intake-files-and-deliverables)
- **Connections and tools:** [Connect Composio](#connect-composio) · [Quote intake by email](#use-composio-email-for-quote-intake) · [HTTP tools](#register-an-http-tool) · [MCP servers](#connect-an-mcp-server-directly)
- **Intake and automation:** [Schedule or trigger work](#schedule-or-trigger-work) · [Lifecycle hooks](#start-a-run-from-a-lifecycle-event) · [Event sources](#configure-event-sources)
- **Delivery and authoring:** [Publish a GitHub pull request](#publish-a-github-pull-request) · [Author a blueprint](#author-a-blueprint) · [Parallel branches](#parallel-branches) · [Supported factory surface](#supported-factory-surface)

## Start the application

You need:

| Requirement | Notes |
| --- | --- |
| Node.js | 22.13 or later |
| npm and Git | On the control-plane host |
| Docker | For verification, on the control-plane host or on a separate runner |

From the repository root:

```sh
npm ci
npm run validate
npm run build
npm start
```

The server listens on loopback by default. [Open the local workspace](http://127.0.0.1:7310)

> [!NOTE]
> Without a model provider, ProcessRig runs in demo mode and uses scripted workers.

- Use `GET /healthz` to check whether the service is responding.
- To validate a different factory or get machine-readable validation output, use `npm run validate -- /path/to/factory --json`.
- For startup at boot and automatic crash recovery, use the workstation installer or system units. See [systemd deployment](systemd.md).

## Navigate the workspace

![The ProcessRig Overview page with the request composer, sidebar navigation, and activity counts](assets/factory-overview.png)

Start a workflow in **Overview** and follow its stages under **Threads**. For a direct conversation:

1. Open **Worker Chat**.
2. Choose a worker from the active factory.
3. Select **Send**.

Open an earlier thread under **Past conversations** to continue it.

Use **Projects** to find a repository’s runs or start a run with that repository selected. **Metrics** shows outcomes for runs started in the selected period and supports project and workflow filters. These views use the latest 500 threads returned for the factory. **Workers** links to each worker’s source, chat, and configuration. **Improve** surfaces failed, rejected, and input-blocked runs for investigation. Open the run to review the evidence, then draft a follow-up or compare results in **Evaluation**.

In **Blueprint**, expand nested scopes to see their stages and transitions together. Use the stage navigator to jump to a stage’s scope. Selecting a stage or approval shows its current threads and outgoing paths, including configured rework routes. **Definition** opens the source in Factory Studio.

**Factory** opens Factory Studio:

| Tab | What you do there |
| --- | --- |
| **Blueprint & files** | Edit the workflow or import source |
| **Worker models** | Assign models |
| **Automations** | Schedule work |
| **Tools & skills** | Inspect tools and bind MCP connections |
| **Runtime** | See the active definition, execution mode, runner status, and available repositories |
| **Revisions** | Compare source files and import pins, then optionally restore a saved snapshot |

Factory revisions are saved source snapshots. Restoring one updates the active definition and scheduler configuration. Existing threads retain their pinned definitions. For factories managed on disk, use the host checkout to manage history.

**Settings** manages instance-wide **Model providers**, **Secrets**, and **Connections**. Worker assignments, tool bindings, and the delivery policy belong to the factory definition.

## Configure model-backed work

![How a worker picks a model provider profile and the five protocol types a profile can use](assets/model-routing.svg)

Set `BSF_PROVIDERS` in a local `.env` file at the repository root. Each entry is a named profile, so one factory can use multiple endpoints.

The following example uses Ollama for Rivet and Folio and Anthropic for Plumb. Load `qwen3:8b` in Ollama and replace the Claude model placeholder with an ID available to your account. [Ollama model](https://ollama.com/library/qwen3:8b)

```dotenv
BSF_PROVIDERS='{"local":{"type":"openai","label":"Ollama","baseUrl":"http://127.0.0.1:11434/v1","defaultModel":"qwen3:8b"},"claude":{"type":"anthropic","label":"Anthropic","apiKeyEnv":"ANTHROPIC_API_KEY"}}'
BSF_DEFAULT_PROVIDER=local
BSF_PROVIDER_PLUMB=claude
BSF_MODEL_PLUMB=your-claude-model-id
BSF_MODEL_RIVET=local:qwen3:8b
BSF_PROJECTS='{"sample":"/srv/git/sample"}'
```

Set `ANTHROPIC_API_KEY` in the control-plane environment for this example. Remove the `claude` profile and Plumb overrides to run all three roles with the local default.

### Choose an adapter

| Profile type | Protocol and typical endpoints |
| --- | --- |
| `openai` | Chat Completions for OpenAI and compatible local servers or gateways. [OpenAI](https://developers.openai.com/api/reference/resources/chat) · [Ollama](https://docs.ollama.com/api/openai-chat-completions) · [vLLM](https://docs.vllm.ai/en/latest/serving/online_serving/) · [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) |
| `openai-responses` | Responses API for OpenAI and gateways that implement the Responses function-call protocol. [OpenAI Responses](https://platform.openai.com/docs/api-reference/responses) |
| `chatgpt-plan` | Eligible Responses API inference with an authorized Sign in with ChatGPT access token supplied on the host. [OpenAI models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) |
| `anthropic` | Anthropic Messages API. [Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create) |
| `gemini` | Gemini Developer API with native function calling. [Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling) |

For gateways such as OpenRouter, LiteLLM, or Groq, use `openai` with the gateway's Chat Completions base URL, credential variable, and model IDs. [OpenRouter](https://openrouter.ai/support/) · [LiteLLM](https://docs.litellm.ai/docs/simple_proxy) · [Groq](https://console.groq.com/docs/openai)

> [!IMPORTANT]
> Use a model that supports function tools for workers that need repository access or verification.

#### Profile fields

| Field | Notes |
| --- | --- |
| `type` | Protocol type. See the table above. |
| `baseUrl` | Optional. Use a base URL such as `http://127.0.0.1:11434/v1` without the model operation suffix. |
| `label` | Optional |
| `apiKeyEnv` | Optional. The built-in provider endpoints default to `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY` as appropriate. |
| `models` | Optional |
| `defaultModel` | Optional |
| `maxOutputTokens` | Optional |
| `contextWindow` | Optional. The most tokens the models of this profile can hold, 200000 without a value. A worker on Pi summarizes its conversation at three quarters of it, so set it for a local model with a smaller window. |
| `tokenField` | Chat Completions profiles can set this to `max_tokens` or `max_completion_tokens` for endpoint compatibility. |
| `thinking` | Optional. `true` or `false` for Chat Completions profiles on a server such as vLLM. It sends `chat_template_kwargs.enable_thinking`. Leave it out for endpoints that do not accept that field. |

### Prompt caching

Every model connection reuses the provider's prompt cache. There is nothing to set. A worker's conversation only grows at its end, so each turn pays full price for the new part and the lower cache price for the rest.

| Connection | How the cache is used |
| --- | --- |
| Anthropic API | Marks the instructions with the tools, and the newest message. [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) |
| Claude account | Sends one block per worker turn, so earlier turns stay the same. |
| OpenAI and ChatGPT account | Sends one `prompt_cache_key` for each conversation. [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) |
| OpenRouter | Sends one `session_id` for each conversation, and `cache_control` for Claude models. |
| Gemini and local servers | The service caches by itself. ProcessRig keeps the conversation order fixed. |

**Run details** shows the tokens read from cache. Each `model.finished` event has `cachedInputTokens` and `cacheWriteTokens` when the provider reports them. Both are part of `inputTokens`.

### Assign models to workers

A worker can select its own profile in its frontmatter in one of two ways:

- `model: "profile-id:model-id"`
- `x-blackarc.provider` together with a plain `model` value

This takes priority over role environment settings.

```yaml
---
workerRole: custom
model: "local:qwen3:8b"
---
```

For the bundled roles, `BSF_PROVIDER_*` selects a profile and the corresponding `BSF_MODEL_*` variable selects a model:

| Role setting | Effect |
| --- | --- |
| `BSF_PROVIDER_PLUMB`, `BSF_PROVIDER_RIVET`, `BSF_PROVIDER_FOLIO` | Select a profile |
| `BSF_MODEL_PLUMB`, `BSF_MODEL_RIVET`, `BSF_MODEL_FOLIO` | Select a model. A qualified role model also selects its profile. |

A model ID like `qwen3:8b` stays intact when `qwen3` is outside the configured profile list.

An unqualified worker uses the role provider or the default profile. It then resolves its model from the role override, the worker's model, or that profile's `defaultModel`. To keep a model assignment in the factory definition, put it in the worker's Markdown frontmatter.

> [!NOTE]
> Existing environment overrides with the `ASTRA`, `SOL`, and `LUNA` suffixes also apply to Plumb, Rivet, and Folio respectively. If both names are configured for the same setting, the new name takes precedence for the new worker.

#### Assign a model in the app

Open **Factory → Worker models** to inspect worker assignments and use **Discover models**. The catalog starts with the profile's optional `models` list and `defaultModel`. In an editable factory, **Assign model** saves the selected worker, provider, and model as a new factory revision.

The control plane defines provider profiles, and **Settings → Model providers** manages API keys for eligible profile templates. New threads pin their resolved provider, model, and endpoint identity.

#### Single-endpoint setups

Single-endpoint setups can continue to use `BSF_MODEL_BASE_URL`, `BSF_MODEL_API_KEY`, and the role model variables. That endpoint becomes the `legacy` profile. When no default is specified, the runtime prefers `legacy` if present and otherwise uses the first profile.

<a name="manage-provider-credentials"></a>

### Manage API credentials in Studio

1. Open **Settings → Model providers**.
2. Select **Add provider**.
3. Choose OpenAI, Anthropic, or Gemini, and enter your provider API key. For LiteLLM, Ollama, vLLM or another OpenAI-compatible server, choose **LiteLLM or other OpenAI-compatible server** and enter its address, such as `http://my-server:4000`. The key is optional.
4. Review the default model ID and change it if your account uses another model.
5. Use **Discover models** to verify provider access.

Server-configured profiles with HTTPS or loopback HTTP endpoints can also serve as templates. The connection inherits the template endpoint and appears under **Factory → Worker models**. On a clean install, the first managed key enables model-backed work for new threads. You can replace or remove managed keys in Settings.

Billing and key help: [OpenAI API billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform) · [Claude API billing](https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan) · [Gemini API keys](https://aistudio.google.com/docs/get-started#get-api-key)

> [!IMPORTANT]
> The control plane stores managed keys in `provider-credentials.json` and uses `provider-master.key` to decrypt it. Both files live under `BSF_DATA_DIR` with owner-only permissions. Back them up together using the same protection as service credentials.

For a connection based on a server-configured template, removing that template or changing its endpoint deactivates the connection until its configuration is restored or updated.

A server address needs HTTPS, except on this machine, a private network or a Tailscale name or address. An address with no path gets `/v1`.

The first provider you add becomes the default. A later one does not replace it. To change it, use **Make default** in **Factory → Worker models**.

### Connect your Claude or ChatGPT account

For an instance that only you use, open **Settings → Model providers → Your accounts**.

**Claude.** Install Claude Code on the host, run `claude auth login`, then select **Connect Claude**. ProcessRig runs the official, unmodified program for each model turn, with the program's own tools, settings and memory off. It never sees your sign-in. Host `ANTHROPIC_*` variables are not passed on, so a turn uses the signed-in account and not an API key. Set `BSF_CLAUDE_PATH` if the program is not on the service path. The account must belong to the person who uses this instance. [Anthropic policy](https://code.claude.com/docs/en/legal-and-compliance)

**ChatGPT.** Select **Continue with ChatGPT** and finish in the tab that opens. If ProcessRig runs on another machine, the last page does not load there. Copy its full address and paste it into the form. Tokens are encrypted in `model-accounts.json` under `BSF_DATA_DIR`, and ProcessRig renews them. [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source)

### Use an authorized ChatGPT plan token

1. For an eligible account, authorize plan inference using the official Sign in with ChatGPT flow from a supported client. If the control plane runs on another host, follow OpenAI's self-hosted transfer guidance. [OpenAI self-hosted VM guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)
2. Store the issued access token in the trusted host environment as `BSF_CHATGPT_PLAN_ACCESS_TOKEN`, or set `apiKeyEnv` to another variable name.
3. Add the profile:

   ```dotenv
   BSF_PROVIDERS='{"chatgpt":{"type":"chatgpt-plan","label":"ChatGPT plan"}}'
   ```

4. In **Factory → Worker models**, discover models for the profile and assign a model available to the authorized account.

Keep authorization and token renewal with the client that owns the registration. The adapter uses the public OpenAI Responses endpoint and preserves the separate ProcessRig operator login.

> [!IMPORTANT]
> Verify the granted plan permissions before relying on the connection. [OpenAI plan scope and eligibility](https://developers.openai.com/siwc/token-sharing-open-source)

## Register repositories

Open **Projects → New project** and name the project. For work such as quoting or service, you can leave **Starting workspace** set to **Empty workspace**. To use Git, select a registered repository or choose **Add repository**. Enter a unique repository ID and the absolute path to a readable Git checkout on the ProcessRig host. The checkout must have at least one commit. Saving the registration selects it for the project.

Pick the project when starting a run, configuring a schedule, or setting up an automation. Each run gets its own folder and starts with committed repository content. Change the repository for future runs from the project's **Edit** button. For state shared across runs, see [Persistent workspaces](workspaces.md).

You can also register a checkout from **Settings → Connections → GitHub**. Registrations made in the console persist in the data directory and are immediately available to factories that allow the repository.

Host-managed registrations can use `BSF_PROJECTS`. A host registration takes precedence if it shares an ID with a console registration.

```dotenv
BSF_PROJECTS='{"sample":"/srv/git/sample"}'
```

## Add a connection adapter

Add a trusted server module under `apps/server/src/connection-adapters/<id>.mjs` and a React component under `apps/web/src/connection-adapters/<id>.jsx`. ProcessRig finds server modules at startup and includes frontend components at build time. The filenames must share a lowercase ID.

The server module's default export takes the runtime configuration and returns `activate(saved)`, `list(saved)`, `put(next, body)`, and `remove(next)`. Use adapter-specific keys in the shared credential vault. Apply connection state to the runtime via `activate` and return only public status and settings from `list`. The React component renders the modal content and receives `data`, `busy`, and `save(body, method, message)`. Export `connection` with a `name`, `Icon`, and optional `description` to label the card and modal. See the [Composio server module](../apps/server/src/connection-adapters/composio.mjs) and [settings component](../apps/web/src/connection-adapters/composio.jsx).

## Environment variables

Store tokens and model keys in the process environment, a local `.env` file, or a secret manager.

### Server and runtime

| Variable | Purpose | Default |
| --- | --- | --- |
| `BSF_HOST` | HTTP bind address | `127.0.0.1` |
| `BSF_PORT` | HTTP port | `7310` |
| `BSF_DATA_DIR` | Directory for SQLite data and thread workspaces | `.blackarc` |
| `BSF_FACTORY_DIR` | Directory containing `factory.yaml` and the worker definitions | `factories/minimal` |
| `BSF_PROJECTS` | JSON object mapping project IDs to local Git repository paths | `{}` |
| `BSF_WORKSPACES` | JSON object mapping persistent workspace IDs to a folder, include globs, a write ceiling and history. See [Persistent workspaces](workspaces.md) | `{}` |
| `BSF_CONCURRENCY` | Maximum concurrent worker stages, from 1 to 16 | `2` |
| `BSF_PARALLELISM` | Maximum concurrent branches within a parallel scope, from 1 to 8 | `3` |
| `BSF_WORKER_TIMEOUT_MINUTES` | Default time limit for a worker stage, in whole minutes up to 10080. `0` or unset means no limit. A worker's or stage's `x-blackarc.timeoutMinutes` overrides it | Unset (no limit) |
| `BSF_TOKEN` | Shared operator token, at least 24 characters when configured | Unset |
| `BSF_SECURE_COOKIE` | Set to `true` when serving the workspace over HTTPS | `false` |
| `BSF_CODING_TEMPLATE_DIR` | Local factory source directory to offer as **Coding workflow** in the factory creator | Unset |

### Models

| Variable | Purpose | Default |
| --- | --- | --- |
| `BSF_PROVIDERS` | JSON map of named model provider profiles | `{}` |
| `BSF_DEFAULT_PROVIDER` | Default profile ID | Legacy endpoint if set, otherwise first profile |
| `BSF_PROVIDER_PLUMB`, `BSF_PROVIDER_RIVET`, `BSF_PROVIDER_FOLIO` | Override the provider for a bundled role | Default profile |
| `BSF_MODEL_PLUMB`, `BSF_MODEL_RIVET`, `BSF_MODEL_FOLIO` | Override the bundled role model with a plain or profile-qualified ID | Worker model or profile default |
| `BSF_MODEL_BASE_URL` | Base URL for the legacy OpenAI-compatible profile | Unset |
| `BSF_MODEL_IDLE_TIMEOUT_MINUTES` | End one model request that sends no data for this long, from 1 to 1440 minutes. The timer restarts on every chunk, so it never caps a long answer or a long stage | `10` |
| `BSF_MODEL_API_KEY` | Optional credential for the legacy profile | Unset |

The bundled definition uses `auto`, which resolves to the profile's default when a role model is unset.

### Verification

| Variable | Purpose | Default |
| --- | --- | --- |
| `BSF_RUNNER_IMAGE` | Docker image for local verification or the standalone runner | Unset |
| `BSF_RUNNER_URL` | Optional standalone runner base URL | Unset |
| `BSF_RUNNER_TOKEN` | Shared runner credential of at least 24 characters | Unset |

### Tools, events, and delivery

| Variable | Purpose | Default |
| --- | --- | --- |
| `BSF_COMPOSIO_API_KEY` | Fallback Composio project API key for configured tools | Unset |
| `BSF_CLAUDE_PATH` | Path of the Claude Code program for a connected Claude account | `~/.local/bin/claude`, then `claude` |
| `BSF_HTTP_TOOLS` | JSON registry of HTTP tools factories can bind | `{}` |
| `BSF_MCP_SERVERS` | JSON registry of approved MCP endpoints and exact tool names | `{}` |
| `BSF_EVENT_SOURCES` | JSON registry of HTTP feeds and Jira Cloud searches | `{}` |
| `BSF_GITHUB` | Fallback JSON map of registered project IDs to GitHub repositories and base branches | `{}` |
| `BSF_GITHUB_TOKEN` | Fallback GitHub token for publishing draft pull requests | Unset |

## Verification runner

Verification runs your checks in a container. You can run it on the control-plane host or on a separate host.

### Local verification

An operator can enable container-based verification by setting `BSF_RUNNER_IMAGE` to an image already available to the local Docker engine. The image must include `/bin/sh`, GNU `tar` and the tools needed by the projects it verifies. The following configuration uses `node:22-bookworm-slim` for basic Node commands.

```sh
docker pull node:22-bookworm-slim
```

```dotenv
BSF_RUNNER_IMAGE=node:22-bookworm-slim
```

The service account needs access to the Docker engine.

> [!IMPORTANT]
> Verification runs with the container network disabled, so bake dependencies into the image when checks require them. Workspace edits made inside the verification container are discarded.

The thread's **Trace** view filters tools, verification, and model and routing events. Verification entries show the command, exit code, and captured output. **Run details** totals reported model tokens.

![Thread trace with filters for tools, verification, model and routing, review, and hook events](assets/thread-trace.webp)

### Standalone runner

1. From a checkout on the verification host, make the chosen image available to its Docker engine. Include `/bin/sh` and GNU `tar` in the image.
2. Set these values:

   ```dotenv
   BSF_RUNNER_IMAGE=node:22-bookworm-slim
   BSF_RUNNER_TOKEN=replace-with-a-generated-secret
   BSF_RUNNER_HOST=127.0.0.1
   BSF_RUNNER_PORT=7311
   BSF_RUNNER_CONCURRENCY=2
   ```

3. Run `npm run runner`.
4. On the control plane, set a matching `BSF_RUNNER_TOKEN` and the runner URL.

Use HTTPS between hosts and target the TLS endpoint in front of the runner. A same-host setup can use `BSF_RUNNER_URL=http://127.0.0.1:7311`. When configured, remote verification takes precedence over local verification.

#### How a remote check works

- Each check sends a tar snapshot of the current workspace, including pending edits, of any size. The snapshot is unpacked on the runner's disk and removed after the check. The control plane needs `tar` to build the snapshot.
- The runner extracts it into a disposable workspace without Git metadata and runs the command with container networking disabled.
- The runner defaults to two concurrent checks, accepts values from 1 to 16, and returns HTTP 503 when all slots are in use.

## Access and data

### Network access

For a non-loopback bind, the service requires `BSF_TOKEN`. Use HTTPS for remote access and set `BSF_SECURE_COOKIE=true` behind the TLS endpoint.

> [!WARNING]
> The token grants operator access to the factory and its registered projects.

The browser session lasts 12 hours and expires when the service restarts. API clients can send the operator token in the `Authorization: Bearer` header. When configuring a reverse proxy, forward the public host and disable response buffering for `/api/v1/events` so the workspace receives live updates.

### Back up your data

Back up the configured data directory while the service is stopped, or use a SQLite-aware backup for the database and also preserve its thread workspaces. The service uses SQLite in WAL mode. It supports one server process per data directory.

Each thread starts with a snapshot of its factory definition. Back up the factory revisions stored in the data directory alongside the thread database and workspaces.

Composio and GitHub settings saved in the browser use the owner-only encrypted `integration-credentials.json` in `BSF_DATA_DIR`. Back it up with `provider-master.key` to preserve those settings across a restore.

## Create and edit factories

![Factory Studio showing the factory list, source file tools, and the visual blueprint editor](assets/factory-studio.png)

Open **Factory → Blueprint & files**. Select **New factory** to start from a software, quoting, finance, engineering, V-model, agentic development lifecycle, or general work template.

> [!NOTE]
> The default factory is read-only in the UI and reads from `BSF_FACTORY_DIR`. Edit that definition on disk, run the validation CLI, and restart the server to activate it.

### Import a factory

1. Select **Import factory**.
2. Choose **Factory folder** to preserve paths from a directory with `factory.yaml` at its root. Or choose **Individual files** to select `factory.yaml` and its Markdown sources, then review and edit the destination paths.
3. Enter a new **Factory ID**.
4. Select **Import and validate**.
5. Use **Open factory** to activate it in the workspace.

The source import accepts up to 120 supported UTF-8 files of 40,000 bytes each, with a 512 KB serialized bundle limit. A factory folder can also hold its own behaviors under `behaviors/<id>/`; the import sends them, with their own path, file type, size and secret checks. [Import a factory with its own behaviors](behaviors.md#import-a-factory-with-its-own-behaviors)

A stored factory that no longer loads at startup, for example because its shared behavior source dropped the major it names, does not stop the server. `GET /api/v1/factories` lists it with an `unavailable` reason, Studio marks it **Unavailable**, and its runs and settings answer 409 with that reason. The other factories keep running. Its source and revisions stay open: save a fixed source in Studio, import it again, or restore a revision that loads.

### Add workers and source files

In an editable factory:

- **Upload worker folder** opens a folder picker for the directory with `worker.md` at its root. Studio keeps the relative paths of supported Markdown files in `skills/` and `tools/` and lists unsupported files separately. Check **Show in Worker Chat** to include the worker in the chat roster, then choose **Add worker folder to draft**.
- **Upload source file** adds an individual Markdown or YAML file.
- **New source file** starts from a template.

Select **Save changes** to validate the definition and activate a revision.

### Create a worker or attach a specification

| Term | Meaning |
| --- | --- |
| **Worker** | A named AI agent role. Its file at `workers/<id>/worker.md` defines the job in Markdown and holds settings such as its role, display name, and model in YAML frontmatter. The stage supplies the assignment for that run. |
| **Skill** | A reusable procedure a worker follows, such as a checklist for reviewing a quote. The worker can use a skill and call a tool during the same stage. |

The bundled software factory defines these workers. The worker IDs are used in stage assignments and as `blueprintId` values for standalone runs. [Bundled factory manifest](../factories/minimal/factory.yaml)

| Worker | ID | Job |
| --- | --- | --- |
| Plumb | `plumb` | Planning |
| Rivet | `rivet` | Implementation |
| Folio | `folio` | Handoff |

For your own setup:

1. Create an editable factory.
2. Add your worker files.
3. Assign them to stages in **Blueprint editor**.

A factory has one `foreman` worker, named by `blueprint.worker`. Use `workerRole: custom` for an additional role unless you intend to replace the foreman. For workers created in **Source files**, add their IDs to `x-blackarc.standaloneWorkers` to make them available in **Worker Chat**.

Choose the upload location by how you want the file used.

| File | Where it goes | How ProcessRig uses it |
| --- | --- | --- |
| Worker folder | **Factory → Blueprint & files → Upload worker folder**, saved under `workers/<id>/` | Defines who does the work and preserves the worker's Markdown skills and tool instructions. |
| A reusable checklist or procedure | **Upload source file → Factory skill**, saved at `skills/<id>/SKILL.md` | **Register with this factory** lists the skill in `x-blackarc.skills`. Worker frontmatter can select a subset of the factory's skills. |
| Requirements, a brief, or data for a single request | Paperclip in the new-thread composer | Supplies evidence for one thread. An approved spec you already have can go here. Name it as the source of requirements in the request. |
| Instructions for one recurring stage | Import as `stages/<name>.md`, then reference it with `prompt: {file: stages/<name>.md}` | Gives the assigned worker the same assignment instructions each time the stage runs. |

In the software starter, the first stage uses your request and any attached requirements to draft an OpenSpec package. The implementation stage starts after approval and the workspace protects the approved package from later worker edits. A factory can use ordinary stages and gates with `x-blackarc.specDriven: false` to supply its own approval process.

### Review and revise a draft

![A thread paused at an approval gate with a Review draft button and a decision note field](assets/thread-approval-gate.webp)

1. At an approval gate, select **Review and edit** to open the files that the run changed. The button reads **Review draft** when there is no file to edit.
2. Select a file, choose **Edit file**, and select **Save revision** to keep a new version. Use the revision selector to view older versions.
3. If you want the work changed first, describe the change in the gate note. Choose **Return for rework** to send it back to an earlier stage, or **Request changes** to have the worker revise the draft at this gate.
4. When the work returns, review the new version and explicitly approve it to advance.

A failed revision returns to the previous draft.

This works in every factory with no setup. A review holds:

1. The OpenSpec draft, at the gate that approves it.
2. The changed text files under `deliverables/`.
3. Every other Markdown file that the run changed, anywhere in the workspace. This includes files that Git ignores, but not installed packages or tool caches such as `node_modules`.

An edit goes to the file at its real path, so later stages read your text. If the run keeps a document in one place and a copy under `deliverables/`, edit the document that later stages read. Files that governance protects and an OpenSpec change that is already approved are left out. A review holds up to 40 files and 2 MiB, and it names changed files that did not fit.

A Markdown file opens in a rich text editor with headings, bold, italic, lists, checklists, tables, links and code. Parts you do not change stay byte for byte the same in the file. Front matter, comments, HTML and other parts with no safe rich form show as source text, and you can edit that text. Other file types open as plain text.

#### Approve with a note

A note that you approve with goes to every later worker, and to the answering worker, as a [message to the running workflow](#change-the-direction-of-a-running-workflow). It wins over the spec or plan where they differ. It never approves another gate, and it changes no tool, path or rule. The conversation shows the note with your decision and says whether a worker received it.

- At the last step of a run, no worker follows. The note stays with your decision.
- When the stage at the gate uses a private workspace, the note stays with that stage, and later workers do not get it as a message.

#### Choose the review files

A factory can choose and order the files in a review. This is optional. Name them on the gate stage:

```yaml
approve-spec:
  worker: writer
  prompt: Summarize the spec for approval.
  gates:
    spec: { prompt: Approve the spec?, outputs: Approval }
  x-blackarc:
    reviewFiles:
      - .claude/specs/*/SPEC.md
      - .claude/specs/*/PLAN.md
  to: build
```

The review then holds only the changed files that match, in this order. An OpenSpec draft still comes first at its own gate. List 1 to 20 paths relative to the workspace. `*` matches inside one folder or file name. Absolute paths, `..`, `.git`, `**` and backslashes are refused.

![Draft review panel with a revision selector, file picker, and Edit file button](assets/draft-review.webp)

The runtime applies the approved revision to the working copy before the next stage. **Return for rework** applies your saved edits too, so the worker revises your text. A second gate on the same stage shows them as well. The **Artifacts** panel retains review history and lets you preview or download completed text deliverables. The Git patch reflects the accepted files.

### Respond to a worker or retry a stage

![Thread states, including operator input, approval, required reviews, and retry from a failed stage](assets/thread-states.svg)

#### When a worker needs input

When a model-backed worker calls `request_input`, the thread shows **Needs input** and releases its worker slot.

1. Open the thread and read the question and reason.
2. Provide a response, attach files, or do both. You can attach Excel (.xlsx), PDF with selectable text, CSV, TSV, TXT, Markdown, JSON or YAML. Excel uploads include worksheet rows and cell fill colors. You can attach up to six files totaling 5 MiB, with up to 48 KiB of extracted text.
3. Select **Send and resume**.

The worker receives your response and continues in the same workspace. For a parallel scope, ProcessRig starts the scope again from its checkpoint and passes the response to the branch that requested it. Pending requests survive a service restart. Set up credentials in **Settings** and use the response to tell the worker when the resource is ready.

#### Let a worker answer questions

A factory can name a worker that answers in your place, so the run does not stop.

```yaml
# factory.yaml
x-blackarc:
  answerInputWith:
    worker: josh-coder
    pauseWhenFlagged: true   # default
```

`answerInputWith: josh-coder` is the short form. A worker stage can name a different worker, or use `operator` to send its questions to you.

When a worker calls `request_input`, the answering worker runs and the stage continues with its answer. The thread shows the question, the answer, the reason and the confidence. Later stages can read every answer as `run.answers`.

The question comes to you as **Needs input** when:

- The answering worker declines, fails or reaches its time limit. It must decline credentials, files and facts that only you have, and any approval of money, production, deletion or contact with another person.
- It flags its answer or has low confidence, and `pauseWhenFlagged` is on. **Use this answer** copies the unused answer into the response box.
- The stage uses a private workspace, or a workspace whose `providers` limit leaves out the answering worker's provider.
- The worker that asks is also the answering worker.

The answering worker reads the repository and changes nothing. It has no web, connector, script or workspace tools. It never decides an approval gate. A stage can ask six questions. After that, the worker makes a reasonable choice and records it. The setting also applies in Worker Chat.

#### Change the direction of a running workflow

While a workflow is queued or running, its thread has a message box. Use it to correct a worker, for example when the answering worker chose option A and you want option B.

- The worker that is running reads the message before its next model call. The stage does not start again. If the worker is about to finish, it reads the message first and then finishes.
- Every later worker reads all your messages, and so do the answering worker and all branches of a parallel scope. A message sent during a code step or between stages goes to the next worker.
- The newest message wins. Your messages win over an answer from the answering worker, and over the spec or plan where they differ.
- A message never approves a gate, and it never changes tools, paths, secrets or factory rules.
- When the current stage uses a private workspace, only that stage reads the message. In a parallel scope with a private branch, only the private branch reads it.

The message is saved on the thread before a worker reads it, so a restart does not lose it. **Trace** shows when a worker received it. The box closes while the run waits at a gate or in **Needs input**, and when the run is over. If you send a message as the last worker finishes, the thread tells you that no worker read it.

#### When a stage fails

If a worker fails or is interrupted after the stage checkpoint is saved:

1. Inspect **Trace**.
2. Use **Failed attempt patches** to download the Git-visible changes, including available branch patches for a failed parallel layer. The main patch is relative to the original repository base. A branch patch is relative to the start of its layer.
3. Select **Retry stage** to restore the checkpoint and restart the stage or parallel scope in the same thread. Earlier stage results and approvals remain available.

> [!WARNING]
> Check any external actions that already ran before retrying, since restoring a workspace only restores local files.

Review revisions and GitHub delivery retain their own recovery paths. If a required lifecycle hook has already failed its parent, retrying the worker in the child thread does not reopen the parent. Failed runs created before stage checkpoints were introduced need a new thread.

### Set factory and worker scope

| Setting | Where | What it does |
| --- | --- | --- |
| `x-blackarc.systemPrompt` | Manifest | Instructions shared by all workers. Use inline text or a local file reference such as `{file: stages/system.md}`. Worker prompts and skills add role-specific instructions. |
| `x-blackarc.tools` | Manifest | Limits workspace operations. Include `read_diff` explicitly when a reviewer needs the Git patch. Worker frontmatter can narrow the tool list. |
| `x-blackarc.commands` | Worker frontmatter | Registers Worker Chat shortcuts, as in `x-blackarc.commands: [brainstorm, specify]`. Each command inserts a slash-prefixed prompt, so give the worker corresponding instructions or skills. |
| `x-blackarc.skills` | Manifest and worker frontmatter | Supplies relative Markdown skill paths. List selected paths in a worker's frontmatter when it needs only a subset. |
| `x-blackarc.projects` | Manifest, optional | Limits repository selection to the listed `BSF_PROJECTS` IDs. A fresh Git workspace is also available. |

```yaml
x-blackarc:
  projects: [sample]
  tools: [list_files, read_file, write_file, verify]
  skills: [skills/review/SKILL.md]
```

For a workflow that plans before drafting its spec:

- Enable `x-blackarc.specDriven` and choose a top-level `x-blackarc.specStage` with an unconditional approval gate.
- Earlier stages can inspect the workspace and report findings. The specification stage writes the OpenSpec files and later stages use the approved scope.
- Set a review stage's `x-blackarc.rejectTo` to a sibling stage to return rejected work for rework. The work can go back as often as needed: the gate opens again each time, until it is approved.

Both settings are available in **Blueprint editor**.

#### Add a runner script

1. Open **Factory → Tools & skills → Add runner script**.
2. Select a worker with an approved named Linux runner.
3. Enter the executable and one argument per line. Each `{name}` placeholder is a separate string argument supplied by the worker.

ProcessRig stores the definition under `x-blackarc.runnerTools` and adds the tool to the factory and worker allowlists. The executable must already be installed in the runner image or present in the workspace. The tool returns the exit code and bounded output. Use the worker's file tools to persist any results that should survive the disposable runner.

### Intake files and deliverables

- Attach up to six CSV, TSV, TXT, Markdown, JSON, or YAML files with a combined limit of 48 KiB.
- Their text goes to the configured model endpoint as request evidence.
- The files stay with the thread and are separate from the source workspace.
- New or modified text files under `deliverables/` appear as individual downloads after completion, alongside the Git patch.

## Connect Composio

### Add the project key

1. In **Settings → Connections → Composio**, select **Add key** or **Replace key**.
2. Enter the project API key and select **Save key**.

Saved keys take effect immediately and override `BSF_COMPOSIO_API_KEY`. Select **Remove key** to fall back to the server environment when configured. Provider authentication happens when ProcessRig uses the connection.

### Bind tools to a factory

1. In **Factory → Blueprint & files**, open **Connected accounts and tool bindings**.
2. Use **Create connection link** to authorize an account, or enter an existing connected account ID.
3. Choose **Read** or **Read and write**, pick an allowed tool, and select **Save binding**. A write tool also asks for the stage that can use it and its approval.

The same bindings can be set in `x-blackarc.composio`. The toolkit and active account must match the tool. Include `userId` if the connection requires it, and set `version` if you want to pin the tool definition. [Composio authentication](https://docs.composio.dev/reference/v3/authentication) · [Connected tool execution](https://docs.composio.dev/reference/api-reference/tools)

```yaml
x-blackarc:
  composio:
    - slug: GITHUB_GET_A_REPOSITORY
      connectedAccountId: ca_example_account
```

The ProcessRig read allowlist covers selected actions for GitHub, Gmail, Google Calendar, Google Sheets, Jira, Linear, Slack, and Twilio. Add `stages` to a read binding to offer it only in those stages. Jira bindings can fetch an issue or project. The built-in Jira search event source handles polling by JQL. The factory API's `GET /api/v1/factories/:id/connections` response lists the supported tool slugs and the accounts bound to that factory.

### Let a factory write through Composio

A binding reads by default. Set `access: write` to let one stage change a connected account. ProcessRig checks the approval in code before it calls Composio.

```yaml
x-blackarc:
  composio:
    - slug: TWILIO_SEND_SMS
      connectedAccountId: ca_example_sms
      access: write
      stages: [send]
      approval: {gate: approve-text}
      fields: [to_number, body]
      fixed: {from_number: "+15550001111", account_sid: ACexample}
```

| Setting | Meaning |
| --- | --- |
| `stages` | Required. The worker stages that are offered the tool. Bind the same tool again for other stages if they need a different approval. |
| `approval: {gate: <id>}` | The latest decision at that gate must be an approval. Every field must match one approved `deliverables/` file, or one file that the gate stage names in `x-blackarc.reviewFiles`. |
| `approval: {preapproved: {field, replyTo, texts}}` | For replies to an event. `replyTo` must equal the sender in the event's `contextPath`, the `field` text must be one of `texts`, and a run sends one. An opt-out word such as STOP blocks the reply. |
| `approval: none` | Allowed only for tools that stay inside the business, such as a sheet row. |
| `fields` | The arguments a worker can fill. All others are hidden and refused. |
| `fixed` | Arguments the operator sets. A worker cannot see or change them. |

| Write tool | Reaches people outside |
| --- | --- |
| `GMAIL_CREATE_EMAIL_DRAFT` | No. It leaves a draft in the mailbox. |
| `GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND`, `GOOGLESHEETS_UPSERT_ROWS` | No |
| `GOOGLECALENDAR_CREATE_EVENT`, `TWILIO_SEND_SMS` | Yes. These always need a gate or preapproved texts. |

The worker must send every argument in `fields`. ProcessRig accepts a value when the approved file has it as a `field: value` line, such as `to_number: +15552223333`, or as a whole fenced block. Part of a block is refused. Items in a list can also match whole lines. Put one action in each file, so a recipient cannot be paired with another file's text. An operator edit at the gate becomes the approved version.

If a polled text from a number is an opt-out word such as STOP, ProcessRig refuses every later `TWILIO_SEND_SMS` to that number from the same factory, including text that was already approved. It does not read START as consent, so an operator must text that person by hand. Opt-outs worded another way, such as a full sentence, are not detected. Keep the provider's own STOP handling on.

Each write runs once per thread. If Composio does not confirm a write, the worker is told not to repeat it, and a stage retry will not send it again. The trace records `connector.write` with the tool, the approval, and a short fingerprint instead of the values.

### Set a worker's automation level

Set `x-blackarc.automationLevel` in the worker frontmatter. ProcessRig enforces the level when it validates the factory and when the worker runs.

| Level | Name | What the worker can do |
| --- | --- | --- |
| 0 | Observe | Read and report. No file writes. |
| 1 | Recommend | Read and propose. No file writes. |
| 2 | Prepare | Write files for review. |
| 3 | Execute with approval | Use write tools after a gate approval. |
| 4 | Bounded autonomy | Also use preapproved texts, `approval: none` bindings, and MCP write tools. |

A worker without a level keeps its earlier file and MCP access and cannot use Composio write tools. Registered HTTP tools have no read or write marking, so bind only endpoints that are safe at every level.

### Use Composio email for quote intake

1. Create a **Quoting** factory. Connect a Composio project in **Settings → Connections → Composio**, then authorize the Gmail account in the factory's **Tools & skills** tab.
2. Bind `GMAIL_FETCH_EMAILS`. To let an intake worker retrieve the body of a matched message by ID, also bind `GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID`. Use a dedicated mailbox or apply an RFQ label. [Composio Gmail scopes and setup](https://docs.composio.dev/toolkits/gmail)
3. In **Automations → New schedule**, choose **Poll Gmail · Search email**, enter a Gmail search such as `label:rfq newer_than:7d`, and select **Quote request**. Choose a repository if it supplies a cost catalog or quote tools. Use **Run now** to confirm the result. ProcessRig deduplicates by message ID per automation.
4. Supply cost evidence through an approved tool, repository, or file attachment. Review the customer draft separately from the internal costs and margin. Approve it for handoff or return it for corrections. The quote and internal report are downloadable artifacts.

> [!NOTE]
> In this example the Gmail actions fetch email for intake. The operator handles customer delivery.

The quoting example includes a read-only ERP tool registration, a sample request and response, and the pricing worker's reference sheet. [Quoting factory integration example](../factories/examples/quoting/README.md)

## Share secrets with tools

Open **Settings → Secrets**, select **Add line**, and enter a key and a value. Every factory on the instance shares the list. Values are encrypted in `secrets.json` under `BSF_DATA_DIR`, and no screen or worker can read them back.

| Where | How to name the secret |
| --- | --- |
| HTTP tool, MCP server or event source, as a bearer token | `"tokenEnv": "MY_KEY"` |
| Any other HTTP tool header | `"headers": {"X-Api-Key": "{{secrets.MY_KEY}}"}` |
| Webhook | `BSF_WEBHOOK_SECRETS='{"intake":"MY_KEY"}'` (at least 24 characters) |
| Behavior that needs a secret to exist | `secrets: [MY_KEY]` in `behavior.yaml` |

A saved secret wins over a host environment variable with the same name. A change works on the next call, with no restart. If a secret is missing, the server still starts, and the call that needs it says which one to add. Keys use capital letters, numbers and underscores. `BSF_` names are reserved. Model provider keys stay under **Model providers**.

## Give workers web research

Two worker tools use the hosted search of a connected Claude, ChatGPT, OpenAI, Anthropic or Gemini provider:

| Tool | What it does |
| --- | --- |
| `web_search` | Searches the web and returns an answer with its source addresses |
| `web_fetch` | Opens one public HTTPS page and answers a question about it |

They are off by default. In **Factory → Tools & skills → Web research**, select the workers that may use them, or add both names to `x-blackarc.tools`.

- A worker on a local model can use them too. Its question goes to a connected provider, and only the answer comes back.
- The worker's own provider is used first, if it can search. Next come signed-in accounts, then API keys.
- A factory or worker network policy turns `web_search` off, because a search can reach any site. `web_fetch` then opens only the hosts that the policy allows.
- A stage on a workspace with a `providers` limit uses only those providers.
- The question leaves this machine. The trace records the provider, the number of sources and the tokens, not the question.

## Register an HTTP tool

Use `BSF_HTTP_TOOLS` to register fixed HTTPS or loopback HTTP endpoints on the control plane. Each entry defines:

| Entry field | Purpose |
| --- | --- |
| `url` | The endpoint URL |
| `description` | A description for the worker |
| `parameters` | A JSON Schema describing its argument object |
| `tokenEnv` | The name of a [secret](#share-secrets-with-tools) or environment variable, if the endpoint requires a bearer credential |
| `headers` | Other fixed headers. Write a secret as `{{secrets.NAME}}` |

The control plane validates arguments, sends a JSON POST, and returns the bounded JSON response to the worker.

```dotenv
BSF_HTTP_TOOLS='{"quote_lookup":{"url":"http://127.0.0.1:7900/quote","description":"Look up a quote by ID","parameters":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false},"tokenEnv":"QUOTE_LOOKUP_TOKEN"}}'
```

Add `QUOTE_LOOKUP_TOKEN` in **Settings → Secrets** for this example, then bind the tool in each factory that should use it. Workers see the registered tool as `http_quote_lookup`.

```yaml
x-blackarc:
  customTools: [quote_lookup]
```

## Connect an MCP server directly

Register a Streamable HTTP endpoint and its exact approved tool names in `BSF_MCP_SERVERS`. Use HTTPS or loopback HTTP. Set `tokenEnv` if the server requires a bearer credential. The configured token stays on the control plane. [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#streamable-http)

```dotenv
BSF_MCP_SERVERS='{"quotes":{"url":"http://127.0.0.1:7901/mcp","tokenEnv":"QUOTE_MCP_TOKEN","tools":["quote_lookup"]}}'
```

Add `QUOTE_MCP_TOKEN` in **Settings → Secrets** for this example. In **Factory → Tools & skills**, use **MCP connections** to select which host-approved tools the editable factory can use and save the bindings. The same bindings are available in YAML:

```yaml
x-blackarc:
  mcp:
    quotes: [quote_lookup]
```

ProcessRig validates calls against the tool's input schema. [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

> [!IMPORTANT]
> Tools must have read-only metadata unless the host explicitly grants that name in the profile's `allowWrites` list.

## Schedule or trigger work

Threads can start from a schedule, a feed, a webhook, a polled tool, or a [lifecycle event](#start-a-run-from-a-lifecycle-event).

![Schedules, event feeds, webhooks, Gmail polling, and lifecycle hooks can each start a thread](assets/intake-sources.svg)

### Create a schedule in the app

1. In an editable factory, open **Factory → Automations → New schedule**.
2. Choose a workflow, feed, or allowed polling tool.
3. Choose a frequency and time zone.
4. Select a workflow or worker, and save.

| Control | What it does |
| --- | --- |
| Day checkboxes | Select days |
| **Custom cron** | Enter an advanced expression |
| **Edit timing** | Changes the schedule while preserving its action and instructions |
| **Run now** | Dispatches an enabled rule or polls its source on demand |

The schedule is saved as Markdown frontmatter under **Blueprint & files**.

### Define a schedule in source

Add a Markdown source file at `automations/<id>/automation.md`. The YAML frontmatter includes the OFS schedule and ProcessRig dispatch settings. The Markdown body supplies the request. The following example targets Folio at 9 a.m. Chicago time on weekdays.

```markdown
---
displayName: Prepare a status handoff
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 9 * * 1-5"
x-blackarc:
  enabled: true
  timezone: America/Chicago
  blueprintId: folio
---
Prepare a handoff from the current project context.
```

| Setting | Notes |
| --- | --- |
| `cron` | A five-field cron expression or a supported descriptor such as `@hourly` |
| `x-blackarc.timezone` | Defaults to UTC |
| `everyMinutes` | Existing rules can set it from 5 to 10,080 to use interval scheduling instead of cron |
| `projectId` | Optionally selects a registered repository |
| `blueprintId` | Use the blueprint ID for a workflow or role available in the selected factory |

### Webhook-only automations

For a webhook-only automation, use OFS trigger metadata such as `provider: webhook` and `event: received` without a schedule or interval. Configure `BSF_TOKEN` and use the operator bearer credential to call:

```http
POST /api/v1/factories/:id/automations/:automationId/trigger
```

The JSON body accepts optional `context` and `eventId`. Reusing an event ID for the same factory and rule returns the existing thread.

### Start a run from a lifecycle event

A lifecycle hook belongs to the factory where the event occurs. It starts a separate run in that factory or another registered factory.

#### Example: send a Folio draft for review

1. Open an editable factory that exposes **Folio** in Worker Chat.
2. Go to **Factory → Automations → New hook** and enter **Quality review**.
3. Select **Stage completed**, choose **Folio** as **Source workflow**, and select its `work` stage.
4. Choose the bundled factory as the **Target factory** and **Coding workflow** as **Workflow or worker**.
5. Leave **Repository** on **Use target default**.
6. Select **Wait for the child to complete**, and enter `Review the draft sent with this event.`
7. Check **Send source output to the target** and **Enable when saved**, then select **Save hook**.
8. Start a new Folio conversation and follow the child link under **Waiting for required hooks**.
9. Complete the child workflow, including its normal approval gate, to resume the parent.

The equivalent OFS automation is `automations/quality-review/automation.md` in the source factory. Omit `targetFactory` to run the selected target in the source factory.

<details>
<summary>Show the equivalent OFS automation file</summary>

```markdown
---
displayName: Quality review
triggers:
  - provider: processrig
    event: stage.completed
    filter:
      blueprint: folio
      stage: work
x-blackarc:
  enabled: true
  targetFactory: default
  blueprintId: coding-workflow
  waitForCompletion: true
  includeOutput: true
---
Review the draft sent with this event.
```

</details>

From **Stages**, select a stage and choose **Add hook** to prefill its workflow, stage, and completion event. Cross-factory references in uploaded source resolve at dispatch, so the target factory and workflow need to exist before the event fires.

#### Filters and events

In source files, use the event ID and the source factory's IDs for filters. The available fields are `blueprint`, `stage`, `worker`, `tool`, `gate`, and Boolean `ok`. Each configured field must match the event, and an omitted field matches any value.

Events include run and stage transitions, gate decisions, revisions, model and tool calls, delegate runs, and pull request delivery. Edit rules with multiple triggers in **Blueprint & files**. To test a lifecycle-only rule, run a workflow that produces its event. [Lifecycle event catalog](../packages/automation/src/lifecycle.mjs)

#### How hooks behave

- **Background hooks** start independent child runs and let the parent continue.
- **Required hooks** pause the parent without occupying a worker slot, even across a service restart. The parent resumes after every required child completes. A required child that fails, is rejected, is canceled, or cannot start causes the parent to fail. Canceling the parent or failing a required hook cancels its unfinished required children. Waiting is available for `thread.created`, `stage.completed`, `parallel.completed`, `gate.approved`, and `gate.rejected`.
- **Snapshots** keep the source rule fixed for its run. A same-factory child uses that run's factory definition. A cross-factory child uses the target's active definition at dispatch. Saving or pausing a rule affects new source runs.
- **Output** is optional. The child receives event metadata and up to 8,000 characters of source output when enabled for `stage.completed`, `parallel.completed`, or `thread.completed`. The parent retains the most recent six required child results as context, with up to 2,000 characters from each child's final output. The child uses its own selected project and workspace. Files and patches stay with the run that produced them.

| Limit | Value |
| --- | --- |
| Times a hook can run along any parent-to-child chain | Once |
| Nested levels | Up to four |
| Child runs per starting run | Up to 64 |

Benchmark threads do not dispatch lifecycle hooks.

> [!IMPORTANT]
> Before-model and before-tool lifecycle events dispatch background runs. Use OFS pre-tool permission hooks to deny a worker tool call. [OFS permission hook configuration](open-factory-spec.md#enforce-a-hook-before-tool-use)

### Configure event sources

#### Connect Jira through the app

1. Open **Settings → Connections → Jira**.
2. Enter the Jira Cloud site, account email, API token, and issue filter.
3. Select **Test and save**. The test runs the read-only search and shows how many issues matched.
4. In **Factory → Automations**, choose **Poll feed · jira-factory** to use the connection.

Each imported run links back to its Jira issue. The encrypted settings hold credentials separately from the factory source.

#### Register feeds on the control plane

Register feeds with `BSF_EVENT_SOURCES`. Both source types require HTTPS or loopback HTTP. `tokenEnv` refers to the name of a server credential variable.

```dotenv
BSF_EVENT_SOURCES='{"orders":{"type":"json","url":"http://127.0.0.1:7900/events","itemsPath":"items"},"jira-intake":{"type":"jira","url":"https://example.atlassian.net","jql":"project = OPS AND updated >= -7d","tokenEnv":"JIRA_API_TOKEN","emailEnv":"JIRA_EMAIL"}}'
```

| Source type | Behavior |
| --- | --- |
| `json` | A generic source that reads an array using HTTP GET. The default fields are `id`, `title`, and `prompt`. Use `itemsPath`, `idPath`, `titlePath`, `promptPath`, and `contextPath` to select fields by dotted paths. |
| `jira` | Uses the Jira Cloud enhanced JQL search, which reads issues visible to its credential. Use `emailEnv` together with `tokenEnv` for basic authentication, or only `tokenEnv` for bearer authentication. |

Give each event a stable ID. To process distinct revisions, set `revisionPath` to a stable version field such as Jira's `fields.updated`. [Jira Cloud search reference](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/#api-rest-api-3-search-jql-post)

Set `x-blackarc.eventSource` to a registered source ID in a scheduled automation. Each poll creates a thread for each new event or revision returned by that source.

Several automations can share one Jira connection. Set `x-blackarc.jql` in an automation to give it its own filter. It takes the place of the filter saved with the connection, for that automation only.

```yaml
x-blackarc:
  eventSource: jira-factory
  jql: labels = "factory-small" AND statusCategory != Done ORDER BY created ASC
```

#### Poll a factory-bound tool

An automation can also poll a factory-bound tool using `x-blackarc.poll` with a `kind` of `http`, `mcp`, or `composio`, an exact `tool` identifier, and optional `arguments` and field selectors.

| Kind | Tool identifier |
| --- | --- |
| `http` | A registered HTTP tool ID with `automationSafe: true` |
| `mcp` | An MCP `profile/tool` name with read-only metadata |
| `composio` | An allowed Composio slug |

Set `itemsPath` when the tool returns an object containing its event array.

## Publish a GitHub pull request

### Set up GitHub

1. Open **Settings → Connections → GitHub**, select **Add key** or **Replace key**, and save the GitHub access token.
2. Select **Add repository** to register a local checkout and open its destination editor. For an existing checkout, use **Edit destinations**.
3. Enter the GitHub `owner/repository` and base branch, then choose **Save destinations**. The base defaults to `main`.

Stored settings take effect immediately. **Remove key** restores the `BSF_GITHUB_TOKEN` fallback when configured. Saving destinations replaces the `BSF_GITHUB` map. **Use environment** restores that map independently of the token.

If you manage these on the host, the following example registers the project and maps it to GitHub.

```dotenv
BSF_PROJECTS='{"sample":"/srv/git/sample"}'
BSF_GITHUB='{"sample":{"repo":"example/sample","base":"main"}}'
```

> [!IMPORTANT]
> Grant the token read and write permissions for Contents and Pull requests on the mapped repositories. The checked-out commit used for the thread must belong to the target base branch's history. [GitHub token permissions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)

### Start from GitHub

A run on a mapped project fetches every branch from GitHub before the first stage. It starts on the newest `base` branch, and the other branches are at `origin/<branch>`. The registered folder does not change, and commits that are only in that folder are not in the run. A run that cannot reach GitHub fails before any work starts. A project with no mapping starts from its folder.

### Publish

Open a completed, approved workflow thread with changes and choose **Publish draft pull request** in Artifacts. ProcessRig publishes the exported patch to `blackarc/<thread-id>` and opens a draft pull request. A failure leaves the patch available and exposes a retry action. Branch creation can trigger the repository's usual CI. [GitHub pull request API](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request)

To publish eligible changes at completion in a factory, set `x-blackarc.githubDelivery: automatic` in its manifest. The default `manual` setting waits for the operator's Publish action.

The factory can write the text of the pull request. When the change holds `deliverables/PR.md`, its first line is the title and the rest is the description. Use `x-blackarc.pullRequestFile` for another place, such as `docs/changes/*/PR.md`, where `*` matches inside one folder or file name. The file stays in the change, so a path for each request keeps a history in the repository. Without the file, ProcessRig writes the description from the run: the request, the last result of each stage, and the questions that were answered. Every pull request also has a run record: the request or card, the branch and commit it started from, your messages, and each approval with its note. Nothing from a stage with a private workspace goes in.

A run that came from a Jira ticket can keep the ticket in step with its pull request:

```yaml
x-blackarc:
  ticketUpdates:
    pullRequestCreated: [In Review, In Progress]
    pullRequestMerged: Done
```

When the draft pull request is created, ProcessRig adds a comment with the link and moves the ticket. When the pull request is merged, it moves the ticket again. Each moment takes one status or a list; the first status that the ticket can move to is used. Either moment can be left out. ProcessRig checks open pull requests every 5 minutes. A pull request that is closed without a merge leaves the ticket as it is.

ProcessRig uses the Jira and GitHub connections in Settings. The Jira account needs permission to add comments and move tickets. The setting is read from the factory as it is now, so it also applies to pull requests that are still open. A problem is shown once in the run's timeline and is tried again at the next check.

**Run again** starts the new run with the messages and gate notes from the earlier one. Clear the box in the dialog to leave them out. Through the API, send `{"messages": false}`.

## Author a blueprint

![Blueprint canvas showing Start, Design, Approval, Implement, Document, and End nodes](assets/blueprint-view.webp)

### Stages and transitions

- A stage can run a worker prompt or contain a nested scope with its own `start` and `stages`.
- Stage IDs are unique across the blueprint.
- A transition targets a sibling stage or `end`. Reaching `end` inside a nested scope returns control to the parent stage.
- Every stage needs a path from its scope's start and a possible path to its scope's end.

Use a string for an unconditional `to` transition, or an ordered list of `stage` and `when` pairs to let the routing model select the first condition that matches. A gate with a `when` condition opens when that condition matches. A transition with no matching condition stops the thread with an activity entry. Use an unconditional transition for stages with a fixed next step.

> [!NOTE]
> In demo mode, the first transition wins and conditional gates always open.

For a spec-driven blueprint, set `x-blackarc.specDriven: true` and start with a single worker stage that has an unconditional approval gate. The runtime checks the OpenSpec package before opening the gate and protects approved artifacts from later worker edits.

### Parallel branches

- Set `x-blackarc.parallel: true` on a nested scope. Its children are leaf stages that each use `to: end`.
- Use `x-blackarc.needs` on a child to name sibling prerequisites, and place approval gates on the enclosing scope.
- Independent branches run in isolated workspace copies up to `BSF_PARALLELISM`. A dependent branch sees the joined changes from earlier branches.
- Overlapping paths in the same group stop the join and appear in thread activity.

```yaml
assembly:
  worker: rivet
  start: {to: implement-main}
  x-blackarc: {parallel: true}
  stages:
    implement-main:
      worker: rivet
      prompt: Implement the main change.
      to: end
    draft-notes:
      worker: folio
      prompt: Draft the release notes in release-notes.md.
      to: end
    check:
      worker: rivet
      prompt: Verify the joined code and release notes.
      x-blackarc: {needs: [implement-main, draft-notes]}
      to: end
  to: end
```

## Supported factory surface

ProcessRig runs local Open Factory Spec 0.2.0 factories. Use the compatibility guide to check which declared resources have runtime support and how to configure named runners, webhook intake, governance, scorers, and benchmarks. The bundled coding blueprint uses OpenSpec to review the proposal, design, tasks, and spec changes before implementation. [Open Factory Spec guide](open-factory-spec.md)
