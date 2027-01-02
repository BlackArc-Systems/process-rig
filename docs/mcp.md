# Control ProcessRig from Claude Code or a terminal

The local ProcessRig MCP server lets an agent author a factory, validate and import its source, start a work order, inspect drafts and deliverables, and send run inputs or directions. The operator handles approval gates in ProcessRig.

## Claude Code with the Mac app

Open ProcessRig, then register the bundled command from Terminal. This path assumes you installed the app in Applications.

```sh
claude mcp add --scope user --transport stdio process-rig -- \
  '/Applications/ProcessRig.app/Contents/Resources/processrig' mcp
```

Start Claude Code in a project you trust and use `/mcp` to check the connection. Ask Claude to use the ProcessRig factory guide before it creates anything. For example:

> Read the ProcessRig factory guide. Build a release-review factory with one reviewer and an approval gate. Validate and import it as release-review, then start a sample run. Stop at the approval gate and tell me what to review.

Claude starts the bundled MCP server over stdio. The app supplies a local credential when it opens. Keep the app running while you use its tools. Reopening the app refreshes the credential, and the MCP server reads the current connection for each request. See [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp).

## Claude Code with a source checkout

Run `npm ci`, `npm run build`, and `npm start` in the checkout. From the repository root, register the MCP server from a second terminal:

```sh
claude mcp add --scope user --transport stdio process-rig -- \
  "$(command -v node)" "$PWD/apps/mcp/src/index.mjs"
```

The source MCP server defaults to `http://127.0.0.1:7310`. Set `PROCESSRIG_URL` to choose a different loopback origin. If you use `BSF_TOKEN` on the server, define a separate `BSF_MCP_TOKEN` of at least 24 characters in the server environment and provide the same value as `PROCESSRIG_MCP_TOKEN` in the MCP process environment. Use a local secret manager or private environment file to supply tokens.

## Direct terminal commands

On macOS, use the command bundled with the app:

```sh
processrig='/Applications/ProcessRig.app/Contents/Resources/processrig'
"$processrig" factory list
"$processrig" factory validate ./release-review
"$processrig" factory import release-review ./release-review
"$processrig" factory show release-review
"$processrig" factory run release-review --blueprint BLUEPRINT_ID \
  --title 'Review draft release notes' --prompt 'Check the notes against the acceptance criteria.'
"$processrig" factory runs release-review
"$processrig" factory status RUN_ID
```

Use the blueprint ID reported by `factory show` and the run ID returned by `factory run`. To replace the complete source of an editable factory from a directory, use `factory update <id> <directory> --revision <current-revision>`. From a source checkout, replace `"$processrig"` with `node apps/cli/src/index.mjs`.

## MCP tools

| Task | Tools |
| --- | --- |
| Read setup, rules, and patterns | `factory_guide` and the listed guide resources |
| Discover factories, targets, and source | `list_factories`, `get_factory`, `get_factory_source` |
| Author and revise | `validate_factory`, `create_factory`, `update_factory` |
| Start and inspect work | `start_run`, `list_runs`, `get_run` |
| Read drafts and deliverables | `read_run_review`, `read_run_file` |
| Respond to or stop work | `answer_run_input`, `message_run`, `cancel_run` |

The scoped credential permits these operations only over loopback. Factory authoring tools accept a map of relative source paths to text. Keep credentials, provider setup, tool approvals, and gate decisions in the ProcessRig app. Use the [agent authoring map](../AGENTS.md) for file conventions and advanced patterns. If a model-backed factory has approved connections, starting its run can use those connections under its existing host policies.
