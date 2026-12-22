"""Check managed socket entry ordering and bounded process shutdown."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from typing import Optional
from unittest.mock import patch

from managed import run_socket, socket_access, supervision


class Process:
    def __init__(self):
        self.returncode: Optional[int] = None

    def poll(self):
        return self.returncode


class ManagedEntry(unittest.TestCase):
    def run_entry(self, role, *, finish=False, stopped=True, failure=None, code=None):
        events = []
        callbacks = {}
        process = Process()
        previous_mask = os.umask(0o022)
        os.umask(previous_mask)

        def prepare(name):
            events.append(("prepare", name))
            if failure == "prepare":
                raise run_socket.socket_access.LayoutError("stale")
            return "initial"

        def check_side(name, server):
            events.append(("side", name, server))

        def publish(name, *, alive, initial):
            events.append(("publish", name, initial))
            if not alive():
                raise run_socket.socket_access.LayoutError("service exited")
            if failure == "publish":
                raise run_socket.socket_access.LayoutError("missing listener")

        def spawn(argv, **kwargs):
            events.append(("spawn", argv, kwargs))
            if role == "pools":
                mask = os.umask(0o022)
                os.umask(mask)
                self.assertEqual(mask, 0o077)
            if failure == "dead during publish":
                process.returncode = 1
            return process

        def sleep(_seconds):
            if finish:
                if failure == "concurrent crash":
                    process.returncode = 137
                callbacks[signal.SIGTERM](signal.SIGTERM, None)
            elif failure == "unexpected exit":
                process.returncode = 0
            elif code is not None:
                process.returncode = code

        def stop_child(child, seconds, deadline):
            events.append(("stop", seconds, deadline))
            if code is not None:
                child.returncode = code
                return False
            if stopped:
                child.returncode = 0
            return stopped

        with (
            tempfile.TemporaryDirectory() as folder,
            redirect_stdout(StringIO()),
            patch.object(run_socket.socket_access, "prepare", prepare),
            patch.object(run_socket.socket_access, "publish", publish),
            patch.object(run_socket.socket_access, "check_side", check_side),
            patch.object(run_socket, "proxy_live") as proxy_live,
            patch.object(run_socket, "stop", stop_child),
        ):
            health = Path(folder).resolve()
            handoff = health / "supervision.json"
            handoff.write_bytes(supervision.Attempt(1, 0).encode())
            handoff.chmod(0o400)
            result = run_socket.launch(
                role,
                {"POOL_DRAIN_MS": "6000", "POOLS_OPERATOR_HEALTH": str(health / "operator.json"),
                 "POOL_SUPERVISION_FILE": str(handoff)},
                spawn=spawn,
                sleeper=sleep,
                register=lambda event, callback: callbacks.__setitem__(event, callback),
            )
            self.assertEqual((health / "stop.json").exists(), role == "pools" and finish)
        self.assertEqual(os.umask(0o022), previous_mask)
        os.umask(previous_mask)
        return result, events, proxy_live

    def test_proxy_prepares_publishes_probes_then_stops(self):
        result, events, probe = self.run_entry("proxy", finish=True)
        self.assertEqual(result, 0)
        self.assertEqual([row[0] for row in events], ["prepare", "spawn", "publish", "stop"])
        self.assertEqual(events[1][1], ["/bin/restrict", "/bin/pool-proxy"])
        self.assertTrue(probe.called)
        self.assertEqual(events[-1][1], 110)

    def test_pools_waits_for_proxy_acl_and_has_a_bounded_drain(self):
        result, events, _ = self.run_entry("pools", finish=True)
        self.assertEqual(result, 0)
        self.assertEqual(
            [(row[0], *row[1:3]) for row in events if row[0] in ("prepare", "side", "publish")],
            [
                ("prepare", "pools"),
                ("side", "pools", "proxy"),
                ("publish", "pools", "initial"),
                ("side", "pools", "pools"),
            ],
        )
        self.assertEqual(events[-1][1], 11.5)

    def test_bad_drain_setting_fails_before_touching_sockets(self):
        with patch.object(run_socket.socket_access, "prepare") as prepare:
            self.assertEqual(run_socket.launch("pools", {"POOL_DRAIN_MS": "0"}), 2)
        prepare.assert_not_called()

    def test_publish_failure_stops_the_child_and_fails(self):
        result, events, _ = self.run_entry("pools", failure="publish")
        self.assertEqual(result, 1)
        self.assertEqual(events[-1][0], "stop")
        self.assertEqual(events[-1][1], 11.5)

    def test_child_death_during_publication_fails_without_restarting(self):
        result, events, _ = self.run_entry("pools", failure="dead during publish")
        self.assertEqual(result, 1)
        self.assertEqual(events[-1][0], "publish")
        self.assertNotIn("stop", [row[0] for row in events])

    def test_child_exit_after_publication_is_a_failure(self):
        result, events, _ = self.run_entry("proxy", failure="unexpected exit")
        self.assertEqual(result, 1)
        self.assertNotIn("stop", [row[0] for row in events])

    def test_exit_during_term_is_a_failure(self):
        result, events, _ = self.run_entry("pools", finish=True, failure="concurrent crash")
        self.assertEqual(result, 1)
        self.assertNotIn("stop", [row[0] for row in events])

    def test_writer_status_survives_child_output_suppression(self):
        for code in (*range(70, 79), 81, 82, 83, 130):
            for stopping in (True, False):
                with self.subTest(code=code, stopping=stopping), redirect_stderr(StringIO()) as error:
                    result, _, _ = self.run_entry("pools", finish=stopping, code=code)
                    self.assertEqual(result, 84 if stopping and code in (81, 82) else code)
                    self.assertEqual(error.getvalue(), "")

    def test_real_child_reserved_exit_reaches_container_entrypoint(self):
        for code in (*range(70, 79), 81, 82, 83, 130):
            with (
                self.subTest(code=code),
                patch.object(run_socket.socket_access, "prepare"),
                patch.object(run_socket.socket_access, "publish"),
                patch.object(run_socket.socket_access, "check_side"),
                patch.object(run_socket, "command", return_value=[
                    sys.executable, "-IBS", "-c", f"raise SystemExit({code})"
                ]),
            ):
                self.assertEqual(run_socket.launch("pools", register=lambda *_: None), code)

    def test_other_exits_do_not_report_a_writer_timeout(self):
        for role, code in (("proxy", 81), ("proxy", 130), ("pools", 131), ("pools", -9)):
            with self.subTest(role=role, code=code), redirect_stderr(StringIO()) as error:
                result, _, _ = self.run_entry(role, code=code)
                self.assertEqual(result, 1)
                self.assertEqual(error.getvalue(), "")

    def test_forced_child_stop_is_a_failure(self):
        result, events, _ = self.run_entry("proxy", finish=True, stopped=False)
        self.assertEqual(result, 1)
        self.assertEqual(events[-1][1], 110)

    def test_preflight_failure_does_not_start_the_child(self):
        result, events, _ = self.run_entry("proxy", failure="prepare")
        self.assertEqual(result, 1)
        self.assertEqual([row[0] for row in events], ["prepare"])

    def test_pool_command_is_fixed_and_rejects_invalid_drain(self):
        self.assertEqual(
            run_socket.command("pools"),
            ["node", "/opt/pool/worker/dist/index.js"],
        )
        self.assertEqual(run_socket.main(["unknown"]), 2)
        with patch.object(run_socket.socket_access, "prepare") as prepare:
            self.assertEqual(run_socket.launch("pools", {"POOL_DRAIN_MS": "invalid"}), 2)
        prepare.assert_not_called()
        for value in ("", "0", "120000", "-1", "one"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    run_socket.drain_seconds({"POOL_DRAIN_MS": value})

    def test_proxy_server_readiness_checks_only_its_private_listener(self):
        calls = []
        with (
            redirect_stdout(StringIO()),
            patch.object(socket_access, "identity", lambda role: calls.append(("identity", role))),
            patch.object(socket_access, "check_side", lambda role, server: calls.append(("side", role, server))),
        ):
            socket_access.published("proxy")
        self.assertEqual(calls, [("identity", "proxy"), ("side", "proxy", "proxy")])
        with self.assertRaises(socket_access.LayoutError):
            socket_access.published("pools")


if __name__ == "__main__":
    unittest.main()
