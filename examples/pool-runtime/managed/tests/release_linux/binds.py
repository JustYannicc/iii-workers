"""Verify the installed writer mount with the runner's Compose and Docker daemon."""
import json
import os
import subprocess

from build import run


def verify(row):
    # Short-form binds use HostConfig.Binds and can silently make directories.
    actual = {m["Destination"]: m for m in row["Mounts"] if m["Type"] == "bind"}
    mounts = {m["Target"]: m for m in row["HostConfig"].get("Mounts", []) if m["Type"] == "bind"}
    assert actual.keys() == mounts.keys()
    for target, mount in mounts.items():
        options = mount["BindOptions"]
        assert options["Propagation"] == actual[target]["Propagation"] == "rprivate"
        assert options.get("CreateMountpoint", False) is False
        assert mount["Source"] == actual[target]["Source"]


def check_missing_source(host, release, images):
    source = host / "missing.dsn"
    assert not os.path.lexists(source)
    base = host / "probe-base.json"
    base.write_text(json.dumps({"services": {
        name: {"image": images[name]} for name in ("engine", "gateway", "proxy")
    }}))
    project = "release-bind-check"
    plan = json.loads(run("docker", "compose", "-p", project, "-f", base,
                          "-f", release / "managed/compose.yaml", "config", "--format", "json",
                          env={**os.environ, "POOLS_IMAGE": images["pools"], "POOLS_DSN_FILE": str(source)}))
    writer, = [m for m in plan["services"]["pools"]["volumes"] if m["target"] == "/private/pools.dsn"]
    assert writer["source"] == str(source) and writer["read_only"] is True
    assert writer["bind"] == {"propagation": "rprivate"}
    print("Rendered writer bind retained rprivate and omitted false create_host_path")

    # Use exactly that rendered object. No other mounts, issuer or database.
    probe = host / "probe.json"
    probe.write_text(json.dumps({"services": {"reader": {
        "image": images["pools"], "entrypoint": ["sleep", "infinity"], "network_mode": "none",
        "read_only": True, "cap_drop": ["ALL"], "user": "10002:10004", "volumes": [writer],
    }}}))
    dc = ["docker", "compose", "-p", project, "-f", probe]
    up = [*dc, "up", "-d", "--pull", "never", "--no-build"]
    try:
        refused = subprocess.run(up, capture_output=True, check=False, timeout=30)
        assert refused.returncode and b"bind source path does not exist" in refused.stderr
        assert not os.path.lexists(source) and not run(*dc, "ps", "-q")
        print("Missing source refused without creating a directory")
        source.touch(mode=0o600)
        run(*up)
        row, = json.loads(run("docker", "inspect", run(*dc, "ps", "-q")))
        assert row["State"]["Running"]
        mount, = row["Mounts"]
        assert mount["Type"] == "bind" and mount["Destination"] == writer["target"]
        assert mount["Source"] == writer["source"] and mount["RW"] is False
        verify(row)
        print("Same rendered bind started with an existing file and host creation disabled")
    finally:
        run(*dc, "down", "--timeout", "1")
