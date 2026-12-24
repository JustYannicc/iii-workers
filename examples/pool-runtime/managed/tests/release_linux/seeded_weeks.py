"""Rehearse a priced Codex pool on four closed UTC weeks."""
import json
import os
from pathlib import Path
import subprocess
import time

import database
import gateway
import host_observer
import inside
import inside_calls
import inside_panels
import inside_replacements

DAY = 86_400_000
QUARTER = 900_000


def configure(host):
    now = time.time_ns() // 1_000_000
    # A boundary 6–30 hours ago leaves room for startup around midnight
    # and at least 18 hours before Ledger's oldest writable quarter expires.
    cutoff = (now - DAY // 4) // DAY * DAY
    print("Four UTC weeks ending", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(cutoff // 1000)))
    path = host / "inputs/watch.json"
    config = json.loads(path.read_bytes())
    policy = config["policy"]
    assert policy["zone"] == "UTC"
    policy["weekStartsOn"] = (time.gmtime(cutoff // 1000).tm_wday + 1) % 7
    # Prices are read once at start, so a running pool soon has only an old one.
    # It hides costs and must not hide the forecast or the dial.
    policy["prices"] = [{"provider": "codex", "equivalentAccount": "a1", "priceAsOf": now - 2 * DAY,
                         "monthlyUsdPerAccount": 25, "fixedMonthlyUsd": 0}]
    path.write_text(json.dumps(config, separators=(",", ":")) + "\n")
    return cutoff


def stopped(cluster, cutoff):
    assert cluster.started and cutoff % DAY == 0
    print("Checking stopped writer and four weeks inside Ledger retention")
    assert cluster.admin(f"""
        SELECT NOT EXISTS (SELECT FROM public.pool_leases WHERE expires_at > clock_timestamp())
          AND floor(extract(epoch FROM clock_timestamp())*1000)
            BETWEEN {cutoff} AND {cutoff + 2 * DAY - 1};
    """, db="managed").strip() == b"t", "Active lease or four weeks outside Ledger retention"


def seed(host, cluster, cutoff):
    stopped(cluster, cutoff)
    inputs = host / "inputs"
    env = dict(os.environ, POOL_NAME=database.POOL, POOL_WATCH_ALIAS_FILE=str(inputs / "watch-alias.key"),
               PROOF_INPUTS=str(inputs), PROOF_CUTOFF=str(cutoff))
    source = Path(__file__).with_name("seed_weeks.mjs")
    started = time.monotonic()
    result = subprocess.run(["node", "--input-type=module", "-"], input=source.read_bytes(),
                            cwd=source.resolve().parents[5] / "workers/pools", env=env,
                            capture_output=True, timeout=360)
    for marker in (b"ENROLLED", b"SEALED", b"CAPTURED"):
        if marker not in result.stdout.splitlines():
            print("Seed failed before", marker.decode())
            raise AssertionError
        print("Seed verified", marker.decode())
    assert result.returncode == 0
    assert cluster.admin(f"""
        SELECT (SELECT count(*) FROM public.ledger_intervals WHERE bucket >= {cutoff - 28 * DAY}
                AND bucket < {cutoff}) = 2688
          AND (SELECT count(*) FROM public.ledger_attempts WHERE bucket >= {cutoff - 28 * DAY}
                AND bucket < {cutoff}) = 48
          AND (SELECT verified FROM pool_watch.access_enrollment_status);
    """, db="managed").strip() == b"t"
    print("40320 scheduled readings, 2688 sealed quarters, 48 turns, 3 members. Seconds", round(time.monotonic() - started, 1))


def panels(task, project, token, release, cluster, mode, *, run_root=None):
    # Each writer must publish its own live inventory over the same closed weeks.
    ready = (task / "ready").stat().st_mtime_ns // 1_000_000
    at = gateway.sample(release, task, ready)
    database.check_routes(task, at)
    # Replacement keeps Watch mounted on the original health directory.
    # The active task still owns the ready marker and sampling credentials.
    inside_panels.wait_for_tick(run_root if run_root is not None else task, at)
    print("Dashboard", mode, "generation", token)
    inside_panels.reads(project, cluster, mode)
    assert int((task / "ready").read_text()) == token and inside.snapshot(token)["available"]


def exercise(host, tasks, candidate, previous, cluster, supervise, wait_ready, cutoff):
    release = candidate.directory
    reader = host_observer.HostObserver(release)
    seed(host, cluster, cutoff)

    def serve(task, project, token):
        assert inside.wait_front(child, token)["available"]
        return inside_calls.exercise(host, cluster)

    task = tasks / "weeks"
    with supervise(host, release, task, "--sampling-inputs", supervised_front=True, previous=previous) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        inside.private_only(project, child, token)
        inside_replacements.active_generation(reader, task, project, token, 0, serve)
        panels(task, project, token, release, cluster, "complete")
        active, successor, generation = inside_replacements.replacement(
            child, reader, cluster, task, project, token, 0, 81, serve)
        panels(active, successor, generation, release, cluster, "complete", run_root=task)

    stopped(cluster, cutoff)
    # Remove one populated quarter from the newest closed week. Leave its
    # attempts and every other input intact. No writer runs during this fault.
    bucket = cutoff - 2 * DAY + 40 * QUARTER
    assert cluster.admin(f"""
        DELETE FROM public.ledger_intervals WHERE bucket = {bucket}
          AND jsonb_array_length(cells) > 0 RETURNING bucket;
    """, db="managed").strip() == str(bucket).encode()
    print("Removed one populated quarter from the latest completed week")
    task = tasks / "missing-quarter"
    with supervise(host, release, task, "--sampling-inputs", supervised_front=True) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        assert inside.wait_front(child, token)["available"]
        panels(task, project, token, release, cluster, "damaged")
