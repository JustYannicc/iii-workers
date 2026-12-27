"""Drive verified teardown, private staging, launch charging and terminal startup failures."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
import errno
from io import StringIO
import json
import os
import subprocess
import unittest
from unittest.mock import patch

from managed import docker_task, host_control as host, host_schema, host_signals, host_task, launch
from managed import restart, restart_loop, restart_stop, signals, supervision, task_files
from managed.supervision import Terminal
from test_managed_restart import Clock, Observer
import test_managed_task


class Monitor(Observer):
    def record(self, *args):
        pass


class Fixture(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        fixture = test_managed_task.TaskFiles()
        stack.callback(fixture.doCleanups)
        fixture.setUp()
        fixture.base.write_text("base")
        self.root = fixture.root
        self.driver = fixture.driver
        self.driver.observer = self.observer = Monitor()
        self.clock = Clock()
        self.calls = []
        stack.enter_context(redirect_stdout(StringIO()))
        stack.enter_context(patch.object(restart.time, "monotonic", side_effect=lambda: self.clock.now))
        stack.enter_context(patch.object(host, "ADMIN", os.geteuid()))
        stack.enter_context(patch.object(host, "ROOT", self.root / "control"))
        stack.enter_context(patch.object(docker_task, "command", return_value=b""))
        stack.enter_context(patch("os.chown"))
        stack.enter_context(patch("os.fchown"))
        stack.enter_context(patch.dict(task_files.UID, pools=os.geteuid(), watch=os.geteuid()))
        stack.callback(os.umask, os.umask(0o077))
        self.stack = stack


class Loop(Fixture):
    startup_seconds = 179

    def setUp(self):
        super().setUp()
        self.control_run = self.stack.enter_context(host.running(self.driver.project))
        self.driver.supervision = self.control_run.attempt

    def exercise(self, driver, stopping, drain):
        self.assertIs(driver.observer, self.observer)
        self.assertIs(stopping, self.clock)
        self.assertEqual(drain, 90_000)
        self.assertEqual(driver.supervision, self.control_run.attempt)
        with self.assertRaises(host.Refused), host.running(driver.project):
            self.fail("competing start")
        self.calls.append(driver.task)
        if driver.staged is None:
            driver.stage()
        if self.driver.release_backend == "onepassword":
            self.assertEqual(driver.staged["engine"]["environment"]["POOL_ONEPASSWORD_FAILURE_MODE"], "redacted")
        driver.run_files.prepared(driver, {"name": driver.project, "services": driver.staged})
        driver.created = True
        if driver.recovery:
            self.assertEqual(self.control_run.launches, 1)
            self.assertGreaterEqual(self.clock.now, 30)
            self.assertFalse((self.driver.task / "writer.dsn").exists())
            self.assertEqual(driver.supervision.previous_owner, self.driver.owner)
            self.assertNotEqual(driver.owner, self.driver.owner)
            self.clock.now += self.startup_seconds
            driver.close_admission()
            self.clock.now += 20
            driver.writer_exit = (75, False)
            return 1
        driver.run_files.serving(driver.task, self.observer)
        terminal = Terminal(7, "admission_deadline", False, 5)
        driver.death = restart.Death(7, terminal, (81, False), self.clock.now, True, False, False)
        return 1

    def answer(self, *args, **kwargs):
        self.assertEqual(args, ("generation.ts", "predecessor", "7"))
        self.assertEqual(kwargs["predecessor_file"].read_text(), self.driver.owner)
        self.assertFalse((self.driver.task / "writer.dsn").exists())
        return b"expired"

    def execute(self):
        with patch.object(self.driver, "setup", side_effect=self.answer):
            self.assertEqual(restart_loop.execute(self.control_run, self.driver, self.clock, 90000, self.exercise), 1)
        self.assertEqual(self.control_run.recovered, 0)
        self.assertFalse(any(self.root.glob("*/pools.dsn")))

    def test_reachable_then_schema_refusal_is_one_charged_launch(self):
        self.driver.release_backend = "onepassword"
        self.execute()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.control_run.launches, 1)
        self.assertEqual(self.observer.events[-1][:2], ("restart_blocked", "schema_refused"))
        self.assertEqual(self.observer.events[-1][3]["exitCode"], 75)

    def test_connection_failure_waits_but_an_inconclusive_predecessor_check_blocks(self):
        # These are generation command results, separate from writer exit codes.
        replies = [subprocess.CalledProcessError(code, "generation") for code in (75, 76, 74)]
        with patch.object(self, "answer", side_effect=replies) as probe:
            self.execute()
        self.assertEqual(probe.call_count, 3)
        self.assertEqual(self.clock.now, 36)
        self.assertEqual(self.observer.events[-2][:2], ("restart_waiting", "database_unavailable"))
        self.assertEqual(self.observer.events[-1][:2], ("restart_blocked", "lease_inconsistent"))
        self.assertEqual([event[3]["exitCode"] for event in self.observer.events[-2:]], [81, 81])
        self.assertEqual(self.control_run.launches, 0)

    def test_startup_timeout_survives_the_separate_drain_deadline(self):
        self.startup_seconds = 180
        self.execute()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.observer.events[-1][:2], ("restart_exhausted", "startup_timeout"))

    def test_full_disk_during_predecessor_probe_does_not_spend_a_launch(self):
        with patch.object(restart_loop.tempfile, "TemporaryDirectory", side_effect=OSError(errno.ENOSPC, "full")):
            self.execute()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.observer.events[-1][:2], ("restart_blocked", "task_storage_full"))
        self.assertEqual(self.control_run.launches, 0)

    def test_disk_full_midway_no_launch_no_partial_sibling(self):
        real = task_files.write
        def fail(path, *args):
            real(path, *args)
            if path.parent.name.endswith(".restart-1") and path.name == "pools.dsn":
                raise OSError(errno.ENOSPC, "disk full")
        with patch.object(task_files, "write", side_effect=fail):
            self.execute()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.observer.events[-1][:2], ("restart_blocked", "task_storage_full"))
        self.assertEqual(self.control_run.launches, 0)
        self.assertFalse(self.driver.run_files.sibling(1).exists())

    def test_unverified_teardown_never_strips_or_starts(self):
        with patch.object(self.driver, "cleanup", side_effect=RuntimeError), self.assertRaises(SystemExit):
            self.execute()
        self.assertEqual(len(self.calls), 1)
        self.assertTrue((self.driver.task / "pools.dsn").is_file())
        self.assertEqual(self.control_run.launches, 0)


class Supervised(Fixture):
    """Drive the real launcher and private host reader with synthetic service replies."""

    def exercise(self, *, stop_waiting=False, exit_code=81, declared=None, marker=False, blocked=None, stumbles=0):
        stopping = host_task.SupervisorShutdown()
        launches, probes = [], []
        health = self.driver.task / "pools-health"
        snapshot = health / "operator.json"
        uid = os.geteuid()
        reader = signals.read_private_snapshot
        self.stack.enter_context(patch.object(signals, "read_private_snapshot",
                                 side_effect=lambda path: reader(path, expected_uid=uid)))
        task_stop = signals.task_stop_requested
        self.stack.enter_context(patch.object(signals, "task_stop_requested",
                                 side_effect=lambda path, attempt: task_stop(path, attempt, expected_uid=uid)))
        clock_ns = lambda: int((100 + self.clock.now) * 1_000_000_000)
        self.stack.enter_context(patch.object(supervision.time, "time_ns", side_effect=clock_ns))
        self.stack.enter_context(patch.object(supervision.time, "monotonic_ns", side_effect=clock_ns))

        def preflight(driver):
            if driver.staged is None:
                driver.stage()
            driver.run_files.prepared(driver, {"name": driver.project, "services": driver.staged})
            launches.append(driver)
            driver.pause_enabled = True
            driver.dependencies = driver.proxy_ready = driver.sockets_ready = driver.startup_registered = lambda: True
            driver.grant = lambda action: None
            driver.generation = lambda: 7 + driver.supervision.launch_ordinal
            driver.container = lambda name: str(len(driver.started)) * 64
            driver.status = lambda name: ({"ready": True} if name == "access" else
                                          {"protocol": 1, "ready": True} if "access" in driver.started else
                                          {"protocol": 1, "ready": False, "reason": "access_unavailable"})
            driver.docker = lambda *args, **kwargs: b""
            driver.live = lambda: not (driver is self.driver and self.clock.now >= 2)
            driver.cleanup = lambda: None
            def stop(name, *_):
                if name == "pools":
                    driver.writer_exit = (0, False)
                return True
            driver.stop = stop
            if driver is self.driver:
                snapshot.write_text(json.dumps(dict(
                    version=1, source="writer", runSequence=1, launchOrdinal=0, generation=7,
                    startedAt=100_000, checkedAt=100_000, sequence=1, stopRequested=False,
                    freshnessDeadlineAt=declared, firstFault=None, rows=[])))
            else:
                self.assertFalse(snapshot.exists())
                self.assertEqual(driver.supervision.previous_owner, self.driver.owner)
                self.assertEqual(driver.supervision.previous_generation, 7)

        def wait(seconds):
            with self.assertRaises(host.Refused), host.running(self.driver.project):
                self.fail("competing start")
            self.clock.wait(seconds)
            if len(launches) == 2 or (stop_waiting and seconds == 30):
                stopping.request()
            elif seconds == 2:
                value = json.loads(snapshot.read_bytes())
                if exit_code == 81:
                    value["firstFault"] = {"code": "lease_lost", "at": 101_000}
                snapshot.write_text(json.dumps(dict(value, sequence=2, checkedAt=101_950)))
                if marker:
                    (health / "stop.json").write_text(json.dumps({
                        "version": 1, "runSequence": 1, "launchOrdinal": 0, "stopRequested": True,
                    }))

        def probe(*args, **kwargs):
            probes.append(self.clock.now)
            self.assertEqual(args, ("generation.ts", "predecessor", "7"))
            self.assertEqual(kwargs["predecessor_file"].read_text(), self.driver.owner)
            return b"expired"

        stopping.wait = wait
        result_row = f"exited {exit_code} false".encode("ascii")
        errors = StringIO()
        with redirect_stderr(errors), patch.object(docker_task.DockerTask, "preflight", preflight), \
                patch.object(self.driver, "setup", side_effect=probe), \
                patch.object(restart_stop, "inspect", return_value=(result_row, 102_000_000_000)), \
                host.running(self.driver.project, observe=lambda run: host_signals.observing(
                    run, self.driver, stopping)) as run:
            self.driver.supervision = run.attempt
            for turn in range(stumbles):
                self.driver.observer.record(*list(host_schema.CLOSINGS)[turn % len(host_schema.CLOSINGS)], short=True)
            result = host_task.run_locked(run, self.driver, stopping, 90_000, launch.supervise)
        value, code = signals.check_host(host.ROOT / "operator")
        refused = stop_waiting or blocked is not None
        self.assertEqual((result, code), (int(refused), 0), errors.getvalue())
        self.assertEqual(probes, [] if refused else [32])
        self.assertEqual(len(launches), 1 if refused else 2)
        self.assertEqual(value["status"], "terminal_history")
        self.assertIs(value["stopRequested"], blocked is None)
        if blocked is not None:
            self.assertEqual((value["lifecycle"], value["launches"], value["recovered"]), ("blocked", 0, 0))
            self.assertEqual([(r["state"], r["cause"]) for r in value["history"] if r["state"].startswith("restart_")],
                             [("restart_blocked", blocked)])
            self.assertEqual((health / "stop.json").exists(), marker)
        self.assertFalse(value["publicationFailed"])
        self.assertEqual({row["runSequence"] for row in value["history"]}, {1})
        return value

    def test_one_observer_follows_the_replacement_until_operator_stop(self):
        value = self.exercise()
        self.assertEqual((value["lifecycle"], value["generation"], value["recovered"]), ("stopped", 8, 1))
        decisions = [(row["state"], row["cause"], row["launchOrdinal"]) for row in value["history"]
                     if row["state"].startswith("restart_") or row["state"] == "writer_exit"]
        self.assertEqual(decisions, [
            ("writer_exit", "writer_fault", 0), ("restart_waiting", "lease_wait", 0),
            ("restart_starting", "own_expired", 1), ("restart_recovered", "own_expired", 1),
            ("writer_exit", "writer_clean", 1),
        ])

    def test_short_closings_neither_allow_nor_refuse_nor_spend_a_replacement(self):
        def without(value):
            return [(row["state"], row["cause"], row["stage"], row["launches"], row["recovered"]) for row in value["history"]
                    if tuple(row[part] for part in ("state", "cause", "stage", "service")) not in host_schema.CLOSINGS]

        # The same fault replaces the writer after a day of closings, and spends one of three as always.
        value = self.exercise(stumbles=500)
        self.assertEqual((value["lifecycle"], value["generation"], value["launches"], value["recovered"]), ("stopped", 8, 1, 1))
        self.assertEqual([row[1] for row in without(value) if row[0].startswith("restart_")],
                         ["lease_wait", "own_expired", "own_expired"])

    def test_short_closings_do_not_lift_a_block(self):
        self.exercise(exit_code=82, blocked="evidence_missing", stumbles=500)

    def test_stop_during_lease_wait_disarms_recovery_without_a_launch(self):
        value = self.exercise(stop_waiting=True)
        self.assertEqual((value["lifecycle"], value["launches"], value["recovered"]), ("blocked", 0, 0))
        self.assertEqual([row["cause"] for row in value["history"][-2:]], ["lease_wait", "task_blocked"])

    def test_declared_deadline_does_not_invent_a_writer_fault(self):
        value = self.exercise(exit_code=82, declared=102_000)
        self.assertEqual((value["generation"], value["recovered"]), (8, 1))
        exit_row = next(row for row in value["history"] if row["state"] == "writer_exit")
        self.assertEqual(exit_row["exitCode"], 82)
        self.assertIsNone(exit_row["firstFault"])
        decisions = [(row["state"], row["trigger"]) for row in value["history"]
                     if row["state"].startswith("restart_")]
        self.assertEqual(decisions, [
            ("restart_waiting", None),
            ("restart_starting", "freshness_deadline_declared"),
            ("restart_recovered", "freshness_deadline_declared"),
        ])

    def test_missing_deadline_keeps_the_host_blocked(self):
        self.exercise(exit_code=82, blocked="evidence_missing")

    def test_malformed_deadline_keeps_the_host_blocked(self):
        self.exercise(exit_code=82, declared=True, blocked="evidence_missing")

    def test_deadline_more_than_one_second_before_exit_keeps_the_host_blocked(self):
        self.exercise(exit_code=82, declared=100_999, blocked="evidence_missing")

    def test_deadline_more_than_one_second_after_exit_keeps_the_host_blocked(self):
        self.exercise(exit_code=82, declared=103_001, blocked="evidence_missing")

    def test_direct_wrapper_stop_blocks_recovery_despite_a_matching_deadline(self):
        self.exercise(exit_code=82, declared=102_000, marker=True, blocked="forced_stop")

    def test_direct_wrapper_stop_blocks_an_otherwise_eligible_recorded_fault(self):
        self.exercise(exit_code=81, marker=True, blocked="forced_stop")

    def test_wrapper_marker_write_failure_cannot_be_mistaken_for_a_deadline_exit(self):
        self.exercise(exit_code=84, declared=102_000, blocked="forced_stop")
