"""Measure Docker's TERM to exit interval independently of host history."""
import json
import subprocess
import time

from observe import IDENTITIES


def print_stop_events(containers, started_ns):
    assert set(containers) == set(IDENTITIES)
    roles = {ident: name for name, ident in containers.items()}
    assert len(roles) == len(containers)
    # Query immediately after cleanup, before another project can displace
    # the original events from Docker's bounded history.
    result = subprocess.run([
        "docker", "events", "--since", str(started_ns // 1_000_000_000),
        "--until", f"{time.time():.6f}", "--filter", "type=container",
        "--filter", "event=kill", "--filter", "event=die", "--format", "{{json .}}",
    ], check=True, capture_output=True, timeout=10)
    terms, kills, deaths = {}, {}, {}
    for line in result.stdout.splitlines():
        event = json.loads(line)
        actor, at = event["Actor"], int(event["timeNano"])
        name = roles.get(actor["ID"])
        if not name or at < started_ns:
            continue
        attributes = actor["Attributes"]
        if event["Action"] == "die":
            code = int(attributes["exitCode"])
            assert 0 <= code <= 255 and name not in deaths
            deaths[name] = (at, code)
        elif event["Action"] == "kill":
            if attributes.get("signal") in ("15", "SIGTERM"):
                terms.setdefault(name, at)
            if attributes.get("signal") in ("9", "SIGKILL"):
                kills.setdefault(name, at)

    rows = []
    for name in sorted(containers):
        end, code = deaths.get(name, (None, None))
        start = terms.get(name)
        forced = kills.get(name)
        elapsed = None if not start or not end else (end - start) / 1e6
        killed = None if not start or not forced else (forced - start) / 1e6
        row = {"service": name, "exitCode": code, "termToDieMs": elapsed, "forcedKillMs": killed}
        print("Service stop", json.dumps(row, sort_keys=True))
        rows.append(row)
    return rows
