import json, os
mounts = os.environ["BEHAVIOR_MOUNTS"]
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
state = json.load(open(os.path.join(mounts, "state", "state.json")))
runs = state["counters"].get("runs", 0)
json.dump([{"mount": "state", "file": "state.json", "ops": [{"op": "increment", "path": "/counters/runs", "by": source["by"]}]}],
  open(os.path.join(os.environ["BEHAVIOR_OUT"], "state.json"), "w"))
json.dump({"status": "ok", "runs": runs + source["by"], "summary": "Counted %d runs." % (runs + source["by"])},
  open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"), sort_keys=True)
