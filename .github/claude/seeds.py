"""Four closed UTC weeks of two Claude subscriptions, written by the earlier release's own source, and what the panels make of them."""
import json
import os
from pathlib import Path
import subprocess
import time

import chosen
import database
import gateway
import inside_panels
import seeded_weeks

DAY = 86_400_000
MOVES = chosen.JOB == "claude-back-moving"
# By hand. Two accounts with six loads of 1,000 points a week each: 12,000 of 20,000. Claude answers in whole percents,
# which can hide one more in each account's week: 12,200, so 61 % are used and 39 % are left. After the reserve of 20 %
# an account gives 8,000 a week. Three people take 12,200, which is 1.5 accounts, so 2. Six take 24,400, 3.05, so 4.
SPARE, FOR_THREE, FOR_SIX = 39, 2, 4


def configure(host):
    now = time.time_ns() // 1_000_000
    # A boundary 6 to 30 hours ago leaves room for startup around midnight and at least 18 hours before Ledger's
    # oldest writable quarter expires.
    cutoff = (now - DAY // 4) // DAY * DAY
    print("Four UTC weeks ending", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(cutoff // 1000)))
    path = host / "inputs/watch.json"
    config = json.loads(path.read_bytes())
    policy = config["policy"]
    assert policy["zone"] == "UTC"
    policy["weekStartsOn"] = (time.gmtime(cutoff // 1000).tm_wday + 1) % 7
    policy["prices"] = [price("claude", "a1", now)]
    path.write_text(json.dumps(config, separators=(",", ":")) + "\n")
    return cutoff


def price(provider, account, now):
    # Prices are read once at start, so a running pool soon has only an old one. It hides costs and must not hide the rest.
    return {"provider": provider, "equivalentAccount": account, "priceAsOf": now - 2 * DAY, "monthlyUsdPerAccount": 25, "fixedMonthlyUsd": 0}


def seed(host, cluster, cutoff):
    seeded_weeks.stopped(cluster, cutoff)
    inputs, here = host / "inputs", Path(__file__).resolve().parent
    env = dict(os.environ, POOL_NAME=database.POOL, POOL_WATCH_ALIAS_FILE=str(inputs / "watch-alias.key"),
               PROOF_INPUTS=str(inputs), PROOF_CUTOFF=str(cutoff), PROOF_WEEKS=str(here / "claude_weeks.mjs"),
               PROOF_MOVES="yes" if MOVES else "no")
    result = subprocess.run(["node", "--input-type=module", "-"], input=(here / "claude_seed_weeks.mjs").read_bytes(),
                            cwd=Path(chosen.EARLIER) / "workers/pools", env=env, capture_output=True, timeout=360)
    for marker in (b"ENROLLED", b"SEALED", b"CAPTURED"):
        if marker not in result.stdout.splitlines():
            print("Seed failed before", marker.decode())
            raise AssertionError
        print("Seed verified", marker.decode())
    assert result.returncode == 0
    print("Four weeks stored by the earlier release's own source. Dates move:", MOVES, flush=True)


def panels(project):
    command = [*inside_panels.command(project)[:-1], Path(__file__).with_name("claude_panels.mjs")]
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=120)
    found = {}
    for line in result.stdout.decode("utf-8", "replace").splitlines():
        if line.startswith("PANEL "):
            _, name, value = line.split(" ", 2)
            found[name] = json.loads(value) if value.startswith("{") else value
    return found


def figures(found):
    """Claude's dial and forecast, without the times of a reading, or None while a panel gave no answer."""
    dial, plan = found.get("gauges"), found.get("forecast")
    if not isinstance(dial, dict) or not isinstance(plan, dict):
        return None
    only = lambda rows: next((row for row in rows if row["provider"] == "claude"), {})
    keys = ("quality", "required", "minimumAccounts", "additional", "reason")
    return {"dial": {key: value for key, value in only(dial["providers"]).items() if not key.endswith("At")},
            "forecast": [{key: only(stage["providers"]).get(key) for key in keys} for stage in plan["stages"]]}


def read(release, task, project, name):
    """The first figures after a regular capture from now on."""
    at = gateway.sample(release, task, time.time_ns() // 1_000_000)
    inside_panels.wait_for_tick(task, at)
    end = time.monotonic() + 240
    while (found := figures(raw := panels(project))) is None:
        print("NOT READY YET", name, json.dumps({key: value if isinstance(value, str) else "ok" for key, value in raw.items()}), flush=True)
        assert time.monotonic() < end, name + ": the panels never answered"
        time.sleep(10)
    print("FIGURES", name, "|", "as counted by hand" if exact(found) else "NOT the count by hand", "|", json.dumps(found, sort_keys=True), flush=True)
    return found


def exact(found):
    return found["dial"].get("sparePercent") == SPARE and [row["required"] for row in found["forecast"]] == [FOR_THREE, FOR_SIX]


def none(found):
    return "sparePercent" not in found["dial"] and not any(row["required"] for row in found["forecast"])
