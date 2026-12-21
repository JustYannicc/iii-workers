"""Inspect the live project independently, including both external health readers."""
import json
import subprocess
import time
from contextlib import contextmanager

import binds
from build import run

IDENTITIES = {"engine": "10001:10001", "access": "10001:10001", "ledger": "10001:10001",
              "watch": "10001:10001", "proxy": "10008:10008", "pools": "10002:10004"}


def containers(project):
    return run("docker", "ps", "-aq", "--no-trunc", "--filter",
               "label=com.docker.compose.project=" + project).splitlines()


def processes(project):
    ids = containers(project)
    if not ids:
        return {}
    return {row["Config"]["Labels"]["com.docker.compose.service"]: row
            for row in json.loads(run("docker", "inspect", *ids))}


def verify(project, images, task, revision, engine, sampling):
    active = processes(project)
    assert set(active) == set(IDENTITIES) and len(containers(project)) == len(active)
    overlay = json.loads((task / "task.json").read_bytes())["services"]
    for role, expected in IDENTITIES.items():
        row = active[role]
        binds.verify(row)
        config, host = row["Config"], row["HostConfig"]
        assert config["User"] == expected and row["State"]["Running"] and not row["RestartCount"]
        assert config["Image"] == images[role] and host["ReadonlyRootfs"] and not host["Privileged"]
        assert row["Image"] == run("docker", "image", "inspect", "-f", "{{.Id}}", images[role])
        assert not host["GroupAdd"] and host["CapDrop"] == ["ALL"] and not host["PortBindings"]
        assert set(host["SecurityOpt"]) & {"no-new-privileges", "no-new-privileges:true"}
        assert not row["State"]["OOMKilled"]
        execute = ["docker", "exec", row["Id"]]
        assert run(*execute, "cat", "/etc/runtime-revision") == str(revision)
        uid, gid = expected.split(":")
        assert run(*execute, "id", "-u") == uid and run(*execute, "id", "-g") == gid
        assert set(run(*execute, "id", "-G").split()) == {gid}
        mounts = {m["Destination"]: m for m in row["Mounts"]}
        env = dict(entry.split("=", 1) for entry in config["Env"])
        assert env.get("POOL_PROXY_SNAPSHOT") == ("1" if role == "proxy" else None)
        for setting, target, source, path in (
            ("POOLS_EXPECTED_INVENTORY_FILE", "/inventory", "inventory", "/inventory/expected.json"),
            ("POOLS_SAMPLER_DATABASE_URL_FILE", "/identity/sampler.dsn", "sampler.dsn", "/identity/sampler.dsn"),
        ):
            if role == "pools" and sampling:
                assert env[setting] == path and mounts[target]["Source"] == str(task / source)
                assert not mounts[target]["RW"]
            else:
                assert setting not in env and target not in mounts
        assert "/var/run/docker.sock" not in mounts
        assert not any(p == "/opt" or p.startswith(("/opt/pool/worker", "/opt/pool/project/workers")) for p in mounts)
        for m in overlay[role]["volumes"]:
            actual = mounts[m["target"]]
            assert actual["Source"] == m["source"] and actual["RW"] != m["read_only"]
        assert ("/private/pools.dsn" in mounts) == (role == "pools")
        if role == "engine":
            for leaf, target in (("state", "/run/pool/state"), ("vault", "/run/pool/vault"),
                                 ("data", "/opt/pool/project/data"), ("config", "/opt/pool/project/config"),
                                 ("secrets.key", "/private/secrets.key"), ("tailscale.yaml", "/private/tailscale.yaml")):
                mount = mounts[target]
                assert mount["Source"] == str(engine / leaf)
                assert mount["RW"] == (engine / leaf).is_dir()
        if role == "pools":
            assert mounts["/private/pools.dsn"]["Source"] == str(task / "pools.dsn")
            assert not mounts["/private/pools.dsn"]["RW"]
        for path, name, owner in (("/run/managed", "managed-socket", "pools"),
                                  ("/run/pool/in", "inbound", "proxy"),
                                  ("/run/pool/out", "outbound", "pools")):
            if role == owner or (role in ("proxy", "pools") and name != "managed-socket"):
                assert mounts[path]["Name"] == project + "_" + name
                assert mounts[path]["RW"] == (role == owner)
            else:
                assert path not in mounts
        if role in ("proxy", "pools"):
            run(*execute, "python3", "-IBS", "/opt/pool/socket_access.py", "check", role)
        if role == "proxy":
            assert host["NetworkMode"] == "none"
        elif role != "engine":
            assert host["NetworkMode"] == "container:" + active["engine"]["Id"]
    print("Six running image IDs verified, Gateway stopped, identities, mounts and socket ACLs verified")
    verify_tracking(active["engine"]["Id"])
    return active["pools"]["Id"]


