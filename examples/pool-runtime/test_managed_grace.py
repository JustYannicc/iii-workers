"""Exercise serving retries with the real marker and a monotonic test clock."""
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from managed import docker_task, host_signals, launch
from test_managed_launch import Driver


class ServingDriver(Driver):
    """Only startup and the external probes are synthetic."""

    def __init__(self, task, results):
        super().__init__()
        self.task = task
        self.created = True
        self.socket_monitor = None
        self.writer_evidence = None
        self.snapshot_only = False
        self.pause_enabled = True
        self.probe_stop = self.stopping
        self.probe_deadline = None
        self.startup_deadline = None
        self.recovery = None
        self.serving_failure = None
        self.now = 0
        self.results = iter(results)
        self.current = {}
        self.markers = []
        self.bounds = []
        self.after_generation = False

    bounded = docker_task.DockerTask.bounded
    generation = docker_task.DockerTask.generation
    suspend_admission = docker_task.DockerTask.suspend_admission
    close_admission = docker_task.DockerTask.close_admission

    def admission(self, generation):
        docker_task.DockerTask.admission(self, generation)
        self.admitted = True
        self.trace.append("ready")
        if self.trace.count("ready") > 1:
            self.stopping.begin()

    def live(self):
        if self.after_generation:
            self.after_generation = False
            return self.current.get("still_live", True)
        if self.admitted:
            self.markers.append((self.task / "ready").exists())
            self.current = next(self.results)
        return self.current.get("live", True)

    def serving_registered(self):
        if self.current.get("registration_timeout"):
            timeout = self.bounded(5)
            self.now += timeout
            raise subprocess.TimeoutExpired("list", timeout)
        return self.current.get("registered", True)

    def status(self, name):
        if not self.admitted:
            return super().status(name)
        defaults = {"access": {"ready": True}, "pools": {"protocol": 1, "ready": True},
                    "ledger": {"state": "ready"}}
        return self.current.get(name, defaults[name])

    def setup(self, script, timeout):
        if not self.admitted:
            return b"7"
        self.after_generation = True
        self.bounds.append(self.bounded(timeout))
        self.now += self.current.get("elapsed", 0)
        result = self.current.get("generation", b"7")
        if result == "timeout":
            raise subprocess.TimeoutExpired(script, timeout)
        if type(result) is int:
            raise subprocess.CalledProcessError(result, script)
        return result

    def wait(self, seconds):
        self.after_generation = False
        if self.current.get("stop"):
            if self.probe_stop is not self.stopping or (self.task / "ready").exists():
                raise AssertionError("suspension dropped the stop signal or left readiness open")
            self.stopping.begin()
        self.now += seconds


