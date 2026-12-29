"""Exercise serving retries with the real marker and a monotonic test clock."""
from contextlib import redirect_stderr, redirect_stdout
from functools import partial
from io import StringIO
import os
from pathlib import Path
import subprocess
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, call, patch

from managed import docker_task, host_schema, host_signals, launch, serving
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
        return self.answer("live", True)

    def answer(self, look, usual):
        found = self.current.get(look, usual)
        if found == "timeout":
            raise subprocess.TimeoutExpired(look, 5)
        return found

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
        return self.answer(name, defaults[name])

    def outside(self):
        return self.current.get("outside")

    def setup(self, script, timeout, run=None):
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
REFUSED = {"pools": {"protocol": 1, "ready": False, "reason": "ledger_unavailable"}}
RECORDS = {**REFUSED, "outside": "usage_record"}
BUSY = {"pools": {"protocol": 1, "ready": False, "reason": "busy"}, "each": 0.3}
# What the lease check answers when the database's name is not found: the same as for a wrong address.
NAME_NOT_FOUND = {"generation": 1}


class Looks:
    """The supervisor's loop alone, over any number of closings. Each look costs what its row says."""
    failure_cause, missing, health = None, (), None

    def __init__(self, looks):
        self.looks, self.now, self.look, self.probe_deadline = iter(looks), 0, {}, None
        self.rows, self.opened, self.leases, self.fresh = [], 0, [], False
        self.closed, self.closed_at = 0, None
        self.observer = SimpleNamespace(record=lambda *row, **more: self.rows.append(row[1:]))
        self.stopping = SimpleNamespace(is_set=lambda: self.look.get("stop", False), wait=self.wait)
        self.serving = serving.Serving(self, self.stopping, 7)
        observe = self.serving.observe

        def begin():
            self.fresh = True
            return observe()

        self.serving.observe = begin

    def wait(self, seconds):
        # Time never stands still, however little of it is left.
        self.now += max(seconds, 0.001)

    def answer(self, name, usual, limit=5):
        left = min(limit, self.probe_deadline - self.now)
        took = self.look.get("each", 0)
        found = self.look.get(name, usual)
        if left <= 0 or found == "timeout" or took >= left:
            self.now += max(0, left if found == "timeout" else min(took, left))
            raise TimeoutError
        self.now += took
        if isinstance(found, Exception):
            raise found
        return found

    def live(self):
        if not self.fresh:
            # The second look at the containers, before opening or blaming the database.
            return self.answer("recheck", True)
        self.fresh, self.look = False, next(self.looks)
        return self.answer("live", True)

    def serving_registered(self):
        return self.answer("registered", True)

    def status(self, role):
        return self.answer(role, {"pools": {"protocol": 1, "ready": True}, "ledger": {"state": "ready"},
                                  "access": {"ready": True}}[role])

    def generation(self, *, twice=False):
        self.leases.append(twice)
        return self.answer("generation", 7, 7)

    def outside(self):
        return self.look.get("outside")

    def undisturbed(self):
        return self.look.get("undisturbed", True)

    def suspend_admission(self):
        self.closed, self.closed_at = self.closed + 1, self.now

    def clear_failure(self):
        pass

    def admission(self, generation):
        self.opened += 1

    def check(self, errors=None):
        """One round of the supervisor, and what the terminal says about it."""
        said = errors or StringIO()
        with redirect_stderr(said), patch("time.monotonic", lambda: self.now):
            try:
                self.serving.check()
            except serving.Failed as error:
                return [*said.getvalue().splitlines(), f"ended: {error}"]
        return said.getvalue().splitlines() if errors is None else None


LEDGER = {"ledger": {"state": "unavailable"}}
AWAY_DATABASE = {"generation": docker_task.GenerationUnavailable(True)}
AGAIN = "Every serving check answers again."


