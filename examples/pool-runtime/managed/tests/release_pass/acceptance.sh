umask 077
export PROOF_EVIDENCE="$RUNNER_TEMP/proofs"
export CLI_PROXY_BIN="$RUNNER_TEMP/bin/server"
test -x "$CLI_PROXY_BIN"
python3 -IBSu - <<'PY'
import hashlib, json, os, pathlib, subprocess, sys
from collections import Counter

root = pathlib.Path(os.environ["PROOF_EVIDENCE"])
root.mkdir()
runner = "workers/gateway/tests/acceptance/managed/run.ts"
head = os.environ["LATER_SHA"]
print("Testing", head)

def verify(drill, status):
    path, = (root / "runs").glob(f"{drill}-*/receipt.json")
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    assert (path.parent / "SHA256SUMS").read_text() == f"{digest}  receipt.json\n"
    data = json.loads(raw)
    assert data["head"] == head and data["drill"] == drill
    assert data["writer"] == "workers/pools/src/index.ts"
    assert data["inspection"] == {"complete": True, "running": 0, "stopped": 0}
    if data["errors"]:
        for item in data["errors"]:
            phase = item.partition(":")[0]
            if phase in {"setup", "drill", "shutdown or evidence", "cleanup", "survivors", "scan"}:
                print(drill, "error during", phase)
        raise AssertionError("harness errors")
    rows = data["assertions"]
    assert any(row["name"] == "no canary in logs, traces, tables or local output" for row in rows)
    failed = [row for row in rows if row["pass"] is not True]
    if failed:
        assert len(failed) == 1, "multiple failed assertions"
        limit, = failed
        assert drill == "d5b" and status == 3 and data["result"] == "expected_failure", "unexpected failed assertion"
        assert limit["pass"] is False and limit["knownLimit"] == "frozen-owner"
        assert limit["name"] == "replacement registers on its first attempt after lease expiry"
        print("Known frozen-owner registration delay (ms)", int(limit["detail"]["blockedMs"]))
    else:
        assert status == 0 and data["result"] == "pass"

    # The harness checks each exit and its cause against the operator snapshot.
    # Match those checks to the observed processes without fixing the retry count.
    writers = [(key.split("#")[0], value) for key, value in data["exits"].items() if key.startswith("pools-")]
    exits = dict(writers)
    assert exits and len(exits) == len(writers), "missing or duplicate writer"
    outcomes = Counter()
    for row in rows:
        if row["name"].endswith(" exit and operator snapshot"):
            detail = row["detail"]
            assert detail["pass"] is True
            observed = exits.pop(row["name"].removesuffix(" exit and operator snapshot"))
            assert detail["exit"] == observed
            fault = detail.get("snapshot", {}).get("firstFault")
            cause = fault["code"] if isinstance(fault, dict) else fault
            outcomes[(observed["signal"] or observed["code"], cause)] += 1
    assert not exits
    print(drill, data["result"], len(rows), "checks, writer exits", dict(outcomes), "sha256", digest)

# Keep the raw logs and receipts on the disposable runner.
failures = []
for drill in "renewal up d1 admin d3 d4 grant d5 d5b drain".split():
    with (root / f"{drill}.log").open("wb") as log:
        status = subprocess.run(["pnpm", "exec", "node", runner, drill],
                                stdout=log, stderr=subprocess.STDOUT).returncode
    try:
        verify(drill, status)
    except (AssertionError, KeyError, OSError, TypeError, ValueError) as error:
        reason = str(error) if isinstance(error, AssertionError) and error.args else "invalid receipt"
        print(f"::error::{drill} runner exit {status}, {reason}")
        failures.append(drill)
if failures:
    sys.exit("Failed drills: " + ", ".join(failures))
PY
