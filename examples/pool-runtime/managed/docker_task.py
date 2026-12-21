"""Control a fresh Compose project from the host. No container gets Docker access."""
import json
import math
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

from managed.check_layout import BindLayoutError
from managed import supervision
from managed.task_files import MANAGER, WORKERS, TaskPathError, VaultKeyError, check_plan, prepare
from supervise import unique_fields, validate_report_zone

HERE = Path(__file__).resolve().parent
COMMANDS = HERE.parent / "commands"
EXIT_STATE = "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}"
WRITER_EXITS = {
    b"exited 81 false": "81 writer_fault",
    b"exited 82 false": "82 freshness_expired",
    b"exited 83 false": "83 shutdown_timeout",
}
SOCKET = ["python3", "-IBS", "/opt/pool/socket_access.py"]
ROLES = {"grant-enrollment": "access", "link-enrollment": "watch", "grant-sampling": "writer"}


class GenerationLost(Exception):
    pass


class GenerationUnavailable(Exception):
    def __init__(self, database_unavailable):
        super().__init__()
        self.database_unavailable = database_unavailable


def command(*args, env=None, timeout=5, stopping=None):
    deadline = time.monotonic() + timeout
    if timeout <= 0 or (stopping and stopping.is_set()):
        raise TimeoutError
    with subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as child:
        try:
            while True:
                left = deadline - time.monotonic()
                if left <= 0 or (stopping and stopping.is_set()):
                    raise subprocess.TimeoutExpired(args, timeout)
                try:
                    output, _ = child.communicate(timeout=min(left, 0.1) if stopping else left)
                    break
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if child.poll() is None:
                child.kill()
        if child.returncode:
            raise subprocess.CalledProcessError(child.returncode, args)
        return output.strip()


