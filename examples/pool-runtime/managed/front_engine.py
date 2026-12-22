"""Isolated, short-lived settings engine for offline maintenance and cold checks."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import time

from managed import host_control
from managed.docker_task import command
from managed.front_store import OWNER, encode, require, separate, validate
from managed.installed import PIN

HERE = Path(__file__).resolve().parent
TARGET = "/var/lib/front/config"
HOME = "/run/front/home"
USER = f"{OWNER}:{OWNER}"
TMPFS = f"uid={OWNER},gid={OWNER},mode=0700,nosuid,nodev,noexec"
LABEL = "managed.front.settings"
ID = re.compile("[0-9a-f]{64}")


def stage(context, iii):
    from managed.engine_release import RELEASES, _digest, _regular

    binary = _regular(iii, executable=True)
    context.mkdir()
    shutil.copyfile(binary, context / "iii")
    require(_digest(context / "iii") == RELEASES["0.28.0"]["platforms"]["linux-arm64"]["binarySha256"])
    shutil.copyfile(HERE / "FrontSettings.Dockerfile", context / "Dockerfile")
    for name in ("check_runtime.py", "front-settings.yaml"):
        shutil.copyfile(HERE / name, context / name)


def docker(*args, timeout=5):
    return command("docker", *args, env={"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]},
                   timeout=timeout).decode("utf-8")


def inventory():
    ids = docker("ps", "--all", "--quiet", "--no-trunc").splitlines()
    require(all(ID.fullmatch(ident) for ident in ids))
    return ids


def isolated(root, own=None):
    if own is None:
        host_control.require_empty_host()
    ids = inventory()
    if own:
        require(own in ids)
        ids.remove(own)
    for ident in ids:
        fields = '{{json .Id}},{{json .Config.Labels}},{{json .Mounts}},{{json .State.Status}}'
        result = docker("container", "inspect", "--format", fields, ident)
        actual, labels, mounts, status = json.loads("[" + result + "]")
        require(actual == ident and LABEL not in (labels or {}))
        project = (labels or {}).get("com.docker.compose.project", "")
        require(not host_control.PROJECT.fullmatch(project))
        require(status in {"created", "exited", "running"})
        for mount in mounts:
            if mount["Type"] == "tmpfs":
                continue
            source = Path(mount["Source"])
            require(source.is_absolute() and separate(root, source.resolve(strict=True)))
            if mount["Type"] == "volume":
                volume, = json.loads(docker("volume", "inspect", mount["Name"]))
                require(volume["Driver"] == "local" and not volume["Options"])
            else:
                # A live bind survives a rename and can point somewhere other
                # than its recorded source. Require offline bind holders.
                require(mount["Type"] == "bind" and status in {"created", "exited"})


def inspect_store(row, store, writable):
    mounts = [item for item in row["Mounts"] if item["Type"] != "tmpfs"]
    mount, = mounts
    require(mount["Type"] == "bind" and mount["Source"] == str(store)
            and mount["Destination"] == TARGET and mount["RW"] is writable
            and mount["Propagation"] == "rprivate")
    require(all(item["Destination"] == HOME for item in row["Mounts"] if item["Type"] == "tmpfs"))


def inspect_engine(ident, image, store, writable, status):
    row, = json.loads(docker("container", "inspect", ident))
    config, host = row["Config"], row["HostConfig"]
    require(row["State"]["Status"] == status)
    require(row["Id"] == ident and config["Image"] == image
            and not row["RestartCount"] and config["User"] == USER and not host["GroupAdd"]
            and row["Image"] == docker("image", "inspect", "--format", "{{.Id}}", image))
    require(host["NetworkMode"] == "none" and not host["PortBindings"] and not host["Privileged"]
            and host["ReadonlyRootfs"] and host["CapDrop"] == ["ALL"] and not host["CapAdd"]
            and host["Tmpfs"] == {HOME: TMPFS} and host["RestartPolicy"]["Name"] == "no"
            and set(host["SecurityOpt"]) & {"no-new-privileges:true", "no-new-privileges"})
    env = dict(item.split("=", 1) for item in config["Env"])
    require(env.get("HOME") == HOME and env.get("TMPDIR") == HOME
            and env.get("III_DISABLE_TRACE_PAYLOADS") == "1"
            and env.get("III_TELEMETRY_ENABLED") == "false"
            and env.keys() <= {"PATH", "HOME", "TMPDIR", "III_DISABLE_TRACE_PAYLOADS",
                               "III_TELEMETRY_ENABLED", "NODE_EXTRA_CA_CERTS"})
    inspect_store(row, store, writable)
    if status == "running":
        # Docker's source string alone cannot detect replacement of a mounted directory.
        process = Path("/proc") / str(row["State"]["Pid"])
        require((process / "root" / TARGET[1:]).samefile(store))
        mounts = [line.split() for line in (process / "mountinfo").read_text().splitlines()]
        actual, = [fields for fields in mounts if fields[4] == TARGET]
        require(("rw" if writable else "ro") in actual[5].split(","))
        require(not any(fields[4].startswith(TARGET + "/") for fields in mounts))


def call(ident, function, **payload):
    require(ID.fullmatch(ident))
    try:
        result = docker("exec", ident, "/usr/local/bin/iii", "--no-update-check", "call",
                        "configuration::" + function, "--json", encode({"id": "gateway", **payload}).decode(),
                        "--engine", "ws://127.0.0.1:39869", "--timeout-ms", "3000", "--no-follow")
    except subprocess.SubprocessError:
        raise RuntimeError("Settings engine call failed") from None
    return json.loads(result, object_pairs_hook=host_control.unique_fields)


def raw(ident):
    response = call(ident, "get", raw=True)
    require(response["id"] == "gateway")
    return validate(response["value"])


def wait_manager(ident):
    deadline = time.monotonic() + 60
    while True:
        try:
            result = docker("exec", ident, "/usr/local/bin/iii", "--no-update-check", "call",
                            "engine::functions::list", "--json", '{"include_internal":true}',
                            "--engine", "ws://127.0.0.1:39869", "--no-follow",
                            timeout=min(5, deadline - time.monotonic()))
            names = {row["function_id"] for row in json.loads(result)["functions"]}
            if "configuration::get" in names:
                return
        except subprocess.CalledProcessError:
            status = docker("inspect", "--format", "{{.State.Status}}", ident)
            require(status in ("created", "running"))
        if time.monotonic() >= deadline:
            raise TimeoutError
        time.sleep(0.1)


@contextmanager
def engine(control, store, image, *, writable=False):
    require(re.fullmatch(PIN, image))
    isolated(store.parent)
    bind = f"type=bind,source={store},target={TARGET},bind-propagation=rprivate"
    # Reserve the host before Docker can accept even a delayed create. An
    # abandoned engine also has a project label the previous launcher checks.
    directory, stopped = control
    require(stopped["state"] == "stopped" and host_control.read(directory) == stopped)
    project = "managed-" + secrets.token_hex(12)
    host_control.write(directory, {**stopped, "state": "blocked", "project": project})
    ident = docker("create", "--pull=never", "--restart=no", "--network=none", "--read-only",
                   "--label", "com.docker.compose.project=" + project,
                   "--user", USER, "--label", LABEL + "=offline", "--log-driver=none",
                   "--security-opt", "no-new-privileges:true", "--cap-drop", "ALL",
                   "--tmpfs", HOME + ":" + TMPFS, "--mount", bind if writable else bind + ",readonly",
                   image, timeout=15)
    require(ID.fullmatch(ident))
    try:
        inspect_engine(ident, image, store, writable, "created")
        docker("start", ident, timeout=15)
        inspect_engine(ident, image, store, writable, "running")
        isolated(store.parent, ident)
        wait_manager(ident)
        yield ident
        inspect_engine(ident, image, store, writable, "running")
    finally:
        # Only the full ID returned by this create. No name lookup or volume removal.
        docker("stop", "--time", "5", ident, timeout=15)
        require(docker("inspect", "--format", "{{.State.Running}}", ident) == "false")
        require(docker("rm", ident, timeout=10) == ident and ident not in inventory())
        isolated(store.parent)
        host_control.write(directory, stopped)