class ServingGrace(unittest.TestCase):
    def exercise(self, observations, expected, strict=False):
        with tempfile.TemporaryDirectory() as folder:
            driver = ServingDriver(Path(folder), observations)
            driver.pause_enabled = not strict
            run = SimpleNamespace(run_sequence=1, launch_ordinal=0, recovered=0)
            driver.observer = host_signals.Observer(run, driver.stopping)
            errors = StringIO()
            with patch.object(driver.stopping, "wait", driver.wait), \
                    patch("time.monotonic", lambda: driver.now), \
                    redirect_stdout(StringIO()), redirect_stderr(errors):
                result = launch.supervise(driver, driver.stopping)
            self.assertEqual(result, expected, errors.getvalue())
            self.assertFalse((driver.task / "ready").exists())
            self.assertEqual(driver.budgets["watch"][0], 10)
            self.assertEqual(driver.budgets["pools"][0], 96)
            self.assertIsNone(driver.probe_deadline)
            self.assertIsNone(driver.probe_stop)
            self.assertFalse(driver.observer.failed)
            return driver, errors.getvalue()

    def test_serving_history_distinguishes_generation_loss_and_grace_expiry(self):
        for observations, expected in [
            ([{"generation": 3}], "generation_changed"),
            ([{"generation": b"8"}], "generation_changed"),
            ([{"registration_timeout": True}] * 4, "readiness_grace_expired"),
            ([{"generation": "timeout"}] * 20, "readiness_grace_expired"),
            ([{"generation": 75}] * 20, "database_grace_expired"),
        ]:
            with self.subTest(expected=expected, first=observations[0]):
                driver, _ = self.exercise(observations, 1)
                failures = [row["cause"] for row in driver.observer.events
                            if row["state"] == "failure" and row["stage"] == "serving"]
                self.assertEqual(failures, [expected])

    def test_pause_interrupts_the_budget_even_when_readiness_returns_in_one_check(self):
        with tempfile.TemporaryDirectory() as folder:
            driver = ServingDriver(Path(folder), [{}, {"generation": 75}, {}])
            driver.health, driver.run_files, driver.observer = Mock(), Mock(), Mock()
            with patch.object(driver.stopping, "wait", driver.wait), \
                    patch("time.monotonic", lambda: driver.now), redirect_stdout(StringIO()):
                self.assertEqual(launch.supervise(driver, driver.stopping), 0)
            self.assertEqual(driver.trace.count("ready"), 2)
            # The fixture requests a stop on readmission. No fresh interval can start.
            self.assertEqual(driver.health.mock_calls, [call.verified(), call.verified(), call.interrupted()])

    def test_both_deadlines_limit_commands_and_neither_leaks_into_shutdown(self):
        with tempfile.TemporaryDirectory() as folder:
            driver = ServingDriver(Path(folder), [])
            driver.observer = Mock(failed=False)
            with patch("time.monotonic", return_value=100):
                driver.startup_deadline = 102
                driver.probe_deadline = 104
                self.assertEqual(driver.bounded(7), 2)
                driver.startup_deadline = 106
                self.assertEqual(driver.bounded(7), 4)
                driver.close_admission()
                self.assertEqual(driver.bounded(7), 7)

    def test_full_recovery_only_after_every_check_and_same_generation(self):
        driver, errors = self.exercise([
            {"generation": 75, "elapsed": 3},
            {"generation": "timeout"},
            {"generation": 74},
            {"ledger": {"state": "unavailable"}},
            {"access": {"ready": False}},
            {"pools": {"protocol": 1, "ready": False, "reason": "starting"}},
            {},
        ], 0)
        self.assertEqual(errors, "")
        self.assertEqual(driver.markers, [True] + [False] * 6)
        self.assertEqual(driver.trace.count("ready"), 2)
        self.assertIsNone(driver.serving_failure)

    def test_registration_timeout_retries_until_the_original_deadline(self):
        timeout = {"registration_timeout": True}
        driver, errors = self.exercise([timeout, {}], 0)
        self.assertEqual(errors, "")
        self.assertEqual(driver.markers, [True, False])
        self.assertEqual(driver.trace.count("ready"), 2)
        self.assertEqual(driver.bounds, [7])

        driver, errors = self.exercise([timeout] * 4, 1)
        self.assertIn("readiness grace expired", errors)
        self.assertIsNone(driver.serving_failure)
        self.assertEqual(driver.markers, [True, False, False, False])
        self.assertEqual(driver.now, 22)
        self.assertEqual(driver.trace.count("ready"), 1)

    def test_only_final_database_failure_identifies_grace_expiry(self):
        for reply, cause in [
            ({"generation": 75}, "database_grace_expired"),
            ({"generation": "timeout"}, None),
            ({"generation": 74}, None),
            ({"access": {"ready": False}}, None),
            ({"ledger": {"state": "unavailable"}}, None),
            ({"pools": {"protocol": 1, "ready": False, "reason": "ledger_unavailable"}}, None),
        ]:
            with self.subTest(reply=reply):
                driver, errors = self.exercise([{"generation": 75, "elapsed": 3}] + [reply] * 16, 1)
                self.assertEqual(driver.serving_failure, cause)
                self.assertIn(cause or "readiness grace expired", errors)
                self.assertEqual(driver.now, 22)  # 2 s initial poll + 20 s including the first probe
                self.assertEqual(driver.bounds[-1], 1)
                self.assertEqual(driver.trace.count("ready"), 1)

    def test_a_database_without_a_free_connection_gets_the_grace_and_is_named_once(self):
        driver, errors = self.exercise([{"generation": 76}] * 3 + [{}], 0)
        self.assertEqual(errors.count("no free connection for the pool's login"), 1)
        self.assertEqual(driver.trace.count("ready"), 2)
        driver, errors = self.exercise([{"generation": 76}] * 20, 1)
        self.assertEqual(driver.serving_failure, "database_grace_expired")
        self.assertEqual(driver.now, 22)

    def test_late_positive_generation_does_not_restore_marker(self):
        driver, errors = self.exercise([{"generation": 75}] * 19 + [{"elapsed": 1}], 1)
        self.assertIn("readiness grace expired", errors)
        self.assertEqual(driver.trace.count("ready"), 1)
        self.assertIsNone(driver.serving_failure)

    def test_permanent_loss_and_malformed_answers_end_the_grace_at_once(self):
        for change in [
            {"live": False}, {"still_live": False}, {"generation": 75, "still_live": False},
            {"registered": False}, {"generation": 3}, {"generation": 1},
            {"generation": b"8"}, {"generation": b"+7"}, {"generation": b"07"},
            {"generation": b"7 private"}, {"generation": b"9007199254740992"},
            {"pools": {"protocol": 1, "ready": False, "reason": "stopped"}},
            {"pools": {"protocol": 1, "ready": False, "reason": "draining"}},
            {"pools": {"protocol": True, "ready": True}},
            {"pools": {"protocol": 1, "ready": 1}}, {"pools": {}},
            {"ledger": {"state": "disabled"}}, {"access": {"ready": "true"}},
        ]:
            with self.subTest(change=change):
                driver, errors = self.exercise([{"generation": 75}, change], 1)
                self.assertEqual(driver.markers, [True, False])
                self.assertEqual(driver.now, 3)
                self.assertNotIn("private", errors)
                self.assertIsNone(driver.serving_failure)

    def test_late_connection_failure_cannot_identify_an_expired_probe(self):
        driver, errors = self.exercise([{"generation": 75}] * 19 + [{"generation": 75, "elapsed": 2}], 1)
        self.assertIn("readiness grace expired", errors)
        self.assertIsNone(driver.serving_failure)

    def test_zero_grace_preserves_first_failure_shutdown(self):
        for change in [{"generation": 75}, {"access": {"ready": False}}]:
            driver, _ = self.exercise([change], 1, strict=True)
            self.assertEqual(driver.markers, [True])
            self.assertEqual(driver.now, 2)
            self.assertIsNone(driver.serving_failure)

    def test_term_during_suspension_keeps_normal_drain(self):
        driver, errors = self.exercise([{"generation": 75, "stop": True}], 0)
        self.assertEqual(errors, "")
        self.assertEqual(driver.trace.count("ready"), 1)
        self.assertIsNone(driver.serving_failure)
