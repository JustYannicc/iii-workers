"""Access's provisioning listener, from the launcher's option to the published host port."""
from contextlib import redirect_stderr, redirect_stdout
import inspect
from io import StringIO
import json
import os
from pathlib import Path
import re
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from managed import (  # noqa: E402
    check_layout, docker_task, gateway_container, installed, launch, restart_loop, task_files,
)
from test_managed_console_port import COMMON, CONSOLE, GATEWAY, UPGRADE, console_plan  # noqa: E402
from test_managed_gateway_plan import images, limits, rendered_plan  # noqa: E402
from test_managed_restart_loop import Fixture  # noqa: E402

PROVISIONING = {"host_ip": "127.0.0.1", "published": "18372", "target": 39872, "protocol": "tcp", "mode": "ingress"}
FRONT = ["--profile", "supervised-front"]
# Every way to start: the command line, what the launcher is told, and the ports that follow.
STARTS = (
    ([], {}, []),
    (FRONT, {"supervised_front": True}, [GATEWAY]),
    ([*FRONT, "--console"], {"supervised_front": True, "console": True}, [GATEWAY, CONSOLE]),
)


def rendered(options):
    return console_plan() if options.get("console") else rendered_plan(options.get("supervised_front", False))


def provisioning_plan(options):
    plan = rendered(options)
    plan["services"]["engine"]["ports"].append(dict(PROVISIONING))
    plan["services"]["access"]["environment"]["ACCESS_SCIM_HOST"] = "0.0.0.0"
    return plan


class Options(unittest.TestCase):
    def base(self, **options):
        with patch.object(installed, "engine_mounts", return_value=[]):
            return installed.base(images(), "backend", Path("/engine"), "https://example.com", limits(), **options)

    def test_the_option_adds_one_loopback_port_and_moves_only_that_listener(self):
        for _, options, _ in STARTS:
            with self.subTest(options=options):
                before = self.base(**options)
                after = self.base(**options, provisioning=True)
                self.assertNotIn("39872", json.dumps(before["services"]["engine"].get("ports", [])))
                self.assertNotIn("ACCESS_SCIM_HOST", json.dumps(before))
                added = after["services"]["engine"]["ports"].pop()
                self.assertEqual(added, {"host_ip": "127.0.0.1", "published": 18372, "target": 39872,
                                         "protocol": "tcp"})
                self.assertEqual(after["services"]["access"].pop("environment"), {"ACCESS_SCIM_HOST": "0.0.0.0"})
                if not options:
                    self.assertEqual(after["services"]["engine"].pop("ports"), [])
                self.assertEqual(after, before)

    def run_installed(self, *argv, docker=b"28.0.4"):
        manifest = {"images": images(), "backend": "backend", "engineTracePolicy": "off-v1", "managedGateway": True}

        def read(path):
            return manifest if path.name == "release.json" else limits()

        def output(command, **options):
            self.commands.append(command[0])
            if command[0] == "docker":
                # As the launcher asks later. DOCKER_HOST could name another Docker.
                self.assertEqual(options["env"], {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]})
            return {"node": b"v26.15.0\n", "docker": docker + b"\n"}[command[0]]

        self.commands = []
        with patch.object(installed, "read_json", side_effect=read), \
                patch.object(installed.subprocess, "check_output", side_effect=output), \
                patch.object(installed, "base", return_value={"services": {}}) as base, \
                patch.object(installed.launch, "main", return_value=0) as main, \
                patch.dict(os.environ, {"POOLS_IMAGE": "unused"}), \
                patch.object(sys, "argv", ["installed.py", *argv]):
            try:
                self.assertEqual(installed.main(), 0)
            finally:
                self.base_call, self.launch_call = base.call_args, main.call_args

    def test_a_docker_that_opens_loopback_ports_to_the_network_is_refused(self):
        for docker in (b"27.5.1", b"9.0.0", b"28.2.0", b"28.3.2", b"", b"unknown"):
            with self.subTest(docker=docker), \
                    self.assertRaisesRegex(installed.InvalidStart, "^provisioning requires Docker Engine 28 or newer, "
                                           "but not 28.2.0 to 28.3.2$"):
                self.run_installed("start", *COMMON, "--provisioning", docker=docker)
            self.assertIsNone(self.base_call)
            self.assertIsNone(self.launch_call)
        for docker in (b"28.0.0", b"28.1.1", b"28.3.3", b"29.1.2-rc.1", b"100.0.0"):
            self.run_installed("start", *COMMON, "--provisioning", docker=docker)
        # Without the option an older Docker keeps working as before.
        self.run_installed("start", *COMMON, docker=b"27.5.1")
        self.assertEqual(self.commands, ["node"])

    def test_start_and_upgrade_pass_the_option_on_with_and_without_the_others(self):
        for action, extra in (("start", []), ("upgrade", UPGRADE)):
            for flags, options, _ in STARTS:
                for chosen in (False, True):
                    argv = [action, *COMMON, *extra, *flags, *(["--provisioning"] if chosen else [])]
                    with self.subTest(argv=argv):
                        self.run_installed(*argv)
                        self.assertIs(self.base_call.kwargs["provisioning"], chosen)
                        told = {key: value for key, value in self.launch_call.kwargs.items()
                                if key not in ("backend", "trace_policy")}
                        self.assertEqual(told, {**options, **({"provisioning": True} if chosen else {})})


