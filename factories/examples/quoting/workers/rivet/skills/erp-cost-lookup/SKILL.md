---
name: erp-cost-lookup
description: Retrieve and document SKU costs from the quoting ERP adapter.
---

## Tool

Use `http_erp_cost_lookup` when it is available. ProcessRig validates the arguments and sends a read-only lookup to the configured ERP adapter. Call the tool once per distinct SKU, quantity, currency, warehouse, and cost date. The operator supplies the warehouse and cost date policy.

| Input | Meaning |
| --- | --- |
| `sku` | Exact catalog SKU from the RFQ. |
| `quantity` | Positive whole units. Send the requested quantity so the ERP can apply a cost tier. |
| `currency` | Three-letter quote currency. |
| `warehouse` | Approved fulfillment location code. |
| `asOf` | Cost date in `YYYY-MM-DD` format. |

## Response

Use a cost only when the result is `found`, matches the request, and covers the cost date. The response contains the SKU, quantity, warehouse, currency, unit cost in minor currency units, validity dates, and an ERP cost reference. For USD, `1200` means USD 12.00 per unit. The lookup supplies cost evidence. Pricing policy supplies markup, target margin, taxes, freight, and quote validity.

Record the ERP reference, effective dates, currency, unit cost, and quantity tier for each line in `deliverables/cost-review.md`. Use the same currency and units when computing gross margin. Keep costs and ERP references out of the customer quote.

Ask for input if the tool is unavailable and no approved catalog is supplied, the ERP reports `not_found` or `stale`, the response does not match the request, or a required field is missing. The sample ERP runner tool `script_lookup_cost` can supply fixture costs when the selected factory has it. Apply the same evidence rules to any attached catalog.
