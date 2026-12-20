"""Run a private gateway alongside a locked iii Compose project."""

import http.client
import json
import os
from pathlib import Path
import re
import secrets
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid


def probe(path):
    conn = http.client.HTTPConnection("127.0.0.1", 39870, timeout=10)
    try:
        conn.request("GET", path)
        return conn.getresponse().status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


class Availability:
    """Hand recent probe results to Watch without reading any previous task's state."""

    def __init__(self, state, owner):
        self.path = state / "availability.json"
        self.owner = owner
        self.checked_at = 0
        self.minutes = {}

    def observe(self, ready, now):
        # A clock rollback must not reopen a minute already reported as closed.
        if now <= 0 or now < self.checked_at:
            return
        self.checked_at = now
        minute = now - now % 60_000
        self.minutes[minute] = self.minutes.get(minute, False) or not ready
        self.minutes = {at: failed for at, failed in self.minutes.items() if minute - at <= 120_000}
        report = {
            "owner": self.owner,
            "checkedAt": now,
            "minutes": [{"at": at, "failed": failed} for at, failed in self.minutes.items()],
        }
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent, delete=False) as file:
                temporary = Path(file.name)
                json.dump(report, file)
            os.replace(temporary, self.path)
        except OSError:
            # Keep failures in memory for the next publication. A gap stays unknown.
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    pass


def flags(file, now):
    # Only the booleans leave this process. Reject stale or malformed snapshots.
    try:
        with file.open("rb") as source:
            raw = source.read(1025)
        if len(raw) > 1024:
            return False, False
        data = json.loads(raw)
        stamp = data["checkedAt"]
        if (type(stamp) is int and 0 <= now - stamp <= 120_000
                and type(data["healthy"]) is bool
                and type(data["deliveryFailed"]) is bool):
            return data["healthy"], not data["deliveryFailed"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return False, False


def current_sample(file, now, field, expected):
    # Open once so replacement cannot change the file between the checks and read.
    try:
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                    or stat.S_IMODE(info.st_mode) != 0o600):
                return False
            raw = os.read(fd, 257)
        finally:
            os.close(fd)
        if len(raw) > 256:
            return False
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
        if not isinstance(data, dict) or data.keys() != {"checkedAt", field}:
            return False
        stamp = data["checkedAt"]
        return (data[field] is expected and type(stamp) is int
                and stamp > 0 and 0 <= now - stamp <= 90_000)
    except (OSError, ValueError, TypeError):
        return False


def audit_healthy(file, now):
    return current_sample(file, now, "healthy", True)


def metrics(service, ready, watch, now):
    healthy, delivered = flags(watch, now)
    values = {
        "Ready": int(ready),
        "Capacity": int(healthy),
        "Delivery": int(delivered),
        "UsageRetention": int(current_sample(watch.with_name("usage.json"), now, "expiredPending", False)),
        "AuditDelivery": int(audit_healthy(watch.with_name("audit.json"), now)),
    }
    return {
        "_aws": {"Timestamp": now, "CloudWatchMetrics": [{
            "Namespace": "PrivateGateway",
            "Dimensions": [["Service"]],
            "Metrics": [{"Name": key, "Unit": "Count"} for key in values],
        }]},
        "Service": service, **values,
    }


# This example supports only these explicit provider profiles. Omitting a
# credential never changes the configured profile or retires a slot.
HOSTS = {
    "codex": {"auth.openai.com", "chatgpt.com"},
    "claude": {"platform.claude.com", "api.anthropic.com"},
    "gemini-api": {"generativelanguage.googleapis.com"},
}


def unique_fields(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("duplicate field")
        obj[key] = value
    return obj


def document(path):
    with path.open("rb") as source:
        raw = source.read(1_048_577)
    if len(raw) > 1_048_576:
        raise ValueError("oversized configuration")
    return raw, json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)


def snapshot(private, state, outbound):
    inventory, slots = document(private / "accounts.json")
    route, config = document(private / "egress.json")
    if not isinstance(slots, list) or not slots:
        raise ValueError("invalid inventory")
    destinations = set()
    labels = set()
    for slot in slots:
        label = slot["account"]
        provider = slot["provider"]
        service = slot.get("service", False)
        inactive = slot.get("inactive", False)
        if (label in labels or provider not in HOSTS or type(inactive) is not bool
                or service is not (provider == "gemini-api") or (inactive and not service)):
            raise ValueError("invalid slot")
        labels.add(label)
        if not inactive:
            destinations.update(HOSTS[provider])
    hosts = config["hosts"]
    if (not isinstance(hosts, list) or len(hosts) != len(destinations)
            or not destinations or set(hosts) != destinations):
        raise ValueError("provider destinations do not match active inventory")
    # One snapshot for both processes. Publish the task key only afterwards.
    for path, data in ((outbound / "accounts.json", inventory), (state / "egress.json", route)):
        with path.open("xb") as file:
            file.write(data)
        path.chmod(0o400)