def verify_tracking(engine):
    cli = ["docker", "exec", engine, "iii", "--no-update-check", "call"]
    endpoint = ["--engine", "ws://127.0.0.1:39869", "--no-follow"]
    assert json.loads(run(*cli, "pools::status", *endpoint)) == {"protocol": 1, "ready": True}
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        logs = json.loads(run(*cli, "engine::logs::list", "limit=1000", *endpoint))["logs"]
        for row in logs:
            attributes = row.get("attributes") or {}
            if attributes.get("iii.function") != "pools::status" or attributes.get("iii.worker") != "pools":
                continue
            if (attributes.get("evlog.wide_event") is True and
                    json.loads(row["body"]).get("pools", {}).get("restartTracking") is True):
                print("Pools status event confirmed restart tracking")
                return
        time.sleep(0.5)
    raise AssertionError("restart tracking was not confirmed")


def alarm(value, watch, now):
    if not isinstance(value, dict):
        return "missing"
    checked = value.get("checkedAt")
    if type(checked) is not int or not 0 <= now - checked <= (120000 if watch else 90000):
        return "stale"
    if watch and value.get("deliveryFailed") is not False:
        return "delivery"
    return "ok" if value.get("healthy") is True else "unhealthy"


@contextmanager
def observe(project, task, image, after):
    base = task / "readers.json"
    base.write_text(json.dumps({"services": {
        name + "-observer": {"image": image, "network_mode": "none", "entrypoint": ["sleep", "infinity"]}
        for name in ("watch", "pools")}}))
    dc = ["docker", "compose", "-p", project + "-observers", "-f", base, "-f", task / "observers.json"]
    try:
        run(*dc, "up", "-d", "--no-build", "--pull", "never")
        for name, leaf in (("pools", "audit"), ("pools", "usage"), ("watch", "watch")):
            reader = name + "-observer"
            row = processes(project + "-observers")[reader]
            binds.verify(row)
            mount, = row["Mounts"]
            assert not mount["RW"] and mount["Destination"] == "/health"
            assert mount["Source"] == str(task / (name + "-health"))
            deadline = time.monotonic() + 100
            while True:
                result = subprocess.run([*dc, "exec", "-T", reader, "cat", "/health/" + leaf + ".json"],
                                        capture_output=True, timeout=10, check=False)
                if result.returncode == 0:
                    value = json.loads(result.stdout)
                    if name != "watch" or value["checkedAt"] >= after:
                        break
                assert time.monotonic() < deadline
                time.sleep(0.5)
            now = time.time_ns() // 1000000
            if leaf == "usage":
                assert type(value["checkedAt"]) is int and 0 <= now - value["checkedAt"] <= 90_000
                assert value["expiredPending"] is False
                print("External reader usage ok")
                continue
            watch = name == "watch"
            assert type(value["healthy"]) is bool
            verdict = alarm(value, watch, now)
            print("External reader", leaf, verdict)
            assert verdict == ("unhealthy" if watch and not after else "ok")
            # Fault the reader input only. Do not modify files the service owns.
            assert alarm(None, watch, now) == "missing"
            assert alarm(value, watch, now + 121000) == "stale"
            if watch:
                assert alarm({**value, "deliveryFailed": True}, True, now) == "delivery"
        yield
    finally:
        run(*dc, "down")
        assert not containers(project + "-observers")
