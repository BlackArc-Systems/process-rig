import json, os
json.dump({"status": "ok", "summary": "The changes are ready to review."}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
