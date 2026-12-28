"""Synthetic checks for the supervised Gateway plan and holder monitor."""
from pathlib import Path
import os
import sys
import unittest
from typing import Any
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from managed import check_layout, installed  # noqa: E402
from managed.task_files import Refusal  # noqa: E402


PIN = "ghcr.io/example/worker@sha256:" + "0" * 64
PROJECT = "managed-test"


def images():
    return {name: PIN for name in installed.SERVICES}


def limits():
    return {name: {"cpus": 1, "memoryMiB": 512} for name in installed.SERVICES}


def socket_volume(name, uid, gid, mode):
    return {
        "name": PROJECT + "_" + name,
        "driver": "local",
        "driver_opts": {"type": "tmpfs", "device": "tmpfs",
                        "o": f"uid={uid},gid={gid},mode={mode},size=1m,nosuid,nodev,noexec"},
    }


def mount(source, target, read_only=False):
    return {"type": "volume", "source": source, "target": target,
            "read_only": read_only, "volume": {"nocopy": True}}


def rendered_plan(supervised_front=False) -> dict[str, Any]:
    service_names = (*installed.UID, "gateway")
    services: dict[str, Any] = {
        name: {"image": PIN, "user": "10001:10001", "read_only": True,
               "init": True, "cap_drop": ["ALL"], "security_opt": ["no-new-privileges:true"],
               "environment": {}, "volumes": []}
        for name in service_names
    }
    volumes: dict[str, Any] = {
        "inbound": socket_volume("inbound", "10008", "10008", "0700"),
        "outbound": socket_volume("outbound", "10002", "10004", "0700"),
        check_layout.SOCKET: socket_volume(check_layout.SOCKET, "10002", "10004", "0710"),
    }
    services["engine"]["ports"] = ([{
        "host_ip": "127.0.0.1", "published": "18317", "target": 8317,
        "protocol": "tcp", "mode": "ingress",
    }] if supervised_front else [])
    proxy = services["proxy"]
    proxy.update(user="10008:10008", network_mode="none")
    proxy["environment"].update(check_layout.PATHS)
    proxy["volumes"] = [mount("inbound", "/run/pool/in"),
                        mount("outbound", "/run/pool/out", read_only=True)]

    pools = services["pools"]
    pools.update(user="10002:10004", network_mode="service:engine")
    pools["environment"].update(
        check_layout.PATHS,
        III_URL="ws://127.0.0.1:39874",
        POOL_DATABASE_URL_FILE="/private/pools.dsn",
        POOLS_SOCKET="/run/managed/worker.sock",
        POOLS_PEER_UID="10003",
        POOLS_PEER_GID="10004",
    )
    pools["volumes"] = [
        mount(check_layout.SOCKET, "/run/managed"),
        mount("inbound", "/run/pool/in", read_only=True),
        mount("outbound", "/run/pool/out"),
        {"type": "bind", "source": "/var/lib/task/pools.dsn", "target": "/private/pools.dsn",
         "read_only": True, "bind": {"propagation": "rprivate"}},
    ]

    gateway = services["gateway"]
    gateway.update(user="10003:10004", network_mode="service:engine")
    gateway["environment"] = {
        "III_URL": "ws://127.0.0.1:39869",
        "GATEWAY_MODE": "managed",
        "GATEWAY_MANAGED_LOCAL_UID": "10003",
        "GATEWAY_MANAGED_PEER_UID": "10002",
        "GATEWAY_MANAGED_PEER_GID": "10004",
        "GATEWAY_MANAGED_SOCKET": "/run/managed/worker.sock",
    }
    if supervised_front:
        gateway["environment"].update(
            III_DISABLE_TRACE_PAYLOADS="1",
            III_EFFECT_FAILURE_WIRE_MODE="redacted",
        )
    gateway["volumes"] = [mount(check_layout.SOCKET, "/run/managed", read_only=True)]

    # The current manual layout permits a separate read-only proof bundle.
    if not supervised_front:
        gateway["volumes"].append({"type": "bind", "source": "/proof", "target": "/proof",
                                   "read_only": True, "bind": {"propagation": "rprivate"}})
    return {"name": PROJECT, "services": services, "volumes": volumes}


