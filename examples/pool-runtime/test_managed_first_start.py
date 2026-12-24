"""A first start that failed must be repeatable. A directory an engine used must never look new."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

from managed import docker_task, host_control as host, start_help, trace_policy as policy
from managed.supervision import Attempt

PROJECT = "managed-" + "a" * 24
IMAGE = "example.invalid/test@sha256:" + "1" * 64


class Killed(BaseException):
    """Leaves files exactly as a kill at this point would. No handler may catch it."""


class FirstStart(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.engine = self.root / "engine"
        self.engine.mkdir(mode=0o700)
        for name in ("config", "state", "data"):
            (self.engine / name).mkdir(mode=0o700)
        self.file = self.engine / "config" / policy.FILE
        self.used = self.engine / policy.USED
        self.control = self.root / "control"
        self.output = stack.enter_context(redirect_stdout(StringIO()))
        stack.enter_context(patch.dict(policy.UID, engine=os.geteuid()))
        stack.enter_context(patch.object(host, "ADMIN", os.geteuid()))
        stack.enter_context(patch.object(host, "ROOT", self.control))
        stack.enter_context(patch.object(host, "require_empty_host"))

    def start(self, step=None, **options):
        """One explicit start on this host, acknowledged afterwards as the guide says."""
        try:
            with host.running(PROJECT) as run:
                if step:
                    step()
                settings = policy.InstalledPolicy(self.engine, **options).prepare(run.attempt, Mock(failed=False))
                host.engine_starting()
                return settings
        finally:
            host.acknowledge(PROJECT)

    def sequence(self):
        return json.loads((self.control / "control.json").read_bytes())["runSequence"]

    def boot(self):
        # engine_start.py creates this directory before it executes iii.
        (self.engine / "state/worker-state").mkdir(exist_ok=True)
        (self.engine / "config/other.yaml").write_text("id: other\nvalue: {}\n")

    def refused(self, error=ValueError):
        before = sorted((path, path.is_file() and path.read_bytes()) for path in self.engine.rglob("*"))
        with self.assertRaises(error):
            self.start()
        self.assertEqual(before, sorted((path, path.is_file() and path.read_bytes())
                                        for path in self.engine.rglob("*")))

    def test_failures_before_the_settings_leave_a_repeatable_start(self):
        for _ in range(3):
            with self.assertRaises(subprocess.CalledProcessError):
                self.start(Mock(side_effect=subprocess.CalledProcessError(1, "database check")))
            self.assertFalse(self.file.exists())
            self.assertFalse(self.used.exists())
        self.assertEqual(self.start(), policy.DEFAULTS)
        self.assertEqual(self.sequence(), 4)
        self.assertFalse((self.control / host.UNUSED).exists())
        self.assertIn("New engine directory", self.output.getvalue())
        self.assertEqual((self.used.stat().st_mode & 0o777, self.used.stat().st_uid), (0o600, os.geteuid()))

    def test_failures_after_the_settings_repeat_with_the_same_settings(self):
        self.start()
        self.assertEqual(self.start(), policy.DEFAULTS)
        self.boot()
        self.assertEqual(self.start(), policy.DEFAULTS)
        self.assertEqual(self.output.getvalue().count("New engine directory"), 1)

    def test_new_directory_on_a_host_that_ran_another_pool(self):
        self.start()
        self.boot()
        self.engine = self.root / "second"
        for name in ("config", "state", "data"):
            (self.engine / name).mkdir(mode=0o700, parents=True)
        self.refused(policy.SettingsMissing)
        self.assertEqual(self.start(new_engine=True), policy.DEFAULTS)
        # The word covers a new directory only.
        self.boot()
        (self.engine / "config" / policy.FILE).unlink()
        with self.assertRaises(policy.SettingsMissing):
            self.start(new_engine=True)

    def test_used_pool_with_unmounted_storage_is_refused(self):
        self.start()
        self.boot()
        self.engine.rename(self.root / "elsewhere")
        for name in ("config", "state", "data"):
            (self.engine / name).mkdir(mode=0o700, parents=True)
        self.refused(policy.SettingsMissing)

    def test_host_used_by_an_earlier_release_has_no_proof(self):
        with self.assertRaises(OSError):
            self.start(Mock(side_effect=OSError))
        path = self.control / "control.json"
        # Two runs of a release that knows nothing of the note.
        self.earlier_release(path, 3)
        for _ in range(2):
            self.refused(policy.SettingsMissing)
        self.assertFalse((self.control / host.UNUSED).exists())

    @staticmethod
    def earlier_release(record, run):
        """Its engine ran and its storage is not mounted now, so only the record tells."""
        record.write_text(json.dumps({"version": 1, "state": "stopped", "project": "managed-" + "e" * 24,
                                      "runSequence": run, "launchOrdinal": 0, "launches": 0, "recovered": 0}))
        record.chmod(0o600)

    def test_earlier_release_in_the_gap_between_note_and_record(self):
        with self.assertRaises(OSError):
            self.start(Mock(side_effect=OSError))
        real, writes = host.replace, []

        def full(directory, name, text):
            writes.append(name)
            if name == host.CONTROL:
                raise OSError
            real(directory, name, text)

        with patch.object(host, "replace", side_effect=full), self.assertRaises(OSError), host.running(PROJECT):
            self.fail("launched")
        self.assertEqual(writes, [host.UNUSED, host.CONTROL])
        self.earlier_release(self.control / "control.json", 2)
        self.refused(policy.SettingsMissing)

    def test_earlier_release_after_a_kill_before_the_first_lock(self):
        real = os.open

        def kill(path, flags, *args, **kwargs):
            if path == "host.lock" and flags & os.O_CREAT:
                raise Killed
            return real(path, flags, *args, **kwargs)

        with patch.object(os, "open", side_effect=kill), self.assertRaises(Killed), host.running(PROJECT):
            self.fail("launched")
        self.assertTrue((self.control / host.UNUSED).exists())
        (self.control / "host.lock").touch(mode=0o600)
        self.earlier_release(self.control / "control.json", 1)
        self.refused(policy.SettingsMissing)

    def test_second_starter_cannot_write_the_first_note(self):
        real, refused = host.replace, []

        def compete(directory, name, text):
            # A second starter arrives at each write, the very first note included.
            with self.assertRaisesRegex(host.Refused, "host lock"), host.running("managed-" + "b" * 24):
                self.fail("competing start")
            refused.append(name)
            real(directory, name, text)

        with patch.object(host, "replace", side_effect=compete), host.running(PROJECT) as run:
            self.assertTrue(host.engine_unused(1))
            run.stopped()
        self.assertEqual(refused[:3], [host.UNUSED, host.UNUSED, host.CONTROL])

    def test_engine_killed_while_rewriting_its_settings(self):
        self.start()
        self.boot()
        left = self.engine / "config" / (policy.FILE + ".tmp")
        left.write_text("id: iii-obs")
        self.assertEqual(self.start(), policy.DEFAULTS)
        self.assertFalse(left.exists())
        left.symlink_to(self.file)
        self.refused()
        left.unlink()
        # Without the complete file the leftover proves nothing.
        self.file.rename(left)
        self.refused(policy.SettingsMissing)

    def test_kill_at_each_write_still_permits_the_next_start(self):
        proof = patch.object(host, "engine_unused", return_value=True)
        proof.start()
        self.addCleanup(proof.stop)
        # Each target is one durable step of preparing the settings, in order.
        for name, after in (("fsync", 1), ("link", 0), ("unlink", 0), ("fsync", 2), ("fsync", 3)):
            with self.subTest(step=name, after=after):
                for path in (self.engine / "config").iterdir():
                    path.unlink()
                self.used.unlink(missing_ok=True)
                real, calls = getattr(os, name), []

                def kill(*args, **kwargs):
                    calls.append(1)
                    if len(calls) > after:
                        raise Killed
                    return real(*args, **kwargs)

                # A killed process runs no finally block, so keep the temporary file.
                removal = patch.object(os, "unlink", side_effect=Killed)
                with self.assertRaises(Killed), removal, patch.object(policy.os, name, side_effect=kill):
                    policy.InstalledPolicy(self.engine).prepare(Attempt(1, 0), Mock(failed=False))
                self.assertEqual(self.start(), policy.DEFAULTS)
                self.assertEqual(list((self.engine / "config").iterdir()), [self.file])
                self.assertEqual(self.file.stat().st_nlink, 1)

    def test_used_directory_without_its_settings_is_refused(self):
        self.start()
        self.boot()
        self.file.unlink()
        self.refused(policy.SettingsMissing)
        # Even with every trace of the engine gone, the installer's own mark remains.
        (self.engine / "config/other.yaml").unlink()
        (self.engine / "state/worker-state").rmdir()
        self.refused(policy.SettingsMissing)

    def test_unmarked_directory_with_any_engine_file_is_refused(self):
        (self.engine / "data/observability/traces").mkdir(parents=True)
        for name in ("config/other", "state/worker-state", "state/events",
                     "data/observability/traces/traces.sqlite3"):
            path = self.engine / name
            path.mkdir()
            with self.subTest(name=name):
                self.refused(policy.SettingsMissing)
            path.rmdir()
        # What a new pool may hold already: backend records, a joined network, a fresh volume.
        (self.engine / "state/records.json").write_text("{}")
        for name in ("tailscale-egress", "lost+found"):
            (self.engine / "data" / name).mkdir()
        self.assertEqual(self.start(), policy.DEFAULTS)

    def test_changed_settings_are_refused_after_a_failed_first_start(self):
        self.start()
        for change in ({"sampling_ratio": 1}, {"live_spans": True}, {"trace_storage": {"enabled": True}}):
            entry = json.loads(self.file.read_bytes())
            self.file.write_text(json.dumps({**entry, "value": {**policy.DEFAULTS, **change}}))
            with self.subTest(change=change):
                self.refused()
            self.file.write_text(json.dumps(entry))

    def test_replacement_and_upgrade_never_create_settings(self):
        for launch, attempt in ((policy.InstalledPolicy(self.engine), Attempt(1, 1, "187ac740-7fd0-42c1-b902-4d4aee286c1f", 7)),
                                (policy.InstalledPolicy(self.engine, lambda: True), Attempt(2, 0)),
                                (policy.InstalledPolicy(self.engine, lambda: True), Attempt(1, 0))):
            with self.assertRaises(ValueError):
                launch.prepare(attempt, Mock(failed=False))
            self.assertEqual(list((self.engine / "config").iterdir()), [])

    def test_kill_or_full_disk_at_each_write_of_the_host_record(self):
        real = os.replace
        for error in (OSError, Killed):
            for run in (1, 2):
                for step in range(3 if run == 1 else 2):
                    with self.subTest(error=error, run=run, step=step), tempfile.TemporaryDirectory() as folder, \
                            patch.object(host, "ROOT", Path(folder).resolve() / "control"):
                        if run == 2:
                            with host.running("managed-" + "b" * 24) as previous:
                                previous.stopped()
                        writes = [real] * step + [Mock(side_effect=error)]
                        with patch.object(os, "replace", side_effect=lambda *a, **k: writes.pop(0)(*a, **k)), \
                                self.assertRaises(error), host.running(PROJECT):
                            self.fail("launched")
                        with host.running(PROJECT) as current:
                            self.assertEqual(current.run_sequence, run)
                            self.assertTrue(host.engine_unused(run))
                            current.stopped()

    def test_lost_record_is_refused(self):
        with host.running(PROJECT) as run:
            run.stopped()
        record = self.control / "control.json"
        saved = record.read_bytes()
        # The observer creates this directory after the first durable record.
        (self.control / "operator").mkdir()
        for lost in ((record,), (record, self.control / "host.lock")):
            for path in lost:
                path.unlink()
            with self.assertRaises((OSError, ValueError)), host.running(PROJECT):
                self.fail("lost record")
            record.write_bytes(saved)
            record.chmod(0o600)
        (self.control / "operator").rmdir()
        host_lock = self.control / "host.lock"
        host_lock.touch(mode=0o600)
        host.engine_starting()
        record.unlink()
        with self.assertRaises(ValueError), host.running(PROJECT):
            self.fail("lost record after an engine")

    def test_damaged_proof_is_refused(self):
        with host.running(PROJECT) as run:
            run.stopped()
        proof = self.control / host.UNUSED
        for data in ("", "1", "0 - -", "1 - - ", "9" * 17 + " - -", "1 - other"):
            proof.write_text(data)
            with self.assertRaises(ValueError), host.running(PROJECT):
                self.fail("damaged proof")
        proof.write_text("1 - " + PROJECT)
        proof.chmod(0o644)
        with self.assertRaises(ValueError), host.running(PROJECT):
            self.fail("open permissions")


class StartHelp(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        with patch.dict(os.environ, POOLS_IMAGE=IMAGE):
            self.driver = docker_task.DockerTask(self.root / "base.json", self.root, self.root / "task", "example", 90000)
        self.driver.supervision = Attempt(1, 0)

    def test_database_message_separates_an_unreachable_host_from_a_refused_login(self):
        login = self.root / "writer.dsn"
        with socket.create_server(("127.0.0.1", 0)) as server:
            login.write_text(f"postgresql://pool_writer:hidden@127.0.0.1:{server.getsockname()[1]}/managed")
            login.chmod(0o600)
            answered = start_help.database(login, 2)
        unreachable = start_help.database(login, 2)
        self.assertIn("The database host answers", answered)
        self.assertIn("Cannot connect to the database host", unreachable)
        self.assertNotIn("hidden", answered + unreachable)

    def test_service_message_names_a_missing_image_and_a_busy_port(self):
        with socket.create_server(("127.0.0.1", 0)) as server:
            port = server.getsockname()[1]
            self.driver.base.write_text(json.dumps({"services": {"engine": {"image": IMAGE, "ports": [
                {"host_ip": "127.0.0.1", "published": port, "target": 8317, "protocol": "tcp"}]}}}))
            for docker, expected in (([subprocess.CalledProcessError(1, "docker"), b"28"], "image for engine"),
                                     ([b"sha256:1"], f"Port {port} on 127.0.0.1 is already in use")):
                errors = StringIO()
                with patch.object(self.driver, "docker", side_effect=docker), redirect_stderr(errors), \
                        patch.object(self.driver, "dc", side_effect=subprocess.CalledProcessError(1, "up")), \
                        self.assertRaises(subprocess.CalledProcessError):
                    self.driver.start("engine")
                self.assertIn(expected, errors.getvalue())
                self.assertEqual(self.driver.failure_cause, "service_start_failed")

    def test_replacement_or_requested_stop_gets_no_diagnosis(self):
        self.driver.base.write_text(json.dumps({"services": {"engine": {"image": IMAGE}}}))
        stopping = Mock()
        for attempt, stop in ((Attempt(1, 1, "187ac740-7fd0-42c1-b902-4d4aee286c1f", 7), None), (Attempt(1, 0), stopping)):
            self.driver.supervision, self.driver.probe_stop = attempt, stop
            with patch.object(start_help, "service") as diagnosis, \
                    patch.object(self.driver, "dc", side_effect=subprocess.CalledProcessError(1, "up")), \
                    self.assertRaises(subprocess.CalledProcessError):
                self.driver.start("engine")
            diagnosis.assert_not_called()

    def test_replacement_preflight_never_probes_the_database(self):
        plan = json.dumps({"name": self.driver.project, "services": {"pools": {"environment": {}}}}).encode()
        for attempt, probes in ((Attempt(1, 0), 1), (Attempt(1, 1, "187ac740-7fd0-42c1-b902-4d4aee286c1f", 7), 0)):
            self.driver.supervision = attempt
            self.driver.staged = {"pools": {"environment": {"LEDGER_ZONE": "UTC"}}}
            with ExitStack() as stack:
                for name in ("check_worker_modes", "check_children", "validate_report_zone", "check_plan"):
                    stack.enter_context(patch.object(docker_task, name))
                stack.enter_context(patch.object(self.driver, "dc", side_effect=[plan, b""]))
                stack.enter_context(patch.object(self.driver, "setup", side_effect=subprocess.CalledProcessError(1, "node")))
                stack.enter_context(redirect_stderr(StringIO()))
                probe = stack.enter_context(patch.object(start_help, "database", return_value=None))
                with self.assertRaises(subprocess.CalledProcessError):
                    self.driver.preflight()
            self.assertEqual(self.driver.failure_cause, "audit_check_failed")
            self.assertEqual(probe.call_count, probes)

    def test_existing_task_directory_is_named(self):
        inputs = self.root / "inputs"
        inputs.mkdir(mode=0o700)
        (inputs / "watch-alias.key").write_bytes(b"synthetic")
        self.driver.inputs = inputs
        self.driver.task.mkdir()
        errors = StringIO()
        with redirect_stderr(errors), self.assertRaises(FileExistsError):
            self.driver.preflight()
        self.assertIn("The task directory already exists. Choose a new path.", errors.getvalue())

    def test_missing_settings_are_not_reported_as_changed(self):
        for error, expected in ((policy.SettingsMissing(), "settings are missing"), (ValueError(), "trace policy refused")):
            errors = StringIO()
            with redirect_stderr(errors):
                start_help.trace_policy(error)
            self.assertIn(expected, errors.getvalue())


if __name__ == "__main__":
    unittest.main()