def prepare(state, outbound, private):
    # A restart must get new volumes. Never adopt a previous owner's files.
    os.umask(0o077)
    owner = str(uuid.uuid4())
    with (state / "owner").open("x", encoding="ascii") as f:
        f.write(owner)
    # The signed projection and its key belong to this task alone. Neither
    # belongs on the volume shared with the proxy.
    for name in ("audit.json", "usage.json"):
        if os.path.lexists(state / name):
            raise FileExistsError("Existing health sample")
    (state / "events").mkdir(mode=0o700)
    with (state / "admin.key").open("x", encoding="ascii") as f:
        f.write(secrets.token_hex(32))
    snapshot(private, state, outbound)
    temporary = outbound / "key.new"
    with temporary.open("x", encoding="ascii") as f:
        f.write(secrets.token_hex(32))
    os.link(temporary, outbound / "proxy.key")
    temporary.unlink()
    return owner


# Leave a second of the engine's 120-second stop timeout for supervisor exit.
SHUTDOWN_SECONDS = 119
COMPOSE_SECONDS = 8


class Shutdown:
    def __init__(self):
        self.deadline = None

    def begin(self, *_):
        # The first signal or cleanup, whichever comes first, starts the clock.
        if self.deadline is None:
            self.deadline = time.monotonic() + SHUTDOWN_SECONDS
        return self.deadline

    def is_set(self):
        return self.deadline is not None

    def wait(self, seconds):
        # Keep the signal handler lock-free even if it interrupts this wait.
        until = time.monotonic() + seconds
        while not self.is_set():
            remaining = until - time.monotonic()
            if remaining <= 0:
                return
            time.sleep(min(0.1, remaining))