class ManagedGatewayPlanTests(unittest.TestCase):
    def test_default_base_keeps_gateway_dormant_and_unpublished(self):
        with patch.object(installed, "engine_mounts", return_value=[]):
            plan = installed.base(images(), "backend", Path("/engine"), "https://example.com", limits())
        self.assertEqual(set(plan["services"]), set(installed.SERVICES))
        self.assertNotIn("ports", plan["services"]["engine"])
        self.assertNotIn("environment", plan["services"]["gateway"])

    def test_opt_in_base_publishes_one_engine_port_and_adds_gateway_redaction(self):
        with patch.object(installed, "engine_mounts", return_value=[]):
            plan = installed.base(images(), "backend", Path("/engine"), "https://example.com", limits(),
                                  supervised_front=True)
        self.assertEqual(plan["services"]["engine"]["ports"], [{
            "host_ip": "127.0.0.1", "published": 18317, "target": 8317, "protocol": "tcp",
        }])
        self.assertEqual(plan["services"]["gateway"]["environment"], {
            "III_DISABLE_TRACE_PAYLOADS": "1", "III_EFFECT_FAILURE_WIRE_MODE": "redacted",
        })

    def test_profile_requires_exact_manifest_assertion(self):
        self.assertFalse(installed.profile_enabled(None, {}))
        self.assertTrue(installed.profile_enabled("supervised-front", {"managedGateway": True}))
        for value in (None, False, "true", 1):
            with self.subTest(value=value), self.assertRaises(Refusal):
                installed.profile_enabled("supervised-front", {"managedGateway": value})

    def test_cli_passes_opt_in_only_after_manifest_gate_for_start_and_upgrade(self):
        manifest = {"images": images(), "backend": "backend", "engineTracePolicy": "off-v1",
                    "managedGateway": True}
        limits_file = limits()

        def read(path):
            return manifest if path.name == "release.json" else limits_file

        common = ["--engine", "/engine", "--limits", "/limits", "--task", "/task",
                  "--inputs", "/inputs", "--pool", "synthetic", "--origin", "https://example.com",
                  "--profile", "supervised-front"]
        for action in ("start", "upgrade"):
            argv = [action, *common]
            if action == "upgrade":
                argv.extend(["--previous-archive", "/previous.tar.gz", "--previous-sha256", "a" * 64])
            with self.subTest(action=action), patch.object(installed, "read_json", side_effect=read), \
                    patch.object(installed.subprocess, "check_output", return_value=b"v26.15.0"), \
                    patch.object(installed, "base", return_value={"services": {}}) as base, \
                    patch.object(installed.office_lock, "refusal", return_value=None), \
                    patch.object(installed.launch, "main", return_value=0) as launch, \
                    patch.dict(os.environ, {"POOLS_IMAGE": PIN}), \
                    patch.object(sys, "argv", ["installed.py", *argv]):
                self.assertEqual(installed.main(), 0)
                self.assertTrue(base.call_args.kwargs["supervised_front"])
                self.assertIs(launch.call_args.kwargs["supervised_front"], True)

        manifest.pop("managedGateway")
        with patch.object(installed, "read_json", side_effect=read), \
                patch.object(installed.subprocess, "check_output", return_value=b"v26.15.0"), \
                patch.object(installed, "base") as base, \
                patch.object(installed.office_lock, "refusal", return_value=None), \
                patch.object(installed.launch, "main") as launch, \
                patch.object(sys, "argv", ["installed.py", "start", *common]):
            with self.assertRaisesRegex(installed.InvalidStart, "supervised-front requires managedGateway=true"):
                installed.main()
            base.assert_not_called()
            launch.assert_not_called()

    def test_default_cli_preserves_unasserted_dormant_gateway(self):
        manifest = {"images": images(), "backend": "backend", "engineTracePolicy": "off-v1"}
        limits_file = limits()

        def read(path):
            return manifest if path.name == "release.json" else limits_file

        argv = ["start", "--engine", "/engine", "--limits", "/limits", "--task", "/task",
                "--inputs", "/inputs", "--pool", "synthetic", "--origin", "https://example.com"]
        with patch.object(installed, "read_json", side_effect=read), \
                patch.object(installed.subprocess, "check_output", return_value=b"v26.15.0"), \
                patch.object(installed, "base", return_value={"services": {}}) as base, \
                patch.object(installed.office_lock, "refusal", return_value=None), \
                patch.object(installed.launch, "main", return_value=0) as launch, \
                patch.dict(os.environ, {"POOLS_IMAGE": PIN}), \
                patch.object(sys, "argv", ["installed.py", *argv]):
            self.assertEqual(installed.main(), 0)
            self.assertFalse(base.call_args.kwargs["supervised_front"])
            self.assertNotIn("supervised_front", launch.call_args.kwargs)

    def test_default_validator_rejects_ports_and_opt_in_accepts_exact_gateway(self):
        default = rendered_plan()
        check_layout.validate(default)
        default["services"]["engine"]["ports"] = [{
            "host_ip": "127.0.0.1", "published": "18317", "target": 8317,
            "protocol": "tcp", "mode": "ingress",
        }]
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(default)

        supervised = rendered_plan(supervised_front=True)
        check_layout.validate(supervised, supervised_front=True)
        supervised["services"]["gateway"]["volumes"].append({
            "type": "bind", "source": "/extra", "target": "/extra", "read_only": True,
        })
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(supervised, supervised_front=True)

    def test_monitor_allows_only_the_current_verified_gateway_id(self):
        writer, proxy = "a" * 64, "b" * 64
        gateway, extra = "c" * 64, "d" * 64
        monitor = check_layout.SocketMonitor(PROJECT, {"pools": writer, "proxy": proxy})
        current = {PROJECT + "_inbound": {writer.encode(), proxy.encode()},
                   PROJECT + "_outbound": {writer.encode(), proxy.encode()},
                   PROJECT + "_managed-socket": {writer.encode(), gateway.encode()}}

        def docker(*args, **kwargs):
            volume = next(arg.split("=", 1)[1] for arg in args if isinstance(arg, str)
                          and arg.startswith("volume="))
            return b"\n".join(sorted(current[volume]))

        self.assertIsNotNone(monitor.check(docker))
        monitor.gateway = gateway
        self.assertIsNone(monitor.check(docker))
        current[PROJECT + "_managed-socket"].add(extra.encode())
        warning = monitor.check(docker)
        self.assertIsNotNone(warning)
        self.assertIn("Unexpected socket", warning or "")
        monitor.gateway = "bad-id"
        current[PROJECT + "_managed-socket"].remove(extra.encode())
        warning = monitor.check(docker)
        self.assertIsNotNone(warning)
        self.assertIn("Unexpected socket", warning or "")


if __name__ == "__main__":
    unittest.main()
