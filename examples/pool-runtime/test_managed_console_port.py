"""The console's restricted engine port, from the frozen engine entry to the published host port."""
from contextlib import redirect_stderr
from io import StringIO
import json
import os
from pathlib import Path
import re
import subprocess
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

    def test_all_three_checks_belong_to_gateway(self):
        self.assertIn("        auth_function_id: gateway::console::admit\n", self.entry)
        self.assertIn("        on_function_registration_function_id: gateway::console::register\n", self.entry)
        self.assertIn("        on_observer_registration_function_id: gateway::console::observe\n", self.entry)
        contract = (HERE.parents[1] / "workers/gateway/src/managed/console-contract.ts").read_text()
        for name in ("gateway::console::admit", "gateway::console::register", "gateway::console::observe"):
            self.assertIn(f'id: "{name}"', contract)
        names = (HERE.parents[1] / "workers/gateway/src/managed/namespaces.ts").read_text()
        self.assertIn(f'CONSOLE_NAMESPACE = "{console_port.NAMESPACE}"', names)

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
                patch.object(installed.office_lock, "refusal", return_value=None), \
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
    """A console session may take any name in its own namespace. The supervisor never looks there."""

    def test_the_container_check_expects_exactly_the_ports_that_were_asked_for(self):
        both = {"8317/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18317"}],
                "39875/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18375"}]}
        started = {name: str(index) * 64 for index, name in enumerate(sorted(gateway_container.EXPECTED))}
        for console in (False, True):
            driver = SimpleNamespace(started=started, project="managed-example", host={}, console=console,
                                     provisioning=False, gateway_plan={})
            expected = both if console else gateway_container.PUBLISH
            with self.subTest(console=console):
                self.assertEqual(gateway_container.GatewayContainer(driver).publish, expected)

    def driver(self, served, row=None, lost=False):
        """An engine that answers for the pool's namespace alone and refuses to list anything."""
        def engine(function, *args):
            self.assertIn(function, ("engine::functions::info", "engine::workers::info"))
            asked = json.loads(args[1])
            self.assertEqual(asked["namespace"], "default")
            if function == "engine::workers::info":
                self.assertEqual(asked["name"], "gateway")
                if lost:
                    served.pop("gateway::pool::mode", None)
                if row is None:
                    raise subprocess.CalledProcessError(1, "iii")
                return {"worker": row, "functions": [], "observers": []}
            return {"functions": [{"function_id": name, "worker_name": served[name]} if name in served
                                  else {"function_id": name, "error": "not_found"} for name in asked["function_ids"]]}
        driver = docker_task.DockerTask.__new__(docker_task.DockerTask)
        driver.console, driver.backend, driver.gateway = True, "keeper", None
        driver.watch_redaction_confirmed = driver.watch_redaction_reported = False
        driver.call = driver.read = engine
        return driver

    def pool(self):
        served = console_port.worker_functions(task_files.WORKERS, "keeper")
        return {**served, "watch::failure-detail": "watch"}

    def test_the_supervisor_finds_every_expected_worker_without_a_listing(self):
        served = self.pool()
        del served["gateway::pool::mode"]
        driver = self.driver(served)
        self.assertEqual(driver.workers(), driver.expected().union(task_files.WORKERS))
        self.assertTrue(driver.serving_registered())

    def test_a_missing_or_replaced_pool_worker_is_still_a_fault(self):
        for function, name in self.pool().items():
            if name == "gateway":
                continue
            for other in (None, "somebody"):
                served = self.pool()
                del served["gateway::pool::mode"]
                if other:
                    served[function] = other
                else:
                    del served[function]
                driver = self.driver(served)
                with self.subTest(function=function, other=other), redirect_stderr(StringIO()):
                    self.assertFalse(driver.serving_registered())
                    # The redacted failure format is confirmed once, before the pool serves.
                    detail = function == "watch::failure-detail"
                    self.assertEqual(driver.failure_cause, "unexpected_registration" if other and not detail
                                     else "registration_missing")
                    self.assertEqual(driver.missing, () if other or detail else (name,))

    def test_an_unreadable_engine_is_a_fault(self):
        driver = self.driver(self.pool())
        driver.call = lambda *_args: {}
        self.assertFalse(driver.connected())
        self.assertEqual(driver.failure_cause, "service_state_unverified")

    def test_gateway_is_read_by_name_and_its_loss_is_not_a_pool_fault(self):
        real = {"name": "gateway", "id": "real", "status": "connected", "namespace": "default"}
        for row, lost, expected in ((real, False, [[real]]), ({**real, "status": "busy"}, False, [[]]),
                                    # A Gateway that has left is observed. A failed reading is not.
                                    (None, True, [[]]), (None, False, [])):
            driver, seen = self.driver(self.pool(), row, lost), []
            driver.gateway = SimpleNamespace(observe=seen.append)
            with self.subTest(row=row, lost=lost):
                self.assertTrue(driver.connected())
                self.assertEqual(seen, expected)

    def test_gateways_own_supervisor_reads_the_same_registration(self):
        real = {"name": "gateway", "id": "real", "status": "connected", "namespace": "default"}
        ops = gateway_container.GatewayContainer.__new__(gateway_container.GatewayContainer)
        ops.console, ops.worker_id = True, "real"
        ops.call = lambda _end, *args: self.driver(self.pool(), real).call(*args)
        self.assertEqual(ops.registrations(0), [real])
        ops.call = lambda _end, *args: self.driver({}).call(*args)
        self.assertEqual(ops.registrations(0), [])
        ops.call = lambda _end, *args: self.driver(self.pool()).call(*args)
        with self.assertRaises(subprocess.CalledProcessError):
            ops.registrations(0)


if __name__ == "__main__":
    unittest.main()
