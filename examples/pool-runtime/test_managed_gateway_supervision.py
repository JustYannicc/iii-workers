"""Exercise the installed Gateway path against bounded synthetic Docker replies."""
import copy
import json
import subprocess
from threading import Event
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from managed import docker_task, gateway_container as container, release, restart_stop
from managed.front_control import Launch
from managed.front_history import History
from managed.front_peer import Unverified
from managed.gateway_front import Gateway
from managed.task_files import WORKERS
from managed.tests.release_linux import archive_gateway
import test_managed_release
from test_managed_gateway_plan import rendered_plan


class Supervision(unittest.TestCase):
    def setUp(self):
        self.started = {name: str(index) * 64 for index, name in enumerate(sorted(restart_stop.EXPECTED))}
        self.ident = "a" * 64
        self.plan = rendered_plan(True)["services"]["gateway"]
        self.plan.update(cpus=1, mem_limit="536870912")
        self.driver = SimpleNamespace(started=self.started, project="managed-example", host={}, console=False, provisioning=False,
                                      socket_monitor=SimpleNamespace(gateway=None),
                                      gateway_plan=self.plan, verified_exit=docker_task.DockerTask.verified_exit)
        self.ops = container.GatewayContainer(self.driver)
        self.driver.gateway = self.ops
        self.image = "sha256:" + "e" * 64
        self.state = None
        self.registration = "original"
        self.fail = None
        self.events = []
        self.ops.docker = self.docker
        self.history = []
        self.serving = Event()
        self.launch = Launch(1, 0, 4)
        self.front = Gateway(self.launch, self.ops, Event(),
                             history=History(self.launch, time.monotonic(), self.record))
        ready = patch.object(container, "ready", return_value=True)
        ready.start()
        self.addCleanup(ready.stop)
        self.addCleanup(self.finish)

    def finish(self):
        if self.front.worker.ident is not None:
            self.front.withdraw()
            self.front.worker.join(3)
            self.assertFalse(self.front.worker.is_alive())

    def record(self, value):
        self.history.append(value)
        if value["available"]:
            self.serving.set()

    def rows(self):
        config = {"Image": self.plan["image"], "User": self.plan["user"],
                  "Entrypoint": ["node", "/opt/pool/worker/dist/index.js"], "Cmd": None,
                  "Labels": {container.PROJECT: self.driver.project, container.SERVICE: "gateway"},
                  "Env": [key + "=" + value for key, value in self.plan["environment"].items()]}
        host = {"GroupAdd": [], "NetworkMode": "container:" + self.ops.engine,
                "PortBindings": {}, "ReadonlyRootfs": True, "Init": True, "Privileged": False,
                "CapAdd": [], "CapDrop": ["ALL"], "LogConfig": {"Type": "none"},
                "SecurityOpt": ["no-new-privileges:true"], "RestartPolicy": {"Name": "no"}}
        mount = {"Destination": "/run/managed", "Name": self.ops.volume, "Type": "volume", "RW": False}
        gateway = {"Id": self.ident, "Image": self.image, "Config": config, "HostConfig": host,
                   "RestartCount": 0, "State": {"Status": self.state, "Pid": 42, "StartedAt": "2026-01-01T00:00:00Z"}, "Mounts": [mount]}
        engine = {"Id": self.ops.engine, "State": {"Running": True},
                  "HostConfig": {"PortBindings": container.PUBLISH},
                  "NetworkSettings": {"Ports": container.PUBLISH}}
        return [gateway, engine]

    def docker(self, verb, *args, timeout, stopping=None):
        self.assertGreater(timeout, 0)
        self.events.append(verb)
        if verb == self.fail:
            raise subprocess.TimeoutExpired("docker", 1)
        if verb == "ps":
            ids = list(self.started.values())
            if args[-1].startswith("volume="):
                ids = [self.started["pools"]]
            if args[-1].startswith("id="):
                ids = []
            if self.state:
                ids.append(self.ident)
            return "\n".join(ids).encode()
        if verb == "image":
            return self.image.encode()
        if verb == "exec":
            self.assertEqual(args[0], self.ops.engine)
            function = args[4]
            if function == "engine::workers::list":
                workers = [{"name": "gateway", "id": self.registration, "status": "connected"}] if self.state else []
                return json.dumps({"workers": workers}).encode()
            if function == "engine::functions::list":
                return json.dumps({"functions": [{"function_id": name, "worker_name": "gateway"}
                                                   for name in container.PANELS]}).encode()
            self.assertEqual(function, "configuration::get")
            return b'{"id":"gateway","value":{"listen":"0.0.0.0:8317","instances":[],"caps":[]}}'
        if verb == "create":
            self.assertIn("container:" + self.ops.engine, args)
            self.assertIn("type=volume,source=" + self.ops.volume + ",target=/run/managed,readonly,volume-nocopy", args)
            self.assertEqual(args[-1], self.plan["image"])
            self.state = "created"
            return self.ident.encode()
        if verb == "inspect":
            if "--format" in args:
                self.assertEqual(self.state, "exited")
                return self.ident.encode() + b" 0 exited 0 false"
            return json.dumps(self.rows()).encode()
        self.assertEqual(args[-1], self.ident)
        if verb == "start":
            self.assertEqual(self.state, "created")
            self.state = "running"
        elif verb == "kill":
            self.assertEqual(args[1], "TERM")
            self.state = "exited"
        elif verb == "wait":
            self.assertEqual(self.state, "exited")
        elif verb == "rm":
            self.assertIn(self.state, ("created", "exited"))
            self.state = None
        else:
            raise AssertionError(verb)
        return self.ident.encode()

    def test_exact_order_with_no_settings_member_or_handshake(self):
        self.front.start()
        self.assertTrue(self.serving.wait(3))
        self.front.withdraw()
        self.front.join()
        self.assertEqual([name for name in self.events if name in ("create", "inspect", "start", "kill", "wait", "rm")],
                         ["create", "inspect", "start", "inspect", "inspect", "kill", "wait", "inspect", "rm"])
        self.assertEqual(self.history[-1]["history"][-1]["phase"], "retired")
        self.assertIsNone(self.driver.socket_monitor.gateway)
        self.assertTrue(self.ops.removed.is_set())

    def test_withdrawal_does_not_wait_for_docker_start_reply(self):
        running, reply, term, kill = Event(), Event(), Event(), Event()

        def delayed(verb, *args, **kwargs):
            if verb == "kill":
                self.assertEqual(args[-1], self.ident)
                if args[1] == "TERM":
                    term.set()
                else:
                    self.assertEqual(args[1], "KILL")
                    self.state = "exited"
                    kill.set()
                return self.ident.encode()
            result = self.docker(verb, *args, **kwargs)
            if verb == "start":
                running.set()
                self.assertTrue(reply.wait(4))
            return result

        self.ops.docker = delayed
        with patch("managed.front_retire.DRAIN", 0.3):
            self.front.start()
            try:
                self.assertTrue(running.wait(2))
                self.front.withdraw()
                self.assertTrue(term.wait(1))
                self.assertTrue(kill.wait(2))
                self.assertNotIn("wait", self.events)
                self.assertNotIn("rm", self.events)
            finally:
                reply.set()
            self.front.join()
        self.assertEqual(self.events.count("start"), 1)
        self.assertEqual(self.events.count("rm"), 1)
        self.assertEqual(self.history[-1]["firstAlarm"], "gateway_killed")

    def test_a_core_stop_keeps_a_serving_gateway_until_its_withdrawal(self):
        self.front.decisions = SimpleNamespace(withdrawn=None, failed=False, expired=lambda: False,
                                               permitted=lambda: True)
        self.front.start()
        self.assertTrue(self.serving.wait(3))
        probes = self.events.count("exec")
        # A drain may take longer than any limit for lost readiness.
        with patch("managed.gateway_front.LOSS_SECONDS", 0.05), patch("managed.gateway_front.PROBE_SECONDS", 0.05):
            self.front.stopping.set()
            self.front.wake.set()
            self.front.worker.join(0.6)
        self.assertTrue(self.front.worker.is_alive())
        self.assertNotIn("kill", self.events)
        self.assertFalse(self.history[-1]["available"])
        self.assertLessEqual(self.events.count("exec") - probes, 3)
        last = self.history[-1]["history"][-1]
        self.assertEqual((last["phase"], last["reason"]), ("withdrawing", None))
        # A fault now is no reason to cut the answers it still carries.
        self.ops.fault.set()
        self.front.wake.set()
        self.front.worker.join(0.3)
        self.assertNotIn("kill", self.events)
        self.front.decisions.withdrawn = time.monotonic()
        self.front.withdraw()
        self.front.join()
        self.assertEqual(self.events.count("kill"), 1)
        self.assertEqual(self.history[-1]["history"][-1]["phase"], "retired")
        self.assertIsNone(self.history[-1]["firstAlarm"])

    def test_a_core_stop_before_service_ends_gateway_at_once(self):
        running, reply = Event(), Event()

        def delayed(verb, *args, **kwargs):
            result = self.docker(verb, *args, **kwargs)
            if verb == "start":
                running.set()
                self.assertTrue(reply.wait(4))
            return result

        self.ops.docker = delayed
        self.front.decisions = SimpleNamespace(withdrawn=None, failed=False, expired=lambda: False,
                                               permitted=lambda: True)
        self.front.start()
        self.assertTrue(running.wait(2))
        self.front.stopping.set()
        self.front.wake.set()
        reply.set()
        self.front.worker.join(3)
        self.assertFalse(self.front.worker.is_alive())
        self.assertEqual(self.events.count("kill"), 1)

    def test_lost_gateway_closes_once_and_preserves_the_alarm(self):
        self.front.start()
        self.assertTrue(self.serving.wait(3))
        self.ops.fault.set()
        self.front.wake.set()
        self.front.worker.join(3)
        self.assertTrue(self.front.released)
        self.assertEqual(self.history[-1]["firstAlarm"], "evidence_lost")
        self.assertFalse(self.history[-1]["available"])
        self.assertEqual(self.events.count("create"), 1)

    def test_uncertain_mutations_block_retirement(self):
        for step in ("create", "start", "rm"):
            case = Supervision()
            case.setUp()
            try:
                case.fail = step
                case.front.start()
                if step == "rm":
                    self.assertTrue(case.serving.wait(3))
                    case.front.withdraw()
                case.front.worker.join(3)
                with self.assertRaises(Unverified):
                    case.front.join()
                self.assertEqual(case.history[-1]["history"][-1]["phase"], "blocked")
                self.assertEqual(case.events.count(step), 1)
            finally:
                case.doCleanups()

    def test_identity_mount_and_network_drift_refuse_start(self):
        self.ops.ident = self.ident
        self.ops.image = self.image
        self.state = "created"
        for keys, value in (
            ((0, "Id"), "9" * 64), ((0, "Image"), "other"), ((0, "Config", "User"), "0:0"),
            ((0, "HostConfig", "NetworkMode"), "host"), ((0, "HostConfig", "Privileged"), True),
            ((0, "Mounts", 0, "Name"), "other"), ((0, "Mounts", 0, "RW"), True),
            ((1, "HostConfig", "PortBindings", "8317/tcp", 0, "HostIp"), "0.0.0.0"),
        ):
            rows = copy.deepcopy(self.rows())
            target = rows
            for key in keys[:-1]:
                target = target[key]
            target[keys[-1]] = value
            with self.subTest(keys=keys), patch.object(self.ops, "members"), \
                    patch.object(self.ops, "read", return_value=json.dumps(rows)), self.assertRaises(Unverified):
                self.ops.inspect("created", time.monotonic() + 2)

    def test_registration_faults_do_not_become_core_faults(self):
        driver = docker_task.DockerTask.__new__(docker_task.DockerTask)
        driver.backend = "backend"
        driver.console = False
        driver.gateway = None
        names = driver.expected().union(WORKERS)
        rows = [{"name": name, "status": "connected"} for name in names]
        good = {"name": "gateway", "id": "original", "status": "connected"}
        driver.call = Mock(return_value={"workers": [*rows, good]})
        self.assertFalse(driver.connected())
        self.assertEqual(driver.failure_cause, "unexpected_registration")
        driver.gateway = self.ops
        self.ops.starting = True
        self.ops.worker_id = "original"
        self.assertTrue(driver.connected())
        self.assertFalse(self.ops.fault.is_set())
        driver.call.return_value = {"workers": rows}
        self.assertTrue(driver.connected())
        self.assertFalse(self.ops.fault.is_set())
        driver.call.return_value = {"workers": rows + [{**good, "id": "changed"}]}
        before = self.ops.change
        self.assertTrue(driver.connected())
        self.assertIsNot(self.ops.change, before)
        self.assertFalse(self.ops.fault.is_set())
        for extra in ([good, good], [{**good, "namespace": "other"}]):
            driver.call.return_value = {"workers": rows + extra}
            self.ops.fault.clear()
            self.assertTrue(driver.connected())
            self.assertTrue(self.ops.fault.is_set())
        driver.call.return_value = {"workers": [good]}
        self.assertFalse(driver.connected())
        self.assertEqual(driver.failure_cause, "registration_missing")

    def test_writer_proof_uses_only_this_created_id_until_removal(self):
        ids = [*self.started.values(), self.ident]
        self.ops.ident = self.ident
        records = [f"{ident} {role} running 0 false 0 1 -" for role, ident in self.started.items()]
        for removing, removed, extra, success in (
            (False, False, [self.ident], True), (False, False, [], False),
            (False, False, ["d" * 64], False), (True, False, [self.ident], True),
            (True, False, [], True), (True, True, [self.ident], False), (True, True, [], True),
        ):
            self.ops.removing = removing
            if removed:
                self.ops.removed.set()
            self.driver.docker = Mock(side_effect=["\n".join(ids[:-1] + extra).encode(), "\n".join(records).encode()])
            if success:
                self.assertIsNone(restart_stop.inspect(self.driver, time.monotonic() + 2))
            else:
                with self.assertRaises(ValueError):
                    restart_stop.inspect(self.driver, time.monotonic() + 2)

    def test_detached_archive_imports_and_incomplete_package(self):
        case = test_managed_release.Release()
        case.setUp()
        self.addCleanup(case.doCleanups)
        case.publish("b")
        root = case.root / "detached"
        case.install(case.archive, root)
        observed = archive_gateway.isolated(root)
        self.assertTrue(observed)
        archive_gateway.isolated(root, imports=True)
        for module in release.HOST_FILES:
            if not module.startswith(("front_", "gateway_")):
                continue
            path = root / "managed" / module
            saved = path.with_suffix(".missing")
            path.rename(saved)
            try:
                with self.subTest(module=module), self.assertRaisesRegex(AssertionError, "import failed"):
                    archive_gateway.isolated(root, imports=True)
            finally:
                saved.rename(path)
