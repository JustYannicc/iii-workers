"""Observe a real watchdog exit and a wrapper stop with no service logs."""
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from managed import host_schema, run_socket, signals, supervision
from managed.tests.release_linux.host_observer import writer_stop_detail


class TerminalEvidence(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name).resolve()
        self.health = self.root / "health"
        self.health.mkdir(mode=0o700)
        self.attempt = supervision.Attempt(9, 0)
        handoff = self.root / "supervision.json"
        handoff.write_bytes(self.attempt.encode())
        handoff.chmod(0o400)
        self.env = {"POOL_SUPERVISION_FILE": str(handoff),
                    "POOLS_OPERATOR_HEALTH": str(self.health / "operator.json")}
        self.marker = self.health / "stop.json"

    def test_deadline_is_published_before_a_real_watchdog_exit_without_a_fault(self):
        worker = Path(__file__).resolve().parents[2] / "workers/pools"
        result = subprocess.run(["node", "tests/signal-exit.ts", "declared-deadline"],
                                cwd=worker, env={**self.env, "PATH": os.environ["PATH"]},
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=12, check=False)
        self.assertEqual(result.returncode, 82)
        raw = json.loads((self.health / "operator.json").read_bytes())
        self.assertIsNone(raw["firstFault"])
        self.assertFalse(raw["stopRequested"])
        self.assertEqual((raw["runSequence"], raw["launchOrdinal"], raw["generation"]), (9, 0, 7))
        self.assertIn("freshnessDeadlineAt", raw)
        declared = raw["freshnessDeadlineAt"]
        self.assertIs(type(declared), int)
        self.assertLess(raw["checkedAt"], declared)
        self.assertLessEqual(declared - raw["checkedAt"], 2_001)
        value, code = signals.check_writer(self.health, expected_uid=os.geteuid(), now_ms=declared)
        self.assertEqual(code, 0)
        self.assertEqual(value["freshnessDeadlineAt"], declared)
        self.assertEqual(value["firstFault"], "first_fault_unknown")

    def launch(self, code, *, received=signal.SIGTERM, after_exit=False, write_failed=False):
        handlers = {}

        class Process:
            status = None

            def poll(self):
                return self.status

        process = Process()
        forwarded = []

        def observe(_seconds):
            if after_exit or received is None:
                process.status = code
            if received is not None:
                handlers[received](received, None)

        def stop(writer, _seconds, _deadline):
            if received is not None and not write_failed:
                self.assert_marker()
            forwarded.append(True)
            writer.status = code
            return code == 0

        with (patch.object(run_socket.socket_access, "prepare"),
              patch.object(run_socket.socket_access, "publish"),
              patch.object(run_socket.socket_access, "check_side"),
              patch.object(run_socket, "stop", stop)):
            result = run_socket.launch("pools", self.env, spawn=lambda *a, **kw: process,
                                       register=handlers.__setitem__, sleeper=observe)
        self.assertEqual(bool(forwarded), received is not None and not after_exit)
        return result

    def assert_marker(self):
        self.assertEqual(self.marker.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(self.marker.read_bytes()),
                         {"version": 1, "runSequence": 9, "launchOrdinal": 0, "stopRequested": True})

    def test_direct_stop_after_child_exit_never_forwards_a_restartable_code(self):
        for sig in (signal.SIGTERM, signal.SIGINT):
            for code in (81, 82):
                with self.subTest(sig=sig, code=code):
                    self.assertEqual(self.launch(code, received=sig, after_exit=True), 84)
                    self.assert_marker()
                    self.marker.unlink()

    def test_wrapper_stop_and_declared_deadline_are_distinct_from_writer_faults(self):
        self.assertEqual(host_schema.WRITER_EXITS[84], "task_stop_requested")
        self.assertIn("freshness_deadline_declared", host_schema.TRIGGERS)
        self.assertNotIn("freshness_deadline_declared", signals.FAULT_CODES)

    def test_packaged_wrapper_marks_a_real_term_before_forwarding(self):
        # Use the image layout and real entrypoint. Only the socket checks
        # and the child are stand-ins. The child sees the marker on TERM.
        pool = self.root / "pool"
        pool.mkdir()
        shutil.copyfile(run_socket.__file__, pool / "run_socket.py")
        shutil.copyfile(run_socket.supervisor_path, self.root / "supervise.py")
        (pool / "socket_access.py").write_text("""
def prepare(role): pass
def check_side(*args): pass
def publish(*args, **kwargs): pass
""")
        child = pool / "node"
        child.write_text(f"""#!{sys.executable}
import os, signal
from pathlib import Path
signal.alarm(5)
signal.pthread_sigmask(signal.SIG_BLOCK, {{signal.SIGTERM}})
os.kill(os.getppid(), signal.SIGTERM)
signal.sigwait({{signal.SIGTERM}})
marker = Path(os.environ["POOLS_OPERATOR_HEALTH"]).with_name("stop.json")
raise SystemExit(82 if marker.is_file() else 1)
""")
        child.chmod(0o700)
        result = subprocess.run([sys.executable, "-IBS", pool / "run_socket.py", "pools"],
                                env={**self.env, "PATH": str(pool)}, capture_output=True, timeout=12)
        self.assertEqual((result.returncode, result.stdout, result.stderr), (84, b"", b""))
        self.assert_marker()

    def test_a_stop_observed_while_reaping_the_writer_vetoes_a_watchdog_exit(self):
        handlers = {}

        class Exited:
            notified = False

            def poll(self):
                if not self.notified:
                    self.notified = True
                    handlers[signal.SIGTERM](signal.SIGTERM, None)
                return 82

        with (patch.object(run_socket.socket_access, "prepare"),
              patch.object(run_socket.socket_access, "publish"),
              patch.object(run_socket.socket_access, "check_side")):
            result = run_socket.launch("pools", self.env, spawn=lambda *a, **kw: Exited(),
                                       register=handlers.__setitem__)
        self.assertEqual(result, 84)
        self.assert_marker()

    def test_stop_while_polling_a_clean_exit_preserves_zero(self):
        self.assertEqual(self.launch(0, after_exit=True), 0)
        self.assert_marker()

    def test_unsafe_handoff_or_failed_sync_leaves_no_marker_and_still_forwards(self):
        handoff = Path(self.env["POOL_SUPERVISION_FILE"])
        with patch.object(run_socket.os, "fsync", side_effect=OSError):
            self.assertEqual(self.launch(82, write_failed=True), 84)
        self.assertFalse(self.marker.exists())
        self.assertEqual(self.detail(), "marker_recorded=no child_exit=82 firstFault=unknown")
        handoff.chmod(0o600)
        self.assertEqual(self.launch(0, write_failed=True), 84)
        self.assertFalse(self.marker.exists())

    def detail(self, sequence=9, ordinal=0, generation=7):
        return writer_stop_detail(self.health, sequence, ordinal, generation, expected_uid=os.geteuid())

    def test_stop_evidence_is_private_and_specific_to_the_launch(self):
        snapshot = {"version": 1, "source": "writer", "runSequence": 9, "launchOrdinal": 0,
                    "generation": 7, "startedAt": 1, "checkedAt": 2, "sequence": 1,
                    "firstFault": {"code": "lease_lost", "at": 2}, "stopRequested": True, "rows": []}
        path = self.health / "operator.json"
        path.write_text(json.dumps(snapshot))
        path.chmod(0o600)
        self.assertEqual(self.launch(81), 84)
        self.assertEqual(self.detail(), "marker_recorded=yes child_exit=81 firstFault=lease_lost")
        unknown = "marker_recorded=unknown child_exit=unknown firstFault=unknown"
        self.assertEqual(self.detail(sequence=10), unknown)
        self.assertEqual(self.detail(ordinal=1), unknown)
        self.assertEqual(self.detail(generation=8), "marker_recorded=yes child_exit=81 firstFault=unknown")
        snapshot["firstFault"] = None
        path.write_text(json.dumps(snapshot))
        self.assertEqual(self.launch(82), 84)
        self.assertEqual(self.detail(), "marker_recorded=yes child_exit=82 firstFault=none")
        snapshot["firstFault"] = {"code": "private", "at": 2}
        path.write_text(json.dumps(snapshot))
        result = self.health / "stop-result.json"
        result.write_text(json.dumps({**json.loads(result.read_bytes()), "childExit": "private"}))
        self.assertEqual(self.detail(), unknown)
        result.unlink()
        result.mkdir()
        self.assertEqual(self.launch(0), 0)
        self.assert_marker()

    def test_no_signal_does_not_claim_a_stop(self):
        self.assertEqual(self.launch(82, received=None), 82)
        self.assertFalse(self.marker.exists())

    def test_verified_clean_exit_and_nonrestartable_statuses_survive_a_stop(self):
        for code in (0, 72, 83, 130):
            with self.subTest(code=code):
                self.assertEqual(self.launch(code), code)
                self.assert_marker()
                self.marker.unlink()

    def test_failed_marker_still_forwards_the_stop_and_forces_a_veto(self):
        self.health.rmdir()
        for code in (0, 81, 82, 83, 130):
            with self.subTest(code=code):
                self.assertEqual(self.launch(code, write_failed=True), 84)

    def test_the_marker_precedes_forwarding_and_survives_a_killed_writer(self):
        handlers = {}
        command = [sys.executable, "-IBS", "-c", "import signal; signal.pause()"]
        child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL)

        def terminate():
            self.assert_marker()
            child.kill()

        def notify(_seconds):
            handlers[signal.SIGTERM](signal.SIGTERM, None)

        try:
            with (patch.object(run_socket.socket_access, "prepare"),
                  patch.object(run_socket.socket_access, "publish"),
                  patch.object(run_socket.socket_access, "check_side"),
                  patch.object(child, "terminate", terminate)):
                status = run_socket.launch("pools", self.env, spawn=lambda *a, **kw: child,
                                           register=handlers.__setitem__, sleeper=notify)
            self.assertNotEqual(status, 0)
            self.assertEqual(child.returncode, -signal.SIGKILL)
            self.assert_marker()
        finally:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)

    def test_the_stop_veto_lasts_for_one_run_including_later_attempts(self):
        def veto(attempt):
            return signals.task_stop_requested(self.health, attempt, expected_uid=os.geteuid())

        self.assertFalse(veto(self.attempt))
        self.assertIsNone(signals.read_stop_marker(self.health, expected_uid=os.geteuid()))
        self.assertEqual(self.launch(0), 0)
        self.assertTrue(veto(self.attempt))
        self.assertEqual(signals.read_stop_marker(self.health, expected_uid=os.geteuid()),
                         json.loads(self.marker.read_bytes()))
        following = supervision.Attempt(9, 1, "9a448415-fa80-4313-b2e0-bf05b93f363a", 7)
        self.assertTrue(veto(following))
        self.assertFalse(veto(supervision.Attempt(10, 0)))
        self.assertTrue(veto(supervision.Attempt(8, 0)))
        self.marker.chmod(0o644)
        self.assertTrue(veto(supervision.Attempt(10, 0)))
        self.marker.chmod(0o600)
        for data in (b"{", b"{}", b'{"version":1,"runSequence":8,"launchOrdinal":0,"stopRequested":false}',
                     b'{"version":1,"runSequence":8,"launchOrdinal":0,"stopRequested":true,"note":"private"}'):
            self.marker.write_bytes(data)
            self.assertTrue(veto(self.attempt))
        self.marker.unlink()
        self.marker.symlink_to(self.root / "absent")
        self.assertTrue(veto(self.attempt))
        self.marker.unlink()
        (self.health / "stop-result.json").unlink()
        self.health.rmdir()
        self.assertTrue(veto(self.attempt))
