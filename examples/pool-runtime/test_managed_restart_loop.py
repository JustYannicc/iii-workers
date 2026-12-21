"""Drive verified teardown, private staging, launch charging and terminal startup failures."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
import errno
from io import StringIO
import json
import os
import unittest
from unittest.mock import patch

from managed import docker_task, host_control as host, host_signals, host_task, launch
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
        self.execute()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.control_run.launches, 1)
        self.assertEqual(self.observer.events[-1][:2], ("restart_blocked", "schema_refused"))
        self.assertEqual(self.observer.events[-1][3]["exitCode"], 75)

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

    def exercise(self, *, stop_waiting=False):
        stopping = host_task.SupervisorShutdown()
        launches, probes = [], []
        health = self.driver.task / "pools-health"
        snapshot = health / "operator.json"
        uid = os.geteuid()
        reader = signals.read_private_snapshot
        self.stack.enter_context(patch.object(signals, "read_private_snapshot",
                                 side_effect=lambda path: reader(path, expected_uid=uid)))
        self.stack.enter_context(patch.object(signals, "task_stop_requested", create=True, return_value=False))
        self.stack.enter_context(patch.object(supervision, "now_ms", side_effect=lambda: 100_000 + int(self.clock.now * 1000)))

        def preflight(driver):
            if driver.staged is None:
                driver.stage()
            driver.run_files.prepared(driver, {"name": driver.project, "services": driver.staged})
            launches.append(driver)
            driver.pause_enabled = True
            driver.dependencies = driver.proxy_ready = driver.sockets_ready = driver.registered = lambda: True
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
                    firstFault=None, rows=[])))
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
                snapshot.write_text(json.dumps(dict(value, sequence=2, checkedAt=102_000,
                                     firstFault={"code": "lease_lost", "at": 101_000})))

        def probe(*args, **kwargs):
            probes.append(self.clock.now)
            self.assertEqual(args, ("generation.ts", "predecessor", "7"))
            self.assertEqual(kwargs["predecessor_file"].read_text(), self.driver.owner)
            return b"expired"

        stopping.wait = wait
        errors = StringIO()
        with redirect_stderr(errors), patch.object(docker_task.DockerTask, "preflight", preflight), \
                patch.object(self.driver, "setup", side_effect=probe), \
                patch.object(restart_stop, "inspect", return_value=(b"exited 81 false", 102_000_000_000)), \
                host.running(self.driver.project, observe=lambda run: host_signals.observing(
                    run, self.driver, stopping)) as run:
            self.driver.supervision = run.attempt
            result = host_task.run_locked(run, self.driver, stopping, 90_000, launch.supervise)
        value, code = signals.check_host(host.ROOT / "operator")
        self.assertEqual((result, code), (int(stop_waiting), 0), errors.getvalue())
        self.assertEqual(probes, [] if stop_waiting else [32])
        self.assertEqual(len(launches), 1 if stop_waiting else 2)
        self.assertEqual(value["status"], "terminal_history")
        self.assertTrue(value["stopRequested"])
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

    def test_stop_during_lease_wait_disarms_recovery_without_a_launch(self):
        value = self.exercise(stop_waiting=True)
        self.assertEqual((value["lifecycle"], value["launches"], value["recovered"]), ("blocked", 0, 0))
        self.assertEqual([row["cause"] for row in value["history"][-2:]], ["lease_wait", "task_blocked"])
