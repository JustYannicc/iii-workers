"""Prepare one disposable task on the trusted Linux Docker host."""
import json
import os
from pathlib import Path
import re
import secrets
import stat
import uuid
from urllib.parse import urlsplit

from managed.check_layout import check_bind, validate
from managed.failure_modes import FailureModeError, check_children, child_modes
from managed.host_control import outside_control
from managed.supervision import TARGET
from supervise import unique_fields, watch_zone

WORKERS = ("pools", "access", "watch", "ledger")
UID = {"engine": 10001, "proxy": 10008, "pools": 10002,
       "access": 10001, "ledger": 10001, "watch": 10001}
STATE = "/run/pool/state"
# The three managers, Access API and SCIM, and optional Gateway share one namespace.
RESERVED_PORTS = "8317,39869,39871-39872,39874-39875"
RESERVATION = "net.ipv4.ip_local_reserved_ports"
MANAGER = "ws://127.0.0.1:39869"
SOCKET_ENTRY = ["python3", "-IBS", "/opt/pool/run_socket.py"]
NODE_ENTRY = ["node", "/opt/pool/worker/dist/index.js"]
INPUTS = {
    "pools": {
        "POOL_ROUTING_KEY_FILE": "routing.key",
        "POOL_ACCOUNTS_FILE": "accounts.json",
        "POOL_EGRESS_FILE": "egress.json",
        "POOL_WATCH_ALIAS_FILE": "watch-alias.key",
    },
    "proxy": {
        "POOL_VAULT_KEY_FILE": "vault.key",
        "POOL_ACCOUNTS_FILE": "accounts.json",
    },
    "access": {"ACCESS_CONFIG_FILE": "access.json"},
    "watch": {
        "POOL_DATABASE_URL_FILE": "watch.dsn",
        "POOL_WATCH_ALIAS_FILE": "watch-alias.key",
        "POOL_WATCH_CONFIG_FILE": "watch.json",
    },
    "ledger": {
        "POOL_DATABASE_URL_FILE": "ledger.dsn",
        "LEDGER_TOOLS_DATABASE_URL_FILE": "tools.dsn",
    },
}


class TaskPathError(ValueError):
    def __init__(self, role, cause):
        super().__init__(role)
        self.cause = cause


def canonical(source, role, cause, check_parent_symlinks=False):
    if check_parent_symlinks:
        parent = source
        while parent != parent.parent:
            if parent.is_symlink():
                raise TaskPathError(role, "symlink_parent")
            parent = parent.parent
    try:
        if source.is_absolute() and source.resolve(strict=True) == source:
            return
    except (OSError, RuntimeError):
        pass
    raise TaskPathError(role, cause)


class VaultKeyError(ValueError):
    pass


class TaskNotFreshError(FileExistsError):
    cause = "task_not_fresh"


class Refusal(ValueError):
    """A typed private-input refusal. Its message never contains input data."""

    def __init__(self, cause):
        super().__init__("invalid managed task inputs")
        self.cause = cause


def require(ok, cause="input_file_invalid"):
    if not ok:
        raise Refusal(cause)


def private(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        meta = os.fstat(source.fileno())
        require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1
                and meta.st_uid == os.geteuid() and stat.S_IMODE(meta.st_mode) in (0o400, 0o600))
        data = source.read()
        require(data)
        return data


def target(data, role):
    url = urlsplit(data.decode().strip())
    require(url.scheme in ("postgres", "postgresql") and url.username == "pool_" + role
            and url.hostname and len(url.path) > 1 and not url.fragment)
    require(url.query == "sslmode=verify-full" or
            (url.hostname == "127.0.0.1" and not url.query))
    return url.hostname, url.port or 5432, url.path


def write(path, data, uid, mode=0o400):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "wb") as out:
        out.write(data)
        out.flush()
        os.fchown(out.fileno(), uid, -1)


def bind(source, target, readonly=True):
    return {"type": "bind", "source": str(source), "target": target,
            "read_only": readonly, "bind": {"create_host_path": False, "propagation": "rprivate"}}


