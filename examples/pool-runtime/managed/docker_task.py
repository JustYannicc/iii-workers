"""Control a fresh Compose project from the host. No container gets Docker access."""
from functools import partial
import json
import math
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

from managed import console_port, host_control, start_help, supervision, trace_admission
from managed.check_layout import BindLayoutError, LayoutError, SocketMonitor, volume_holders
from managed.failure_modes import check_children, label
from managed.host_schema import FAILURE_CAUSES, PROXY_EXITS, SERVICES, SERVICE_EXITS
from managed.task_files import (
    MANAGER, RESERVED_PORTS, WORKERS, FailureModeError, Refusal, TaskNotFreshError, TaskPathError, VaultKeyError,
    check_plan, check_worker_modes, prepare,
)
from supervise import unique_fields, validate_report_zone

HERE = Path(__file__).resolve().parent
COMMANDS = HERE.parent / "commands"
COMPOSE_CONFIG_SECONDS = 15
LEASE_SECONDS = 7
# When a second look at the lease starts, if the first one has no good answer by then. Its own three seconds to
# connect then reach past the five after which a resolver asks again for a name whose answer was lost. And a
# name server that restarts on this host, and refuses every question meanwhile, is usually back by then.
SECOND_LEASE_AFTER = 2.5
# The lease could not be read, the database is away, or it has no free connection.
INCONCLUSIVE = (74, 75, 76)
LEASE_LOST = 3
EXIT_STATE = "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}"
WRITER_EXITS = {
    b"exited 81 false": "81 writer_fault",
    b"exited 82 false": "82 freshness_expired",
    b"exited 83 false": "83 shutdown_timeout",
}
SOCKET = ["python3", "-IBS", "/opt/pool/socket_access.py"]
ROLES = {"grant-enrollment": "access", "link-enrollment": "watch", "grant-sampling": "writer"}


class GenerationLost(Exception):
    observer_cause = "generation_changed"


class GenerationUnavailable(Exception):
    observer_cause = "generation_unverified"

    def __init__(self, database_unavailable):
        super().__init__()
        self.database_unavailable = database_unavailable


class NoAnswer(subprocess.SubprocessError):
    """A serving check whose command failed. It says nothing about the pool."""

    def __init__(self, error, stage, service=None):
        super().__init__()
        self.stage, self.service = stage, service
        if isinstance(error, subprocess.CalledProcessError):
            self.reason = f"exit {error.returncode}"
        else:
            self.reason = "not started" if isinstance(error, OSError) else "no JSON"


class SocketCleanupError(RuntimeError):
    def __init__(self, cause):
        self.cause = cause
        super().__init__(cause)


def command(*args, env=None, timeout=5, stopping=None):
    deadline = time.monotonic() + timeout
    if timeout <= 0 or (stopping and stopping.is_set()):
        raise TimeoutError
    # A session of its own: Ctrl-C in the terminal must not end a running docker stop.
    with subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, start_new_session=True) as child:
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


DYING = []


def command_twice(*args, env=None, timeout=5, after=1, again=(), certain=(), stopping=None):
    """The same command up to twice, both within `timeout`. The second starts after `after` seconds, unless the first
    has answered by then, or failed with a code that is not in `again`: that counts at once, and so does one in
    `certain`, whoever finds it. The first answer counts. Any other failure of a second one beside it says nothing
    about the first. If `timeout` ends before the second could start, there is only the first."""
    began, children, tries, inconclusive = time.monotonic(), [], 0, None
    if timeout <= 0 or (stopping and stopping.is_set()):
        raise TimeoutError
    DYING[:] = [child for child in DYING if child.poll() is None]
    try:
        while True:
            running = [child for child in children if child.returncode is None]
            spent = time.monotonic() - began
            if spent >= timeout or (stopping and stopping.is_set()):
                raise inconclusive or subprocess.TimeoutExpired(args, timeout)
            if tries == 0 or (tries == 1 and spent >= after):
                tries += 1
                try:
                    children.append(beside(args, env) if running else started(args, env))
                except OSError:
                    # Without a second one the first still counts for itself.
                    if not children:
                        raise
            elif not running and (tries == 2 or timeout <= after):
                raise inconclusive
            for child in running:
                if child.poll() is None:
                    continue
                if child.returncode == 0:
                    return child.stdout.read().strip()
                failure = subprocess.CalledProcessError(child.returncode, args)
                if child.returncode in again:
                    inconclusive = failure
                elif child is children[0] or child.returncode in certain or len(running) == 1:
                    raise failure
            time.sleep(0.02)
    finally:
        # Nobody waits for the end of a killed one. On a busy host that can take seconds, and the answer is there.
        for child in children:
            child.stdout.close()
            if child.poll() is None:
                child.kill()
                DYING.append(child)


