"""erp-cost-lookup: plan the ERP calls, then check each answer. No network here: the host makes the calls."""
import json
import os
import sys


def load(name):
    with open(os.path.join(os.environ["BEHAVIOR_IN"], name)) as handle:
        return json.load(handle)


def save(name, value):
    with open(os.path.join(os.environ["BEHAVIOR_OUT"], name), "w") as handle:
        json.dump(value, handle, sort_keys=True, separators=(",", ":"))


def key(line):
    return "%s@%d" % (line["sku"], line["quantity"])


def distinct(lines):
    seen = []
    for line in lines:
        if key(line) not in [key(item) for item in seen]:
            seen.append(line)
    return seen


def plan(source):
    return [{"key": key(line), "tool": "erp_cost_lookup",
             "args": {"sku": line["sku"], "quantity": line["quantity"], "currency": source["currency"],
                      "warehouse": source["warehouse"], "asOf": source["asOf"]}} for line in distinct(source["lines"])]


def problem(line, status, reason):
    return {"sku": line["sku"], "quantity": line["quantity"], "status": status, "reason": reason}


def check(source, line, answer):
    if not isinstance(answer, dict):
        return None, problem(line, "missing", "The ERP gave no answer for this line.")
    status = answer.get("status")
    if status != "found":
        reason = answer.get("reason") or "The ERP reported %s." % status
        return None, problem(line, str(status), reason)
    expected = {"sku": line["sku"], "currency": source["currency"], "warehouse": source["warehouse"]}
    for field, value in sorted(expected.items()):
        if answer.get(field) != value:
            return None, problem(line, "mismatch", "The ERP answer has %s %s, not %s." % (field, answer.get(field), value))
    if not isinstance(answer.get("unitCostMinor"), int) or answer["unitCostMinor"] <= 0:
        return None, problem(line, "invalid", "The ERP answer has no whole unit cost in minor units.")
    valid_from, valid_through = answer.get("validFrom", ""), answer.get("validThrough", "")
    if not (valid_from <= source["asOf"] <= valid_through):
        return None, problem(line, "stale", "The cost is valid %s to %s, not on %s." % (valid_from, valid_through, source["asOf"]))
    return {"sku": line["sku"], "quantity": line["quantity"], "unitCostMinor": answer["unitCostMinor"],
            "costReference": str(answer.get("costReference", "")), "validFrom": valid_from, "validThrough": valid_through}, None


def run(source, responses):
    costs, problems = [], []
    for line in source["lines"]:
        cost, issue = check(source, line, responses.get(key(line)))
        if cost:
            costs.append(cost)
        else:
            problems.append(issue)
    status = "needs_input" if problems else "ok"
    if problems:
        summary = "%d of %d lines need approved cost evidence: %s." % (
            len(problems), len(source["lines"]), "; ".join("%s (%s)" % (item["sku"], item["status"]) for item in problems))
    else:
        summary = "Found valid ERP costs for all %d lines." % len(costs)
    return {"status": status, "costs": costs, "problems": problems, "summary": summary}


if __name__ == "__main__":
    phase = sys.argv[1] if len(sys.argv) > 1 else "run"
    source = load("input.json")
    if phase == "plan":
        save("plan.json", plan(source))
    else:
        save("output.json", run(source, load("responses.json")))