def input_values(inputs, sampling):
    names = {"writer.dsn", *(name for group in INPUTS.values() for name in group.values())}
    values = {name: private(inputs / name) for name in names}
    if sampling:
        try:
            values["sampler.dsn"] = private(inputs / "sampler.dsn")
        except (OSError, ValueError):
            raise Refusal("sampling_input_invalid") from None
    return values


def sampling_inputs(inputs, address, task, writer, uid, env, volumes):
    try:
        require(target(address, "sampler") == writer, "sampling_input_invalid")
        inventory = private(inputs / "expected-inventory.json")
        require(len(inventory) <= 1_048_576, "sampling_input_invalid")
    except (OSError, ValueError):
        raise Refusal("sampling_input_invalid") from None
    directory = task / "inventory"
    directory.mkdir(mode=0o700)
    write(directory / "expected.json", inventory, uid, 0o600)
    os.chown(directory, uid, -1)
    write(task / "sampler.dsn", address, uid, 0o600)
    env.update(POOLS_SAMPLER_DATABASE_URL_FILE="/identity/sampler.dsn",
               POOLS_EXPECTED_INVENTORY_FILE="/inventory/expected.json")
    volumes.extend([bind(task / "sampler.dsn", "/identity/sampler.dsn"), bind(directory, "/inventory")])


