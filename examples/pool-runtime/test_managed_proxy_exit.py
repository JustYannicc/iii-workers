"""Keep only verified, grouped proxy startup refusals in private host history."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from managed import docker_task, host_control, host_schema, host_signals, host_task, run_socket, signals

REFUSALS = {
    90: "proxy_keys_invalid",
    91: "proxy_accounts_unreadable",
    92: "proxy_accounts_invalid",
    93: "proxy_entry_invalid",
    94: "proxy_models_invalid",
    95: "proxy_listen_failed",
}


class ProxyExit(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        stack.enter_context(patch.object(host_control, "ROOT", root / "control"))
        stack.enter_context(patch.object(host_control, "ADMIN", os.geteuid()))
        stack.enter_context(patch.object(host_control, "require_empty_host"))
        stack.enter_context(patch.dict(os.environ, POOLS_IMAGE="synthetic"))
        stack.callback(os.umask, os.umask(0o077))
        self.driver = docker_task.DockerTask(root / "base", root / "inputs", root / "task", "proof", 90000)

    def wrapper(self, code, *, published=False):
        def publish(role, *, alive, initial):
            if published:
                return
            self.assertFalse(alive())
            raise run_socket.socket_access.LayoutError("private-slot")

        def spawn(argv, **kwargs):
            child = subprocess.Popen(argv, **kwargs)
            child.wait(timeout=5)
            return child

        script = f'import os; raise SystemExit({code} if os.getenv("POOL_PROXY_MANAGED_EXITS") == "1" else 1)'
        with (patch.object(run_socket.socket_access, "prepare"),
              patch.object(run_socket.socket_access, "publish", publish),
              patch.object(run_socket, "proxy_live"),
              patch.object(run_socket, "command", return_value=[sys.executable, "-IBS", "-c", script])):
            return run_socket.launch("proxy", {}, spawn=spawn, register=lambda *_: None)

    def test_only_before_listener_publication(self):
        for code in REFUSALS:
            with self.subTest(code=code):
                self.assertEqual(self.wrapper(code), code)
                self.assertEqual(self.wrapper(code, published=True), 1)
        for code in (1, 81, 89, 96, 125, 126):
            self.assertEqual(self.wrapper(code), 1)

    def test_verified_proxy_exit_is_private_and_survives_cleanup(self):
        stop = host_task.SupervisorShutdown()
        project = "managed-" + "a" * 24
        with host_control.running(project, observe=lambda run: host_signals.observing(run, self.driver, stop)):
            for role, result in [
                ("proxy", b"exited 93 true"), ("proxy", b"running 93 false"),
                ("proxy", b"exited 1 false"), ("proxy", b"exited 125 false"),
                ("proxy", b"exited 93 false private-slot"), ("watch", b"exited 93 false"),
                *[("proxy", f"exited {code} false".encode()) for code in REFUSALS],
            ]:
                with (patch.object(self.driver, "container", return_value="container"),
                      patch.object(self.driver, "docker", side_effect=[b"", result])):
                    self.assertFalse(self.driver.stop(role, 10, float("inf")))
        value, status = signals.check_host(host_control.ROOT / "operator")
        self.assertEqual((status, value["lifecycle"]), (0, "blocked"))
        self.assertNotIn("private-slot", json.dumps(value))
        exits = [row for row in value["history"] if row["state"] == "proxy_exit"]
        self.assertEqual([(row["exitCode"], row["cause"]) for row in exits], list(REFUSALS.items()))
        for row in exits:
            self.assertEqual((row["stage"], row["service"]), ("inspect", "proxy"))
            for changes in ({"exitCode": 1}, {"service": "pools"}, {"stage": "serving"},
                            {"cause": "private-slot"}, {"exitCode": None}):
                with self.assertRaises(ValueError):
                    host_schema.transition({**row, **changes})
