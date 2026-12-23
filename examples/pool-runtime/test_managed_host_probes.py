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
from unittest.mock import Mock, patch

from managed import check_layout, docker_task, host_schema, run_socket, supervision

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

    def test_volume_check_is_bounded_and_only_lists_holders(self):
        writer, proxy, extra = ("a" * 64, "b" * 64, "c" * 64)
        monitor = check_layout.SocketMonitor(self.driver.project, {"pools": writer, "proxy": proxy})
        both = (writer + "\n" + proxy).encode()
        allowed = [both, both, writer.encode()]
        docker = Mock(side_effect=allowed)
        self.assertIsNone(monitor.check(docker))
        self.assertEqual(len(docker.call_args_list), 3)
        for call, volume, count in zip(docker.call_args_list, ("inbound", "outbound", "managed-socket"),
                                       ("3", "3", "2"), strict=True):
            self.assertEqual(call.args, ("ps", "-aq", "--no-trunc", "--last", count,
                                         "--filter", "volume=" + self.driver.project + "_" + volume))
            self.assertEqual(call.kwargs, {"timeout": 1})
        for index in range(3):
            replies = allowed.copy()
            replies[index] += b"\n" + extra.encode()
            docker = Mock(side_effect=replies)
            warning = monitor.check(docker)
            self.assertIn("Unexpected socket volume holder", warning)
            self.assertNotIn(extra, warning)
            self.assertTrue(all(call.args[0] == "ps" for call in docker.call_args_list))
        for bad in (b"", b"private", both + b"\n" + both, subprocess.TimeoutExpired("private", 1)):
            warning = monitor.check(Mock(side_effect=[bad, both, writer.encode()]))
            self.assertIn("inspection unavailable", warning)
            self.assertNotIn("private", warning)
        monitor.stop()
        docker = Mock()
        self.assertIsNone(monitor.check(docker))
        docker.assert_not_called()

    def test_removal_diagnoses_only_a_fresh_listing_and_never_forces_or_signals(self):
        name = self.driver.project + "_managed-socket"
        failure = subprocess.CalledProcessError(1, "private")
        for reply, cause in ((b"f" * 64, "host_not_empty"), (b"", "command_failed"),
                             (failure, "host_state_unverified"), (b"private", "host_state_unverified")):
            with patch.object(self.driver, "docker", side_effect=[name.encode(), failure, reply]) as docker:
                with self.assertRaises(docker_task.SocketCleanupError) as raised:
                    self.driver.remove_socket_volume("managed-socket")
                self.assertEqual(raised.exception.cause, cause)
                listing, removal, probe = docker.call_args_list
                self.assertEqual(listing.args[-1], "label=com.docker.compose.project=" + self.driver.project)
                self.assertEqual(removal.args, ("volume", "rm", name))
                self.assertEqual(probe.args, ("ps", "-aq", "--no-trunc", "--last", "1", "--filter", "volume=" + name))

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

    def test_installed_engine_requires_live_port_reservations_before_any_peer_starts(self):
        self.driver.release_backend = "onepassword"
        self.driver.supervision = supervision.Attempt(1, 0)
        ident = "a" * 64
        with patch.object(self.driver, "dc", return_value=ident.encode()), patch.object(
            self.driver, "docker", return_value=b"8317,39869,39871,39874"
        ) as inspect, redirect_stderr(StringIO()) as stderr:
            with self.assertRaises(ValueError):
                self.driver.start("engine")
            self.assertEqual(self.driver.failure_service, "engine")
            self.assertEqual(self.driver.failure_cause, "service_layout_invalid")
            self.assertEqual(self.driver.started, {"engine": ident})
            self.assertNotIn(ident, stderr.getvalue())
            inspect.assert_called_once_with("exec", ident, "cat", "/proc/sys/net/ipv4/ip_local_reserved_ports")
            inspect.return_value = b"8317,39869,39871-39872,39874-39875"
            self.driver.start("engine")

    def test_service_exit_diagnostics_require_verified_service_specific_evidence(self):
        for role, result, reason in (
            ("access", b"exited 104 false", "api_port_in_use"),
            ("access", b"exited 105 false", "scim_port_in_use"),
            ("access", b"exited 105 true", "oom"),
            ("access", b"exited 105 false private-detail", None),
            ("watch", b"exited 105 false", "unclassified_exit"),
            ("ledger", b"exited 1 false", "unclassified_exit"),
            ("pools", b"exited 74 false", "writer_lease_refused"),
            ("proxy", b"exited 95 false", "proxy_listen_failed"),
            ("engine", b"exited 0 false", "unexpected_stop"),
        ):
            self.driver.started = {role: "container"}
            with patch.object(self.driver, "docker", return_value=b"exited 0"):
                self.assertFalse(self.driver.live())
            with self.subTest(role=role, result=result), redirect_stderr(StringIO()) as stderr, patch.object(
                self.driver, "docker", side_effect=[b"", result]
            ):
                self.driver.stop(role, 10, float("inf"))
                if reason is None:
                    self.assertEqual(stderr.getvalue(), "")
                else:
                    line = f"Managed service exit {role} {reason}"
                    self.assertEqual(stderr.getvalue(), line + "\n")
                    self.assertIn(line, host_schema.EXIT_LINES)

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
