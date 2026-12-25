"""Check the rendered Compose profile and its socket volumes. Never echo private values."""
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
from threading import Event, Thread
from typing import Optional

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from managed import console_port, provisioning_port

SOCKET = "managed-socket"
PEERS = {"gateway": "10003:10004", "pools": "10002:10004"}


class LayoutError(ValueError):
    pass


class BindLayoutError(LayoutError):
    pass


def check_bind(mount):
    # Compose 2.38.2 omits false booleans in config --format json. Require
    # the explicit propagation marker so a missing bind object cannot pass.
    options = mount.get("bind")
    if (not isinstance(options, dict) or options.get("propagation") != "rprivate"
            or options.get("create_host_path", False) is not False
            or options.keys() - {"propagation", "create_host_path"}):
        raise BindLayoutError("unrecognized or unsafe Compose bind options")


def require(condition, message):
    if not condition:
        raise LayoutError(message)


def writer_file(services):
    worker = services["pools"]
    target = "/private/pools.dsn"
    require(worker["environment"]["POOL_DATABASE_URL_FILE"] == target, "unexpected writer path")
    files = [m for m in worker["volumes"] if m["target"] == target]
    require(len(files) == 1 and files[0]["type"] == "bind" and files[0].get("read_only") is True,
            "unexpected writer mount")
    check_bind(files[0])
    source = PurePosixPath(files[0]["source"])
    require(source.is_absolute() and source.name and ".." not in source.parts, "unexpected writer source")
    for name, service in services.items():
        if name == "pools":
            continue
        require(service.get("environment", {}).get("POOL_DATABASE_URL_FILE") != target,
                "shared writer path")
        for mount in service.get("volumes", []):
            if mount.get("type") == "bind":
                root = PurePosixPath(mount["source"])
                require(root != source and root not in source.parents, "shared writer file")


def volume_holders(docker, name, limit):
    # Ask the daemon for one more than the allowed count, including stopped containers.
    rows = docker("ps", "-aq", "--no-trunc", "--last", str(limit), "--filter", "volume=" + name,
                  timeout=1).splitlines()
    if (len(rows) > limit or len(set(rows)) != len(rows)
            or any(not re.fullmatch(rb"[0-9a-f]{64}", row) for row in rows)):
        raise ValueError
    return set(rows)


class SocketMonitor:
    """Report unexpected users without putting Docker queries on the writer's clock."""

    def __init__(self, project, started):
        writer = started["pools"].encode("ascii")
        both = {writer, started["proxy"].encode("ascii")}
        self.expected = {project + "_" + key: both for key in SIDE}
        self.expected[project + "_" + SOCKET] = {writer}
        # The launcher sets this only to the container ID it just verified for
        # the supervised Gateway, and clears it when that container stops.
        self.gateway: Optional[str] = None
        self.done = Event()
        self.thread = None

    def check(self, docker):
        uncertain = False
        gateway = self.gateway
        for name, allowed in self.expected.items():
            if self.done.is_set():
                return None
            if name.endswith("_" + SOCKET) and gateway is not None:
                if not re.fullmatch(r"[0-9a-f]{64}", gateway):
                    return "Unexpected socket volume holder. Check all task volumes before replacement."
                allowed = allowed | {gateway.encode("ascii")}
            try:
                holders = volume_holders(docker, name, len(allowed) + 1)
            except (OSError, ValueError, subprocess.SubprocessError):
                uncertain = True
                continue
            if holders - allowed:
                return "Unexpected socket volume holder. Check all task volumes before replacement."
            if holders != allowed:
                uncertain = True
        if uncertain:
            return "Socket volume inspection unavailable. Verify attachments before replacement."
        return None

    def watch(self, docker):
        previous = None
        while not self.done.is_set():
            warning = self.check(docker)
            if warning and warning != previous and not self.done.is_set():
                print(warning, file=sys.stderr, flush=True)
            previous = warning
            self.done.wait(5)

    def start(self, docker):
        worker = Thread(target=self.watch, args=(docker,), name="socket-volumes")
        try:
            worker.start()
            self.thread = worker
        except RuntimeError:
            print("Socket volume monitor unavailable. Verify attachments manually.", file=sys.stderr)

    def stop(self):
        self.done.set()
        if self.thread:
            self.thread.join()