class OnlyBusy(unittest.TestCase):
    """A writer with too much to do gets a minute before the ordinary 20 seconds begin. Nothing else does."""
    ENDED = "ended: readiness grace expired"

    def ends(self, looks):
        driver = Looks(looks)
        said = driver.check()
        self.assertEqual(said[-1], self.ENDED)
        return driver.now

    def test_a_busy_writer_ends_after_eighty_seconds_not_twenty(self):
        now = self.ends([BUSY] * 200)
        self.assertGreaterEqual(now, 79)
        self.assertLess(now, 85)

    def test_a_busy_writer_that_is_ready_again_opens(self):
        driver = Looks([BUSY] * 26 + [{}])
        said = driver.check()
        self.assertGreater(driver.now, 60)
        self.assertEqual(driver.opened, 1)
        self.assertIn("Admission is closed: Pools is not ready (busy)", said[0])

    def test_a_busy_look_or_two_leave_the_pool_open(self):
        driver = Looks([BUSY] * 3 + [{}])
        self.assertEqual(driver.check(), [])
        self.assertEqual((driver.closed, driver.opened), (0, 0))

    def test_a_writer_that_stays_busy_closes_the_pool_after_ten_seconds(self):
        driver = Looks([BUSY] * 200)
        driver.check()
        self.assertEqual(driver.closed, 1)
        self.assertGreaterEqual(driver.closed_at, serving.OPEN_BUSY_SECONDS)
        self.assertLess(driver.closed_at, serving.OPEN_BUSY_SECONDS + 5)

    def test_another_fault_beside_or_after_the_word_closes_at_once(self):
        for looks in ([{**BUSY, "undisturbed": False}], [{**BUSY, **LEDGER}], [BUSY, STARTING], [{**BUSY, "generation": "timeout"}]):
            with self.subTest(looks=looks):
                driver = Looks(looks + [{}])
                driver.check()
                self.assertEqual(driver.closed, 1)
                self.assertLess(driver.closed_at, serving.OPEN_BUSY_SECONDS)

    def test_something_outside_that_is_away_counts_for_more_than_the_word(self):
        driver = Looks([{**BUSY, "outside": "office_route"}] * 100)
        # It closes with that look and waits for what is away, however long that takes.
        with self.assertRaises((StopIteration, RuntimeError)):
            driver.check()
        self.assertLess(driver.closed_at, 2)
        self.assertGreater(driver.now, 120)
        self.assertEqual(driver.serving.waiting, "office_route")

    def test_an_outside_check_still_under_way_shortens_nothing(self):
        self.assertGreaterEqual(self.ends([{**BUSY, "outside": "checking"}] * 200), 79)

    def test_the_minute_comes_back_only_once_the_pool_is_open_again(self):
        # Another word for one look gives nothing back.
        broken = {**STARTING, "each": 0.3}
        self.assertLess(self.ends(([BUSY] * 15 + [broken]) * 20), 85)
        driver = Looks([BUSY] * 20 + [{}] + [BUSY] * 200)
        driver.check()
        opened = driver.now
        self.assertEqual(driver.check()[-1], self.ENDED)
        self.assertGreaterEqual(driver.now - opened, 79)

    def test_the_word_excuses_nothing_else(self):
        for beside in ({"undisturbed": False}, LEDGER, {"access": {"ready": False}}, AWAY_DATABASE, {"generation": "timeout"}):
            with self.subTest(beside=beside):
                driver = Looks([{**BUSY, **beside}] * 200)
                self.assertTrue(driver.check()[-1].startswith("ended: "))
                self.assertLess(driver.now, 28)

    def test_a_lost_lease_and_a_dead_container_act_at_once_in_the_middle(self):
        for look, end in (({**BUSY, "generation": 8}, "lost the task generation"), ({**BUSY, "live": False}, "a managed service exited")):
            with self.subTest(end=end):
                driver = Looks([BUSY] * 10 + [look])
                self.assertEqual(driver.check()[-1], f"ended: {end}")


class Undisturbed(unittest.TestCase):
    """What the supervisor itself takes for a writer without a fault."""

    def test_only_a_report_of_now_without_fault_and_stop_counts(self):
        fine = {"firstFault": None, "stopRequested": False}
        for current, expected in ((fine, True), ({**fine, "firstFault": {"code": "lease_lost", "at": 1}}, False),
                                  ({**fine, "stopRequested": True}, False), (None, False)):
            with self.subTest(current=current):
                evidence = Mock()
                evidence.observe.return_value = current
                task = SimpleNamespace(writer_evidence=evidence)
                self.assertIs(docker_task.DockerTask.undisturbed(task), expected)
                evidence.observe.assert_called_once_with(serving=False)
        self.assertIs(docker_task.DockerTask.undisturbed(SimpleNamespace(writer_evidence=None)), False)


