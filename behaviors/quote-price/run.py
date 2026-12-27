"""quote-price: integer pricing in minor units, then the customer quote and the internal cost review."""
import json
import os


def load():
    with open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")) as handle:
        return json.load(handle)


def money(minor, currency):
    sign = "-" if minor < 0 else ""
    minor = abs(minor)
    return "%s%s %s.%02d" % (sign, currency, "{:,}".format(minor // 100), minor % 100)


def unit_price(cost, margin_bp):
    # cost / (1 - margin), rounded half up, in whole minor units.
    denominator = 10000 - margin_bp
    return (cost * 10000 * 2 + denominator) // (2 * denominator)


def write(path, text):
    full = os.path.join(os.environ["BEHAVIOR_OUT"], "files", path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as handle:
        handle.write(text)


def price(source):
    rfq, margin = source["rfq"], source["rfq"]["marginBasisPoints"]
    currency = rfq["currency"]
    by_line = {(item["sku"], item["quantity"]): item for item in source["costs"]}
    lines, missing = [], []
    for line in rfq["lines"]:
        cost = by_line.get((line["sku"], line["quantity"]))
        if cost is None:
            missing.append(line["sku"])
            continue
        unit = unit_price(cost["unitCostMinor"], margin)
        lines.append({"sku": line["sku"], "description": line.get("description", ""), "quantity": line["quantity"],
                      "unitCostMinor": cost["unitCostMinor"], "unitPriceMinor": unit,
                      "extensionMinor": unit * line["quantity"], "extendedCostMinor": cost["unitCostMinor"] * line["quantity"],
                      "costReference": cost.get("costReference", "")})
    total = sum(item["extensionMinor"] for item in lines)
    total_cost = sum(item["extendedCostMinor"] for item in lines)
    gross = (total - total_cost) * 10000 // total if total else 0
    return rfq, currency, margin, lines, missing, total, total_cost, gross


def customer_quote(rfq, currency, lines, total):
    rows = ["| %s | %s | %d | %s | %s |" % (item["sku"], item["description"] or "-", item["quantity"],
                                            money(item["unitPriceMinor"], currency), money(item["extensionMinor"], currency))
            for item in lines]
    return "\n".join([
        "# Quote %s" % (rfq.get("reference") or ""), "",
        "Prepared for: %s" % (rfq.get("contact") or "the requester"), "",
        "| SKU | Description | Quantity | Unit price | Extension |", "|---|---|---:|---:|---:|", *rows, "",
        "**Total: %s**" % money(total, currency), "",
        "Prices in %s. Taxes and freight are not included. Subject to operator approval." % currency, ""])


def cost_review(rfq, currency, margin, lines, total, total_cost, gross):
    rows = ["| %s | %d | %s | %s | %s | %s | %s |" % (
        item["sku"], item["quantity"], money(item["unitCostMinor"], currency), money(item["extendedCostMinor"], currency),
        money(item["unitPriceMinor"], currency), money(item["extensionMinor"], currency), item["costReference"]) for item in lines]
    return "\n".join([
        "# Internal cost review %s" % (rfq.get("reference") or ""), "",
        "Target gross margin: %d.%02d%%. Rule: unit price = unit cost x 10000 / (10000 - margin basis points), rounded half up to the minor unit."
        % (margin // 100, margin % 100), "",
        "| SKU | Quantity | Unit cost | Extended cost | Unit price | Extension | ERP reference |",
        "|---|---:|---:|---:|---:|---:|---|", *rows, "",
        "Total price: %s. Total cost: %s. Gross margin: %d.%02d%% ((price - cost) / price)." % (
            money(total, currency), money(total_cost, currency), gross // 100, gross % 100), ""])


if __name__ == "__main__":
    rfq, currency, margin, lines, missing, total, total_cost, gross = price(load())
    quote = customer_quote(rfq, currency, lines, total)
    if missing:
        result = {"status": "needs_input", "currency": currency, "lines": lines, "missing": missing, "totalMinor": total,
                  "totalCostMinor": total_cost, "grossMarginBasisPoints": gross, "customerQuote": "",
                  "summary": "No cost record for %s. Pricing stopped." % ", ".join(missing)}
    else:
        write("deliverables/quote.md", quote)
        write("deliverables/cost-review.md", cost_review(rfq, currency, margin, lines, total, total_cost, gross))
        result = {"status": "ok", "currency": currency, "lines": lines, "missing": [], "totalMinor": total,
                  "totalCostMinor": total_cost, "grossMarginBasisPoints": gross, "customerQuote": quote,
                  "summary": "Priced %d lines: total %s at %d.%02d%% gross margin." % (
                      len(lines), money(total, currency), gross // 100, gross % 100)}
    with open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w") as handle:
        json.dump(result, handle, sort_keys=True, separators=(",", ":"))
