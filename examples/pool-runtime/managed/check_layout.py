"""Check the rendered Docker Compose profile before creating resources. Never echo its values."""
import json
from pathlib import PurePosixPath
import re
import sys

SOCKET = "managed-socket"
PEERS = {"gateway": "10003:10004", "pools": "10002:10004"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def writer_file(services):
    worker = services["pools"]
    target = "/private/pools.dsn"
    require(worker["environment"]["POOL_DATABASE_URL_FILE"] == target, "unexpected writer path")
    files = [m for m in worker["volumes"] if m["target"] == target]
    require(len(files) == 1 and files[0]["type"] == "bind" and files[0]["read_only"] is True
            and files[0]["bind"]["create_host_path"] is False, "unexpected writer mount")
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


def validate(plan):
    services = plan["services"]
    require({"engine", *PEERS} <= services.keys(), "missing service")
    writer_file(services)
    volume = plan["volumes"][SOCKET]
    require(volume["name"] == plan["name"] + "_" + SOCKET and not volume.get("external")
            and volume["driver"] == "local" and volume["driver_opts"] == {
                "device": "tmpfs", "type": "tmpfs",
                "o": "uid=10002,gid=10004,mode=0710,size=1m,nosuid,nodev,noexec",
            }, "unexpected socket volume")
    require(sum(v["name"] == volume["name"] for v in plan["volumes"].values()) == 1,
            "aliased socket volume")
    for name, service in services.items():
        require(not any(service.get(key) for key in (
            "group_add", "privileged", "cap_add", "volumes_from", "pid", "userns_mode",
        )) and service.get("cap_drop") == ["ALL"], "unexpected privileges")
        mounts = [m for m in service.get("volumes", []) if m.get("source") == SOCKET]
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
        port = 39869 if client else 39871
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
            require(not service.get("secrets") and not service.get("configs") and all(
                m in mounts or (m["type"] == "bind" and m.get("read_only") and m["target"] == "/proof")
                for m in service["volumes"]
            ), "unexpected Gateway inputs")


if __name__ == "__main__":
    try:
        validate(json.load(sys.stdin))
    except (ValueError, TypeError, KeyError, AttributeError):
        sys.exit("Invalid managed socket layout")
    print("Managed socket declarations match")