class TwoLooks(unittest.TestCase):
    """Real processes. The first and the second one do what their line of the script says. No time in here is
    close: a loaded machine takes seconds to start a program."""
    HANGS = "exec sleep 60"

    def ask(self, first, second="echo second", timeout=30, after=0.3, stopping=None, missing=False):
        self.started, popen = [], subprocess.Popen

        def start(args, **options):
            if missing and self.started:
                raise BlockingIOError
            child = popen([*args, str(len(self.started) + 1)], **options)
            self.started.append(child)
            return child

        script = f'case "$1" in 1) {first} ;; *) {second} ;; esac'
        began = time.monotonic()
        # A killed program can take seconds to die on a busy host. The answer never waits for it.
        with patch.object(popen, "wait", side_effect=AssertionError("waited")), patch.object(subprocess, "Popen", start):
            try:
                found = docker_task.command_twice("sh", "-c", script, "sh", timeout=timeout, after=after,
                                                  again=(74, 75, 76), certain=(3,), stopping=stopping)
            except (subprocess.SubprocessError, OSError) as error:
                found = getattr(error, "returncode", type(error).__name__)
        self.took = time.monotonic() - began
        # Whatever happened, neither of them goes on, and neither keeps a descriptor open here.
        for child in self.started:
            self.assertTrue(child.stdout.closed)
            child.wait(timeout=30)
        return found, len(self.started)

    def ended(self, number):
        """Stop once this one of two has ended."""
        return SimpleNamespace(is_set=lambda: len(self.started) == 2 and self.started[number - 1].returncode is not None)

    def ask_after(self, first, second):
        """The second one's time comes when the first has ended, however long that takes."""
        with patch("time.monotonic", lambda: float(bool(self.started) and self.started[0].returncode is not None)):
            return self.ask(first, second, after=1)

    def test_an_answer_in_time_starts_no_second_one(self):
        for first, found in (("echo first", b"first"), ("exit 3", 3), ("exit 1", 1)):
            with self.subTest(first=first):
                self.assertEqual(self.ask(first, after=20), (found, 1))

    def test_one_that_finds_nothing_out_or_hangs_gets_a_second_one(self):
        for code in (74, 75, 76):
            with self.subTest(code=code):
                # It waits for its time all the same: a name server that restarts refuses every question at once.
                self.assertEqual(self.ask(f"exit {code}"), (b"second", 2))
                self.assertGreater(self.took, 0.3)
        self.assertEqual(self.ask(self.HANGS), (b"second", 2))
        self.assertGreater(self.took, 0.3)

    def test_the_first_one_keeps_all_its_time(self):
        for second in (self.HANGS, "exit 75", "exit 1", "exit 126", "kill -9 $$"):
            with self.subTest(second=second):
                self.assertEqual(self.ask("sleep 1; echo first", second), (b"first", 2))
        # A lost lease counts at once, whoever finds it.
        self.assertEqual(self.ask(self.HANGS, "exit 3"), (3, 2))
        # After the first has ended the second one speaks for itself.
        self.assertEqual(self.ask_after("exit 75", "exit 1"), (1, 2))

    def test_the_next_look_clears_the_killed_ones_away(self):
        self.ask(self.HANGS)
        self.assertEqual(docker_task.DYING, self.started[:1])
        self.ask("echo first", after=20)
        self.assertEqual(docker_task.DYING, [])

    def test_only_beside_the_first_one_the_second_steps_back(self):
        self.assertEqual(self.ask(self.HANGS, "nice"), (b"19", 2))
        self.assertEqual(self.ask_after("exit 75", "nice"), (str(os.nice(0)).encode(), 2))

    def test_two_failures_are_a_failure_within_the_same_time(self):
        self.assertEqual(self.ask_after("exit 75", "exit 74"), (74, 2))
        self.assertEqual(self.ask(self.HANGS, self.HANGS, timeout=1), ("TimeoutExpired", 2))
        self.assertLess(self.took, 25)
        # What one of them did find out stands, although the other ran out of time.
        self.assertEqual(self.ask("exit 75", self.HANGS, stopping=self.ended(1)), (75, 2))
        self.assertEqual(self.ask(self.HANGS, "exit 75", stopping=self.ended(2)), (75, 2))
        # Without the time for a second one the first speaks for itself, at once.
        self.assertEqual(self.ask("exit 75", timeout=28, after=28), (75, 1))
        self.assertLess(self.took, 25)
        # One that broke says nothing.
        self.assertEqual(self.ask(self.HANGS, "exit 1", stopping=self.ended(2)), ("TimeoutExpired", 2))
        self.assertEqual(self.ask("echo first", timeout=0), ("TimeoutError", 0))

    def test_a_stop_ends_both(self):
        self.assertEqual(self.ask(self.HANGS, self.HANGS, stopping=SimpleNamespace(is_set=lambda: len(self.started) == 2)),
                         ("TimeoutExpired", 2))

    def test_a_second_one_that_cannot_start_does_not_harm_the_first(self):
        self.assertEqual(self.ask("sleep 1; echo first", missing=True), (b"first", 1))
        self.assertEqual(self.ask("exit 75", missing=True), (75, 1))

    def test_the_look_at_the_lease_asks_for_exactly_this(self):
        driver = ServingDriver(Path("/unused"), [])
        driver.inputs = driver.task
        driver.host, driver.pool, driver.probe_deadline = {"PATH": "/bin"}, "example", 20
        driver.setup = partial(docker_task.DockerTask.setup, driver)
        with patch("time.monotonic", return_value=0), patch.object(docker_task, "command", return_value=b"7") as once, \
                patch.object(docker_task, "command_twice", return_value=b"8") as twice:
            self.assertEqual((driver.generation(), driver.generation(twice=True)), (7, 8))
        self.assertEqual(once.call_args.kwargs["timeout"], 7)
        self.assertNotIn("after", once.call_args.kwargs)
        self.assertEqual({name: twice.call_args.kwargs[name] for name in ("timeout", "after", "again", "certain", "stopping")},
                         {"timeout": 7, "after": 2.5, "again": (74, 75, 76), "certain": (3,), "stopping": driver.probe_stop})
        self.assertEqual(once.call_args.args, twice.call_args.args)
        self.assertEqual(once.call_args.kwargs["env"], twice.call_args.kwargs["env"])