def switches(function):
    """The options a function takes as keywords that are off by default."""
    return {name for name, row in inspect.signature(function).parameters.items() if row.default is False}


class EveryOption(Fixture):
    """An option lost on its way would start a pool without it, and nobody would notice."""

    def offered(self, action):
        with patch.object(sys, "argv", ["installed.py", action, "--help"]), redirect_stdout(StringIO()) as text, \
                self.assertRaises(SystemExit):
            installed.main()
        return re.findall(r"\[(--[a-z-]+)\]", text.getvalue())

    def start(self, action, flags):
        """Everything one start hands on: the plan, the launcher's arguments and the engine's policy."""
        manifest = {"images": images(), "backend": "backend", "engineTracePolicy": "off-v1", "managedGateway": True}

        def main(argv, *, backend, trace_policy, **options):
            base = argv.index("--base") + 1
            self.told = options
            handed.update(plan=json.loads(Path(argv[base]).read_bytes()), argv=argv[:base] + argv[base + 1:],
                          options=options)
            return 0

        def policy(_engine, previous, *others):
            handed["policy"] = (previous is not None, *others)

        handed = {}
        # An option may read or prepare files of its own there.
        engine = self.root / "engine"
        engine.mkdir(mode=0o700, exist_ok=True)
        extra = ["--engine", str(engine), *(UPGRADE if action == "upgrade" else [])]
        with patch.object(installed, "read_json", side_effect=lambda path: (
                    manifest if path.name == "release.json" else limits())), \
                patch.object(installed.subprocess, "check_output", side_effect=lambda command, **_options: (
                    b"v26.15.0" if command[0] == "node" else b"28.0.4")), \
                patch.object(installed, "engine_mounts", return_value=[]), \
                patch.object(installed, "InstalledPolicy", side_effect=policy), \
                patch.object(installed, "base", wraps=installed.base) as base, \
                patch.object(installed.launch, "main", side_effect=main), \
                patch.dict(os.environ, {"POOLS_IMAGE": "unused"}), \
                patch.dict(task_files.UID, engine=os.geteuid()), redirect_stderr(StringIO()), \
                patch.object(sys, "argv", ["installed.py", action, *COMMON, *extra, *FRONT, *flags]):
            self.assertEqual(installed.main(), 0)
        self.planned = base.call_args.kwargs
        return handed

    def lost(self, names, given):
        return sorted(name for name in names if given.get(name) is not True)

    def test_a_start_with_every_option_loses_none(self):
        planned, told = switches(installed.base), switches(launch.main)
        self.assertLessEqual({"supervised_front", "console", "provisioning"}, planned & told)
        for action in ("start", "upgrade"):
            flags = self.offered(action)
            self.assertLessEqual({"--console", "--provisioning"}, set(flags))
            everything = self.start(action, flags)
            self.assertEqual(self.lost(planned, self.planned), [], "not passed to base()")
            self.assertEqual(self.lost(told, self.told), [], "not passed to the launcher")
            without = {flag: self.start(action, [other for other in flags if other != flag]) for flag in flags}
            self.assertEqual([flag for flag in flags if without[flag] == everything], [],
                             f"{action} accepts these and does nothing with them")
            self.assertEqual([flag for flag in flags if flag[2:] in planned
                              and without[flag]["plan"] == everything["plan"]], [], "without effect on the plan")

    def test_every_option_reaches_the_plan_check_and_the_replacement(self):
        told = switches(launch.main)
        for name in told:
            setattr(self.driver, name, True)
        self.assertEqual(self.lost(told, vars(replacement(self))), [], "not inherited by a replacement")
        with patch.object(self.driver, "dc", return_value=b"{}"), \
                patch.object(self.driver, "staged", {"pools": {"environment": {"LEDGER_ZONE": "UTC"}}}), \
                patch.object(docker_task, "check_worker_modes"), patch.object(docker_task, "check_children"), \
                patch.object(docker_task, "validate_report_zone"), redirect_stderr(StringIO()), \
                patch.object(docker_task, "check_plan", side_effect=ValueError) as check, self.assertRaises(ValueError):
            self.driver.preflight()
        self.assertEqual(self.lost(switches(task_files.check_plan), check.call_args.kwargs), [],
                         "not passed to the plan check")


def replacement(case):
    """The driver of the next generation, as the supervisor makes it."""
    case.driver.owner = str(uuid.uuid4())
    case.driver.run_files = SimpleNamespace(
        sibling=lambda _ordinal: case.root / "next", before_replacement=lambda: None, verify=lambda: None)
    run = SimpleNamespace(launch_ordinal=0, run_sequence=1)
    recovery = SimpleNamespace(death=SimpleNamespace(generation=7), start=lambda *_args: True, deadline=180)
    with patch.object(restart_loop.DockerTask, "stage"):
        return restart_loop.successor(case.driver, run, None, recovery)


