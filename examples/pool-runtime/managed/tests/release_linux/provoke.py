"""A search, never for main: start a pool at chosen moments of the minute and print what it notes until its fourth inventory."""
import os
import subprocess
import time

import observe
import sampling

MACHINE = int(os.environ.get("MACHINE", "1"))
# Both missed inventories were in pools whose start began at second 44.5 to 44.9.
STARTS = {1: 44.3, 2: 44.35, 3: 39.3, 4: 44.45}


def cycle(host, first, tasks, supervise, wait_ready, number, second):
    task = tasks / f"provoke-{number}"
    time.sleep((second - time.time()) % 60)
    began = time.time()
    with supervise(host, first.directory, task, "--sampling-inputs") as (child, log):
        project, token = wait_ready(child, task, log)
        ready = time.time()
        container = observe.verify(project, first.images, task, 1, host / "engine", True)
        up = observe.run("docker", "inspect", "--format", "{{.State.StartedAt}}", container)
        # The minute of its start counts as the first one.
        third = int(began // 60) * 60 + 3 * 60 + 35
        time.sleep(max(0, third - time.time()))
        try:
            sampling.observations(container, "complete", since=third * 1000, until=third * 1000 + 20_000)
            look = f"{time.time() - third:.1f} s"
        except (subprocess.SubprocessError, AssertionError):
            look = "FAILED"
        time.sleep(max(0, third + 25 - time.time()))
        lines = (task / "pools-health/notes.log").read_text().splitlines()
        bad = [line for line in lines if "SKIPPED" in line or "inventory FAILED" in line]
        print(f"CYCLE {number} began at second {began % 60:.2f}, ready {ready % 60:.2f}, writer up {up[17:23]}, "
              f"rehearsal's look {look}, not good after the first: {sum(line[:8] > time.strftime('%H:%M:%S', time.gmtime(ready + 5)) for line in bad)}")
        for line in lines:
            if "proxy answered" not in line or line.count(":ch2@") != 2:
                print("pool:", line)
        for line in log.read_text().splitlines():
            if "ready" in line or "closed" in line:
                print("terminal:", line[:160])


def run(host, first, tasks, supervise, wait_ready):
    for number in range(8):
        cycle(host, first, tasks, supervise, wait_ready, number, STARTS[MACHINE] + number / 10)


PAUSES = (*(11 + quarter / 4 for quarter in range(9)), 30, 60)
MINUTES = 38


def members(host, tasks, candidate, previous, supervise, wait_ready):
    """One member of a pool that nobody else uses sends single requests, each after a pause."""
    import inside
    import inside_calls

    task = tasks / "quiet"
    replies, printed = {}, 0
    with supervise(host, candidate.directory, task, "--sampling-inputs", supervised_front=True,
                   previous=previous) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        inside.private_only(project, child, token)
        (host / "engine/state/serve-turns").touch(exist_ok=True)
        notes, end, signed = task / "pools-health/notes.log", time.monotonic() + MINUTES * 60, None
        print("QUIET POOL begins")
        order = 0
        while time.monotonic() < end:
            assert child.poll() is None
            if signed is None or time.monotonic() - signed > 600:
                # A member's key is valid for 15 minutes. The sign-in itself isn't quiet.
                key, signed = inside_calls.signed_in_key(host), time.monotonic()
                time.sleep(20)
            # Another order in each round, so that no pause always meets the same second.
            pause = PAUSES[(order * 4 + order // len(PAUSES)) % len(PAUSES)]
            order += 1
            time.sleep(pause)
            at, began = time.strftime("%H:%M:%S", time.gmtime()), time.monotonic()
            try:
                status, _, body = inside_calls.request(inside_calls.MODEL, inside_calls.TURN,
                                                       inside_calls.gateway_cases.headers(key), timeout=40)
            except OSError as error:
                status, body = type(error).__name__, b""
            took = round((time.monotonic() - began) * 1000)
            replies.setdefault(pause, []).append((status, took))
            if status != 200 or took > 500:
                print(f"REQUEST at {at} after {pause} s: {status} in {took} ms", body[:160] if status != 200 else "")
                # What the pool noted around it
                for line in notes.read_text().splitlines()[-12:]:
                    print("  pool:", line)
        for pause, rows in sorted(replies.items()):
            times = sorted(took for _, took in rows)
            print(f"PAUSE {pause} s: {len(rows)} requests, {sum(status != 200 for status, _ in rows)} not served,",
                  f"median {times[len(times) // 2]} ms, slowest {times[-1]} ms")
        for line in notes.read_text().splitlines():
            if "proxy answered" not in line:
                print("pool:", line)
        for line in log.read_text().splitlines():
            if "ready" in line or "closed" in line:
                print("terminal:", line[:160])