SIDE = {"inbound": ("/run/pool/in", "proxy"), "outbound": ("/run/pool/out", "pools")}
PATHS = {
    "POOL_PROXY_SOCKET": "/run/pool/in/proxy.sock",
    "POOL_VAULT_SOCKET": "/run/pool/out/vault.sock",
    "POOL_SOCKS_SOCKET": "/run/pool/out/socks.sock",
}


def sidecar(plan):
    services = plan["services"]
    proxy = services["proxy"]
    require(proxy["user"] == "10008:10008" and proxy["network_mode"] == "none"
            and proxy["read_only"] and not proxy.get("ports")
            and "no-new-privileges:true" in proxy["security_opt"]
            and re.fullmatch(r"[^@\s]+@sha256:[0-9a-f]{64}", proxy["image"]),
            "proxy needs its dedicated unprivileged identity, pinned image and no network")
    for role in ("proxy", "pools"):
        require(PATHS.items() <= services[role]["environment"].items(),
                "wrong proxy, vault or SOCKS socket path")
    for source, (target, server) in SIDE.items():
        uid, gid = ("10008", "10008") if server == "proxy" else ("10002", "10004")
        v = plan["volumes"][source]
        require(v["name"] == plan["name"] + "_" + source and not v.get("external")
                and sum(x["name"] == v["name"] for x in plan["volumes"].values()) == 1
                and v["driver"] == "local" and v["driver_opts"] == {
                    "type": "tmpfs", "device": "tmpfs",
                    "o": f"uid={uid},gid={gid},mode=0700,size=1m,nosuid,nodev,noexec",
                }, "wrong or aliased private socket volume")
        for role, service in services.items():
            mounts = [m for m in service.get("volumes", [])
                      if m.get("source") == source or m["target"] == target
                      or PurePosixPath(target) in PurePosixPath(m["target"]).parents]
            if role not in ("pools", "proxy"):
                require(not mounts, "private socket volume exposed to another service")
                continue
            require(len(mounts) == 1 and mounts[0].get("source") == source
                    and mounts[0]["type"] == "volume" and mounts[0]["target"] == target
                    and mounts[0].get("read_only", False) == (role != server)
                    and mounts[0]["volume"] == {"nocopy": True},
                    "wrong private socket mount or direction")


def published(port):
    """One of the launcher's own ports, as Compose renders it."""
    return {**port, "published": str(port["published"]), "mode": "ingress"}