def prepare(inputs, task, pool, drain_ms, sampling=False, snapshot_only=False, *,
            backend=None, supervision=None, run_files=None):
    require(not (sampling and snapshot_only), "sampling_input_invalid")
    require(re.fullmatch(r"[a-zA-Z0-9._-]{1,128}", pool), "pool_invalid")
    canonical(task.parent, "task parent", "task_parent_invalid", check_parent_symlinks=True)
    canonical(inputs, "input directory", "input_parent_invalid", check_parent_symlinks=True)
    try:
        require(task.parent.stat().st_uid == os.geteuid() and not task.parent.stat().st_mode & 0o022,
                "task_parent_invalid")
    except OSError:
        raise Refusal("task_parent_invalid") from None
    try:
        require(inputs.stat().st_uid == os.geteuid() and stat.S_IMODE(inputs.stat().st_mode) == 0o700,
                "input_parent_invalid")
    except OSError:
        raise Refusal("input_parent_invalid") from None
    canonical(inputs / "watch-alias.key", "Watch alias", "input_file_invalid")
    if sampling:
        canonical(inputs / "expected-inventory.json", "expected inventory", "sampling_input_invalid")
        canonical(inputs / "sampler.dsn", "sampler login", "sampling_input_invalid")
    try:
        task.mkdir(mode=0o700)
    except FileExistsError:
        raise TaskNotFreshError("managed task path is already in use") from None
    except OSError:
        if run_files and task != run_files.root:
            raise
        raise Refusal("task_parent_invalid") from None
    if run_files:
        run_files.created(task)
    try:
        require(task.resolve() == task and re.fullmatch(r"/[a-zA-Z0-9_./-]+", str(task)),
                "task_not_fresh")
    except OSError:
        raise Refusal("task_not_fresh") from None
    values = input_values(inputs, sampling)
    if run_files:
        run_files.pin(values)
    if not re.fullmatch(rb"[0-9a-f]{64}", values["vault.key"]):
        raise VaultKeyError
    try:
        access = json.loads(values["access.json"], object_pairs_hook=unique_fields)
        require(isinstance(access, dict) and isinstance(access.get("databaseUrl"), str),
                "access_config_invalid")
    except (ValueError, TypeError, KeyError):
        raise Refusal("access_config_invalid") from None
    try:
        writer = target(values["writer.dsn"], "writer")
        for role in ("watch", "ledger", "tools"):
            require(target(values[role + ".dsn"], role) == writer, "database_target_invalid")
    except (ValueError, UnicodeError):
        raise Refusal("database_target_invalid") from None
    values.update({
        "owner": str(uuid.uuid4()).encode("ascii"),
        "proxy.key": secrets.token_hex(32).encode("ascii"),
        "admin.key": secrets.token_hex(32).encode("ascii"),
    })
    # The host runs the setup commands against the exact same bytes as
    # the corresponding workers. No setup copy is mounted into a service.
    for name, data in {
        "writer.dsn": values["writer.dsn"], "watch.dsn": values["watch.dsn"],
        "access.dsn": access["databaseUrl"].encode(), "access.json": values["access.json"],
        "owner": values["owner"], "watch-alias.key": values["watch-alias.key"],
    }.items():
        write(task / name, data, os.geteuid())
    write(task / "pools.dsn", values["writer.dsn"], UID["pools"])
    services = {}
    observers = {}
    for role, uid in UID.items():
        files = dict(INPUTS.get(role, {}))
        env = {"III_TELEMETRY_ENABLED": "false", "III_DISABLE_TRACE_PAYLOADS": "1"}
        volumes = []
        service = {"environment": env, "volumes": volumes}
        services[role] = service
        if role == "engine":
            env.update(child_modes(backend))
        if role in WORKERS:
            env["III_EFFECT_FAILURE_WIRE_MODE"] = "redacted"
            files["POOL_OWNER_FILE"] = "owner"
            env["POOL_NAME"] = pool
            if role != "pools":
                env["III_URL"] = MANAGER
                service["network_mode"] = "service:engine"
                service["entrypoint"] = NODE_ENTRY
                service["command"] = []
        if role in ("pools", "engine"):
            files["EVENTS_ADMIN_KEY_FILE"] = "admin.key"
        if role in ("pools", "proxy"):
            files["POOL_PROXY_KEY_FILE"] = "proxy.key"
            service["entrypoint"] = [*SOCKET_ENTRY, role]
            service["command"] = []
        if role == "pools":
            env["POOLS_SAMPLING_MODE"] = "expected" if sampling else "snapshot_only" if snapshot_only else "off"
        if sampling and role == "pools":
            sampling_inputs(inputs, values["sampler.dsn"], task, writer, uid, env, volumes)
        if (sampling or snapshot_only) and role == "proxy":
            env["POOL_PROXY_SNAPSHOT"] = "1"
        if role == "access":
            env["ACCESS_MANAGED_EXITS"] = "1"
        if role == "ledger":
            env.update(LEDGER_MAINTENANCE="enabled", LEDGER_PRICING="offline")
        if role == "pools" and supervision is not None:
            source = task / "supervision.json"
            write(source, supervision.encode(), uid)
            env["POOL_SUPERVISION_FILE"] = TARGET
            volumes.append(bind(source, TARGET))
        if role == "pools":
            env.update(POOL_DRAIN_MS=str(drain_ms), POOL_AUDIT_HEALTH=STATE + "/audit.json",
                       POOL_USAGE_HEALTH=STATE + "/usage.json")
            env["POOLS_OPERATOR_HEALTH"] = STATE + "/operator.json"
        if role == "watch":
            env["POOL_WATCH_HEALTH"] = STATE + "/watch.json"
        if role in ("pools", "watch"):
            directory = (run_files.root if run_files else task) / (role + "-health")
            if directory.parent == task:
                directory.mkdir(mode=0o700)
                os.chown(directory, uid, -1)
            volumes.append(bind(directory, STATE, False))
            # Each independent reader sees a directory, so atomic replacement
            # of the file remains visible without remounting it.
            observers[role + "-observer"] = {
                "user": f"{uid}:{10004 if role == 'pools' else uid}",
                "volumes": [bind(directory, "/health")],
                "cap_drop": ["ALL"], "read_only": True,
                "security_opt": ["no-new-privileges:true"],
            }
        for setting, name in files.items():
            source = task / (role + "-" + name)
            write(source, values[name], uid)
            env[setting] = "/identity/" + name
            volumes.append(bind(source, env[setting]))
    # Derive the shared zone from the copy Watch will read.
    try:
        zone = watch_zone(task / "watch-watch.json")
        require(isinstance(zone, str) and bool(zone), "watch_config_invalid")
    except (OSError, UnicodeError, ValueError, TypeError, KeyError):
        raise Refusal("watch_config_invalid") from None
    for role in ("pools", "ledger"):
        services[role]["environment"]["LEDGER_ZONE"] = zone
    write(task / "observers.json", json.dumps({"services": observers}).encode(), os.geteuid())
    write(task / "task.json", json.dumps({"services": services}).encode(), os.geteuid())
    return services


