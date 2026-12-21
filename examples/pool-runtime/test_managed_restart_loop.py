"""Drive verified teardown, private staging, launch charging and terminal startup failures."""
from contextlib import ExitStack, redirect_stdout
import errno
from io import StringIO
import os
import unittest
from unittest.mock import patch

from managed import docker_task, host_control as host, restart, restart_loop, task_files
from managed.supervision import Terminal
from test_managed_restart import Clock, Observer
import test_managed_task


class Monitor(Observer):
    def record(self, *args):
        pass


class Loop(unittest.TestCase):
    startup_seconds = 179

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
        self.control_run = stack.enter_context(host.running(self.driver.project))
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
