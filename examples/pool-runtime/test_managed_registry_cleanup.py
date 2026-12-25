"""The rehearsal waits until its own registry is gone, whatever Docker lists in between."""
from contextlib import redirect_stdout
from io import StringIO
import subprocess
import unittest
from unittest.mock import patch

from managed.tests.release_linux import check

build = check.build
REGISTRY = "a" * 64
OTHER = "b" * 64
# Every state Docker can list for a container.
STATES = ("created", "running", "paused", "restarting", "removing", "exited", "dead")


class Docker:
    """Lists one entry of `lists` per call and repeats the last one, on a clock only sleep moves."""

    def __init__(self, *lists, stop=0):
        self.lists = list(lists)
        self.stop = stop
        self.stopped = []
        self.now = 0.0

    def run(self, args, **kwargs):
        if args[:2] == ("docker", "stop"):
            self.stopped.append(args[2:])
            return subprocess.CompletedProcess(args, self.stop, b"", b"")
        if args[:3] != ("docker", "ps", "-a"):
            raise AssertionError(args)
        rows = self.lists.pop(0) if len(self.lists) > 1 else self.lists[0]
        return subprocess.CompletedProcess(args, 0, "".join(f"{row}\n" for row in rows).encode(), b"")

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class RegistryCleanup(unittest.TestCase):
    def stop(self, docker):
        output = StringIO()
        with (patch.object(build.subprocess, "run", docker.run), patch.object(build, "time", docker),
              redirect_stdout(output)):
            try:
                build.stop_registry(REGISTRY)
            finally:
                self.output = output.getvalue()
                self.assertEqual(docker.stopped, [(REGISTRY,)])

    def test_a_registry_that_is_gone_at_once_needs_no_wait(self):
        docker = Docker([])
        self.stop(docker)
        self.assertEqual((docker.now, self.output), (0, ""))

    def test_each_state_is_waited_out(self):
        for state in STATES:
            with self.subTest(state):
                self.stop(Docker([f"{REGISTRY} {state}"], [f"{REGISTRY} {state}"], []))
                self.assertEqual(self.output.count("Listed state: " + state), 1)

    def test_the_states_of_one_removal_are_waited_out_in_turn(self):
        self.stop(Docker(*([f"{REGISTRY} {state}"] for state in ("running", "exited", "removing", "dead")), []))
        self.assertEqual(len(self.output.splitlines()), 4)

    def test_a_registry_that_stays_fails_and_names_its_state(self):
        for state in STATES:
            with self.subTest(state):
                docker = Docker([f"{REGISTRY} {state}"])
                with self.assertRaises(TimeoutError):
                    self.stop(docker)
                self.assertIn("Registry removal timed out. Last listed state: " + state, self.output)
                self.assertAlmostEqual(docker.now, 10, delta=0.2)

    def test_another_container_fails_at_once_and_names_the_states(self):
        for rows in ([f"{OTHER} exited"], [f"{REGISTRY} removing", f"{OTHER} running"]):
            with self.subTest(rows):
                docker = Docker(rows)
                with self.assertRaises(AssertionError):
                    self.stop(docker)
                self.assertEqual(docker.now, 0)
                self.assertIn("Unexpected container", self.output)
                for row in rows:
                    self.assertIn(row.split()[1], self.output)
                self.assertNotIn(OTHER, self.output)

    def test_a_refused_stop_is_judged_by_what_is_still_listed(self):
        self.stop(Docker([], stop=1))
        with self.assertRaises(TimeoutError):
            self.stop(Docker([f"{REGISTRY} running"], stop=1))
        self.assertIn("Last listed state: running", self.output)


if __name__ == "__main__":
    unittest.main()
