"""A stuck front must not keep the launcher process alive at interpreter shutdown."""
from importlib import import_module
from pathlib import Path
import subprocess
import sys
from threading import Event
import time
import unittest
from unittest.mock import patch

BOUND = 0.25
MARGIN = 1.5


def child(stage):
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from managed import front_dispatch, launch
    driver = import_module("test_managed_front_dispatch").admitted()
    ops = import_module("test_managed_front_lifecycle").Operations(unittest.TestCase())
    ops.front.stopping = driver.stopping
    ready, stuck = Event(), Event()

    def hang():
        stuck.set()
        ready.set()
        Event().wait()

    def observe(name):
        if name == stage:
            hang()
        if name == "check store":
            # Allow shutdown after settings startup, before creating a Gateway.
            ready.set()
            ops.cancelled.wait()

    def stop(seconds):
        ready.wait()
        driver.stopping.begin()

    ops.on_event = observe
    if stage == "start":
        ops.front.start = hang
    elif stage == "join":
        ops.front.join = hang
    driver.stopping.wait = stop
    with patch.object(front_dispatch, "FINAL_END", BOUND):
        result = launch.supervise(driver, driver.stopping, front_factory=lambda *_: ops.front)
    assert stuck.is_set() and driver.release_blocked and driver.trace[-1] == "stop proxy"
    print(ops.front.decisions.withdrawn, flush=True)
    return result


class ProcessExit(unittest.TestCase):
    def test_stuck_front_does_not_hold_the_interpreter_open(self):
        # Exercise the dispatcher, the serial operation worker and the lifecycle
        # thread. No cleanup releases the blocked callback before process exit.
        for stage in ("start", "join", "start settings", "stop settings"):
            with self.subTest(stage=stage):
                result = subprocess.run(
                    [sys.executable, "-IBS", __file__, stage], capture_output=True,
                    timeout=3 + BOUND + MARGIN,
                )
                exited = time.monotonic()
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stderr, b"Gateway front cleanup unverified. Preserve task volumes.\n")
                # The notice of the stop comes first.
                *_, withdrawn = result.stdout.splitlines()
                elapsed = exited - float(withdrawn)
                self.assertGreaterEqual(elapsed, BOUND)
                self.assertLess(elapsed, BOUND + MARGIN)


if __name__ == "__main__":
    sys.exit(child(sys.argv[1]))
