# Quoting factory, built from blocks

The same quote desk as [`../quoting`](../quoting/README.md), split into code and judgment. Models read the email and review the terms. Code does the ERP lookups, the margin math, the arithmetic check and the cost scan. Both factories stay in the repo so they can be compared (`docs/benchmarks/quoting-blocks.md`).

| Stage | Kind | What it does |
| --- | --- | --- |
| Read the RFQ | Worker, typed result | Returns `intake.rfq`: reference, contact, currency, warehouse, cost date, margin, lines. Asks the operator when the email is too vague. |
| Look up ERP costs | Behavior `erp-cost-lookup@1` | Plans one ERP call per line; the host makes the calls; checks found, match and cost date. |
| (route, in code) | | `costs.result /status` is `needs_input`: ask for evidence. `ok`: price. |
| Ask for cost evidence | Worker | Asks the operator about the problem lines only. |
| Price the lines | Behavior `quote-price@1` | Integer math in minor units. Writes `deliverables/quote.md` and `deliverables/cost-review.md`. |
| Recompute and scan | Behavior `quote-verify@1` | Recomputes every number and scans the customer quote for costs and ERP references. |
| Review terms and approve | Worker, then the gate | Reviews terms only. Reject goes back to intake, which returns `rfq` version 2. |

## What the host needs

- The ERP adapter in `BSF_HTTP_TOOLS` as `erp_cost_lookup`, exactly as in the quoting example. The behavior asks for it through its `connections`; no worker gets the tool.
- The runner image: `docker build -t processrig-behaviors-python:0.1.0 behaviors/_images/python`, then add it to `BSF_RUNNER_IMAGES` and set `BSF_BEHAVIOR_RUNNERS='{"behaviors-python":"processrig-behaviors-python:0.1.0"}'`.

In demo mode (no model) the intake stage returns `schemas/rfq.demo.json`, and the behaviors still run for real when the image is approved.
