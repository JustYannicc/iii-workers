"""Check the peer fixture and its CI diagnostics without starting Docker."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
from textwrap import dedent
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

    def test_annotations_identify_the_failed_call_without_its_arguments_or_output(self):
        source = Path(check.__file__).read_text().splitlines()
        for options, kind, call in (
            ({"startup": 46}, "TimeoutExpired", 'ident = run("docker", "run"'),
            ({"runtime": 13, "log_time": 6}, "TimeoutExpired", 'status = run("docker", "wait"'),
            ({"reply": "unexpected\n::error::extra"}, "AssertionError", "assert status =="),
        ):
            with self.subTest(call=call), patch.dict(os.environ, GITHUB_ACTIONS="true"):
                stderr = StringIO()
                with redirect_stderr(stderr), self.assertRaises((subprocess.TimeoutExpired, AssertionError)):
                    with check.annotate_failures():
                        self.exercise(**options)
                line, = (i for i, text in enumerate(source, 1) if call in text)
                self.assertEqual(stderr.getvalue(),
                                 f"::error file=examples/pool-runtime/managed/tests/check.py,line={line}::"
                                 f"Linux peer helper {kind}\n")
                self.assertFalse(self.owned)

    def test_failed_annotation_preserves_timeout_and_cleanup(self):
        with patch.dict(os.environ, GITHUB_ACTIONS="true"), patch("sys.stderr.write", side_effect=OSError) as write:
            with self.assertRaisesRegex(subprocess.TimeoutExpired, "timed out after 12"):
                with check.annotate_failures():
                    self.exercise(runtime=13)
        write.assert_called_once()
        self.assertEqual(self.started, ["missing"])

    def test_success_and_local_failures_are_quiet(self):
        stderr = StringIO()
        with redirect_stderr(stderr), patch.dict(os.environ, GITHUB_ACTIONS="true"):
            with check.annotate_failures():
                self.exercise()
            os.environ.pop("GITHUB_ACTIONS")
            with self.assertRaises(AssertionError), check.annotate_failures():
                self.exercise(status=1)
        self.assertEqual(stderr.getvalue(), "")

    def test_unknown_exception_is_reraised_without_publishing_its_name_or_message(self):
        error = type("UnexpectedName", (Exception,), {})("unexpected message")

        def fail(*args):
            raise error

        stderr = StringIO()
        with patch.dict(os.environ, GITHUB_ACTIONS="true"), redirect_stderr(stderr):
            with self.assertRaises(Exception) as caught, check.annotate_failures():
                check.registration(fail, True)
        self.assertIs(caught.exception, error)
        self.assertRegex(stderr.getvalue(), r"^::error file=examples/pool-runtime/managed/tests/check\.py,"
                                           r"line=[1-9][0-9]*::Linux peer registration other\n\Z")


class Workflow(unittest.TestCase):
    def test_entry_point_reports_a_failed_pull(self):
        error = subprocess.CalledProcessError(1, ["unexpected command"], output="unexpected output")
        stderr = StringIO()
        with patch.dict(os.environ, GITHUB_ACTIONS="true"), redirect_stderr(stderr):
            with patch("sys.argv", [check.__file__, "--pull"]), patch("subprocess.run", side_effect=error):
                with self.assertRaises(subprocess.CalledProcessError) as caught:
                    runpy.run_path(check.__file__, run_name="__main__")
        self.assertIs(caught.exception, error)
        self.assertRegex(stderr.getvalue(), r"^::error file=examples/pool-runtime/managed/tests/check\.py,"
                                           r"line=[1-9][0-9]*::Linux peer setup CalledProcessError\n\Z")

    def test_only_preparation_failures_get_shell_annotations(self):
        workflow = (check.REPO / ".github/workflows/ci.yml").read_text()
        step = workflow.split("      - name: Check Unix socket peers on Linux\n", 1)[1]
        script = dedent(step.split("        run: |\n", 1)[1].split("\n      - ", 1)[0])
        # Exercise the actual shell, with only the two external commands replaced.
        stubs = """
        python3() {
          if [[ "$1" == -IBS ]]; then return "$discovery"; fi
          [[ "$LINUX_III" == fixture ]] || exit 99
          return "$fixture"
        }
        node() { echo fixture; return "$engine"; }
        """
        for discovery, engine, fixture, expected in (
            (7, 0, 0, "::error::Linux peer test discovery failed\n"),
            (0, 8, 0, "::error::Linux peer engine preparation failed\n"),
            (0, 0, 9, ""),
            (0, 0, 0, ""),
        ):
            with self.subTest(discovery=discovery, engine=engine, fixture=fixture):
                env = dict(PATH="/dev/null", discovery=str(discovery), engine=str(engine), fixture=str(fixture))
                result = subprocess.run(["/bin/bash", "-e", "-c", stubs + script],
                                        env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, discovery or engine or fixture)
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr, expected)
                if expected:
                    closed = subprocess.run(["/bin/bash", "-e", "-c", "exec 2>&-\n" + stubs + script],
                                            env=env, capture_output=True, text=True)
                    self.assertEqual(closed.returncode, result.returncode)
                    self.assertEqual(closed.stdout, "")
