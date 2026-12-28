"""Inspect the live project independently, including both external health readers."""
import json
import subprocess
import sys
import time
from contextlib import contextmanager
from typing import NamedTuple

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


def verify(project, images, task, revision, engine, sampling, *, published=None):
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
        assert not host["GroupAdd"] and host["CapDrop"] == ["ALL"]
        assert (host["PortBindings"] or {}) == (published or {} if role == "engine" else {})
        assert set(host["SecurityOpt"]) & {"no-new-privileges", "no-new-privileges:true"}
        assert not row["State"]["OOMKilled"]
        execute = ["docker", "exec", row["Id"]]
        assert run(*execute, "cat", "/etc/runtime-revision") == str(revision)
        uid, gid = expected.split(":")
        assert run(*execute, "id", "-u") == uid and run(*execute, "id", "-g") == gid
        assert set(run(*execute, "id", "-G").split()) == {gid}
        mounts = {m["Destination"]: m for m in row["Mounts"]}
        env = dict(entry.split("=", 1) for entry in config["Env"])
        mode = "expected" if sampling else "snapshot_only"
        assert env.get("POOLS_SAMPLING_MODE") == (mode if role == "pools" else None)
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
    verify_failure_formats(revision, overlay, active)
    verify_tracking(active["engine"]["Id"])
    return active["pools"]["Id"]


def declared_feature(revision, feature, source, key, expected, *, commit=None):
    """Only the earlier build may omit a declaration. Reject malformed values on either build."""
    if key not in source:
        assert revision == 1, f"The candidate must declare {feature}"
        build = commit or f"build {revision}"
        print(f"{feature} not asserted for {build}: not supported")
        return False
    value = source[key]
    assert type(value) is type(expected) and value == expected, f"Invalid declaration for {feature}"
    return True


def registrations(container, roles, *, timeout=10):
    listing = run("docker", "exec", container, "iii", "--no-update-check", "call",
                  "engine::functions::list", "--json", json.dumps({"include_internal": True, "workers": roles}),
                  "--engine", "ws://127.0.0.1:39869", "--no-follow", timeout=timeout)
    return {(row.get("worker_name"), row["function_id"]) for row in json.loads(listing)["functions"]}


def targets(role, redacted):
    function = "events::on-log" if role == "events-recorder" else role + "::status"
    expected = {(role, function)}
    if redacted:
        expected.add((role, role + "::failure-detail"))
    return expected


def verify_failure_formats(revision, overlay, active):
    key = "III_EFFECT_FAILURE_WIRE_MODE"
    roles = ("watch", "pools", "access", "ledger")
    children = ("events", "events-recorder")
    engine = active["engine"]
    functions = registrations(engine["Id"], roles + children)
    generated = overlay["engine"]["environment"]
    running = dict(entry.split("=", 1) for entry in engine["Config"]["Env"])
    for env in (generated, running):
        assert key not in env and "POOL_ONEPASSWORD_FAILURE_MODE" not in env
    if declared_feature(revision, "Events redacted failure format", generated, "POOL_EVENTS_FAILURE_MODE", "redacted"):
        assert running.get("POOL_EVENTS_FAILURE_MODE") == "redacted"
        for child in children:
            assert targets(child, True) <= functions, f"{child} redacted failure format unconfirmed"
            print(child, "redacted failure format confirmed on running build", revision)
    for role in roles:
        feature = f"{role.title()} redacted failure format"
        if not declared_feature(revision, feature, overlay[role]["environment"], key, "redacted"):
            continue
        env = dict(entry.split("=", 1) for entry in active[role]["Config"]["Env"])
        assert env.get(key) == "redacted", f"{feature} missing from running environment"
        assert targets(role, True) <= functions, f"{feature} unconfirmed"
        print(f"{feature} confirmed on running build {revision}")


def verify_tracking(engine):
    cli = ["docker", "exec", engine, "iii", "--no-update-check", "call"]
    endpoint = ["--engine", "ws://127.0.0.1:39869", "--no-follow"]
    started_ms = time.time_ns() // 1_000_000
    assert json.loads(run(*cli, "pools::status", *endpoint)) == {"protocol": 1, "ready": True}
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        logs = json.loads(run(*cli, "engine::logs::list", "limit=1000", *endpoint))["logs"]
        for row in logs:
            if int(row["timestamp_unix_nano"]) // 1_000_000 < started_ms:
                continue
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
                    if name != "watch" or (after and value["checkedAt"] >= after) or (
                            not after and value.get("mode") == "snapshot_only"):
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
            assert verdict == "ok"
            if watch and not after:
                assert value["sampling"] == "not_configured" and value["mode"] == "snapshot_only"
                print("Fresh Watch heartbeat confirmed snapshot-only setup")
            elif watch:
                assert "sampling" not in value and "mode" not in value
            # Fault the reader input only. Do not modify files the service owns.
            assert alarm(None, watch, now) == "missing"
            assert alarm(value, watch, now + 121000) == "stale"
            if watch:
                advised = {**value, "planningWarning": "Check planning time on this machine."}
                assert alarm(advised, True, now) == verdict
                assert alarm(advised, True, now + 121000) == "stale"
                assert alarm({**advised, "healthy": False}, True, now) == "unhealthy"
                assert alarm({**advised, "deliveryFailed": True}, True, now) == "delivery"
        yield dc
    finally:
        run(*dc, "down")
        assert not containers(project + "-observers")


