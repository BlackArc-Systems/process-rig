"""quote-verify: an independent recomputation of the quote from its records. No model, no network."""
import json
import os
import re


def money_forms(minor):
    plain = "%d.%02d" % (minor // 100, minor % 100)
    grouped = "{:,}.{:02d}".format(minor // 100, minor % 100)
    return sorted({plain, grouped})


def mentions(text, minor):
    return any(re.search(r"(?<![\d.,])" + re.escape(form) + r"(?!\d)", text) for form in money_forms(minor))


def verify(source):
    price, margin = source["price"], source["marginBasisPoints"]
    costs = {(item["sku"], item["quantity"]): item for item in source["costs"]}
    checks = []

    def check(identifier, passed, detail):
        checks.append({"id": identifier, "pass": bool(passed), "detail": detail})

    denominator = 10000 - margin
    total = total_cost = 0
    for line in price["lines"]:
        label = "%s x %d" % (line["sku"], line["quantity"])
        record = costs.get((line["sku"], line["quantity"]))
        check("cost:" + line["sku"], record is not None and record["unitCostMinor"] == line["unitCostMinor"],
              label + (" uses the ERP cost" if record else " has no ERP cost record"))
        expected_unit = (line["unitCostMinor"] * 10000 * 2 + denominator) // (2 * denominator)
        check("unit:" + line["sku"], expected_unit == line["unitPriceMinor"],
              "%s unit price %d, recomputed %d" % (label, line["unitPriceMinor"], expected_unit))
        check("extension:" + line["sku"], line["extensionMinor"] == line["unitPriceMinor"] * line["quantity"]
              and line["extendedCostMinor"] == line["unitCostMinor"] * line["quantity"], label + " extensions")
        total += line["unitPriceMinor"] * line["quantity"]
        total_cost += line["unitCostMinor"] * line["quantity"]
    check("total", total == price["totalMinor"] and total_cost == price["totalCostMinor"],
          "total %d (recomputed %d), cost %d (recomputed %d)" % (price["totalMinor"], total, price["totalCostMinor"], total_cost))
    gross = (total - total_cost) * 10000 // total if total else 0
    check("margin", gross == price["grossMarginBasisPoints"] and gross >= margin - 1,
          "gross margin %d basis points, target %d" % (gross, margin))
    quote = price["customerQuote"]
    leaks = sorted({line["sku"] for line in price["lines"]
                    if mentions(quote, line["unitCostMinor"]) or mentions(quote, line["extendedCostMinor"])})
    if mentions(quote, total_cost):
        leaks.append("total cost")
    check("no-costs", not leaks, "costs visible for " + ", ".join(leaks) if leaks else "no internal cost in the customer quote")
    check("no-erp-refs", not re.search(r"ERP-[A-Z0-9-]+", quote), "no ERP reference in the customer quote")
    check("quote-total", mentions(quote, total), "the customer quote shows the total")
    failed = [item["id"] for item in checks if not item["pass"]]
    summary = ("All %d checks passed." % len(checks)) if not failed else ("Failed: %s." % ", ".join(failed))
    return {"status": "fail" if failed else "pass", "checks": checks, "summary": summary}


if __name__ == "__main__":
    with open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")) as handle:
        result = verify(json.load(handle))
    with open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w") as handle:
        json.dump(result, handle, sort_keys=True, separators=(",", ":"))