class Layout(unittest.TestCase):
    def test_the_exact_ports_pass_in_any_order(self):
        for _, options, ports in STARTS:
            with self.subTest(options=options):
                plan = provisioning_plan(options)
                self.assertEqual(plan["services"]["engine"]["ports"], [*ports, PROVISIONING])
                check_layout.validate(plan, **options, provisioning=True)
                plan["services"]["engine"]["ports"].reverse()
                check_layout.validate(plan, **options, provisioning=True)

    def refused(self, plan, options, provisioning):
        with self.assertRaises(check_layout.LayoutError):
            check_layout.validate(plan, **options, provisioning=provisioning)

    def test_the_port_and_the_listener_address_come_and_go_with_the_option(self):
        for _, options, _ in STARTS:
            with self.subTest(options=options):
                self.refused(provisioning_plan(options), options, False)
                self.refused(rendered(options), options, True)
                for given in (False, True):
                    port = rendered(options)
                    port["services"]["engine"]["ports"].append(dict(PROVISIONING))
                    self.refused(port, options, given)
                    address = rendered(options)
                    address["services"]["access"]["environment"]["ACCESS_SCIM_HOST"] = "0.0.0.0"
                    self.refused(address, options, given)

    def test_any_other_address_or_port_is_refused(self):
        for _, options, _ in STARTS:
            for change in ({"host_ip": "0.0.0.0"}, {"host_ip": ""}, {"published": "18373"}, {"target": 39871},
                           {"target": 39869}, {"protocol": "udp"}):
                plan = provisioning_plan(options)
                plan["services"]["engine"]["ports"][-1].update(change)
                with self.subTest(options=options, change=change):
                    self.refused(plan, options, True)
            for extra in ({**PROVISIONING, "published": "18371", "target": 39871}, PROVISIONING):
                plan = provisioning_plan(options)
                plan["services"]["engine"]["ports"].append(dict(extra))
                with self.subTest(options=options, extra=extra):
                    self.refused(plan, options, True)
            plan = provisioning_plan(options)
            plan["services"]["access"]["ports"] = [dict(PROVISIONING)]
            self.refused(plan, options, True)


class Generations(Fixture):
    def test_preflight_checks_the_rendered_plan_with_the_options_of_this_start(self):
        class Validated(Exception):
            pass

        plan = provisioning_plan({})
        plan["services"]["pools"]["environment"]["POOL_SECRETS_BACKEND"] = "backend"
        rendered = json.dumps(plan).encode()
        for front, console, chosen in ((False, False, True), (True, False, False), (True, True, True)):
            self.driver.supervised_front, self.driver.console, self.driver.provisioning = front, console, chosen
            with self.subTest(front=front, console=console, chosen=chosen), \
                    patch.object(self.driver, "dc", return_value=rendered), \
                    patch.object(docker_task, "check_worker_modes"), patch.object(docker_task, "check_children"), \
                    patch.object(docker_task, "validate_report_zone"), \
                    patch.object(task_files, "check_worker_modes"), patch.object(task_files, "check_children"), \
                    patch.object(task_files, "validate", side_effect=Validated) as validate, \
                    self.assertRaises(Validated):
                self.driver.staged = {"pools": {"environment": {"LEDGER_ZONE": "UTC"}}}
                self.driver.preflight()
            self.assertEqual(validate.call_args.kwargs,
                             {"supervised_front": front, "console": console, "provisioning": chosen})

    def test_the_first_generation_is_told_and_every_replacement_inherits_it(self):
        for chosen in (False, True):
            seen = []

            def start(_run, driver, *_args):
                seen.append(driver.provisioning)
                return 0

            argv = ["--base", str(self.driver.base), "--inputs", str(self.driver.inputs),
                    "--task", str(self.driver.task), "--pool", "synthetic"]
            with self.subTest(chosen=chosen), patch.object(launch, "run_locked", side_effect=start), \
                    patch.object(launch, "observing"), patch.object(launch, "announce"), \
                    patch.object(launch.signal, "signal"), patch.object(launch.host_control, "outside_control"), \
                    patch.object(launch.host_control, "running"), patch.dict(os.environ, {"POOLS_IMAGE": "unused"}):
                self.assertEqual(launch.main(argv, provisioning=chosen), 0)
                self.assertEqual(seen, [chosen])

                self.driver.provisioning = chosen
                self.assertIs(replacement(self).provisioning, chosen)

    def test_the_container_check_expects_exactly_the_ports_that_were_asked_for(self):
        started = {name: str(index) * 64 for index, name in enumerate(sorted(gateway_container.EXPECTED))}
        for _, options, ports in STARTS[1:]:
            for chosen in (False, True):
                driver = SimpleNamespace(started=started, project="managed-example", host={}, gateway_plan={},
                                         console=options.get("console", False), provisioning=chosen)
                expected = {f"{port['target']}/tcp": [{"HostIp": port["host_ip"], "HostPort": port["published"]}]
                            for port in [*ports, *([PROVISIONING] if chosen else [])]}
                with self.subTest(options=options, chosen=chosen):
                    self.assertEqual(gateway_container.GatewayContainer(driver).publish, expected)


if __name__ == "__main__":
    unittest.main()
