"""Check staged replacement files, stable reader mounts and retirement."""
from contextlib import ExitStack
import errno
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, patch
import uuid

from managed import docker_task, restart_files, supervision, task_files
import test_managed_task


class RunFiles(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        fixture = test_managed_task.TaskFiles()
        stack.callback(fixture.doCleanups)
        fixture.setUp()
        fixture.base.write_text("base")
        self.driver = fixture.driver
        self.files = restart_files.RunFiles(self.driver)
        self.observer = Mock()
        stack.enter_context(patch("os.fchown"))
        stack.enter_context(patch("os.chown"))
        stack.enter_context(patch.dict(task_files.UID, pools=os.geteuid(), watch=os.geteuid()))
        stack.callback(os.umask, os.umask(0o077))

    def stage(self, number):
        driver = self.driver
        if number:
            self.files.before_replacement()
            driver = docker_task.DockerTask(driver.base, driver.inputs, self.files.sibling(number),
                                            driver.pool, driver.drain_ms, driver.sampling)
        attempt = supervision.Attempt(1, number, str(uuid.uuid4()), number) if number else supervision.Attempt(1, 0)
        services = task_files.prepare(driver.inputs, driver.task, driver.pool, driver.drain_ms,
                                      driver.sampling, supervision=attempt, run_files=self.files)
        self.files.prepared(driver, {"services": services, "name": driver.project})
        self.files.serving(driver.task, self.observer)
        return driver

    def test_mounts_survive_and_retired_directories_contain_no_private_inputs(self):
        root = self.stage(0).task
        records = [root / "pools-health/operator.json", root / "watch-health/watch.json"]
        inodes = [path.parent.stat().st_ino for path in records]
        readers = (root / "observers.json").read_bytes()
        (root / "readers.json").write_text("operator reader configuration")
        self.files.strip(self.driver)
        self.assertEqual(set(os.listdir(root)), {*restart_files.HEALTH, *restart_files.DIAGNOSTICS, "readers.json"})
        for number in range(1, 6):
            for path in records:
                path.write_text("stale")
            driver = self.stage(number)
            self.assertEqual([path.parent.stat().st_ino for path in records], inodes)
            self.assertFalse(any(path.exists() for path in records))
            self.assertEqual((driver.task / "observers.json").read_bytes(), readers)
            self.assertTrue((driver.task / "pools.dsn").is_file())
            self.assertEqual(len(list(root.parent.glob("task.restart-*"))), min(2, number))
            self.files.strip(driver)
            self.assertEqual(set(os.listdir(driver.task)), set(restart_files.DIAGNOSTICS))
            self.assertNotIn(driver.owner, (driver.task / "task.json").read_text())

    def test_partial_write_removed_but_existing_directory_is_left_alone(self):
        self.stage(0)
        self.files.strip(self.driver)
        real = task_files.write
        def fail(path, *args):
            real(path, *args)
            if path.name == "pools.dsn":
                raise OSError(errno.ENOSPC, "disk full")
        sibling = self.files.sibling(1)
        with patch.object(task_files, "write", side_effect=fail), self.assertRaises(OSError) as error:
            self.stage(1)
        self.assertEqual(restart_files.storage_failure(error.exception), "task_storage_full")
        self.files.discard(sibling)
        self.assertFalse(sibling.exists())
        sibling.mkdir()
        (sibling / "existing").touch()
        with self.assertRaises(FileExistsError):
            self.stage(1)
        self.files.discard(sibling)
        self.assertTrue((sibling / "existing").exists())

    def test_warning_only_for_removal_of_an_already_stripped_sibling(self):
        for number in range(3):
            self.files.strip(self.stage(number))
        with patch.object(Path, "rmdir", side_effect=OSError):
            driver = self.stage(3)
        self.assertTrue((driver.task / "pools.dsn").is_file())
        self.assertFalse((self.files.sibling(1) / "pools.dsn").exists())
        self.observer.record.assert_called_once_with("failure", "retired_directory_remaining", "cleanup")

    def test_input_or_health_directory_change_vetoes_reuse(self):
        self.stage(0)
        self.files.strip(self.driver)
        key = self.driver.inputs / "vault.key"
        original = key.read_bytes()
        key.write_bytes(b"b" * 64)
        with self.assertRaises(restart_files.Changed):
            self.stage(1)
        key.write_bytes(original)
        health = self.files.root / "watch-health"
        health.rename(self.files.root / "old")
        health.mkdir(mode=0o700)
        with self.assertRaises(restart_files.Changed):
            self.stage(1)

    def test_first_preflight_cannot_pin_a_later_source_version(self):
        self.driver.run_files = self.files
        self.driver.stage()
        key = self.driver.inputs / "routing.key"
        key.write_bytes(b"changed during compose")
        with self.assertRaises(restart_files.Changed):
            self.files.prepared(self.driver, {"services": self.driver.staged, "name": self.driver.project})

    def test_sampler_login_is_pinned_from_the_staged_bytes(self):
        self.driver.sampling = self.files.sampling = True
        inputs = self.driver.inputs
        (inputs / "expected-inventory.json").write_text("reviewed")
        login = inputs / "sampler.dsn"
        login.write_text("postgresql://pool_sampler@127.0.0.1/managed")
        self.driver.run_files = self.files
        self.driver.stage()
        login.write_text("postgresql://pool_sampler@127.0.0.1:5432/managed")
        with self.assertRaises(restart_files.Changed):
            self.files.prepared(self.driver, {"services": self.driver.staged, "name": self.driver.project})

    def test_replacement_checks_staged_bytes_even_if_source_is_restored(self):
        self.files.strip(self.stage(0))
        original = task_files.private
        sibling = self.files.sibling(1)
        def transient(path):
            if path.name == "routing.key" and sibling.exists():
                return b"transient"
            return original(path)
        with patch.object(task_files, "private", side_effect=transient), self.assertRaises(restart_files.Changed):
            self.stage(1)
        self.assertTrue(sibling.exists())
        self.assertFalse((sibling / "pools-routing.key").exists())
        self.files.discard(sibling)
        self.stage(1)

    def test_reviewed_inventory_must_match_the_last_active_copy(self):
        self.driver.sampling = self.files.sampling = True
        inputs = self.driver.inputs
        inventory = inputs / "expected-inventory.json"
        inventory.write_text("old")
        (inputs / "sampler.dsn").write_text("postgresql://pool_sampler@127.0.0.1/managed")
        first = self.stage(0)
        inventory.write_text("reviewed")
        (first.task / "inventory/expected.json").write_text("reviewed")
        self.files.strip(first)
        next_task = self.stage(1)
        (next_task.task / "inventory/expected.json").write_text("other")
        with self.assertRaises(restart_files.Changed):
            self.files.strip(next_task)
        self.assertFalse((next_task.task / "pools.dsn").exists())

    def test_replacement_cannot_redefine_the_inventory_during_preflight(self):
        self.driver.sampling = self.files.sampling = True
        inputs = self.driver.inputs
        inventory = inputs / "expected-inventory.json"
        inventory.write_text("reviewed")
        (inputs / "sampler.dsn").write_text("postgresql://pool_sampler@127.0.0.1/managed")
        self.files.strip(self.stage(0))
        read = restart_files.declaration

        def switched(task):
            # Both copies agree now but the previous writer never saw them.
            inventory.write_text("later")
            (task / "inventory/expected.json").write_text("later")
            return read(task)

        with patch.object(restart_files, "declaration", side_effect=switched), self.assertRaises(restart_files.Changed):
            self.stage(1)
        self.files.discard(self.files.sibling(1))
