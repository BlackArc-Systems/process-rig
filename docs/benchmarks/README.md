# Factory benchmarks

The bench script runs a quoting factory against five recorded requests for quote and records what each run cost.

```sh
node scripts/bench-factory.mjs --dry-run
node scripts/bench-factory.mjs --factory factories/examples/quoting --custom-tool erp_cost_lookup \
  --label baseline --runs 3 --port 7311 --out .blackarc-bench/quoting-baseline.json
```

## What runs

- A second ProcessRig, started in the same process as the script, on `--port` (default 7311) with its own data folder under `.blackarc-bench/<label>/`. The script refuses port 7310. It never touches the service, its `.env` or `.blackarc/`.
- The loopback ERP stub in `tests/fixtures/erp-stub.mjs`, registered as the HTTP tool `erp_cost_lookup`. `--custom-tool erp_cost_lookup` binds that tool in a temporary copy of the factory, as the quoting README tells an operator to do. The example folder itself is not edited.
- One model profile, an OpenAI-compatible endpoint given by `--model-url` and `--model` (default: the local vLLM `nemotron` on dev). Before and after use the same model.
- Threads run one at a time, so the seconds are not shared between runs.

## The fixtures

`tests/fixtures/rfq/` holds the email text for each case, the ERP cost table (`erp-costs.json`), the operator's pricing policy (`policy.txt`) and the expected result in minor units.

| Case | What it tests | Expected stop |
|---|---|---|
| clean-order | Two lines, plain prices | Approval gate, total 62398 |
| quantity-tier | The 100+ cost tier | Approval gate, total 236040 |
| stale-cost | A cost that expired 2026-11-30 | Operator input |
| missing-sku | A SKU the ERP does not have | Operator input |
| vague-email | No SKUs or firm quantities | Operator input |

The stub answers the README example the same way the README shows:

```json
{"sku":"CAB-1M","quantity":24,"currency":"USD","warehouse":"CHI-01","asOf":"2026-12-26"}
```

returns `status: found`, `unitCostMinor: 1200`, `costReference: ERP-CAB-1M-CHI-202612`.

## The numbers

Taken from the thread events of each run, up to the approval gate or the first operator question.

- Tokens in and out: the sum over `model.finished` and model-backed `routing.finished` events.
- Model requests: the count of those events.
- Seconds: first event to last event of the thread.
- Errors, one rule for every factory:
  - `outcome`: the run did not stop where it should.
  - `failed`: a stage failed.
  - `total`: the customer quote does not show the expected total.
  - `line`: a requested SKU or its extension is missing from the quote.
  - `cost-leak`: a unit cost, an extended cost or an ERP reference is visible in the customer quote.

`total` and `line` are the math errors.
