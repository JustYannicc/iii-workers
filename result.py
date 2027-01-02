"""Keep failed, skipped and incomplete runs out of the automatic update path."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys

from pick import number


def report(jobs, baseline):
    picked = jobs["select"]["outputs"]
    comparison = jobs["compare"]["outputs"]
    required = ("select", "install", "window", "failure", "events", "cli", "compare")
    tests = {name: "green" if jobs.get(name, {}).get("result") == "success" else "red"
             for name in required}
    copied = jobs["events"]["outputs"].get("copy_phase")
    if copied not in {"copied", "pasted"}:
        tests["events"] = "red"
    sha = picked.get("sha256", "")
    if not re.fullmatch("[0-9a-f]{64}", sha) or not picked.get("version"):
        tests["select"] = "red"
    outcome = comparison.get("comparison")
    if outcome not in ("same", "changed") or tests["compare"] != "green":
        tests["compare"] = "red"
        outcome = "changed"
    passed = outcome == "same" and all(value == "green" for value in tests.values())
    return {
        "baseline": baseline, "version": picked.get("version") or None,
        "sha256": sha or None, "date": datetime.now(timezone.utc).isoformat(),
        "tests": tests, "comparison": outcome,
        "changes": json.loads(comparison.get("changes") or "[]"),
        "copy_phase": copied or None, "passed": passed,
        "eligible": passed and number(picked["version"]) > number(baseline),
    }


if __name__ == "__main__":
    result = report(json.loads(os.environ["JOBS"]), os.environ["BASELINE"])
    result["run_id"] = os.environ["GITHUB_RUN_ID"]
    Path("result.json").write_text(json.dumps(result, indent=2) + "\n")
    print(result["tests"], result["comparison"])
    sys.exit(0 if result["passed"] else 1)