class DockerTask:
    def __init__(self, base, inputs, task, pool, drain_ms, sampling=False, snapshot_only=False):
        self.snapshot_only = snapshot_only
        self.sampling = sampling
        self.base = base
        self.inputs, self.task = inputs, task
        self.owner = None
        self.run_files = None
        self.staged = None
        self.recovery = None
        self.death = None
        self.writer_exit = None
        self.health = None
        self.startup_deadline = None
        self.pool, self.drain_ms = pool, drain_ms
        self.started = {}
        self.created = False
        self.release_blocked = False
        self.watchdog_reported = False
        self.supervision: supervision.Attempt | None = None
        self.writer_evidence: supervision.WriterEvidence | None = None
        self.writer_terminal: supervision.Terminal | None = None
        self.probe_stop = None
        self.probe_deadline = None
        self.pause_enabled = False
        self.serving_failure = None
        self.backend = None
        self.project = "managed-" + secrets.token_hex(12)
        self.compose = ["docker", "compose", "--env-file", os.devnull, "-p", self.project,
                        "-f", base, "-f", HERE / "compose.yaml", "-f", task / "task.json"]
        self.host = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"],
                     "POOLS_IMAGE": os.environ["POOLS_IMAGE"],
                     "POOLS_DSN_FILE": str(task / "pools.dsn")}

    def stage(self):
        self.staged = prepare(self.inputs, self.task, self.pool, self.drain_ms, self.sampling,
                              self.snapshot_only, supervision=self.supervision, run_files=self.run_files)

    def bounded(self, seconds):
        if self.startup_deadline is not None and self.observer.failed:
            raise ValueError("Host observation failed")
        for deadline in (self.startup_deadline, self.probe_deadline):
            if deadline is not None:
                seconds = min(seconds, deadline - time.monotonic())
        return seconds

    def dc(self, *args, timeout=5):
        return command(*self.compose, *args, timeout=self.bounded(timeout), env=self.host, stopping=self.probe_stop)

    def docker(self, *args, timeout=5):
        return command("docker", *args, timeout=self.bounded(timeout), env=self.host, stopping=self.probe_stop)

    def setup(self, script, *args, role="writer", timeout=10, predecessor_file=None):
        if (HERE.parent / "release.json").is_file():
            entry = COMMANDS / Path(script).with_suffix(".mjs")
        else:
            entry = HERE.parents[2] / "workers/pools/src/setup" / script
        return command("node", entry, *args, timeout=self.bounded(timeout), stopping=self.probe_stop, env={
            "PATH": self.host["PATH"], "POOL_NAME": self.pool,
            "POOL_OWNER_FILE": str(predecessor_file or self.task / "owner"),
            "POOL_DATABASE_URL_FILE": str((self.inputs if predecessor_file else self.task) / (role + ".dsn")),
            "POOL_WATCH_ALIAS_FILE": str(self.task / "watch-alias.key"),
            "ACCESS_CONFIG_FILE": str(self.task / "access.json"),
        })

    def preflight(self):
        try:
            step = "private inputs and task permissions"
            if self.staged is None:
                self.stage()
            additions = self.staged
            step = "reporting time zone"
            validate_report_zone(HERE.parent, additions["pools"]["environment"]["LEDGER_ZONE"])
            step = "Docker Compose configuration"
            plan = json.loads(self.dc("config", "--format", "json", timeout=15))
            step = "service identities, mounts and socket layout"
            self.backend = check_plan(plan, additions, self.task)
            env = plan["services"]["pools"]["environment"]
            self.pause_enabled = env.get("POOL_DB_PAUSE_MS") != "0"
            if self.run_files:
                self.run_files.prepared(self, plan)
            step = "empty Compose project"
            if self.dc("ps", "-aq") or plan["name"] != self.project:
                raise ValueError
            step = "shared audit outbox for writer and Access"
            self.setup("outbox.ts", timeout=20)
            step = "Watch login, pool name and alias key"
            self.setup("scope.ts", role="watch")
            step = "sampler grants"
            if self.sampling:
                # These writer-owned tables exist only after the first bootstrap.
                # Refuse before any container can use a sampler login.
                self.grant("grant-sampling")
        except TaskPathError as error:
            print(f"Preflight failed checking {error}. Supply an existing canonical absolute path without symlinks.",
                  file=sys.stderr)
            raise
        except VaultKeyError:
            print("Preflight failed checking vault.key. Supply 64 lowercase hex digits with no newline.",
                  file=sys.stderr)
            raise
        except BindLayoutError:
            print("Preflight failed checking Compose bind options. Require rprivate and no host path creation.",
                  file=sys.stderr)
            raise
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
            # Show the failed prerequisite, never an exception with operator inputs.
            print(f"Preflight failed checking {step}.", file=sys.stderr)
            raise
        print("Private inputs, socket declarations and audit table verified.", flush=True)

    def start(self, name):
        if self.supervision is None:
            raise ValueError("Missing managed launch counters")
        launched_at = supervision.now_ms()
        self.created = True
        self.dc("up", "-d", "--no-deps", "--no-build", "--no-recreate", "--pull", "never",
                name, timeout=30)
        self.started[name] = self.container(name)
        if name == "pools":
            self.writer_evidence = supervision.WriterEvidence(
                self.supervision, (self.run_files.root if self.run_files else self.task) / "pools-health",
                self.started[name], launched_at)

    def container(self, name):
        ident = self.dc("ps", "-aq", name).decode("ascii")
        if not re.fullmatch("[0-9a-f]{64}", ident):
            raise ValueError
        return ident

    def live(self):
        if not self.started:
            return True
        rows = self.docker("inspect", "--format", "{{.State.Status}} {{.RestartCount}}",
                           *self.started.values()).splitlines()
        live = rows == [b"running 0"] * len(self.started)
        if live and self.writer_evidence:
            self.writer_evidence.observe()
        return live

    def call(self, function, *args):
        try:
            raw = self.docker("exec", self.started["engine"], "iii", "--no-update-check",
                              "call", function, *args, "--engine", MANAGER, "--no-follow")
            return json.loads(raw, object_pairs_hook=unique_fields)
        except subprocess.TimeoutExpired:
            if self.probe_deadline is not None:
                raise
            return {}
        except (ValueError, subprocess.SubprocessError):
            return {}

    def status(self, name):
        return self.call(name + "::status")

    def workers(self):
        return {row["name"] for row in self.call("engine::workers::list").get("workers", [])
                if row["status"] == "connected"}

    def expected(self):
        return {"state", "cron", "secrets", "tailscale", "events", self.backend}

    def dependencies(self):
        names = self.workers()
        if names.intersection((*WORKERS, "gateway")):
            raise ValueError
        return self.expected() <= names

    def connected(self):
        names = self.workers()
        return self.expected().union(WORKERS) <= names and "gateway" not in names

    def watch_registered(self):
        # Watch serves its status only after monitor setup. Only Gateway may invoke it.
        listing = self.call("engine::functions::list", "include_internal=true", "prefix=watch::")
        return any(row.get("function_id") == "watch::status" and row.get("worker_name") == "watch"
                   for row in listing.get("functions", []))

    def registered(self):
        return (self.connected() and self.status("ledger").get("state") == "ready"
                and self.watch_registered())

    def serving_registered(self):
        # A failed Ledger maintenance pass is different from a missing worker.
        return self.connected() and self.watch_registered()

    def proxy_ready(self):
        try:
            self.docker("exec", self.started["proxy"], *SOCKET, "published", "proxy")
            self.docker("exec", self.started["proxy"], "/bin/restrict", "/bin/pool-proxy", "check")
            return True
        except subprocess.SubprocessError:
            return False

    def sockets_ready(self):
        for role in ("pools", "proxy"):
            self.docker("exec", self.started[role], *SOCKET, "check", role)
        return True

    def generation(self):
        try:
            raw = self.setup("generation.ts", timeout=7)
        except subprocess.CalledProcessError as error:
            if error.returncode == 3:
                raise GenerationLost from None
            if error.returncode in (74, 75):
                raise GenerationUnavailable(error.returncode == 75) from None
            raise
        if not re.fullmatch(rb"[1-9][0-9]{0,15}", raw) or int(raw) > 2**53 - 1:
            raise ValueError
        return int(raw)

    def grant(self, action):
        self.setup("database.ts", action, role=ROLES[action], timeout=15)

    def admission(self, generation):
        with (self.task / "ready").open("x", encoding="ascii") as ready:
            ready.write(str(generation) + "\n")
        if self.writer_evidence:
            self.writer_evidence.admitted(generation)
        if self.snapshot_only:
            print("Sampling off: snapshot-only mode. Draft and review inventory before replacement.", flush=True)
        print(f"Managed pool ready at generation {generation}. Gateway remains stopped.", flush=True)

    def suspend_admission(self):
        if self.created:
            (self.task / "ready").unlink(missing_ok=True)

    def close_admission(self):
        if self.recovery:
            self.recovery.closing()
        self.startup_deadline = None
        self.probe_stop = None
        self.probe_deadline = None
        self.suspend_admission()

    def report_writer_exit(self, result, ident):
        self.writer_terminal = None
        match = re.fullmatch(rb"exited ([0-9]{1,3}) (true|false)", result)
        if match and int(match[1]) <= 255:
            self.writer_exit = (int(match[1]), match[2] == b"true")
        if self.writer_evidence and re.fullmatch(rb"exited [0-9]+ false", result):
            self.writer_terminal = self.writer_evidence.terminal(ident)
        # An unsuccessful stop can be followed by a second inspection after KILL.
        reason = WRITER_EXITS.get(result)
        if reason and not self.watchdog_reported:
            self.watchdog_reported = True
            print(f"Pools watchdog exit {reason}", file=sys.stderr, flush=True)

    def stop(self, name, seconds, deadline):
        # Recover a container ID even when the command that started it timed out.
        ident = self.started.get(name) or self.container(name)
        left = min(seconds, deadline - time.monotonic())
        try:
            self.docker("stop", "--time", str(max(0, math.ceil(left))), ident, timeout=left)
            result = self.docker("inspect", "--format", EXIT_STATE, ident,
                                 timeout=min(2, deadline - time.monotonic()))
            if name == "pools":
                self.report_writer_exit(result, ident)
            return result == b"exited 0 false"
        except (OSError, subprocess.SubprocessError):
            self.docker("kill", ident, timeout=2)
            return False

    def kill_writer(self):
        self.release_blocked = True
        ident = self.started.get("pools") or self.container("pools")
        try:
            self.docker("kill", "--signal", "KILL", ident, timeout=3)
        except subprocess.SubprocessError:
            # The request may have reached Docker, or the writer may have exited.
            pass
        result = self.docker("inspect", "--format", EXIT_STATE, ident)
        if not re.fullmatch(rb"exited [0-9]+ (true|false)", result):
            raise RuntimeError
        self.report_writer_exit(result, ident)
        self.release_blocked = False

    def cleanup(self):
        if self.release_blocked:
            # Compose down would send TERM to the writer first.
            raise RuntimeError
        if self.created:
            # Never delete an application data volume. Only this task's
            # three ephemeral socket volumes can be retired automatically.
            self.dc("down", "--timeout", "1", timeout=20)
            for volume in ("managed-socket", "inbound", "outbound"):
                name = self.project + "_" + volume
                if self.docker("volume", "ls", "-q", "--filter", "name=^" + name + "$",
                               "--filter", "label=com.docker.compose.project=" + self.project):
                    self.docker("volume", "rm", name)
