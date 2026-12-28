"""Exercise the archive's sampling commands as the host administrator."""
import json
import math
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

import observe


def private_file(path, owner):
    info = path.lstat()
    assert stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    assert info.st_uid == owner and stat.S_IMODE(info.st_mode) == 0o600


def status(release, task):
    reply = subprocess.run(["node", "commands/sampling-status.mjs", task], cwd=release,
                           capture_output=True, check=True, timeout=15)
    return reply.stdout.decode().strip()


def observations(container, expected, *, since=0, until=0, once=False, aged=False, after_partial=False):
    mode = "after-partial" if after_partial else "aged" if aged else "once" if once else "wait"
    result = subprocess.run(
        ["docker", "exec", "-i", container, "python3", "-IBS", "-", expected,
         str(since), str(until), mode],
        input=Path(__file__).with_name("snapshot.py").read_bytes(),
        # Ten seconds more than snapshot.py gives itself.
        capture_output=True, check=True, timeout=160 if after_partial else 105)
    assert result.stdout.strip() == b"Snapshot verified"


def review(path, start, end):
    private_file(path, os.geteuid())
    # The test plan is independent of both accounts.json and the proxy response.
    expected = {
        "schema": "pool-expected-inventory-v1",
        "pool": "proof",
        "validFrom": start,
        "validUntil": end,
        "accounts": [
            {"account": slot, "provider": "codex", "service": False, "inactive": False,
             "models": [{"model": "gpt-5", "restricted": False}],
             "bucket": "proof-" + slot, "shared": False}
            for slot in ("a1", "a2")
        ],
    }
    # Exact JSON types matter here. In Python zero also compares equal to false.
    actual = json.loads(path.read_bytes())
    assert json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)


def draft_command(project, start, end):
    return [sys.executable, "-IBS", "managed/installed.py", "draft-inventory", "--project", project,
            "--valid-from", str(start), "--valid-until", str(end)]


def check_draft(release, command):
    checked = subprocess.run([*command, "--check"], cwd=release, capture_output=True, check=True, timeout=60)
    assert checked.stdout == b"Draft checks passed. No file written.\n"
    assert not checked.stderr


def name_missed(start, end, inventories):
    """Say so if a scheduled inventory between these two times, in seconds, gave nothing."""
    # That module imports this one.
    import renewals

    # The first and last second 35 inside the wait. One that had already begun could still get the partial answer.
    first, last = math.ceil((start - 35) / 60), math.floor((end - 35) / 60)
    if first > last:
        return
    # The complete reading can come before the writer's word for that inventory, which has 21 seconds.
    while (found := inventories()).last < last:
        assert time.time() < last * 60 + 65, "The writer made no inventory during the wait"
        time.sleep(0.5)
    if found.missed is None or not first <= found.missed <= last:
        return
    # Every one since the last good one gave nothing, but the writer keeps the reason of the last alone.
    before = max(first, (found.good or 0) + 1)
    if before < found.missed:
        renewals.count_missed(before, "reason no longer known")
    renewals.count_missed(found.missed, found.word)


def complete_after_partial(container, inventories):
    start = time.time()
    try:
        observations(container, "complete", after_partial=True)
        print("Both windows published after seconds", round(time.time() - start, 1))
    finally:
        # A wait that fails needs the writer's word even more.
        name_missed(start, time.time(), inventories)


def bootstrap(host, release, project, task, container):
    inputs = host / "inputs"
    assert status(release, task) == "Sampling off: snapshot-only mode."
    assert not (inputs / "sampler.dsn").exists() and not (inputs / "expected-inventory.json").exists()
    print("Packaged status confirmed snapshot-only mode")
    state = host / "engine/state"
    # A transport failure can also yield unknown_quota. Require a completed
    # partial response as well as the proxy's published observation.
    deadline = time.monotonic() + 95
    while not (state / "partial-sent").is_file():
        if time.monotonic() >= deadline:
            raise TimeoutError("No partial usage response")
        time.sleep(0.5)
    observations(container, "partial")
    start = time.time_ns() // 1_000_000
    end = start + 7 * 86_400_000
    draft = inputs / "draft.json"
    command = draft_command(project, start, end)
    for args in (["--check"], ["--output", draft]):
        refused = subprocess.run([*command, *args], cwd=release, capture_output=True, timeout=60)
        assert refused.returncode == 1 and not refused.stdout and not os.path.lexists(draft)
        assert refused.stderr == b"subscription_windows_missing count=1\n"
    print("Check and draft refused: subscription_windows_missing count=1. No file written.")

    # Change only the synthetic response. Wait for the next passive publication.
    (state / "publish-both").touch(exist_ok=False)
    token = int((task / "ready").read_text())
    complete_after_partial(container, lambda: observe.inventories(task, release, token))
    check_draft(release, command)
    assert not os.path.lexists(draft)
    print("Packaged check passed on the same task without creating a file")
    accepted = subprocess.run([*command, "--output", draft], cwd=release,
                              capture_output=True, check=True, timeout=60)
    assert accepted.stdout == b"Private draft written. Review every slot and plan before installing it.\n"
    assert not accepted.stderr
    review(draft, start, end)
    draft.rename(inputs / "expected-inventory.json")
    (host / "provision/sampler.dsn").rename(inputs / "sampler.dsn")
    private_file(inputs / "sampler.dsn", os.geteuid())
    print("Both connected slots supplied their windows. Reviewed and installed the private draft")


def capture(reply, *, since=0):
    match = re.fullmatch(r"Sampling (recorded|unavailable): regular reading at ([0-9]+) \(([0-9]+) ms old\)\.", reply)
    if not match:
        return None
    state, timestamp, elapsed = match.groups()
    at, age = int(timestamp), int(elapsed)
    assert 0 <= age < 120_000
    if state == "unavailable":
        if at >= since:
            raise AssertionError("Unavailable regular capture during measurement")
        print("Packaged status reported an unavailable minute before measurement")
    return at, age


def verify_history(host, release, task, verify_routes, *, since=0):
    for source, name in (("sampler.dsn", "sampler.dsn"), ("expected-inventory.json", "inventory/expected.json")):
        private_file(task / name, 10002)
        assert (task / name).read_bytes() == (host / "inputs" / source).read_bytes()
    ready = (task / "ready").stat().st_mtime_ns // 1_000_000
    previous = None
    deadline = time.monotonic() + 175
    while time.monotonic() < deadline:
        reply = status(release, task)
        row = capture(reply, since=since)
        if row is None:
            assert reply.startswith("Sampling absent:")
        else:
            at, age = row
            assert at >= ready
            if at >= since and at != previous:
                verify_routes(at)
                print("Verified regular capture for both slots at", at, "age ms", age)
                if previous is not None:
                    assert at // 60_000 == previous // 60_000 + 1
                    return at
                previous = at
        # Check soon after the next minute starts. Allow time for commit.
        delay = max(1, 60 - (time.time() - 1) % 60) if row and age < 55_000 else 2
        time.sleep(min(delay, max(0, deadline - time.monotonic())))
    raise TimeoutError("Two advancing post-ready captures required")