def force_stop(process, deadline):
    process.kill()
    try:
        process.wait(timeout=max(0, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        # A forced stop is a failure even if we manage to reap the child.
        pass


def stop(process, seconds, deadline):
    status = process.poll()
    if status is not None:
        return status == 0
    try:
        process.terminate()
        return process.wait(timeout=min(seconds, max(0, deadline - time.monotonic()))) == 0
    except subprocess.TimeoutExpired:
        force_stop(process, deadline)
        return False
    except OSError:
        force_stop(process, deadline)
        raise


def vault_workers_registered(backend, project):
    # Registration only orders startup. The gateway checks each record and grant.
    try:
        reply = subprocess.run(
            ["iii", "--no-update-check", "call", "engine::workers::list",
             "--engine", "ws://127.0.0.1:39869", "--no-follow"],
            cwd=project, env=compose_env(os.environ), timeout=3, check=True,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        workers = json.loads(reply.stdout)["workers"]
        names = {worker.get("name") for worker in workers}
        return {"secrets", backend} <= names
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, AttributeError, KeyError):
        return False


def await_dependencies(engine, stopping, proxy, project):
    backend = os.environ["POOL_SECRETS_BACKEND"]
    deadline = time.monotonic() + 90
    while engine.poll() is None and time.monotonic() < deadline and not stopping.is_set():
        if proxy.is_socket() and vault_workers_registered(backend, project):
            return not stopping.is_set() and engine.poll() is None
        stopping.wait(0.25)
    return False


def compose_env(env):
    # Compose inherits its parent's environment and passes it to every worker.
    keys = ("HOME", "PATH", "III_DISABLE_TRACE_PAYLOADS", "POOL_NAME")
    return {
        **{key: env[key] for key in keys if key in env},
        "III_TELEMETRY_ENABLED": "false",
    }


def gateway_env(env, state):
    return {
        **{k: v for k, v in env.items() if k not in ("LEDGER_ZONE", "LEDGER_INTERVAL_DAYS")},
        "III_TELEMETRY_ENABLED": "false",
        "EVENTS_ADMIN_KEY_FILE": str(state / "admin.key"),
        "POOL_USAGE_HEALTH": str(state / "usage.json"),
        "POOL_AUDIT_HEALTH": str(state / "audit.json"),
    }


def validate_report_zone(directory, zone):
    # Only named zones safe to embed verbatim in the launcher and Compose.
    if (not isinstance(zone, str) or len(zone) > 128 or not re.fullmatch(
            r"[A-Za-z][A-Za-z0-9_+-]*(?:/[A-Za-z0-9_+-]+)*", zone)):
        raise ValueError("Expected a named reporting zone")
    result = subprocess.run(
        ["node", str(directory / "check-zone.mjs"), zone],
        env={"PATH": os.environ.get("PATH", os.defpath)}, timeout=10,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    if result.returncode:
        raise ValueError("Node cannot validate unique quarter-hour midnights for this zone")


def watch_zone(path):
    # Watch reads the whole operator-owned UTF-8 file and trims surrounding
    # whitespace, including a byte-order mark. Its price list has no size cap.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise ValueError("Expected a regular Watch configuration")
        text = source.read().decode("utf-8")
    # Match String.trim() on the UTF-8 text before decoding JSON.
    whitespace = (" \t\n\r\v\f\u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff"
                  + "".join(map(chr, range(0x2000, 0x200b))))
    config = json.loads(text.strip(whitespace), object_pairs_hook=unique_fields)
    if not isinstance(config, dict) or not isinstance(config.get("policy"), dict):
        raise ValueError("Expected a Watch policy")
    return config["policy"].get("zone")


def check_report_zone(project, private, inherited_zone=None):
    # Omitted zones use Ledger's UTC default in both reporting processes.
    marker = project / "report-zone"
    zone = "UTC"
    if os.path.lexists(marker) or os.path.lexists(project / "check-zone.mjs"):
        zone = marker.read_bytes().decode("ascii")
        validate_report_zone(project, zone)
    # Older launchers let Gateway inherit its own calendar independently.
    if inherited_zone is not None and inherited_zone != zone:
        raise ValueError("Inherited Gateway calendar conflicts with the packaged zone")
    if watch_zone(private / "watch.json") != zone:
        raise ValueError("Watch policy must match the reporting zone")


def report_health(service, state, availability, stopping):
    # A stop can arrive during any of these calls. Skip the remaining work.
    if stopping.is_set():
        return
    ready = probe("/readyz")
    if stopping.is_set():
        return
    now = time.time_ns() // 1_000_000
    availability.observe(ready, now)
    if stopping.is_set():
        return
    record = metrics(service, ready, state / "watch.json", now)
    if not stopping.is_set():
        print(json.dumps(record), flush=True)


def supervise(service, state, outbound, project, gateway, stopping, private):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", service):
        raise ValueError("invalid service")
    check_report_zone(project, private, os.environ.get("LEDGER_ZONE"))
    owner = prepare(state, outbound, private)
    availability = Availability(state, owner)
    # Child stdout/stderr may contain diagnostics. Only numeric health records
    # go to the container log driver.
    quiet = subprocess.DEVNULL
    # Popen's context manager would wait without a timeout on exit.
    engine = subprocess.Popen(
        ["iii", "--no-update-check", "compose", "--up", "--frozen"],
        cwd=project, env=compose_env(os.environ), stdin=quiet, stdout=quiet, stderr=quiet,
    )
    try:
        if not await_dependencies(engine, stopping, Path(os.environ["POOL_PROXY_SOCKET"]), project):
            return 1
        relay = subprocess.Popen(
            gateway, env=gateway_env(os.environ, state), stdin=quiet, stdout=quiet, stderr=quiet,
        )
        try:
            while not stopping.is_set():
                if engine.poll() is not None or relay.poll() is not None:
                    return 1
                report_health(service, state, availability, stopping)
                stopping.wait(10)
        finally:
            # Drain first, reserving time to stop the Compose dependencies.
            gateway_clean = stop(relay, 96, stopping.begin() - COMPOSE_SECONDS)
    finally:
        deadline = stopping.begin()
        compose_clean = stop(engine, COMPOSE_SECONDS, deadline)
    return 0 if gateway_clean and compose_clean and time.monotonic() < deadline else 1


def require_restored_vault(vault, key):
    # Secrets can initialize an empty store. A replacement must never do that.
    directory = vault.lstat()
    if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.geteuid()
            or stat.S_IMODE(directory.st_mode) != 0o700):
        raise ValueError("Invalid vault directory")
    for path, modes in ((key, (0o400, 0o600)), (vault / "vault.json", (0o600,))):
        info = path.lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) not in modes or not info.st_size):
            raise ValueError("Invalid vault input")


def main():
    if sys.argv[1:] == ["check"]:
        return 0 if probe("/livez") else 1
    if sys.argv[1:]:
        return 2
    require_restored_vault(Path("/run/pool/vault"), Path("/private/secrets.key"))
    stopping = Shutdown()
    for event in (signal.SIGINT, signal.SIGTERM):
        signal.signal(event, stopping.begin)
    return supervise(
        os.environ["POOL_NAME"], Path("/run/pool/state"), Path("/run/pool/out"),
        Path("/opt/pool/project"), ["/opt/pool/gateway"], stopping, Path("/private"),
    )


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(1)