def started(args, env):
    # A session of its own, as for every command.
    return subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, start_new_session=True)


def beside(args, env):
    """At the lowest priority: on a busy host it must not slow down the answer that is coming."""
    child = started(("nice", "-n", "19", *args), env)
    try:
        # Where the scheduler shares the time among sessions, only this counts between two of them.
        Path(f"/proc/{child.pid}/autogroup").write_text("19")
    except OSError:
        pass
    return child


class DockerTask:
    full_reported = False
    # Workers the last look found gone while nothing else was wrong with the registrations.
    missing = ()

    def __init__(self, base, inputs, task, pool, drain_ms, sampling=False, snapshot_only=False, *,
                 release_backend=None, trace_policy=None):
        self.supervised_front = self.console = self.provisioning = False
        self.gateway = self.gateway_plan = None
        self.trace_policy = trace_policy
        self.expected_observability = None
        self.release_backend = release_backend
        self.snapshot_only = snapshot_only
        self.sampling = sampling
        self.base = base
        self.inputs, self.task = inputs, task
        self.owner = None
        self.run_files = None
        self.staged = None
        self.recovery = None
        self.death = None
        self.health = None
        self.observer = None
        self.startup_deadline = None
        self.pool, self.drain_ms = pool, drain_ms
        self.started = {}
        self.exited = None
        self.socket_monitor = None
        self.created = False
        self.release_blocked = False
        self.watchdog_reported = False
        self.watch_redaction_confirmed = False
        self.watch_redaction_reported = False
        self.unconfirmed_reported = set()
        self.supervision: supervision.Attempt | None = None
        self.writer_evidence: supervision.WriterEvidence | None = None
        self.writer_terminal: supervision.Terminal | None = None
        self.writer_exit = None
        self.failure_cause = None
        self.failure_service = None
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
                              self.snapshot_only, backend=self.release_backend, supervision=self.supervision,
                              run_files=self.run_files)

    def fail(self, cause, service=None):
        if isinstance(cause, str) and cause in FAILURE_CAUSES:
            self.failure_cause = cause
            self.failure_service = service if isinstance(service, str) and service in SERVICES else None

    def clear_failure(self):
        self.failure_cause = None
        self.failure_service = None

    def stop_failure(self, cause, service):
        if self.failure_cause in (None, "service_state_unverified"):
            self.fail(cause, service)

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

    def setup(self, script, *args, role="writer", timeout=10, predecessor_file=None, run=None):
        if (HERE.parent / "release.json").is_file():
            entry = COMMANDS / Path(script).with_suffix(".mjs")
        else:
            entry = HERE.parents[2] / "workers/pools/src/setup" / script
        return (run or command)("node", entry, *args, timeout=self.bounded(timeout), stopping=self.probe_stop, env={
            "PATH": self.host["PATH"], "POOL_NAME": self.pool,
            "POOL_OWNER_FILE": str(predecessor_file or self.task / "owner"),
            "POOL_DATABASE_URL_FILE": str((self.inputs if predecessor_file else self.task) / (role + ".dsn")),
            "POOL_WATCH_ALIAS_FILE": str(self.task / "watch-alias.key"),
            "ACCESS_CONFIG_FILE": str(self.task / "access.json"),
        })

    def preflight(self):
        self.clear_failure()
        try:
            step, cause = "private inputs and task permissions", "input_file_invalid"
            if self.staged is None:
                self.stage()
            additions = self.staged
            check_worker_modes(additions)
            check_children(additions, self.release_backend)
            step, cause = "reporting time zone", "report_zone_invalid"
            validate_report_zone(HERE.parent, additions["pools"]["environment"]["LEDGER_ZONE"])
            step, cause = "Docker Compose configuration", "compose_config_failed"
            plan = json.loads(self.dc("config", "--format", "json", timeout=COMPOSE_CONFIG_SECONDS))
            step, cause = "service identities, mounts and socket layout", "service_layout_invalid"
            self.backend = check_plan(plan, additions, self.task, self.release_backend,
                                      supervised_front=self.supervised_front, console=self.console,
                                      provisioning=self.provisioning)
            if self.supervised_front:
                self.gateway_plan = plan["services"]["gateway"]
            env = plan["services"]["pools"]["environment"]
            self.pause_enabled = env.get("POOL_DB_PAUSE_MS") != "0"
            if self.run_files:
                self.run_files.prepared(self, plan)
            step, cause = "empty Compose project", "service_state_unverified"
            if self.dc("ps", "-aq"):
                cause = "project_not_empty"
                raise ValueError
            if plan["name"] != self.project:
                raise ValueError
            step, cause = "shared audit outbox for writer and Access", "audit_check_failed"
            self.setup("outbox.ts", timeout=20)
            step, cause = "Watch login, pool name and alias key", "watch_scope_failed"
            self.setup("scope.ts", role="watch")
            if self.sampling:
                step, cause = "sampler grants", "sampler_grant_failed"
                self.grant("grant-sampling")
        except TaskPathError as error:
            self.fail(error.cause)
            print(f"Preflight failed checking {error}. Supply an existing canonical absolute path without symlinks.",
                  file=sys.stderr)
            raise
        except VaultKeyError:
            self.fail("vault_key_invalid", "proxy")
            print("Preflight failed checking vault.key. Supply 64 lowercase hex digits with no newline.",
                  file=sys.stderr)
            raise
        except FailureModeError as error:
            self.fail("service_layout_invalid", error.service)
            print(f"Preflight failed checking {error}.", file=sys.stderr)
            raise
        except BindLayoutError:
            self.fail("bind_layout_invalid")
            print("Preflight failed checking Compose bind options. Require rprivate and no host path creation.",
                  file=sys.stderr)
            raise
        except (LayoutError, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
            if isinstance(error, (Refusal, TaskNotFreshError)) and cause == "input_file_invalid":
                cause = error.cause
            self.fail(cause, {"pool_invalid": "pools", "access_config_invalid": "access",
                              "watch_config_invalid": "watch", "watch_scope_failed": "watch",
                              "sampling_input_invalid": "pools", "sampler_grant_failed": "pools"}.get(cause))
            print(f"Preflight failed checking {step}.", file=sys.stderr)
            start_help.say(start_help.REFUSED.get(cause))
            if cause in ("audit_check_failed", "watch_scope_failed", "sampler_grant_failed") and self.explicit():
                start_help.say(start_help.database(self.task / "writer.dsn", 3))
            raise
        if self.trace_policy:
            try:
                self.expected_observability = self.trace_policy.prepare(self.supervision, self.observer)
            except Exception as error:
                self.fail("input_file_invalid", "engine")
                start_help.trace_policy(error)
                raise
        # From here on this host may have run an engine, even if the next step fails.
        host_control.engine_starting()
        print("Private inputs, socket declarations and audit table verified.", flush=True)

    def explicit(self):
        # An automatic replacement has a deadline and nobody at the terminal.
        return (self.supervision is not None and self.supervision.launch_ordinal == 0
                and not (self.probe_stop and self.probe_stop.is_set()))

    def start(self, name):
        if self.supervision is None:
            raise ValueError("Missing managed launch counters")
        launched_at = supervision.now_ms()
        self.clear_failure()
        self.created = True
        try:
            self.dc("up", "-d", "--no-deps", "--no-build", "--no-recreate", "--pull", "never",
                    name, timeout=30)
        except (OSError, subprocess.SubprocessError):
            self.fail("service_start_failed", name)
            if self.explicit():
                start_help.say(start_help.service(self, name))
            raise
        self.started[name] = self.container(name)
        if name == "engine" and self.release_backend is not None:
            try:
                ports = self.docker("exec", self.started[name], "cat", "/proc/sys/net/ipv4/ip_local_reserved_ports")
                if ports != RESERVED_PORTS.encode():
                    raise ValueError
            except (OSError, ValueError, subprocess.SubprocessError):
                self.fail("service_layout_invalid", name)
                print("Managed engine port reservations unverified.", file=sys.stderr, flush=True)
                raise
        if name == "pools":
            self.writer_evidence = supervision.WriterEvidence(
                self.supervision, (self.run_files.root if self.run_files else self.task) / "pools-health",
                self.started[name], launched_at)

    def container(self, name):
        try:
            ident = self.dc("ps", "-aq", name).decode("ascii")
        except (UnicodeError, OSError, subprocess.SubprocessError):
            self.fail("service_state_unverified", name)
            raise
        if not re.fullmatch(r"[0-9a-f]{64}", ident):
            self.fail("service_state_unverified", name)
            raise ValueError
        return ident

    def unanswered(self, error, stage, service=None):
        """While serving, a command that failed or took too long is no finding. Otherwise the caller decides."""
        if self.probe_deadline is None:
            return
        if isinstance(error, (TimeoutError, subprocess.TimeoutExpired)):
            raise error
        raise NoAnswer(error, stage, service) from None

    def live(self):
        if not self.started:
            return True
        if self.failure_cause == "service_state_unverified":
            self.clear_failure()
        names = tuple(self.started)
        try:
            rows = self.docker("inspect", "--format", "{{.State.Status}} {{.RestartCount}}",
                               *self.started.values()).splitlines()
        except (OSError, subprocess.SubprocessError) as error:
            self.unanswered(error, "inspect")
            self.fail("service_state_unverified")
            raise
        if len(rows) != len(names):
            self.fail("service_state_unverified")
            return False
        for name, row in zip(names, rows):
            if row == b"running 0":
                continue
            match = re.fullmatch(rb"([a-z]+) ([0-9]+)", row)
            if match is None:
                self.fail("service_state_unverified", name)
            elif match[1] == b"running" and match[2] != b"0":
                self.fail("service_restarted", name)
            elif match[1] == b"exited":
                self.exited = name
                self.fail("service_exited", name)
            else:
                self.fail("service_state_unverified", name)
            return False
        if self.writer_evidence:
            self.writer_evidence.observe()
        return True

    def read(self, function, *args):
        raw = self.docker("exec", self.started["engine"], "iii", "--no-update-check",
                          "call", function, *args, "--engine", MANAGER, "--no-follow")
        return json.loads(raw, object_pairs_hook=unique_fields)

    def call(self, function, *args):
        try:
            result = self.read(function, *args)
            if isinstance(result, dict):
                return result
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            # A plain ValueError is JSON that breaks our rules, so it is an answer.
            if type(error) is not ValueError:
                role = function.partition("::")[0]
                self.unanswered(error, "serving", role if role in SERVICES else "engine")
            if isinstance(error, OSError):
                raise
        self.fail("service_state_unverified", "engine")
        return {}

    def status(self, name):
        return self.call(name + "::status")

    def workers(self):
        if self.console:
            return self.pool_workers()
        rows = self.call("engine::workers::list").get("workers")
        if not isinstance(rows, list):
            self.fail("service_state_unverified", "engine")
            return set()
        connected = [row for row in rows if row["status"] == "connected"]
        if self.gateway is not None:
            registrations = [row for row in connected if row["name"] == "gateway"]
            self.gateway.observe(registrations)
        return {row["name"] for row in connected}

    def pool_workers(self):
        """The same answer beside a published console port, from the pool's own namespace alone."""
        served = console_port.worker_functions(WORKERS, self.backend)
        found = console_port.owners(self.call, served)
        if found is None:
            self.fail("service_state_unverified", "engine")
            return set()
        names = {name for function, name in served.items() if found.get(function) == name}
        # One that somebody else serves is taken, not gone. Gateway's own supervisor judges Gateway's.
        taken = {name for function, name in served.items() if found.get(function, name) != name} - {"gateway"}
        if taken:
            self.fail("unexpected_registration", next(iter(taken)) if len(taken) == 1 else None)
        if self.gateway is not None:
            rows = self.gateway_registration() if "gateway" in names else []
            if rows is not None:
                self.gateway.observe(rows)
        return names

    def gateway_registration(self):
        try:
            return console_port.gateway_rows(self.read)
        except (OSError, subprocess.SubprocessError, ValueError, KeyError):
            # A failed reading says nothing about Gateway, and its supervisor makes its own.
            return None

    def expected(self):
        return {"state", "cron", "secrets", "tailscale", "events", self.backend}

    def dependencies(self):
        self.clear_failure()
        names = self.workers()
        if names.intersection((*WORKERS, "gateway")):
            self.fail("unexpected_registration")
            raise ValueError
        if not self.expected() <= names and not self.failure_cause:
            self.fail("dependency_missing", "engine")
        return self.failure_cause is None

    def connected(self):
        self.clear_failure()
        self.missing = ()
        names = self.workers()
        missing = self.expected().union(WORKERS) - names
        # After dispatch, the front owns Gateway registration faults. Closing
        # that front must never be interpreted as a reason to replace Pools.
        if "gateway" in names and self.gateway is None:
            self.fail("unexpected_registration")
        elif missing and not self.failure_cause:
            self.missing = tuple(sorted(missing))
            self.fail("registration_missing", next(iter(missing)) if len(missing) == 1 else None)
        if self.failure_cause:
            return False
        return True

    def watch_registered(self):
        if self.console:
            found = console_port.owners(self.call, ("watch::status", "watch::failure-detail"))
            rows = None if found is None else list(found.items())
        else:
            rows = self.call("engine::functions::list", "include_internal=true", "prefix=watch::").get("functions")
            if isinstance(rows, list):
                rows = [(row.get("function_id"), row.get("worker_name")) for row in rows]
        if self.failure_cause:
            return False
        if not isinstance(rows, list):
            self.fail("service_state_unverified", "engine")
            return False
        owned = [name for name, worker in rows if worker == "watch"]
        if "watch::status" not in owned:
            if any(name == "watch::status" for name, _ in rows):
                self.fail("unexpected_registration", "watch")
            else:
                self.missing = ("watch",)
                self.fail("registration_missing", "watch")
            return False
        if not self.watch_redaction_confirmed:
            if "watch::failure-detail" not in owned:
                if not self.watch_redaction_reported:
                    print("Watch redacted failure format unconfirmed. Waiting for watch::failure-detail.",
                          file=sys.stderr)
                    self.watch_redaction_reported = True
                self.fail("registration_missing", "watch")
                return False
            self.watch_redaction_confirmed = True
        return True

    def registered(self):
        if not self.connected():
            return False
        if self.status("ledger").get("state") != "ready":
            if not self.failure_cause:
                self.fail("readiness_lost", "ledger")
            return False
        return self.watch_registered()

    def startup_registered(self):
        if not self.registered():
            return False
        # Watch keeps its own status probe during serving. Check the other
        # workers together only here, before the first admission. Gateway is not running yet, so the
        # console port has admitted nobody.
        roles = tuple(role for role in WORKERS if role != "watch") + ("events", "events-recorder")
        if self.backend == "onepassword":
            roles += ("onepassword",)
        listing = self.call("engine::functions::list", "--json",
                            json.dumps({"include_internal": True, "workers": roles}))
        if self.failure_cause:
            return False
        rows = listing.get("functions")
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            self.fail("service_state_unverified", "engine")
            return False
        for role in roles:
            owned = [row.get("function_id") for row in rows if row.get("worker_name") == role]
            target = "events::on-log" if role == "events-recorder" else role + "::status"
            if target in owned and role + "::failure-detail" in owned:
                continue
            if role not in self.unconfirmed_reported:
                print(f"{label(role)} redacted failure format unconfirmed. "
                      f"Waiting for {target} and {role}::failure-detail.", file=sys.stderr)
                self.unconfirmed_reported.add(role)
            if not self.failure_cause:
                self.fail("registration_missing", role if role in WORKERS else "engine")
        if not self.failure_cause and self.trace_policy:
            try:
                if not trace_admission.effective(self.call, self.expected_observability):
                    raise ValueError
            except Exception:
                self.fail("readiness_failed", "engine")
                print("Effective engine trace policy unconfirmed. Reconcile the stopped host.", file=sys.stderr)
                raise
        return self.failure_cause is None

    def serving_registered(self):
        # A failed Ledger maintenance pass is different from a missing worker.
        if not self.connected() and not self.missing:
            return False
        # A missing worker must not hide what is wrong with Watch's own function.
        gone, self.missing = self.missing, ()
        if gone:
            self.clear_failure()
        if not self.watch_registered() and not self.missing:
            return False
        if gone or self.missing:
            self.missing = tuple(sorted({*gone, *self.missing}))
            self.fail("registration_missing", self.missing[0] if len(self.missing) == 1 else None)
        return not self.missing

    def proxy_ready(self):
        try:
            self.docker("exec", self.started["proxy"], *SOCKET, "published", "proxy")
        except subprocess.SubprocessError:
            self.fail("proxy_socket_unverified", "proxy")
            return False
        try:
            self.docker("exec", self.started["proxy"], "/bin/restrict", "/bin/pool-proxy", "check")
        except subprocess.SubprocessError:
            self.fail("proxy_liveness_failed", "proxy")
            return False
        self.clear_failure()
        return True

    def sockets_ready(self):
        for role in ("pools", "proxy"):
            try:
                self.docker("exec", self.started[role], *SOCKET, "check", role)
            except (OSError, subprocess.SubprocessError, KeyError):
                self.fail("sockets_unverified", role)
                raise
        if self.socket_monitor is None:
            self.socket_monitor = SocketMonitor(self.project, self.started)
            self.socket_monitor.start(partial(command, "docker", env=self.host, stopping=self.socket_monitor.done))
        self.clear_failure()
        return True

    def generation(self, *, twice=False):
        """`twice`: a look that finds nothing out about the lease gets a second one beside it, in the same time."""
        if getattr(self, "failure_cause", None) == "service_state_unverified":
            self.clear_failure()
        try:
            raw = self.setup("generation.ts", timeout=LEASE_SECONDS, **({"run": partial(
                command_twice, after=SECOND_LEASE_AFTER, again=INCONCLUSIVE, certain=(LEASE_LOST,))} if twice else {}))
        except subprocess.CalledProcessError as error:
            if error.returncode == LEASE_LOST:
                raise GenerationLost from None
            if error.returncode == 76 and not self.full_reported:
                self.full_reported = True
                print("The database has no free connection for the pool's login. "
                      "Check its connection limits and what holds the connections. The pool itself may hold too many.",
                      file=sys.stderr, flush=True)
            if error.returncode in INCONCLUSIVE:
                raise GenerationUnavailable(error.returncode != 74) from None
            self.unanswered(error, "database")
            raise
        except OSError as error:
            self.unanswered(error, "database")
            raise
        if not re.fullmatch(rb"[1-9][0-9]{0,15}", raw) or int(raw) > 2**53 - 1:
            raise ValueError
        self.full_reported = False
        return int(raw)

    def outside(self):
        return self.writer_evidence.outside() if self.writer_evidence else None

    def undisturbed(self):
        """Whether the writer of this launch reports now, without a fault and without having been told to stop."""
        current = self.writer_evidence.observe(serving=False) if self.writer_evidence else None
        return bool(current) and current["firstFault"] is None and not current["stopRequested"]

    def grant(self, action):
        role = ROLES[action]
        try:
            self.setup("database.ts", action, role=role, timeout=15)
        except (OSError, ValueError, TypeError, subprocess.SubprocessError):
            self.fail("grant_failed", "pools" if role == "writer" else role)
            raise
        self.clear_failure()

    def admission(self, generation):
        try:
            with (self.task / "ready").open("x", encoding="ascii") as ready:
                ready.write(str(generation) + "\n")
        except OSError:
            self.fail("readiness_failed", "pools")
            raise
        if self.writer_evidence:
            self.writer_evidence.admitted(generation)
        if self.snapshot_only:
            print("Sampling off: snapshot-only mode. Draft and review inventory before replacement.", flush=True)
        detail = "Gateway supervised separately." if getattr(self, "supervised_front", False) else "Gateway remains stopped."
        print(f"Managed pool ready at generation {generation}. {detail}", flush=True)

    def suspend_admission(self):
        if self.created:
            try:
                (self.task / "ready").unlink(missing_ok=True)
            except OSError:
                self.stop_failure("readiness_failed", "pools")
                raise

    @staticmethod
    def verified_exit(result):
        match = re.fullmatch(rb"exited ([0-9]{1,3}) (true|false)", result)
        if match is None:
            return None
        code = int(match[1])
        if code > 255:
            return None
        return code, match[2] == b"true"

    def close_admission(self):
        if self.socket_monitor:
            self.socket_monitor.done.set()
        if self.recovery:
            self.recovery.closing()
        self.startup_deadline = None
        self.probe_stop = None
        self.probe_deadline = None
        self.suspend_admission()

    def report_writer_exit(self, result, ident):
        self.writer_terminal = None
        verified = self.verified_exit(result)
        if verified is not None:
            if self.writer_evidence and not verified[1] and self.writer_exit in (None, verified):
                self.writer_terminal = self.writer_evidence.terminal(ident)
            if self.writer_exit is None:
                self.writer_exit = verified
            if self.failure_cause == "service_state_unverified":
                self.clear_failure()
        # An unsuccessful stop can be followed by a second inspection after KILL.
        reason = WRITER_EXITS.get(result)
        if reason and not self.watchdog_reported:
            self.watchdog_reported = True
            print(f"Pools watchdog exit {reason}", file=sys.stderr, flush=True)

    def stop(self, name, seconds, deadline):
        # Recover a container ID even when the command that started it timed out.
        if name == "pools":
            self.writer_exit = None
        try:
            ident = self.started.get(name) or self.container(name)
        except (OSError, ValueError, subprocess.SubprocessError):
            self.stop_failure("stop_unverified", name)
            raise
        left = min(seconds, deadline - time.monotonic())
        try:
            self.docker("stop", "--time", str(max(0, math.ceil(left))), ident, timeout=left)
            result = self.docker("inspect", "--format", EXIT_STATE, ident,
                                 timeout=min(2, deadline - time.monotonic()))
            if name == "pools":
                self.report_writer_exit(result, ident)
            stopped = result == b"exited 0 false"
            state = self.verified_exit(result)
            if (state is not None and name in SERVICES and self.exited == name
                    and not (name == "pools" and result in WRITER_EXITS)):
                code, oom = state
                reason = SERVICE_EXITS.get(name, {}).get(code, "unclassified_exit")
                if oom:
                    reason = "oom"
                elif not code:
                    reason = "unexpected_stop"
                print(f"Managed service exit {name} {reason}", file=sys.stderr, flush=True)
            if name == "proxy" and state is not None and not state[1]:
                cause = PROXY_EXITS.get(state[0])
                observer = getattr(self, "observer", None)
                if cause and observer:
                    observer.record("proxy_exit", cause, "inspect", "proxy", exitCode=state[0])
            if not stopped and state is None:
                self.stop_failure("stop_unverified", name)
            elif not stopped and name != "pools":
                self.stop_failure("service_exited", name)
            return stopped
        except (OSError, subprocess.SubprocessError):
            self.stop_failure("stop_unverified", name)
            self.docker("kill", ident, timeout=2)
            return False

    def kill_writer(self):
        self.release_blocked = True
        try:
            ident = self.started.get("pools") or self.container("pools")
        except (OSError, ValueError, subprocess.SubprocessError):
            self.stop_failure("stop_unverified", "pools")
            raise
        try:
            self.docker("kill", "--signal", "KILL", ident, timeout=3)
        except subprocess.SubprocessError:
            # The request may have reached Docker, or the writer may have exited.
            pass
        result = self.docker("inspect", "--format", EXIT_STATE, ident)
        verified = self.verified_exit(result)
        self.report_writer_exit(result, ident)
        if verified is None:
            self.stop_failure("stop_unverified", "pools")
            raise RuntimeError
        self.release_blocked = False

    def remove_socket_volume(self, volume):
        name = self.project + "_" + volume
        try:
            found = self.docker("volume", "ls", "-q", "--filter", "name=^" + name + "$",
                                "--filter", "label=com.docker.compose.project=" + self.project)
            if not found:
                return
            if found != name.encode("ascii"):
                raise ValueError
        except (OSError, ValueError, subprocess.SubprocessError):
            raise SocketCleanupError("host_state_unverified") from None
        try:
            self.docker("volume", "rm", name)
        except (OSError, subprocess.SubprocessError):
            # Inspect after refusal. A previous warning may already be stale.
            try:
                attached = volume_holders(self.docker, name, 1)
            except (OSError, ValueError, subprocess.SubprocessError):
                raise SocketCleanupError("host_state_unverified") from None
            raise SocketCleanupError("host_not_empty" if attached else "command_failed") from None

    def cleanup(self):
        if self.socket_monitor:
            self.socket_monitor.stop()
        if self.release_blocked:
            # Compose down would send TERM to the writer first.
            raise RuntimeError
        if self.created:
            # Never delete an application data volume. Only this task's
            # three ephemeral socket volumes can be retired automatically.
            self.dc("down", "--timeout", "1", timeout=20)
            for volume in ("managed-socket", "inbound", "outbound"):
                self.remove_socket_volume(volume)