def validate(plan, *, supervised_front=False, console=False, provisioning=False):
    require(type(supervised_front) is bool and type(console) is bool and type(provisioning) is bool
            and (supervised_front or not console), "invalid profile")
    services = plan["services"]
    require({"engine", *PEERS} <= services.keys(), "missing service")
    writer_file(services)
    sidecar(plan)
    volume = plan["volumes"][SOCKET]
    require(volume["name"] == plan["name"] + "_" + SOCKET and not volume.get("external")
            and volume["driver"] == "local" and volume["driver_opts"] == {
                "device": "tmpfs", "type": "tmpfs",
                "o": "uid=10002,gid=10004,mode=0710,size=1m,nosuid,nodev,noexec",
            }, "unexpected socket volume")
    require(sum(v["name"] == volume["name"] for v in plan["volumes"].values()) == 1,
            "aliased socket volume")
    expected = [published(port) for port, wanted in (
        ({"host_ip": "127.0.0.1", "published": 18317, "target": 8317, "protocol": "tcp"}, supervised_front),
        (provisioning_port.PUBLISHED, provisioning),
        (console_port.PUBLISHED, console),
    ) if wanted]
    require(sorted(services["engine"].get("ports", []), key=lambda port: port["target"]) == expected,
            "unexpected published engine port")
    engine_env = services["engine"].get("environment", {})
    require({key: engine_env[key] for key in console_port.ENGINE_ENV if key in engine_env}
            == (console_port.ENGINE_ENV if console else {}), "unexpected console listener address")
    access_env = services.get("access", {}).get("environment", {})
    require({key: access_env[key] for key in provisioning_port.ACCESS_ENV if key in access_env}
            == (provisioning_port.ACCESS_ENV if provisioning else {}), "unexpected provisioning listener address")
    for name, service in services.items():
        require(not any(service.get(key) for key in (
            "group_add", "privileged", "cap_add", "volumes_from", "pid", "userns_mode",
        )) and service.get("cap_drop") == ["ALL"], "unexpected privileges")
        mounts = [m for m in service.get("volumes", []) if m.get("source") == SOCKET]
        if name != "engine":
            require(not service.get("ports"), "unexpected published service port")
        if name == "proxy":
            require(not mounts, "proxy may not mount the managed socket")
            continue
        if name not in PEERS:
            require(service.get("user") == "10001:10001" and not mounts, "unexpected worker identity or mount")
            continue
        client = name == "gateway"
        require(service["user"] == PEERS[name] and service["read_only"] and not service.get("ports")
                and service["network_mode"] == "service:engine"
                and "no-new-privileges:true" in service["security_opt"], "unexpected peer isolation")
        require(re.fullmatch(r"[^@\s]+@sha256:[0-9a-f]{64}", service["image"]), "pin both images by digest")
        require(len(mounts) == 1 and mounts[0]["type"] == "volume" and mounts[0]["target"] == "/run/managed"
                and mounts[0].get("read_only", False) == client and mounts[0]["volume"]["nocopy"],
                "unexpected peer mount")
        env = service["environment"]
        port = 39869 if client else 39874
        require(env["III_URL"] == f"ws://127.0.0.1:{port}",
                "unexpected endpoint")
        if not client:
            require(env["POOLS_SOCKET"] == "/run/managed/worker.sock"
                    and env["POOLS_PEER_UID"] == "10003" and env["POOLS_PEER_GID"] == "10004",
                    "unexpected worker peer")
        if client:
            require(env["GATEWAY_MANAGED_SOCKET"] == "/run/managed/worker.sock"
                    and env["GATEWAY_MANAGED_LOCAL_UID"] == "10003"
                    and env["GATEWAY_MANAGED_PEER_UID"] == "10002"
                    and env["GATEWAY_MANAGED_PEER_GID"] == "10004", "unexpected Gateway peer")
            require(env["GATEWAY_MODE"] == "managed" and not any(
                k.startswith(("PG", "POOL_", "POOLS_", "ACCESS_")) or k == "DATABASE_URL" for k in env
            ), "unexpected Gateway environment")
            if supervised_front:
                require(service.get("init") is True and env == {
                    "III_URL": "ws://127.0.0.1:39869",
                    "GATEWAY_MODE": "managed",
                    "GATEWAY_MANAGED_LOCAL_UID": "10003",
                    "GATEWAY_MANAGED_PEER_UID": "10002",
                    "GATEWAY_MANAGED_PEER_GID": "10004",
                    "GATEWAY_MANAGED_SOCKET": "/run/managed/worker.sock",
                    "III_DISABLE_TRACE_PAYLOADS": "1",
                    "III_EFFECT_FAILURE_WIRE_MODE": "redacted",
                    **(console_port.GATEWAY_ENV if console else {}),
                },
                    "unexpected supervised Gateway environment")
                require(not service.get("secrets") and not service.get("configs")
                        and len(service.get("volumes", [])) == 1 and len(mounts) == 1
                        and not service.get("command") and not service.get("entrypoint")
                        and not service.get("devices") and not service.get("env_file"),
                        "unexpected supervised Gateway inputs")
            else:
                require(not service.get("secrets") and not service.get("configs") and all(
                    m in mounts or (m["type"] == "bind" and m.get("read_only") and m["target"] == "/proof")
                    for m in service["volumes"]
                ), "unexpected Gateway inputs")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--supervised-front", action="store_true",
                        help="check the opted-in loopback Gateway plan")
    parser.add_argument("--console", action="store_true",
                        help="also expect the published console port")
    parser.add_argument("--provisioning", action="store_true",
                        help="also expect the published provisioning port")
    args = parser.parse_args()
    try:
        validate(json.load(sys.stdin), supervised_front=args.supervised_front, console=args.console,
                 provisioning=args.provisioning)
    except LayoutError as error:
        sys.exit(f"Invalid managed socket layout: {error}")
    except (TypeError, KeyError, AttributeError, ValueError):
        sys.exit("Invalid managed socket layout")
    print("Managed socket declarations match")
