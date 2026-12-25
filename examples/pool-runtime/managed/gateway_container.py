"""Docker operations on the one Gateway created for this writer attempt."""
from concurrent.futures import Future
from enum import Enum
from functools import partial
import http.client
import json
import re
import subprocess
from threading import Event
import time

from managed import console_port, provisioning_port
from managed.check_layout import volume_holders
from managed.docker_task import EXIT_STATE, command
from managed.front_peer import require
from managed.restart_stop import EXPECTED
from managed.task_files import MANAGER
from supervise import unique_fields

PROJECT = "com.docker.compose.project"
SERVICE = "com.docker.compose.service"
PUBLISH = {"8317/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18317"}]}
PANELS = {"gateway::team::" + name for name in console_port.PANELS}
ID = re.compile("[0-9a-f]{64}")


class Reading(Enum):
    READY = "serving"
    UNREADY = "unavailable"
    UNKNOWN = "probe_unknown"
    UNCONFIGURED = "awaiting_configuration"


def loopback(port):
    """A published port as Docker reports it on the engine container."""
    return {f"{port.PORT}/tcp": [{"HostIp": "127.0.0.1", "HostPort": str(port.HOST_PORT)}]}


def ready(deadline):
    client = http.client.HTTPConnection("127.0.0.1", 18317, timeout=min(1, deadline - time.monotonic()))
    try:
        client.request("GET", "/readyz")
        reply = client.getresponse()
        body = json.loads(reply.read(128), object_pairs_hook=unique_fields)
        if type(body) is dict and set(body) == {"ready"}:
            if reply.status == 200 and body["ready"] is True:
                return True
            if reply.status == 503 and body["ready"] is False:
                return False
        raise ValueError("Incomplete readiness reply")
    finally:
        client.close()


