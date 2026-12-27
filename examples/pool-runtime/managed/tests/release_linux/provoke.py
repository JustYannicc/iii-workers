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