def check_pause_setting(services):
    for role, service in services.items():
        env = service.get("environment", {})
        value = env.get("POOL_DB_PAUSE_MS")
        require(value is None or (role == "pools" and value in ("0", "10000")))
        if value == "10000":
            require(env.get("POOL_LEASE_MS", "30000") == "30000"
                    and env.get("POOL_RENEW_MS", "5000") == "5000")


def check_storage(plan, task=None):
    # A local volume driver can bind a host directory too. Only the three
    # socket volumes validated by check_layout are known to be private tmpfs.
    sockets = {"inbound", "outbound", "managed-socket"}
    for role, service in plan["services"].items():
        for mount in service.get("volumes", []):
            if mount["type"] == "bind":
                source = Path(mount["source"]).resolve()
                require(outside_control(source))
                if task is not None and role != "pools":
                    protected = task / "supervision.json"
                    require(source != protected and source not in protected.parents)
            elif role == "engine":
                require(mount["type"] == "tmpfs" and not mount.get("source"))
            else:
                require(mount["type"] == "volume" and mount.get("source") in sockets)


def check_worker_modes(services):
    for role in WORKERS:
        service = services.get(role)
        env = service.get("environment") if isinstance(service, dict) else None
        if not isinstance(env, dict) or env.get("III_EFFECT_FAILURE_WIRE_MODE") != "redacted":
            raise FailureModeError(role)


def check_plan(plan, additions, task, release_backend=None, *, supervised_front=False, console=False):
    require(type(supervised_front) is bool and type(console) is bool)
    check_worker_modes(additions)
    check_worker_modes(plan["services"])
    check_children(additions, release_backend)
    backend = plan["services"]["pools"]["environment"]["POOL_SECRETS_BACKEND"]
    require(release_backend is None or backend == release_backend)
    check_children(plan["services"], backend)
    validate(plan, supervised_front=supervised_front, console=console)
    check_storage(plan, task)
    services = plan["services"]
    require(set(services) == {*UID, "gateway"})
    if release_backend is not None:
        require(services["engine"].get("sysctls") == {RESERVATION: RESERVED_PORTS})
    check_pause_setting(services)
    for role, service in services.items():
        require(not any(service.get(field) for field in (
            "container_name", "deploy", "profiles", "build", "env_file",
        )))
        require(service.get("restart", "no") == "no" and service.get("read_only")
                and "no-new-privileges:true" in service["security_opt"]
                and re.fullmatch(r"[^@\s]+@sha256:[0-9a-f]{64}", service["image"]))
        require(not service.get("secrets") and not service.get("configs"))
        for setting in ("POOL_SUPERVISION_FILE", "POOLS_SAMPLING_MODE",
                        "POOLS_SAMPLER_DATABASE_URL_FILE", "POOLS_EXPECTED_INVENTORY_FILE",
                        "POOL_PROXY_SNAPSHOT"):
            if setting in service.get("environment", {}):
                require(setting in additions.get(role, {}).get("environment", {}))
        if role == "gateway":
            continue
        expected = additions[role]
        require(expected["environment"].items() <= service["environment"].items())
        if role != "engine":
            require(service["entrypoint"] == expected["entrypoint"] and not service.get("command"))
            if role != "proxy":
                require(service["network_mode"] == "service:engine")
        wanted = {m["target"]: m for m in expected["volumes"]}
        if role == "pools":
            wanted["/private/pools.dsn"] = bind(task / "pools.dsn", "/private/pools.dsn")
        for mount in service["volumes"]:
            target = mount["target"]
            if mount["type"] == "bind":
                check_bind(mount)
            if target in wanted:
                item = wanted.pop(target)
                require(mount["source"] == item["source"] and mount["type"] == "bind"
                        and mount.get("read_only", False) == item["read_only"])
            elif mount["type"] == "bind":
                source = Path(mount["source"]).resolve(strict=True)
                require(source != task and task not in source.parents and source not in task.parents)
                require(role == "engine")
        require(not wanted)
    pools = services["pools"]["environment"]
    require(pools.get("POOL_RENEW_MS", "5000") == "5000" and pools.get("POOL_LEASE_MS", "30000") == "30000")
    require(pools.get("ACCESS_PORT", "39871") == services["access"]["environment"].get("ACCESS_PORT", "39871"))
    require(re.fullmatch(r"[a-z][a-z0-9-]{0,47}", backend))
    return backend
