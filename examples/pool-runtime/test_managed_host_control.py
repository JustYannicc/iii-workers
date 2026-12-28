"""Use real filesystem locks and a private directory. Docker is a stand-in."""
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from managed import docker_task, host_control as host, installed, launch, release, signals, task_files

FIRST = "managed-" + "a" * 24
NEXT = "managed-" + "b" * 24
CONTAINER = ("c" * 64 + " " + FIRST).encode()


class HostControl(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.control = self.root / "control"
        self.record = self.control / "control.json"
        self.lock = self.control / "host.lock"
        stack.enter_context(patch.object(host, "ADMIN", os.geteuid()))
        stack.enter_context(patch.object(host, "ROOT", self.control))
        self.command = stack.enter_context(patch.object(docker_task, "command", return_value=b""))
        stack.callback(os.umask, os.umask(0o077))

    def state(self):
        return json.loads(self.record.read_bytes())

    def blocked(self, reason="reconciliation"):
        prior = self.record.read_bytes()
        with self.assertRaisesRegex(host.Refused, reason), host.running(NEXT):
            self.fail("competing start")
        self.assertEqual(self.record.read_bytes(), prior)

    def test_lock_covers_clean_stop_and_manual_acknowledgment(self):
        with host.running(FIRST) as run:
            self.assertEqual(self.state()["state"], "active")
            self.assertEqual(self.state()["runSequence"], 1)
            self.assertEqual((run.run_sequence, run.launch_ordinal, run.recovered), (1, 0, 0))
            self.assertFalse((self.control / "operator").exists())
            self.blocked("host lock")
            with self.assertRaisesRegex(host.Refused, "host lock"):
                host.acknowledge(FIRST)
            run.stopped()
            self.blocked("host lock")
        self.assertEqual(self.state()["state"], "stopped")
        with host.running(NEXT) as run:
            self.assertEqual(self.state()["runSequence"], 2)
            self.assertEqual(self.state()["project"], NEXT)
            self.assertEqual(self.state()["launchOrdinal"], 0)
            run.stopped()
        for file in (self.lock, self.record):
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.control.stat().st_mode & 0o777, 0o700)

    def test_killed_supervisor_leaves_durable_active_record(self):
        script = """
import os, sys, signal
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from managed import host_control as host
host.ADMIN, host.ROOT = os.geteuid(), Path(sys.argv[2])
host.require_empty_host = lambda: None
with host.running(sys.argv[3]):
    print('locked', flush=True)
    signal.pause()
"""
        with subprocess.Popen([sys.executable, "-IBS", "-c", script, Path(__file__).resolve().parent,
                               self.control, FIRST], stdout=subprocess.PIPE) as child:
            try:
                self.assertTrue(select.select([child.stdout], [], [], 10)[0])
                self.assertEqual(child.stdout.readline(), b"locked\n")
                self.blocked("host lock")
            finally:
                child.kill()
                child.wait(timeout=5)
        self.assertEqual(self.state()["state"], "active")
        self.blocked()
        with self.assertRaises(host.Refused):
            host.acknowledge(NEXT)
        self.command.return_value = CONTAINER
        with self.assertRaises(host.Refused):
            host.acknowledge(FIRST)
        self.blocked()
        self.command.return_value = CONTAINER + b"-observers"
        host.acknowledge(FIRST)
        self.assertEqual(self.state()["state"], "stopped")
        with host.running(NEXT) as run:
            run.stopped()

    def test_leftover_or_unknown_container_state_never_permits_start(self):
        for answer in (CONTAINER, b"invalid output", subprocess.TimeoutExpired("docker", 5)):
            with self.subTest(answer=answer):
                self.command.side_effect = [answer]
                with self.assertRaises(host.Refused), host.running(FIRST):
                    self.fail("launched")
                self.assertEqual(self.state()["state"], "blocked")
                self.command.side_effect = None
                self.blocked()
                host.acknowledge(FIRST)

    def test_locked_refusal_is_visible_before_any_task_is_started(self):
        base = self.root / "base"
        base.touch()
        args = ["--base", str(base), "--pool", "example", "--inputs", str(self.root / "inputs"),
                "--task", str(self.root / "task")]
        for reply, expected in ((CONTAINER, "host_not_empty"), (b"invalid", "host_state_unverified"),
                                (subprocess.TimeoutExpired("docker", 5), "host_state_unverified")):
            with self.subTest(expected=expected), patch.dict(os.environ, POOLS_IMAGE="synthetic"), \
                    patch.object(launch.signal, "signal"), patch.object(launch, "supervise") as supervise:
                self.command.side_effect = [reply]
                with self.assertRaises(SystemExit):
                    launch.main(args)
                supervise.assert_not_called()
                value, status = signals.check_host(self.control / "operator")
                self.assertEqual((status, value["lifecycle"]), (0, "blocked"))
                self.assertEqual([row["cause"] for row in value["history"]],
                                 ["checking", expected, "task_blocked"])
                self.assertNotIn(FIRST, json.dumps(value))
                self.command.side_effect = None
                host.acknowledge(self.state()["project"])

    def test_failed_cleanup_or_missing_exit_confirmation_stays_blocked(self):
        with self.assertRaises(host.Refused), host.running(FIRST) as run:
            self.command.return_value = CONTAINER
            run.stopped()
        self.command.return_value = b""
        self.blocked()
        host.acknowledge(FIRST)
        with host.running(NEXT):
            pass
        self.assertEqual(self.state()["state"], "blocked")
        self.blocked()

    def test_failed_persistence_never_starts_or_erases_active_proof(self):
        with patch.object(os, "replace", side_effect=OSError), self.assertRaises(OSError), host.running(FIRST):
            self.fail("launched")
        self.command.assert_not_called()
        self.assertFalse(self.record.exists())
        self.assertEqual(list(self.control.iterdir()), [])
        # Nothing could start without a record, so the next start is still the first.
        with host.running(NEXT) as run:
            self.assertEqual(run.run_sequence, 1)
            host.engine_starting()
            run.stopped()
        self.record.unlink()
        with self.assertRaises(ValueError), host.running(NEXT):
            self.fail("missing durable record")

    def test_failure_writing_terminal_state_keeps_active_proof(self):
        with self.assertRaises(OSError), patch.object(os, "replace", wraps=os.replace) as replace:
            with host.running(FIRST) as run:
                run.stopped()
                replace.side_effect = OSError
        self.assertEqual(self.state()["state"], "active")
        self.blocked()

    def test_untrusted_paths_and_records_refuse(self):
        with host.running(FIRST) as run:
            run.stopped()
        original = self.record.read_bytes()
        for data in (b"{}", b"x" * 4097, b'{"state":"stopped",' + original[1:],
                     original.replace(b'"runSequence":1', b'"runSequence":true'),
                     original.replace(b'"stopped"', b'"unknown"')):
            self.record.write_bytes(data)
            with self.assertRaises(ValueError), host.running(NEXT):
                self.fail("bad record")
        self.record.write_bytes(original)
        for entry in (self.lock, self.record, self.control):
            backup = self.root / "saved"
            entry.rename(backup)
            entry.symlink_to(backup)
            with self.assertRaises((OSError, ValueError)), host.running(NEXT):
                self.fail("symlink followed")
            entry.unlink()
            backup.rename(entry)
            original_mode = entry.stat().st_mode
            entry.chmod(0o777)
            with self.assertRaises(ValueError), host.running(NEXT):
                self.fail("open permissions")
            entry.chmod(original_mode)
        os.link(self.record, self.root / "hardlink")
        with self.assertRaises(ValueError), host.running(NEXT):
            self.fail("linked record")

    def test_both_entry_points_lock_through_cleanup(self):
        base = self.root / "base"
        base.touch()
        args = ["--pool", "example", "--task", str(self.root / "task"), "--inputs", str(self.root / "inputs")]
        direct = ["--base", str(base), *args]
        packaged = ["installed.py", "start", "--engine", "engine", "--limits", "limits",
                    "--origin", "https://example.org", *args]
        images = dict.fromkeys(installed.SERVICES, "example.invalid/image@sha256:" + "1" * 64)

        def competing(*_):
            self.assertEqual(self.state()["state"], "active")
            with self.assertRaisesRegex(SystemExit, "host lock"):
                launch.main(direct)
            with self.assertRaisesRegex(SystemExit, "host lock"):
                installed.main()
            return 0

        with patch.object(sys, "argv", packaged), patch.object(launch.signal, "signal"), \
                patch.dict(os.environ, POOLS_IMAGE=images["pools"]), redirect_stdout(StringIO()), \
                patch.object(installed, "read_json", return_value={"images": images, "backend": "test", "engineTracePolicy": "off-v1"}), \
                patch.object(installed, "base", return_value={"services": {}}), \
                patch.object(installed.office_lock, "refusal", return_value=None), \
                patch.object(subprocess, "check_output", return_value=b"v26.15.0"), \
                patch.object(launch, "supervise", side_effect=competing) as supervise, \
                patch.object(docker_task.DockerTask, "cleanup", side_effect=competing) as cleanup:
            self.assertEqual(launch.main(direct), 0)
            self.assertEqual(installed.main(), 0)
            self.assertEqual(supervise.call_count, 2)
            self.assertEqual(cleanup.call_count, 2)
            cleanup.side_effect = RuntimeError("sensitive")
            with self.assertRaisesRegex(SystemExit, "Task cleanup failed"):
                launch.main(direct)
            self.blocked()
            host.acknowledge(self.state()["project"])
            cleanup.side_effect = None
            supervise.side_effect = None
            supervise.return_value = 1
            with redirect_stderr(StringIO()):
                self.assertEqual(installed.main(), 1)
            self.blocked()

    def test_release_includes_control_and_binds_cannot_expose_it(self):
        self.assertIn("host_control.py", release.HOST_FILES)
        self.control.mkdir()
        alias = self.root / "alias"
        alias.symlink_to(self.control)
        for source in (self.root, self.control, alias / "control.json"):
            self.assertFalse(host.outside_control(source))
            with self.assertRaises(ValueError):
                task_files.check_storage({"services": {"engine": {
                    "volumes": [task_files.bind(source, "/example")]}}})

    def test_named_driver_bind_and_external_volumes_are_refused(self):
        volumes = [{"type": "volume", "source": "extra", "target": "/example"}]
        plan = {"services": {"engine": {"volumes": volumes}},
                "volumes": {"extra": {"driver": "local", "driver_opts": {
                    "type": "none", "o": "bind", "device": str(self.control)}}}}
        with self.assertRaises(ValueError):
            task_files.check_storage(plan)
        plan["volumes"]["extra"] = {"external": True}
        with self.assertRaises(ValueError):
            task_files.check_storage(plan)
        volumes[:] = [{"type": "tmpfs", "target": "/tmp"},
                      task_files.bind(self.root / "state", "/data")]
        plan["services"]["proxy"] = {"volumes": [
            {"type": "volume", "source": "inbound", "target": "/run/pool/in"}]}
        task_files.check_storage(plan)