class GatewayContainer:
    def __init__(self, driver):
        self.driver = driver
        self.core = driver.started.copy()
        require(set(self.core) == EXPECTED and len(set(self.core.values())) == len(EXPECTED)
                and all(ID.fullmatch(value) for value in self.core.values()))
        self.engine = self.core["engine"]
        self.plan = driver.gateway_plan
        self.console = driver.console
        self.publish = {**PUBLISH, **(loopback(console_port) if self.console else {}),
                        **(loopback(provisioning_port) if driver.provisioning else {})}
        self.volume = driver.project + "_managed-socket"
        self.cancelled = Event()
        self.fault = Event()
        self.ident = self.worker_id = self.process = None
        self.change = None
        self.candidate = None
        self.starting = self.removing = self.uncertain = False
        self.start_result: Future | None = None
        self.removed = Event()
        self.docker = partial(command, "docker", env=driver.host)

    def read(self, end, *args):
        return self.docker(*args, stopping=self.cancelled, timeout=min(3, end - time.monotonic()))

    def call(self, end, function, *args):
        output = self.read(end, "exec", self.engine, "iii", "--no-update-check", "call",
                           function, *args, "--engine", MANAGER, "--no-follow")
        return json.loads(output, object_pairs_hook=unique_fields)

    def members(self, end, *extra, retiring=False):
        invoke = partial(self.docker, timeout=end - time.monotonic()) if retiring else partial(self.read, end)
        ids = invoke("ps", "-aq", "--no-trunc", "--filter", "label=" + PROJECT + "=" + self.driver.project)
        require(sorted(ids.decode("ascii").splitlines()) == sorted([*self.core.values(), *extra]))
        holders = volume_holders(lambda *args, timeout: invoke(*args), self.volume, 3)
        require(holders == {item.encode("ascii") for item in (self.core["pools"], *extra)})

    def create(self, end):
        self.members(end)
        self.image = self.read(end, "image", "inspect", "--format", "{{.Id}}", self.plan["image"]).decode("ascii")
        require(re.fullmatch("sha256:[0-9a-f]{64}", self.image))
        require(not self.registrations(end))
        args = ["create", "--pull=never", "--init", "--read-only", "--cap-drop=ALL",
                "--security-opt=no-new-privileges:true", "--log-driver=none",
                "--user", self.plan["user"], "--network", "container:" + self.engine,
                "--cpus", str(self.plan["cpus"]), "--memory", str(self.plan["mem_limit"]),
                "--label", PROJECT + "=" + self.driver.project, "--label", SERVICE + "=gateway",
                "--mount", "type=volume,source=" + self.volume + ",target=/run/managed,readonly,volume-nocopy"]
        for key, value in self.plan["environment"].items():
            args.extend(["--env", key + "=" + value])
        require(not self.cancelled.is_set())
        self.uncertain = True
        output = self.docker(*args, self.plan["image"], timeout=min(5, end - time.monotonic()))
        ident = output.decode("ascii")
        require(ID.fullmatch(ident) and ident not in self.core.values())
        self.ident = ident
        self.driver.socket_monitor.gateway = ident
        return ident

    def inspect(self, state, end):
        self.members(end, self.ident)
        row, engine = json.loads(self.read(end, "inspect", self.ident, self.engine))
        require(engine["Id"] == self.engine and engine["State"]["Running"]
                and engine["HostConfig"]["PortBindings"] == self.publish
                and {key: value for key, value in engine["NetworkSettings"]["Ports"].items() if value}
                == self.publish)
        config, host = row["Config"], row["HostConfig"]
        require(row["Id"] == self.ident and row["Image"] == self.image and config["Image"] == self.plan["image"]
                and config["Labels"][PROJECT] == self.driver.project and config["Labels"][SERVICE] == "gateway"
                and config["User"] == "10003:10004" and not host["GroupAdd"]
                and config["Entrypoint"] == ["node", "/opt/pool/worker/dist/index.js"] and not config["Cmd"]
                and row["State"]["Status"] == state and row["RestartCount"] == 0
                and host["NetworkMode"] == "container:" + self.engine and not host["PortBindings"]
                and host["ReadonlyRootfs"] and host["Init"] and not host["Privileged"] and not host["CapAdd"]
                and host["CapDrop"] == ["ALL"] and host["LogConfig"]["Type"] == "none"
                and set(host["SecurityOpt"]) & {"no-new-privileges", "no-new-privileges:true"}
                and host["RestartPolicy"]["Name"] in ("", "no"))
        if state == "running":
            process = row["State"]["Pid"], row["State"]["StartedAt"]
            require(type(process[0]) is int and process[0] > 0 and isinstance(process[1], str)
                    and process[1] and self.process in (None, process))
            self.process = process
        env = dict(item.split("=", 1) for item in config["Env"])
        require(self.plan["environment"].items() <= env.items())
        require(len(row["Mounts"]) == 1)
        mount, = row["Mounts"]
        require(mount["Destination"] == "/run/managed" and mount["Type"] == "volume"
                and mount["Name"] == self.volume and mount["RW"] is False)
        return True

    def registrations(self, end):
        if self.console:
            return console_port.gateway_rows(partial(self.call, end))
        rows = self.call(end, "engine::workers::list")["workers"]
        gateways = [row for row in rows if row["name"] == "gateway" and row["status"] == "connected"]
        require(len(gateways) <= 1)
        if (gateways and self.worker_id and gateways[0]["id"] != self.worker_id
                and any(row.get("id") == self.worker_id for row in rows)):
            self.rechecking(None)
            return []
        return gateways

    def accepts(self, rows):
        if not self.starting or self.removing or len(rows) != 1:
            return False
        row, = rows
        identity = row.get("id")
        return isinstance(identity, str) and bool(identity) and row.get("namespace") in (None, "default")

    def observe(self, rows):
        if rows and not self.accepts(rows):
            self.fault.set()
        elif self.worker_id and (not rows or rows[0]["id"] != self.worker_id):
            self.rechecking(rows[0]["id"] if rows else None)

    def rechecking(self, identity):
        if identity is None or self.candidate != identity:
            self.candidate = identity
            self.change = object()

    def start(self, end):
        if self.cancelled.is_set():
            return
        self.starting = True
        self.docker("start", self.ident, timeout=min(5, end - time.monotonic()))

    def probe(self, end):
        self.inspect("running", end)
        rows = self.registrations(end)
        if not rows:
            return Reading.UNKNOWN, None
        require(self.accepts(rows))
        candidate = rows[0]["id"]
        if self.worker_id and candidate != self.worker_id:
            self.rechecking(candidate)
        if self.console:
            found = console_port.owners(partial(self.call, end), PANELS)
            require(found is not None)
            owned = {name for name, worker in found.items() if worker == "gateway"}
        else:
            functions = self.call(end, "engine::functions::list", "include_internal=true",
                                  "prefix=gateway::team::")["functions"]
            owned = {row["function_id"] for row in functions if row.get("worker_name") == "gateway"}
        entry = self.call(end, "configuration::get", "--json", '{"id":"gateway","raw":true}')
        require(entry["id"] == "gateway")
        value = entry["value"]
        require(value["instances"] == [] and value["caps"] == [])
        require(value["listen"] in ("127.0.0.1:8317", "0.0.0.0:8317"))
        if not PANELS <= owned:
            return Reading.UNKNOWN, None
        if value["listen"] == "127.0.0.1:8317":
            # Wait indefinitely only for a live, deliberately private listener.
            check = "fetch('http://127.0.0.1:8317/livez').then(r=>process.exit(r.status===200?0:1))"
            self.read(end, "exec", self.ident, "node", "-e", check)
            reading = Reading.UNCONFIGURED
        else:
            reading = Reading.READY if ready(end) else Reading.UNREADY
        if self.worker_id != candidate:
            # Recheck the complete container identity around registration replay.
            self.inspect("running", end)
            confirmed = self.registrations(end)
            if not confirmed or confirmed[0]["id"] != candidate:
                return Reading.UNKNOWN, None
            require(self.accepts(confirmed))
        return reading, candidate

    def signal(self, ident, name, end):
        require(ident == self.ident)
        try:
            self.docker("kill", "--signal", name, ident, timeout=end - time.monotonic())
        except subprocess.SubprocessError:
            # It may already be dead. Only the independent inspection counts.
            pass

    def term(self, ident, end):
        self.signal(ident, "TERM", end)

    def kill(self, ident, end):
        self.signal(ident, "KILL", end)

    def exited(self, role, ident, end):
        require(role == "gateway" and ident == self.ident)
        # Keep the KILL watchdog armed until a late start can no longer
        # follow an apparent exit. An ambiguous start blocks replacement.
        if self.start_result is None:
            return False
        self.start_result.result(timeout=max(0, end - time.monotonic()))
        if not self.starting:
            # Cancelled on the worker before it issued a start.
            return True
        self.docker("wait", ident, timeout=end - time.monotonic())
        row = self.docker("inspect", "--format", "{{.Id}} {{.RestartCount}} " + EXIT_STATE,
                          ident, timeout=end - time.monotonic())
        prefix = ident.encode("ascii") + b" 0 "
        return row.startswith(prefix) and self.driver.verified_exit(row[len(prefix):]) is not None

    def remove(self, role, ident, end):
        require(role == "gateway" and ident == self.ident)
        self.removing = True
        return self.docker("rm", ident, timeout=end - time.monotonic()) == ident.encode("ascii")

    def detached(self, ident, end):
        require(ident == self.ident)
        if self.docker("ps", "-aq", "--no-trunc", "--filter", "id=" + ident, timeout=end - time.monotonic()):
            return False
        self.members(end, retiring=True)
        self.driver.socket_monitor.gateway = None
        self.removed.set()
        return True

    def released(self, end):
        self.members(end, retiring=True)
        return self.ident is None or self.removed.is_set()