def writer_snapshot(task, release, token):
    snapshot = json.loads(run(sys.executable, "-IBS", "managed/signals.py",
                              "--writer-health", task / "pools-health", cwd=release, timeout=10))
    assert snapshot["generation"] == token and snapshot["status"] == "fresh_snapshot"
    assert snapshot["stopRequested"] is False
    return snapshot


class Inventories(NamedTuple):
    """What the writer says about its scheduled inventories. One starts at each second 35, and a slot is that minute."""
    good: int | None
    missed: int | None
    # Rises only when a good one is followed by one that gave nothing, not with each of these.
    misses: int
    # The writer's own words for the last one missed: skipped or unavailable, and why if it says so.
    word: str | None

    @property
    def last(self):
        return max((slot for slot in (self.good, self.missed) if slot is not None), default=0)


def inventories(task, release, token):
    snapshot = writer_snapshot(task, release, token)
    rows = {row["code"].removeprefix("scheduled_inventory_"): row
            for row in snapshot["rows"] if row["code"].startswith("scheduled_inventory_")}
    slots = {word: (row["observedAt"] - 35_000) // 60_000 for word, row in rows.items()}
    good = slots.pop("available", None)
    word = max(slots, key=slots.get, default=None)
    reason = snapshot.get("missedInventory")
    return Inventories(good, slots.get(word), sum(rows[name]["count"] for name in slots),
                       f"{word}, {reason['reason']}" if word and reason else word)


def check_capture(snapshot, earliest, healthy):
    current = {row["code"]: row["observedAt"] for row in snapshot["rows"] if row["current"]}
    assert "sampling_expected" in current and "quota_policy_authorized" in current
    assert "quota_policy_permission_denied" not in current
    wanted, previous = ("recorded", "capture_unconfirmed") if healthy else ("capture_unconfirmed", "recorded")
    assert previous not in current
    assert current[wanted] >= earliest - (0 if healthy else 60_000)


def verify_writer(dc, task, release, token, first, after):
    # The host checks ownership and freshness. The reader verifies the mount
    # independently, so atomic replacement between the reads is harmless.
    raw = json.loads(run(*dc, "exec", "-T", "pools-observer", "cat", "/health/operator.json", timeout=10))
    assert raw["source"] == "writer" and raw["version"] == 1 and raw["generation"] == token
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        latest = writer_snapshot(task, release, token)
        if latest["checkedAt"] > first["checkedAt"] and latest["sequence"] > first["sequence"]:
            if after:
                check_capture(latest, after, True)
            else:
                current = {row["code"] for row in latest["rows"] if row["current"]}
                assert "sampling_snapshot_only" in current
                assert current.isdisjoint({"capture_unconfirmed", "recorded", "quota_policy_permission_denied"})
            print("Writer heartbeat advanced and read-only operator mount verified for generation", token)
            return
        time.sleep(1)
    raise TimeoutError("Writer heartbeat did not advance")


def expected_capture(cluster, token):
    assert type(token) is int and token > 0
    result = cluster.admin(f"""
        SELECT max(at_ms) FROM public.watch_readings
        WHERE payload::jsonb->>'regular'='true'
          AND EXISTS (SELECT FROM public.pool_sampling_mode
            JOIN public.pool_leases USING (pool, owner, generation)
            WHERE pool='proof' AND generation={token} AND mode='expected'
              AND expires_at > clock_timestamp());
    """, db="managed")
    return int(result.strip())


def wait_for_watch(dc, task, release, token, earliest, *, healthy):
    deadline = time.monotonic() + 105
    while time.monotonic() < deadline:
        value = json.loads(run(*dc, "exec", "-T", "watch-observer", "cat", "/health/watch.json", timeout=10))
        if value["checkedAt"] < earliest:
            time.sleep(2)
            continue
        assert alarm(value, True, time.time_ns() // 1_000_000) == ("ok" if healthy else "unhealthy")
        assert value["healthy"] is healthy and "sampling" not in value and "mode" not in value
        check_capture(writer_snapshot(task, release, token), earliest, healthy)
        return
    raise TimeoutError("Watch heartbeat did not advance")


def verify_gap(dc, task, release, token, cluster):
    # Only the disposable database. Preserve the writer, history and
    # policy grant. The later journal hold needs uninterrupted sampling.
    try:
        cluster.admin("REVOKE INSERT ON public.watch_readings FROM pool_sampler", db="managed")
        last = expected_capture(cluster, token)
        expired = last + 120_000
        time.sleep(max(0, expired / 1000 - time.time()))
        wait_for_watch(dc, task, release, token, expired, healthy=False)
        assert expected_capture(cluster, token) == last
        print("Same live writer, no new captures, Watch unhealthy and capture_unconfirmed")
    finally:
        cluster.admin("GRANT INSERT ON public.watch_readings TO pool_sampler", db="managed")
    deadline = time.monotonic() + 95
    while (restored := expected_capture(cluster, token)) == last:
        if time.monotonic() >= deadline:
            raise TimeoutError("No new regular reading after restoring INSERT")
        time.sleep(2)
    assert restored > expired
    wait_for_watch(dc, task, release, token, restored, healthy=True)
    print("Verified a new capture, healthy Watch heartbeat and recorded after restoring INSERT")
