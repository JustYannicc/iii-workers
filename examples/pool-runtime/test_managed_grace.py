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
        self.wall = None

    bounded = docker_task.DockerTask.bounded
    unanswered = docker_task.DockerTask.unanswered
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

    def outside(self):
        return self.current.get("outside")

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
        if self.wall:
            self.wall[0] += int(seconds * 1000) - self.current.get("step", 0)


STARTING = {"pools": {"protocol": 1, "ready": False, "reason": "starting"}}
AWAY = {**STARTING, "outside": "office_route"}
# What the lease check answers when the database's name is not found: the same as for a wrong address.
NAME_NOT_FOUND = {"generation": 1}


class ServingGrace(unittest.TestCase):
    def exercise(self, observations, expected, strict=False, wall=None):
        with tempfile.TemporaryDirectory() as folder:
            driver = ServingDriver(Path(folder), observations)
            driver.wall = wall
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
            {"registered": False}, {"generation": 3},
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

    def stages(self, driver):
        return [(row["cause"], row["service"]) for row in driver.observer.events
                if row["state"] == "stage" and row["stage"] == "serving"]

    def test_a_night_without_the_route_ends_in_the_same_generation(self):
        driver, errors = self.exercise([AWAY] * 8640 + [{}], 0)
        self.assertGreater(driver.now, 12 * 3600)
        self.assertEqual(driver.markers, [True] + [False] * 8640)
        self.assertEqual(driver.trace.count("ready"), 2)
        self.assertEqual(errors.count("Waiting for something outside the pool: office_route."), 1)
        self.assertEqual(self.stages(driver), [("task_ready", None), ("checking", "proxy"), ("task_ready", None)])

    def test_another_cause_is_recorded_once_it_has_held(self):
        page = {**AWAY, "outside": "address_check"}
        # A line that has just gone looks like the page first.
        driver, _ = self.exercise([page] * 8 + [AWAY] * 100 + [{}], 0)
        self.assertEqual(self.stages(driver)[1:], [("checking", "engine"), ("checking", "proxy"), ("task_ready", None)])
        driver, _ = self.exercise([page] * 8 + [AWAY, page] * 50 + [{}], 0)
        self.assertEqual(self.stages(driver)[1:], [("checking", "engine"), ("task_ready", None)])

    def test_the_secret_store_is_waited_for_like_the_route(self):
        store = {**AWAY, "outside": "secret_store"}
        driver, errors = self.exercise([store] * 1000 + [AWAY] * 50 + [store] * 50 + [{}], 0)
        self.assertEqual(self.stages(driver)[1:], [("checking", "pools"), ("checking", "proxy"), ("checking", "pools"),
                                                  ("task_ready", None)])
        self.assertIn("Waiting for something outside the pool: secret_store.", errors)

    def test_a_clock_that_is_set_back_loses_neither_end_of_the_wait(self):
        for step in (500, 5_000, 60_000, 3_600_000):
            with self.subTest(step=step):
                wall = [2_000_000_000_000]
                # Set back once before the wait is recorded and once before the return.
                looks = [{**AWAY, "step": step if at in (2, 29) else 0} for at in range(30)] + [{}]
                with patch.object(host_signals, "now", lambda: wall[0]):
                    driver, _ = self.exercise(looks, 0, wall=wall)
                self.assertEqual(self.stages(driver), [("task_ready", None), ("checking", "proxy"), ("task_ready", None)])
                times = [row["at"] for row in driver.observer.events]
                self.assertEqual(times, sorted(times))

    def test_a_short_outage_is_not_recorded(self):
        driver, errors = self.exercise([STARTING] * 5 + [AWAY] * 2 + [{}], 0)
        self.assertEqual((errors, self.stages(driver)), ("", [("task_ready", None)]))

    def test_an_answer_that_flickers_never_extends_the_grace(self):
        # One good answer in every 19 seconds earns nothing, wherever it falls.
        for lead in (0, 1, 10, 18):
            with self.subTest(lead=lead):
                driver, errors = self.exercise([STARTING] * lead + ([AWAY] + [STARTING] * 14) * 9, 1)
                self.assertIn("readiness grace expired", errors)
                # The first look comes after 2 s, and a look after an answer waits up to 5 s.
                self.assertLessEqual(driver.now, 2 + 20 + 5)
                self.assertEqual(driver.trace.count("ready"), 1)

    def test_answers_that_come_in_pairs_only_delay_the_end(self):
        driver, errors = self.exercise(([AWAY] * 2 + [STARTING] * 14) * 9, 1)
        self.assertIn("readiness grace expired", errors)
        self.assertLessEqual(driver.now, 60)

    def test_an_answer_that_is_still_to_come_is_waited_for_once(self):
        checking = {**STARTING, "outside": "checking"}
        # A line that swallows everything is named only after 15 seconds and more.
        driver, _ = self.exercise([STARTING] * 4 + [checking] * 15 + [STARTING] * 14 + [AWAY] * 30 + [{}], 0)
        self.assertEqual(driver.trace.count("ready"), 2)
        for looks in ([checking] * 99, [{**checking, "elapsed": 4}] * 99, ([checking] * 5 + [STARTING] * 2) * 20,
                      ([checking] * 14 + [AWAY] + [STARTING]) * 20):
            driver, errors = self.exercise(looks, 1)
            self.assertIn("readiness grace expired", errors)
            self.assertLessEqual(driver.now, 2 + 20 + 15 + 10)
            if AWAY not in looks:
                self.assertEqual(self.stages(driver)[1:], [])

    def test_time_around_a_single_answer_is_spent_however_long_the_look_took(self):
        driver, _ = self.exercise([{**AWAY, "elapsed": 8}, STARTING] * 20, 1)
        self.assertLessEqual(driver.now, 30)

    def test_a_missed_answer_now_and_then_does_not_end_a_long_wait(self):
        driver, _ = self.exercise(([AWAY] * 11 + [STARTING]) * 200 + [{}], 0)
        self.assertGreater(driver.now, 3 * 3600)

    def test_the_first_seconds_after_the_return_have_the_whole_grace(self):
        # The route is back, and records and leases still have to be read again.
        driver, _ = self.exercise([AWAY] * 30 + [STARTING] * 13 + [{}], 0)
        self.assertEqual(driver.trace.count("ready"), 2)
        driver, errors = self.exercise([AWAY] * 30 + [STARTING] * 40, 1)
        self.assertIn("readiness grace expired", errors)

    def test_a_crowd_at_the_return_starts_a_new_grace(self):
        with tempfile.TemporaryDirectory() as folder:
            driver = ServingDriver(Path(folder), [AWAY] * 30 + [{}] + [STARTING] * 18 + [{}])
            driver.observer = Mock(failed=False)
            admission = docker_task.DockerTask.admission

            def admitted(generation):
                admission(driver, generation)
                driver.admitted = True
                driver.trace.append("ready")
                if driver.trace.count("ready") == 3:
                    driver.stopping.begin()

            with patch.object(driver, "admission", admitted), patch.object(driver.stopping, "wait", driver.wait), \
                    patch("time.monotonic", lambda: driver.now), \
                    redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                self.assertEqual(launch.supervise(driver, driver.stopping), 0)

    def test_only_a_pool_whose_other_parts_are_in_order_may_wait(self):
        for change in [
            {"access": {"ready": False}}, {"ledger": {"state": "unavailable"}},
            {"generation": "timeout"}, {"generation": 74}, {"registration_timeout": True},
            {"pools": {"protocol": 1, "ready": False, "reason": "access_unavailable"}},
            {"pools": {"protocol": 1, "ready": False, "reason": "ledger_unavailable"}},
        ]:
            with self.subTest(change=change):
                driver, errors = self.exercise([AWAY] * 30 + [{**AWAY, **change}] * 40, 1)
                self.assertIn("readiness grace expired", errors)
                # Thirty looks 5 s apart, then the ordinary grace.
                self.assertLessEqual(driver.now, 2 + 30 * 5 + 20 + 7)
                self.assertEqual(driver.trace.count("ready"), 1)

    def test_a_fault_during_the_wait_acts_at_once(self):
        for change in [
            {"live": False}, {"registered": False}, {"generation": 3}, {"generation": b"8"},
            {"pools": {"protocol": 1, "ready": False, "reason": "stopped"}},
        ]:
            with self.subTest(change=change):
                driver, _ = self.exercise([AWAY] * 30 + [{**AWAY, **change}], 1)
                self.assertEqual(driver.now, 2 + 30 * 5)

    def test_the_database_keeps_its_own_verdict_during_the_wait(self):
        for lead in (0, 17):
            with self.subTest(lead=lead):
                driver, errors = self.exercise(
                    [STARTING] * lead + [AWAY] * 2 + [{**AWAY, "generation": 75}] * 40, 1)
                self.assertEqual(driver.serving_failure, "database_grace_expired")
                self.assertIn("database_grace_expired", errors)

    def test_a_failed_name_lookup_for_the_database_wins_over_the_wait(self):
        for lead in (0, 30):
            with self.subTest(lead=lead):
                driver, errors = self.exercise([AWAY] * lead + [{**AWAY, **NAME_NOT_FOUND}] * 40, 1)
                self.assertIn("readiness grace expired", errors)
                self.assertLessEqual(driver.now, 2 + lead * 5 + 20 + 5)
                self.assertIsNone(driver.serving_failure)
                self.assertEqual(driver.trace.count("ready"), 1)

    def test_a_person_can_stop_the_waiting_pool(self):
        driver, errors = self.exercise([AWAY] * 30 + [{**AWAY, "stop": True}], 0)
        self.assertEqual(driver.now, 2 + 30 * 5 + 5)
        self.assertEqual(driver.trace.count("ready"), 1)
        self.assertNotIn("failed", errors)

    def test_without_database_pauses_nothing_waits(self):
        driver, _ = self.exercise([AWAY], 1, strict=True)
        self.assertEqual(driver.now, 2)
