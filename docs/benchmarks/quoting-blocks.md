# Quoting: before and after blocks

Same five recorded RFQs, three runs each (15 runs), same local model (vLLM nemotron), same ERP stub, bench port 7311 with its own data folder.
Before = factories/examples/quoting at b1592a4 with erp_cost_lookup as a worker tool. After = factories/examples/quoting-blocks (code does lookups, math, verification and routing).

| Measure | Before | After | Change |
| --- | ---: | ---: | ---: |
| Tokens | 443,388 | 87,090 | -80.4% |
| Model requests | 129 | 33 | -74.4% |
| Seconds (sum) | 1051.7 | 366.1 | -65.2% |
| Errors | 4 | 0 | |
| Math errors | 0 | 0 | |
| Runs with errors | 4 of 15 | 0 of 15 | |

Before errors: 1 cost leak (unit costs in the customer quote, clean-order run 1) and 3 quotes saved under another file name (quote-<ref>.md). Those 3 had correct totals; the first scoring called them math errors, and the rescore rule (quote-file) fixed that.

Stop rule (design section 4): keep only if after has fewer errors and fewer tokens; targets tokens down 60% or more and zero math errors in 15 runs. Result: **go**.

Raw runs: quoting-before.json, quoting-after.json. Summary: quoting-blocks.json.
