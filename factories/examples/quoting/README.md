# Quoting factory example

This example shows a quote desk receiving requests from a labeled Gmail inbox through Composio and pricing them against a read-only ERP API. The example account IDs and ERP hostname illustrate the configuration.

| Stage | Worker | Evidence or output |
| --- | --- | --- |
| Clarify the RFQ | RFQ intake | Gmail message ID, requested items, quantities, currency, and terms. |
| Look up costs | Pricing specialist | ERP cost per line, applicable tier, effective date, and cost reference. |
| Prepare the quote | Pricing specialist | Customer quote and internal cost review, with the inputs used for pricing. |
| Verify and approve | Quote reviewer and operator | An independent check of line extensions, totals, gross margin, and terms. The operator approves the handoff or returns the quote for rework. |

## Gmail intake through Composio

Connect a dedicated quoting mailbox in **Settings → Composio**. In **Factory → Tools & skills**, bind the Gmail search and exact-message lookup to the same account. The search polls `label:rfq newer_than:7d`. An intake worker uses the matched message ID to fetch the original request if the snippet is incomplete. The workflow produces files for the operator to hand off.

The factory manifest defines both Gmail bindings and the ERP tool.

```yaml
x-blackarc:
  composio:
    - slug: GMAIL_FETCH_EMAILS
      connectedAccountId: ca_example_quoting_mailbox
    - slug: GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID
      connectedAccountId: ca_example_quoting_mailbox
  customTools: [erp_cost_lookup]
```

In **Automations → New schedule**, choose **Poll Gmail · Search email**, enter the filter, and select **Quote request**. ProcessRig saves the rule as Markdown frontmatter, as in the following example.

```yaml
displayName: Email RFQ intake
triggers:
  - provider: schedule
    event: cron_fired
    schedule: {cron: "*/15 * * * *"}
x-blackarc:
  enabled: true
  timezone: America/Chicago
  blueprintId: coding-workflow
  poll:
    kind: composio
    tool: GMAIL_FETCH_EMAILS
    arguments:
      query: "label:rfq newer_than:7d"
      max_results: 20
      verbose: false
      include_payload: false
    itemsPath: messages
    idPath: messageId
    titlePath: subject
    promptPath: snippet
```

A suitable automation prompt is “Use this Gmail message as the RFQ evidence. Resolve missing material details, price against approved costs, and prepare the customer quote and internal cost review for approval.” Each new message ID creates one thread per automation.

## ERP lookup tool

The operator registers the ERP adapter in `BSF_HTTP_TOOLS` and binds `erp_cost_lookup` in the factory manifest. The app lists it in **Factory → Tools & skills**, and the worker calls it as `http_erp_cost_lookup`. Give the pricing worker the [ERP cost lookup reference sheet](workers/rivet/skills/erp-cost-lookup/SKILL.md) so it knows the arguments, response contract, and when to stop.

This JSON shows the value of `BSF_HTTP_TOOLS`. Set `ERP_COST_LOOKUP_TOKEN` in the service environment. The adapter accepts a JSON POST and uses a read-only ERP credential.

```json
{
  "erp_cost_lookup": {
    "url": "https://erp.example.com/v1/read/quote-cost",
    "description": "Read the applicable unit cost and effective dates for an RFQ line.",
    "tokenEnv": "ERP_COST_LOOKUP_TOKEN",
    "parameters": {
      "type": "object",
      "properties": {
        "sku": { "type": "string", "minLength": 1, "maxLength": 64 },
        "quantity": { "type": "integer", "minimum": 1 },
        "currency": { "type": "string", "pattern": "^[A-Z]{3}$" },
        "warehouse": { "type": "string", "minLength": 1, "maxLength": 32 },
        "asOf": { "type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }
      },
      "required": ["sku", "quantity", "currency", "warehouse", "asOf"],
      "additionalProperties": false
    }
  }
}
```

The worker sends these arguments for a 24-unit RFQ.

```json
{"sku":"CAB-1M","quantity":24,"currency":"USD","warehouse":"CHI-01","asOf":"2026-12-26"}
```

The adapter returns the applicable cost and its reference.

```json
{
  "status": "found",
  "sku": "CAB-1M",
  "quantity": 24,
  "warehouse": "CHI-01",
  "currency": "USD",
  "unitCostMinor": 1200,
  "validFrom": "2026-12-01",
  "validThrough": "2026-12-31",
  "costReference": "ERP-CAB-1M-CHI-202612"
}
```

For a missing entry or expired cost, the adapter returns `status: not_found` or `status: stale` with a reason. The worker pauses for approved cost evidence in either case. With this sample cost and a supplied 25% gross-margin target, the quote is USD 16.00 per unit and USD 384.00 for 24 units, before any separately authorized taxes or freight. The internal cost review retains the USD 288.00 extended cost and the ERP reference.

[Composio and HTTP tool setup](../../../docs/operations.md#use-composio-email-for-quote-intake)
