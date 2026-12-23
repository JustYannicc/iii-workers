"""The console's restricted engine port, from the frozen engine entry to the published host port."""
import json
import os
from pathlib import Path
import re
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from managed import check_layout, console_port, docker_task, engine_release, gateway_container, installed, task_files  # noqa: E402
from managed.task_files import Refusal  # noqa: E402
from test_managed_gateway_plan import images, limits, rendered_plan  # noqa: E402

GATEWAY = {"host_ip": "127.0.0.1", "published": "18317", "target": 8317, "protocol": "tcp", "mode": "ingress"}
CONSOLE = {"host_ip": "127.0.0.1", "published": "18375", "target": 39875, "protocol": "tcp", "mode": "ingress"}
COMMON = ["--engine", "/engine", "--limits", "/limits", "--task", "/task", "--inputs", "/inputs",
          "--pool", "synthetic", "--origin", "https://example.com"]
UPGRADE = ["--previous-archive", "/previous.tar.gz", "--previous-sha256", "a" * 64]


def console_plan():
    plan = rendered_plan(supervised_front=True)
    plan["services"]["engine"]["ports"].append(dict(CONSOLE))
    plan["services"]["engine"]["environment"]["POOL_CONSOLE_HOST"] = "0.0.0.0"
    plan["services"]["gateway"]["environment"]["GATEWAY_MANAGED_CONSOLE"] = "1"
    return plan


class EngineEntry(unittest.TestCase):
    def setUp(self):
        compose = engine_release._compose("keeper", None)
        self.workers = compose.partition("  workers:\n")[2].partition("containers:\n")[0]
        self.entry = self.workers.partition('    "iii-worker-manager#console":\n')[2].partition("    configuration:\n")[0]

    def test_the_listener_stays_on_loopback_unless_the_launcher_opens_it(self):
        self.assertEqual(self.workers.count("iii-worker-manager#console"), 1)
        self.assertIn('      host: "${POOL_CONSOLE_HOST:127.0.0.1}"\n', self.entry)
        self.assertIn("      port: 39875\n", self.entry)
        self.assertIn("      worker_name_conflict: wait\n", self.entry)

    def test_both_checks_belong_to_gateway(self):
        self.assertIn("        auth_function_id: gateway::console::admit\n", self.entry)
        self.assertIn("        on_function_registration_function_id: gateway::console::register\n", self.entry)
        contract = (HERE.parents[1] / "workers/gateway/src/managed/console-contract.ts").read_text()
        for name in ("gateway::console::admit", "gateway::console::register"):
            self.assertIn(f'id: "{name}"', contract)
        self.assertIn(f'CONSOLE_NAMESPACE = "{console_port.NAMESPACE}"', contract)

    def test_the_list_names_the_panels_and_the_shell_and_nothing_else(self):
        rules = re.findall(r'^          - \{ match: "([^"]+)"(?:, namespace: ([a-z]+))? \}$', self.entry, re.M)
        self.assertEqual(self.entry.count("          - "), len(rules))
        panels = json.loads((HERE / "managed/tests/release_linux/panels.json").read_bytes())
        self.assertEqual(rules, [
            *(("gateway::team::" + panel["name"], "") for panel in panels),
            ("gateway::pool::mode", ""),
            ("engine::functions::list", ""), ("engine::workers::list", ""),
            ("engine::on-workers-changed", ""),
            # The console's own functions exist only in its namespace.
            ("ade::*", "console"), ("iii::console::*", "console"), ("*::console-*", "console"),
        ])

    def test_the_two_trusted_managers_keep_their_settings(self):
        self.assertIn("    iii-worker-manager:\n      host: 127.0.0.1\n      port: 39869\n", self.workers)
        self.assertIn('    "iii-worker-manager#pools":\n      host: 127.0.0.1\n      port: 39874\n', self.workers)
        self.assertEqual(self.workers.count("rbac:"), 1)

    def test_the_reserved_ports_include_the_listener_as_linux_prints_the_range(self):
        self.assertEqual(task_files.RESERVED_PORTS, "8317,39869,39871-39872,39874-39875")


