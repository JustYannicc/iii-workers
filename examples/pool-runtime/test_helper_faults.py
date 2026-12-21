"""Check the fault fixture's deadlines and cleanup without starting Docker."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from managed.tests import check


class HelperFaults(unittest.TestCase):
    def __init__(self, methodName="runTest"):
        super().__init__(methodName)
        self.started = []
        self.owned = ""
        self.label = ""
        self.console = StringIO()

    def tearDown(self):
        self.assertFalse(self.owned)

    def exercise(self, startup=1, runtime=1, status=0, reply="refused", log_time=1):
        def command(args, *, timeout, **kwargs):
            self.assertTrue(kwargs["check"])

            def elapsed(seconds):
                if seconds > timeout:
                    raise subprocess.TimeoutExpired(args, timeout)

            output = ""
            if args[0] != "docker":
                self.assertEqual(args[1], check.HERE / "faults.mjs")
                Path(args[-1].split("=", 1)[1]).touch()
            elif args[1] == "run":
                self.assertFalse(self.owned)
                self.assertEqual(timeout, 45)
                self.started.append(args[-1])
                self.label = args[args.index("--label") + 1]
                self.owned = "container-id"
                elapsed(startup)
                self.assertIn("--detach", args)
                self.assertNotIn("--rm", args)
                output = self.owned
            elif args[1] == "wait":
                self.assertEqual(args[2], self.owned)
                self.assertEqual(timeout, 12)
                elapsed(runtime)
                output = str(status)
            elif args[1] == "logs":
                self.assertEqual(args[-1], self.owned)
                elapsed(log_time)
                output = "partial output" if runtime > 12 else self.started[-1] + " " + reply
            elif args[1] == "container":
                self.assertEqual(args[2:], ("ls", "-aq", "--filter", "label=" + self.label))
                output = self.owned
            else:
                self.assertEqual(args[1:], ("rm", "-f", self.owned))
                self.owned = ""
            return subprocess.CompletedProcess(args, 0, stdout=output)

        with tempfile.TemporaryDirectory() as folder, patch.object(subprocess, "run", command):
            with redirect_stdout(self.console):
                check.helper_faults(Path(folder))

    def test_slow_start_does_not_consume_the_refusal_deadline(self):
        self.exercise(startup=13, runtime=11)
        self.assertEqual(self.started, [
            "missing", "other-path", "other-platform", "nonzero", "malformed", "timeout", "closed",
        ])

    def test_startup_timeout_cleans_up_even_without_a_returned_id(self):
        with self.assertRaisesRegex(subprocess.TimeoutExpired, "timed out after 45"):
            self.exercise(startup=46)
        self.assertEqual(self.started, ["missing"])

    def test_hung_fault_fails_without_retry(self):
        with self.assertRaisesRegex(subprocess.TimeoutExpired, "timed out after 12"):
            self.exercise(runtime=13)
        self.assertIn("Timed out waiting for missing", self.console.getvalue())
        self.assertIn("partial output", self.console.getvalue())
        self.assertEqual(self.started, ["missing"])

    def test_unavailable_logs_do_not_mask_the_original_timeout(self):
        with self.assertRaisesRegex(subprocess.TimeoutExpired, "timed out after 12"):
            self.exercise(runtime=13, log_time=6)
        self.assertIn("Timed out waiting for missing", self.console.getvalue())
        self.assertNotIn("partial output", self.console.getvalue())
        self.assertEqual(self.started, ["missing"])

    def test_refusal_output_does_not_hide_a_failed_exit(self):
        with self.assertRaisesRegex(AssertionError, "missing refused"):
            self.exercise(status=1)
        self.assertEqual(self.started, ["missing"])

    def test_zero_exit_requires_the_expected_refusal(self):
        with self.assertRaisesRegex(AssertionError, "missing accepted"):
            self.exercise(reply="accepted")
        self.assertEqual(self.started, ["missing"])
