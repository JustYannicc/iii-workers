"""A search, never for main: leave one pool alone and print each note it writes about its gate and its inventories."""
import os
import subprocess
import time

import observe
import sampling

MINUTES = int(os.environ.get("SOAK_MINUTES", "35"))


def run(host, first, task, supervise, wait_ready):
    notes, seen, shown, ok = task / "pools-health/notes.log", 0, 0, 0
    bad = 0
    with supervise(host, first.directory, task, "--sampling-inputs") as (child, log):
        project, token = wait_ready(child, task, log)
        container = observe.verify(project, first.images, task, 1, host / "engine", True)
        print("SOAK begins, generation", token, "minutes", MINUTES)
        end, looked = time.monotonic() + MINUTES * 60, None

        def news():
            nonlocal seen, shown, ok, bad
            lines = notes.read_text().splitlines() if notes.is_file() else []
            for line in lines[seen:]:
                quiet = "proxy answered" in line
                ok += "inventory ok" in line
                bad += "inventory SKIPPED" in line or "inventory FAILED" in line
                if not quiet or line.count(":ch2@") != 2:
                    print("pool:", line)
            seen = len(lines)
            said = log.read_text().splitlines()
            for line in said[shown:]:
                print("terminal:", time.strftime("%H:%M:%S", time.gmtime()), line[:200])
            shown = len(said)

        while time.monotonic() < end:
            assert child.poll() is None, "The task ended"
            news()
            now = time.time()
            minute = int(now // 60)
            # Every second minute the same look as the rehearsal has, at the very moment the inventory begins.
            if minute % 2 == 0 and now % 60 >= 34 and looked != minute:
                looked = minute
                sweep = minute * 60_000 + 35_000
                time.sleep(max(0, sweep / 1000 - time.time()))
                try:
                    sampling.observations(container, "complete", since=sweep, until=sweep + 20_000)
                    took = time.time() - sweep / 1000
                    if took > 3:
                        print("rehearsal's look slow:", round(took, 1), "s")
                except (subprocess.SubprocessError, AssertionError) as error:
                    print("rehearsal's look FAILED:", type(error).__name__)
            time.sleep(0.5)
        news()
        print("SOAK over: scheduled inventories ok", ok, "not ok", bad)
