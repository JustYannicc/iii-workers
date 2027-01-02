"""Keep failed, skipped and incomplete runs out of the automatic update path."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys

from pick import mark


def report(jobs, looked_at=""):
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
    green = all(value == "green" for value in tests.values())
    # Changed in a place that matters: it waits until somebody has looked at exactly this archive.
    cleared = green and (outcome == "same" or bool(sha) and looked_at == sha)
    return {
        "compared_with": picked.get("baseline") or None, "version": picked.get("version") or None,
        "sha256": sha or None, "date": datetime.now(timezone.utc).isoformat(),
        "tests": tests, "comparison": outcome, "looked_at_by_hand": bool(sha) and looked_at == sha,
        "changes": json.loads(comparison.get("changes") or "[]"),
        "copy_phase": copied or None,
        "outcome": "cleared" if cleared else "waits" if green else "failed",
    }


if __name__ == "__main__":
    result = report(json.loads(os.environ["JOBS"]), os.environ.get("LOOKED_AT", ""))
    result["run_id"] = os.environ["GITHUB_RUN_ID"]
    Path("result.json").write_text(json.dumps(result, indent=2) + "\n")
    print(result["tests"], result["comparison"], result["outcome"])
    if result["version"] and result["sha256"]:
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            print("name=" + mark(result["outcome"], result["version"], result["sha256"]), file=out)
    sys.exit(1 if result["outcome"] == "failed" else 0)
