"""The reader of the release before, beside the new writer's file."""
import json, os, sys, tempfile
from pathlib import Path
sys.path.insert(0, os.getcwd())
import test_managed_signals as t

folder = Path(tempfile.mkdtemp()).resolve() / "pools-health"
folder.mkdir(mode=0o700)
writer = t.sample(freshnessDeadlineAt=t.NOW + 25_000)
binding = {k: writer[k] for k in "version runSequence launchOrdinal generation startedAt sequence checkedAt".split()}
def put(name, value):
    (folder / name).write_text(json.dumps(value)); (folder / name).chmod(0o600)
put("operator.json", writer)
put("operator.json.renewals", {**binding, "observedAt": t.NOW - 1000, "accounts": []})
read = lambda: t.signals.check_writer(folder, expected_uid=os.geteuid(), now_ms=t.NOW)
before = read()
assert before[1] == 0 and before[0]["renewals"] == [], before
put("operator.json.accounts-out", {**binding, "observedAt": t.NOW - 1000, "accounts": [
    {"position": 1, "provider": "claude", "reason": "empty_limit", "until": t.NOW + 5000}]})
after = read()
assert after == before and "accountsOut" not in after[0], after
print("the older reader gives the same report with the new file beside it")