class Options(unittest.TestCase):
    def base(self, **options):
        with patch.object(installed, "engine_mounts", return_value=[]):
            return installed.base(images(), "backend", Path("/engine"), "https://example.com", limits(), **options)

    def test_only_the_option_publishes_the_port_and_turns_admission_on(self):
        for options in ({}, {"supervised_front": True}):
            with self.subTest(options=options):
                services = self.base(**options)["services"]
                self.assertNotIn("18375", json.dumps(services))
                self.assertNotIn("POOL_CONSOLE_HOST", json.dumps(services))
                self.assertNotIn("GATEWAY_MANAGED_CONSOLE", json.dumps(services))
        services = self.base(supervised_front=True, console=True)["services"]
        self.assertEqual(services["engine"]["ports"], [
            {"host_ip": "127.0.0.1", "published": 18317, "target": 8317, "protocol": "tcp"},
            {"host_ip": "127.0.0.1", "published": 18375, "target": 39875, "protocol": "tcp"},
        ])
        self.assertEqual(services["engine"]["environment"], {"POOL_CONSOLE_HOST": "0.0.0.0"})
        self.assertEqual(services["gateway"]["environment"]["GATEWAY_MANAGED_CONSOLE"], "1")
        self.assertTrue(all("ports" not in row for name, row in services.items() if name != "engine"))

    def test_the_port_never_opens_without_the_supervised_gateway(self):
        with self.assertRaises(Refusal):
            self.base(console=True)

    def run_installed(self, *argv):
        manifest = {"images": images(), "backend": "backend", "engineTracePolicy": "off-v1", "managedGateway": True}

        def read(path):
            return manifest if path.name == "release.json" else limits()

        with patch.object(installed, "read_json", side_effect=read), \
                patch.object(installed.subprocess, "check_output", return_value=b"v26.15.0"), \
                patch.object(installed, "base", return_value={"services": {}}) as base, \
                patch.object(installed.launch, "main", return_value=0) as launch, \
                patch.dict(os.environ, {"POOLS_IMAGE": "unused"}), \
                patch.object(sys, "argv", ["installed.py", *argv]):
            try:
                installed.main()
            finally:
                self.base_call, self.launch_call = base.call_args, launch.call_args

    def test_start_and_upgrade_pass_the_option_on(self):
        for action, extra in (("start", []), ("upgrade", UPGRADE)):
            with self.subTest(action=action):
                self.run_installed(action, *COMMON, *extra, "--profile", "supervised-front", "--console")
                self.assertIs(self.base_call.kwargs["console"], True)
                self.assertIs(self.launch_call.kwargs["console"], True)
                self.run_installed(action, *COMMON, *extra, "--profile", "supervised-front")
                self.assertIs(self.base_call.kwargs["console"], False)
                self.assertNotIn("console", self.launch_call.kwargs)

    def test_the_option_without_the_profile_starts_nothing(self):
        for action, extra in (("start", []), ("upgrade", UPGRADE)):
            with self.subTest(action=action), \
                    self.assertRaisesRegex(installed.InvalidStart, "^console requires --profile supervised-front$"):
                self.run_installed(action, *COMMON, *extra, "--console")
            self.assertIsNone(self.base_call)
            self.assertIsNone(self.launch_call)


class Layout(unittest.TestCase):
    def test_the_exact_pair_of_ports_passes_in_either_order(self):
        plan = console_plan()
        check_layout.validate(plan, supervised_front=True, console=True)
        plan["services"]["engine"]["ports"].reverse()
        check_layout.validate(plan, supervised_front=True, console=True)

    def test_the_port_is_refused_unless_it_was_asked_for(self):
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(console_plan(), supervised_front=True)
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(rendered_plan(supervised_front=True), supervised_front=True, console=True)
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(console_plan(), console=True)

    def test_an_open_listener_or_gateway_setting_alone_is_refused(self):
        for supervised in (False, True):
            plan = rendered_plan(supervised_front=supervised)
            plan["services"]["engine"]["environment"]["POOL_CONSOLE_HOST"] = "0.0.0.0"
            with self.subTest(supervised=supervised), self.assertRaises(check_layout.LayoutError):
                check_layout.validate(plan, supervised_front=supervised)
        plan = rendered_plan(supervised_front=True)
        plan["services"]["gateway"]["environment"]["GATEWAY_MANAGED_CONSOLE"] = "1"
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(plan, supervised_front=True)

    def test_any_other_address_or_port_is_refused(self):
        for change in ({"host_ip": "0.0.0.0"}, {"published": "18376"}, {"target": 39869}, {"target": 39874}):
            plan = console_plan()
            plan["services"]["engine"]["ports"][1].update(change)
            with self.subTest(change=change), self.assertRaises(check_layout.LayoutError):
                check_layout.validate(plan, supervised_front=True, console=True)
        plan = console_plan()
        plan["services"]["engine"]["ports"].append({**CONSOLE, "published": "18376"})
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(plan, supervised_front=True, console=True)


class Supervision(unittest.TestCase):
    """A console session may take any name in its own namespace. The supervisor must not mind."""

    def test_the_container_check_expects_exactly_the_ports_that_were_asked_for(self):
        both = {"8317/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18317"}],
                "39875/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18375"}]}
        started = {name: str(index) * 64 for index, name in enumerate(sorted(gateway_container.EXPECTED))}
        for console in (False, True):
            driver = SimpleNamespace(started=started, project="managed-example", host={}, console=console,
                                     gateway_plan={})
            expected = both if console else gateway_container.PUBLISH
            with self.subTest(console=console):
                self.assertEqual(gateway_container.GatewayContainer(driver).publish, expected)

    def test_a_console_session_cannot_stand_in_for_a_pool_worker(self):
        rows = [{"name": name, "namespace": namespace, "status": "connected", "id": name + namespace}
                for name, namespace in (("access", "default"), ("pools", "console"), ("gateway", "console"))]
        driver = SimpleNamespace(call=lambda _name: {"workers": rows}, gateway=None)
        self.assertEqual(docker_task.DockerTask.workers(driver), {"access"})

    def test_a_console_session_called_gateway_is_no_fault_of_gateway(self):
        rows = [{"name": "gateway", "id": "real", "status": "connected", "namespace": "default"},
                {"name": "gateway", "id": "page", "status": "connected", "namespace": "console"}]
        seen = []
        driver = SimpleNamespace(call=lambda _name: {"workers": rows}, gateway=SimpleNamespace(observe=seen.append))
        docker_task.DockerTask.workers(driver)
        self.assertEqual(seen, [rows[:1]])
        ops = SimpleNamespace(call=lambda _end, _name: {"workers": rows}, worker_id="real")
        self.assertEqual(gateway_container.GatewayContainer.registrations(ops, 0), rows[:1])


if __name__ == "__main__":
    unittest.main()