class NamedLooks(unittest.TestCase):
    def test_every_closing_is_said_anew_with_its_own_findings(self):
        driver = Looks([LEDGER, {}, {}, LEDGER, {}, AWAY_DATABASE, {}])
        ledger = "Admission is closed: Ledger is unavailable (this look took 0.0 s)."
        database = "Admission is closed: the database could not be used (this look took 0.0 s)."
        self.assertEqual([driver.check() for _ in range(4)], [[ledger, AGAIN], [], [ledger, AGAIN], [database, AGAIN]])
        self.assertEqual(driver.opened, 3)
        lost = ("readiness_lost", "detection", "ledger")
        ready = ("task_ready", "serving")
        self.assertEqual(driver.rows, [lost, ready, lost, ready, ("generation_unverified", "detection", None), ready])

    def test_only_an_open_pool_has_a_second_look_at_the_lease(self):
        driver = Looks([{}, AWAY_DATABASE, AWAY_DATABASE, {}, LEDGER, {}])
        said = [driver.check() for _ in range(3)]
        self.assertEqual([len(one) for one in said], [0, 2, 2])
        # Open, open and then closed twice, and the last one closed because of Ledger before it asks for the lease.
        self.assertEqual(driver.leases, [True, True, False, False, False, False])

    def test_a_round_without_the_time_for_both_has_one_look_at_the_lease(self):
        # Five looks come before it. Only what is left of the 20 seconds decides.
        for each, twice in ((2.5, True), (2.6, True), (2.7, False), (3.3, False)):
            with self.subTest(each=each):
                driver = Looks([{"each": each}])
                self.assertEqual((driver.check(), driver.leases), ([], [twice]))

    def test_the_order_is_fixed_and_the_look_at_the_containers_comes_first(self):
        driver = Looks([{**AWAY_DATABASE, **LEDGER, "recheck": "timeout"}, {}])
        self.assertEqual(driver.check(), [
            "Admission is closed: the look at the containers took too long, Ledger is unavailable, "
            "the database could not be used (this look took 5.0 s).", AGAIN])

    def test_a_terminal_that_is_gone_ends_no_pool(self):
        class Gone(StringIO):
            def write(self, text):
                raise BrokenPipeError

        missing = docker_task.NoAnswer(subprocess.CalledProcessError(1, "docker"), "serving", "ledger")
        for look in (LEDGER, AWAY_DATABASE, {"ledger": missing}, {**STARTING, "outside": "office_route"}):
            with self.subTest(look=look):
                driver = Looks([look] * 8 + [{}])
                driver.check(Gone())
                self.assertEqual(driver.opened, 1)
                self.assertIn(("task_ready", "serving"), driver.rows)

    def test_a_check_that_had_no_time_left_is_not_blamed(self):
        for each in (0.1, 0.2, 0.7, 1.3):
            for look, words in ((LEDGER, "Ledger is unavailable"), (AWAY_DATABASE, "the database could not be used")):
                with self.subTest(each=each, words=words):
                    driver = Looks([{**look, "each": each}] * 30)
                    said = driver.check()
                    self.assertEqual(len(said), 2)
                    self.assertIn(f"Admission is closed: {words} (this look", said[0])
                    self.assertTrue(said[1].startswith("ended: "))
                    self.assertEqual(len(driver.rows), 1)

    def test_a_look_that_uses_up_all_the_time_still_has_a_name(self):
        for look, words, row in (
            ({"each": 3.4}, "the time ran out during the look at the lease", ("command_timeout", "database", None)),
            ({"each": 2.9, "generation": "timeout"}, "the time ran out during the look at the lease",
             ("command_timeout", "database", None)),
            ({"each": 4.5}, "the time ran out during the answer from Access", ("command_timeout", "detection", "access")),
        ):
            with self.subTest(look=look):
                driver = Looks([look] * 3)
                said = driver.check()
                self.assertEqual(len(said), 2)
                self.assertIn(f"Admission is closed: {words} (this look took ", said[0])
                self.assertEqual((said[1], driver.rows), ("ended: readiness grace expired", [row]))

    def test_an_answer_of_the_wrong_kind_does_not_hide_what_else_was_found(self):
        driver = Looks([{**LEDGER, "generation": ValueError()}])
        said = StringIO()
        with redirect_stderr(said), patch("time.monotonic", lambda: driver.now), self.assertRaises(ValueError):
            driver.serving.check()
        self.assertIn("Ledger is unavailable", said.getvalue())

    def test_what_the_last_look_found_is_said_although_it_ends_the_pool(self):
        for look, end in ((dict(AWAY_DATABASE, recheck=False), "a managed service exited"),
                          (dict(LEDGER, generation=8), "lost the task generation")):
            with self.subTest(end=end):
                driver = Looks([look])
                said = driver.check()
                self.assertIn("Admission is closed: ", said[0])
                self.assertEqual(said[1:], [f"ended: {end}"])

    def test_a_stop_in_the_middle_of_a_look_says_nothing(self):
        driver = Looks([{**LEDGER, "stop": True}])
        self.assertEqual((driver.check(), driver.rows, driver.opened), ([], [], 0))
        # Also when the look itself ends the pool.
        driver = Looks([{**LEDGER, "generation": 8, "stop": True}])
        self.assertEqual((driver.check(), driver.rows), (["ended: lost the task generation"], []))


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
        # Each finding once, whatever closed the pool first.
        self.assertEqual(errors, "Admission is closed: the database could not be used (this look took 3.0 s).\n"
                         "Admission is closed: the look at the lease took too long (this look took 0.0 s).\n"
                         "Admission is closed: the lease could not be read (this look took 0.0 s).\n"
                         "Admission is closed: Ledger is unavailable (this look took 0.0 s).\n"
                         "Admission is closed: Access is not ready (this look took 0.0 s).\n"
                         "Admission is closed: Pools is not ready (starting) (this look took 0.0 s).\n"
                         "Every serving check answers again.\n")
        self.assertEqual(driver.markers, [True] + [False] * 6)
        self.assertEqual(driver.trace.count("ready"), 2)
        self.assertIsNone(driver.serving_failure)

    def test_registration_timeout_retries_until_the_original_deadline(self):
        timeout = {"registration_timeout": True}
        driver, errors = self.exercise([timeout, {}], 0)
        self.assertEqual(errors, "Admission is closed: the list of workers took too long (this look took 5.0 s).\n"
                         "Every serving check answers again.\n")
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
        self.assertEqual(errors, "Admission is closed: the database could not be used (this look took 0.0 s).\n")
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

    def test_usage_records_that_need_a_repair_are_waited_for_instead_of_ending_the_pool(self):
        for name, stage in (("usage_record", "serving"), ("usage_quarter", "detection"), ("usage_database", "database")):
            with self.subTest(name=name):
                driver, errors = self.exercise([{**REFUSED, "outside": name}] * 5000 + [{}], 0)
                self.assertGreater(driver.now, 6 * 3600)
                # Closed all the time, then the same writer serves.
                self.assertEqual(driver.markers, [True] + [False] * 5000)
                self.assertEqual(driver.trace.count("ready"), 2)
                self.assertEqual(errors.count(f"Waiting for the usage records: {name}. Admission stays closed."), 1)
                rows = [(row["stage"], row["service"]) for row in driver.observer.events
                        if (row["state"], row["cause"], row["service"]) == ("stage", "checking", "ledger")]
                self.assertEqual(rows, [(stage, "ledger")])

    def test_the_store_that_is_away_after_the_repair_is_the_same_wait(self):
        # The writer looks at its records first. Only once they are in order does it find that the store takes
        # no renewals and that every access has ended.
        store = {**AWAY, "outside": "secret_store"}
        refused = {**REFUSED, "outside": "usage_database"}
        driver, errors = self.exercise([refused] * 60 + [STARTING] + [store] * 300 + [{}], 0)
        self.assertGreater(driver.now, 1700)
        self.assertEqual(driver.trace.count("ready"), 2)
        self.assertEqual(errors.count("Waiting for the usage records: usage_database."), 1)
        self.assertEqual(errors.count("Waiting for something outside the pool: secret_store."), 1)
        rows = [(row["cause"], row["stage"], row["service"]) for row in driver.observer.events if row["state"] == "stage"]
        first = rows.index(("task_ready", "serving", None))
        self.assertEqual(rows[first + 1:first + 4], [("checking", "database", "ledger"), ("checking", "serving", "pools"),
                                                     ("task_ready", "serving", None)])

    def test_a_table_that_is_locked_for_a_while_ends_no_pool(self):
        # Refused for 34 s, as measured with a table locked for 45 s. The first looks come before the writer has a word.
        locked = {**REFUSED, "outside": "usage_database"}
        driver, errors = self.exercise([REFUSED] * 2 + [locked] * 24 + [{}], 0)
        self.assertGreater(driver.now, 30)
        self.assertEqual(driver.trace.count("ready"), 2)
        self.assertIn("Every serving check answers again.", errors)

    def test_only_the_word_that_fits_the_refusal_makes_the_pool_wait(self):
        for look in (REFUSED, {**REFUSED, "outside": "office_route"}, {**REFUSED, "outside": "checking"},
                     {**STARTING, "outside": "usage_record"}, {**STARTING, "outside": "usage_database"}):
            with self.subTest(look=look):
                driver, errors = self.exercise([look] * 40, 1)
                self.assertIn("readiness grace expired", errors)
                self.assertEqual(driver.now, 22)

    def test_a_ledger_that_met_the_same_refusal_neither_ends_the_wait_nor_the_repaired_pool(self):
        down = {"ledger": {"state": "unavailable"}}
        # It tries again at the latest at its next quarter hour, also after the writer serves again.
        for name in ("usage_quarter", "usage_database"):
            refused = {**REFUSED, "outside": name}
            driver, errors = self.exercise([refused] * 20 + [{**refused, **down}] * 400 + [down] * 170 + [{}], 0)
            self.assertGreater(driver.now, 2800)
            self.assertEqual(driver.trace.count("ready"), 2)
            self.assertEqual(errors.count("Waiting for the usage records"), 1)
        # After that it has a fault of its own, as it does without such a wait before.
        driver, errors = self.exercise([{**refused, **down}] * 20 + [down] * 400, 1)
        self.assertIn("readiness grace expired", errors)
        self.assertLess(driver.now, 2 + 20 * 5 + 960 + 30)
        driver, errors = self.exercise([{**refused, **down}] * 2 + [{}] + [down] * 40, 0)
        self.assertEqual(driver.trace.count("ready"), 2)
        # Ledger was well beside the word, or has been since. What it says later is its own.
        driver, _ = self.exercise([refused] * 3 + [down] * 40, 1)
        self.assertLess(driver.now, 30)
        driver, _ = self.exercise([{**refused, **down}] * 3 + [AWAY] * 100 + [down] * 40, 1)
        self.assertLess(driver.now, 2 + 3 + 100 * 5 + 30)
        for look in (down, {**RECORDS, **down}, {**AWAY, **down}, {**refused, "ledger": "timeout"}):
            with self.subTest(look=look):
                driver, _ = self.exercise([look] * 40, 1)
                self.assertLessEqual(driver.now, 23)

    def test_the_first_seconds_of_a_wait_for_the_usage_records_do_not_delay_the_return(self):
        # The word can stand for a moment right after an outage, until the next good pass.
        driver, _ = self.exercise([REFUSED] * 3 + [{**REFUSED, "outside": "usage_database"}] + [{}], 0)
        self.assertEqual(driver.now, 2 + 4)

    def test_a_wait_for_the_usage_records_hides_no_other_fault(self):
        for change in [{"access": {"ready": False}}, {"ledger": {"state": "unavailable"}}, {"generation": "timeout"},
                       {"registration_timeout": True}, {"pools": {"protocol": 1, "ready": False, "reason": "access_unavailable"}}]:
            with self.subTest(change=change):
                driver, errors = self.exercise([RECORDS] * 30 + [{**RECORDS, **change}] * 40, 1)
                self.assertIn("readiness grace expired", errors)
                self.assertGreater(driver.now, 2 + 20 + 10 * 5)
                self.assertLessEqual(driver.now, 2 + 30 * 5 + 20 + 7)
        for change in [{"live": False}, {"registered": False}, {"generation": b"8"},
                       {"pools": {"protocol": 1, "ready": False, "reason": "stopped"}},
                       {"pools": {"protocol": 1, "ready": False, "reason": "draining"}}]:
            with self.subTest(change=change):
                driver, _ = self.exercise([RECORDS] * 30 + [{**RECORDS, **change}], 1)
                # Every second until the wait is recorded, then every five.
                self.assertEqual(driver.now, 2 + 20 + 10 * 5)
        driver, _ = self.exercise([RECORDS] * 30 + [{**RECORDS, "generation": 75}] * 40, 1)
        self.assertEqual(driver.serving_failure, "database_grace_expired")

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

    def test_a_short_outage_is_named_and_is_no_wait(self):
        driver, errors = self.exercise([STARTING] * 5 + [AWAY] * 2 + [{}], 0)
        self.assertEqual(errors, "Admission is closed: Pools is not ready (starting) (this look took 0.0 s).\n"
                         "Every serving check answers again.\n")
        self.assertEqual(self.stages(driver), [("task_ready", None)])
        self.assertEqual(self.closings(driver), [("readiness_lost", "detection", "pools"), ("task_ready", "serving", None)])

    def closings(self, driver):
        return [(row["cause"], row["stage"], row["service"]) for row in driver.observer.closings]

    def test_every_look_that_closes_the_pool_is_named(self):
        refused = {"pools": {"protocol": 1, "ready": False, "reason": "access_unavailable"},
                   "ledger": {"state": "unavailable"}, "access": {"ready": False}}
        looks = [
            ({"pools": refused["pools"]}, "Pools is not ready (access_unavailable)", ("readiness_lost", "detection", "pools")),
            ({"ledger": refused["ledger"]}, "Ledger is unavailable", ("readiness_lost", "detection", "ledger")),
            ({"access": refused["access"]}, "Access is not ready", ("readiness_lost", "detection", "access")),
            ({"generation": 75}, "the database could not be used", ("generation_unverified", "detection", None)),
            ({"generation": 76}, "the database could not be used", ("generation_unverified", "detection", None)),
            ({"generation": 74}, "the lease could not be read", ("generation_unverified", "detection", None)),
            ({"live": "timeout"}, "the look at the containers took too long", ("command_timeout", "inspect", None)),
            ({"registration_timeout": True}, "the list of workers took too long", ("command_timeout", "detection", "engine")),
            ({"pools": "timeout"}, "the answer from Pools took too long", ("command_timeout", "detection", "pools")),
            ({"ledger": "timeout"}, "the answer from Ledger took too long", ("command_timeout", "detection", "ledger")),
            ({"access": "timeout"}, "the answer from Access took too long", ("command_timeout", "detection", "access")),
            ({"generation": "timeout"}, "the look at the lease took too long", ("command_timeout", "database", None)),
        ]
        for change, words, row in looks:
            with self.subTest(change=change):
                # Three bad looks in a row are one closing.
                driver, errors = self.exercise([change] * 3 + [{}], 0)
                self.assertEqual(errors.count("Admission is closed: "), 1)
                self.assertIn(f"Admission is closed: {words} (this look took ", errors)
                self.assertEqual(errors.count("Every serving check answers again."), 1)
                self.assertEqual(self.closings(driver), [row, ("task_ready", "serving", None)])
                self.assertEqual(self.stages(driver), [("task_ready", None)])
        self.assertEqual({("failure", *row) for _, _, row in looks}, set(host_schema.CLOSINGS))

        # Several at once, always in the order in which the supervisor looks.
        driver, errors = self.exercise([{"generation": 75, "access": refused["access"], "ledger": "timeout",
                                         "pools": refused["pools"]}, {}], 0)
        self.assertIn("Admission is closed: Pools is not ready (access_unavailable), the answer from Ledger took too long, "
                      "Access is not ready, the database could not be used (this look took 0.0 s).\n", errors)
        self.assertEqual(len(driver.observer.closings), 5)

    def test_other_words_for_the_same_finding_add_no_row(self):
        waiting = {"pools": {"protocol": 1, "ready": False, "reason": "access_unavailable"}}
        driver, errors = self.exercise([STARTING, waiting, {"generation": 75}, {"generation": 74}, STARTING, {}], 0)
        self.assertEqual(errors.count("Admission is closed: "), 4)
        self.assertEqual(self.closings(driver), [("readiness_lost", "detection", "pools"),
                                                 ("generation_unverified", "detection", None), ("task_ready", "serving", None)])
        # The next closing starts anew.
        self.assertEqual((driver.observer.failed, len(driver.observer.closings)), (False, 3))

    def test_a_look_that_closed_the_pool_is_no_final_failure(self):
        """The rows would otherwise hide who ended a pool, with the allowance and without it."""
        for strict in (False, True):
            for change in ({"ledger": {"state": "unavailable"}}, {"access": {"ready": False}}, STARTING, {"generation": 74},
                           {"registration_timeout": True}, {"generation": "timeout"}, {"live": "timeout"}, {"pools": "timeout"}):
                with self.subTest(strict=strict, change=change):
                    driver, _ = self.exercise([change] * 30, 1, strict=strict)
                    last = [(row["state"], row["cause"], row["stage"], row["service"]) for row in driver.observer.events
                            if row["state"] == "failure"]
                    self.assertTrue(last)
                    self.assertFalse(set(last) & set(host_schema.CLOSINGS))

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
