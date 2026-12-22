"""Verify fixed host evidence comes from the check that actually refused."""
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO
from typing import Optional
from unittest.mock import patch

from managed import docker_task, run_socket, supervision

IMAGE = "example@sha256:" + "a" * 64


class Process:
    def __init__(self, code: Optional[int]):
        self.returncode = code

    def poll(self):
        return self.returncode


class ManagedHostProbes(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.inputs = self.root / "inputs"
        self.inputs.mkdir(mode=0o700)
        alias = self.inputs / "watch-alias.key"
        alias.write_bytes(b"synthetic")
        alias.chmod(0o600)
        self.task = self.root / "task"
        with patch.dict(os.environ, POOLS_IMAGE=IMAGE):
            self.driver = docker_task.DockerTask(
                self.root / "base.json", self.inputs, self.task, "example", 90_000
            )

    def preflight_failure(self):
        with redirect_stderr(StringIO()):
            with self.assertRaises((OSError, ValueError, subprocess.SubprocessError)):
                self.driver.preflight()

    def test_private_pool_refusal_has_a_fixed_cause(self):
        self.driver.pool = "bad pool"
        self.preflight_failure()
        self.assertEqual(self.driver.failure_cause, "pool_invalid")
        self.assertEqual(self.driver.failure_service, "pools")

    def test_symlink_parent_is_identified_at_the_canonical_path_check(self):
        target = self.root / "real"
        target.mkdir()
        link = self.root / "linked"
        link.symlink_to(target, target_is_directory=True)
        self.driver.task = link / "task"
        self.preflight_failure()
        self.assertEqual(self.driver.failure_cause, "symlink_parent")
        self.assertIsNone(self.driver.failure_service)

    def test_existing_task_directory_is_not_relabelled_as_missing_input(self):
        self.task.mkdir()
        self.preflight_failure()
        self.assertEqual(self.driver.failure_cause, "task_not_fresh")

    def test_proxy_probe_keeps_its_failed_check_and_clears_after_recovery(self):
        self.driver.started["proxy"] = "container"
        with patch.object(
            self.driver, "docker", side_effect=subprocess.CalledProcessError(1, "check")
        ):
            self.assertFalse(self.driver.proxy_ready())
        self.assertEqual(self.driver.failure_cause, "proxy_socket_unverified")
        self.assertEqual(self.driver.failure_service, "proxy")
        with patch.object(self.driver, "docker", return_value=b"ready") as run:
            self.assertTrue(self.driver.proxy_ready())
        self.assertEqual(run.call_count, 2)
        self.assertIsNone(self.driver.failure_cause)
        self.assertIsNone(self.driver.failure_service)

    def test_live_probe_names_restarted_service_and_does_not_clear_on_success(self):
        self.driver.started["pools"] = "container"
        with patch.object(self.driver, "docker", return_value=b"running 2"):
            self.assertFalse(self.driver.live())
        self.assertEqual(self.driver.failure_cause, "service_restarted")
        self.assertEqual(self.driver.failure_service, "pools")
        with patch.object(self.driver, "docker", return_value=b"running 0"):
            self.assertTrue(self.driver.live())
        self.assertEqual(self.driver.failure_cause, "service_restarted")
        self.assertEqual(self.driver.failure_service, "pools")

    def test_live_unknown_state_is_unverified_and_a_success_clears_only_that_cause(self):
        self.driver.started["proxy"] = "container"
        for status in (b"created 0", b"paused 0", b"unknown 0"):
            with self.subTest(status=status), patch.object(self.driver, "docker", return_value=status):
                self.assertFalse(self.driver.live())
            self.assertEqual(self.driver.failure_cause, "service_state_unverified")
            self.assertEqual(self.driver.failure_service, "proxy")
        self.driver.fail("proxy_liveness_failed", "proxy")
        with patch.object(self.driver, "docker", return_value=b"running 0"):
            self.assertTrue(self.driver.live())
        self.assertEqual(self.driver.failure_cause, "proxy_liveness_failed")
        self.driver.fail("service_state_unverified", "proxy")
        with patch.object(self.driver, "docker", return_value=b"running 0"):
            self.assertTrue(self.driver.live())
        self.assertIsNone(self.driver.failure_cause)

    def test_verified_generation_replaces_only_a_generic_unverified_probe(self):
        self.driver.fail("service_state_unverified", "engine")
        with patch.object(self.driver, "setup", return_value=b"7"):
            self.assertEqual(self.driver.generation(), 7)
        self.assertIsNone(self.driver.failure_cause)
        self.driver.fail("proxy_liveness_failed", "proxy")
        with patch.object(self.driver, "setup", return_value=b"7"):
            self.assertEqual(self.driver.generation(), 7)
        self.assertEqual(self.driver.failure_cause, "proxy_liveness_failed")

    def test_writer_exit_requires_verified_shape_and_keeps_first_verified_result(self):
        with redirect_stderr(StringIO()):
            self.driver.report_writer_exit(b"exited 81 false", "container")
            self.assertEqual(self.driver.writer_exit, (81, False))
            self.driver.report_writer_exit(b"garbage", "container")
            self.assertEqual(self.driver.writer_exit, (81, False))
        with patch.dict(os.environ, POOLS_IMAGE=IMAGE):
            other = docker_task.DockerTask(
                self.root / "base.json", self.inputs, self.task, "example", 90_000
            )
        other.report_writer_exit(b"exited 1 true", "container")
        self.assertEqual(other.writer_exit, (1, True))
        for malformed in (b"running 1 false", b"exited 256 false", b"exited 81 maybe", b"exit 81 false"):
            with patch.dict(os.environ, POOLS_IMAGE=IMAGE):
                probe = docker_task.DockerTask(
                    self.root / "base.json", self.inputs, self.task, "example", 90_000
                )
            probe.report_writer_exit(malformed, "container")
            self.assertIsNone(probe.writer_exit)
        self.driver.failure_cause = "service_state_unverified"
        with redirect_stderr(StringIO()):
            self.driver.report_writer_exit(b"exited 82 false", "container")
        self.assertEqual(self.driver.writer_exit, (81, False))
        self.assertIsNone(self.driver.failure_cause)

    def test_verified_nonzero_nonwriter_exit_replaces_only_generic_state_uncertainty(self):
        self.driver.started["watch"] = "container"
        self.driver.failure_cause = "service_state_unverified"
        with patch.object(
            self.driver, "docker", side_effect=[b"container", b"exited 1 false"]
        ):
            self.assertFalse(self.driver.stop("watch", 10, float("inf")))
        self.assertEqual(self.driver.failure_cause, "service_exited")
        self.assertEqual(self.driver.failure_service, "watch")

    def test_kill_does_not_use_older_exit_as_current_confirmation(self):
        self.driver.started["pools"] = "container"
        self.driver.writer_exit = (81, False)
        with patch.object(
            self.driver, "docker", side_effect=[b"", b"running 81 false"]
        ):
            with self.assertRaises(RuntimeError):
                self.driver.kill_writer()
        self.assertTrue(self.driver.release_blocked)
        self.assertEqual(self.driver.writer_exit, (81, False))

    def test_managed_writer_startup_and_watchdog_codes_survive_wrapper(self):
        for code in (*range(70, 79), 81, 82, 83, 130):
            with self.subTest(code=code), redirect_stderr(StringIO()) as stderr:
                with (
                    patch.object(run_socket.socket_access, "prepare", return_value="initial"),
                    patch.object(run_socket.socket_access, "publish"),
                    patch.object(run_socket.socket_access, "check_side"),
                ):
                    result = run_socket.launch(
                        "pools", {"POOL_DRAIN_MS": "6000"}, spawn=lambda *_a, **_k: Process(code),
                        register=lambda *_: None,
                    )
                self.assertEqual(result, code)
                self.assertEqual(stderr.getvalue(), "")

    def test_writer_exit_130_survives_after_a_stop_request(self):
        callbacks = {}
        process = Process(None)
        handoff = self.root / "supervision.json"
        handoff.write_bytes(supervision.Attempt(1, 0).encode())
        handoff.chmod(0o400)

        def terminate(*_):
            callbacks[signal.SIGTERM](signal.SIGTERM, None)
            process.returncode = 130

        with (
            patch.object(run_socket.socket_access, "prepare", return_value="initial"),
            patch.object(run_socket.socket_access, "publish"),
            patch.object(run_socket.socket_access, "check_side"),
        ):
            result = run_socket.launch(
                "pools", {"POOL_DRAIN_MS": "6000", "POOL_SUPERVISION_FILE": str(handoff),
                          "POOLS_OPERATOR_HEALTH": str(self.root / "operator.json")},
                spawn=lambda *_a, **_k: process, sleeper=terminate,
                register=lambda event, callback: callbacks.__setitem__(event, callback),
            )
        self.assertEqual(result, 130)

    def test_other_service_or_exit_codes_are_not_mapped(self):
        for role, code in (("proxy", 70), ("pools", 69), ("pools", 79), ("pools", 80), ("pools", 84)):
            with self.subTest(role=role, code=code), redirect_stderr(StringIO()) as stderr:
                with (
                    patch.object(run_socket.socket_access, "prepare", return_value="initial"),
                    patch.object(run_socket.socket_access, "publish"),
                    patch.object(run_socket.socket_access, "check_side"),
                ):
                    result = run_socket.launch(
                        role, {"POOL_DRAIN_MS": "6000"}, spawn=lambda *_a, **_k: Process(code),
                        register=lambda *_: None,
                    )
                self.assertEqual(result, 1)
                self.assertEqual(stderr.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
