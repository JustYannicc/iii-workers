"""Exercise the optional overlay in fresh network-isolated Docker Compose projects."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, suppress
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import sys
import subprocess
import tempfile
import time
import traceback
import uuid

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
IMAGE = "python@sha256:21e1f4002b177286eb3a6d849a5c6f8d9040a865ce7ed3c8ea64eb799a86817d"
CLI = ["/proof/iii", "--no-update-check", "call"]
URL = "ws://127.0.0.1:39869"
PROBE = ["/usr/bin/python3", "-IBS", "/proof/probe.py"]


def run(*args, timeout=45):
    result = subprocess.run(args, timeout=timeout, stdout=subprocess.PIPE, text=True, check=True)
    return result.stdout.strip()


def bundle(folder):
    releases = json.loads((REPO / "scripts/iii-release.json").read_bytes())
    nodes = {
        "0a641ff36b2298049753e28ff4b53a89d94d2047eff914307920861278f21ce3": "linux-arm64",
        "8d6c23efd53826dd23137d83c44b504c0909357067947bfc3245513ad42027c6": "linux-x64",
    }
    node = sha256(Path(os.environ["LINUX_NODE"]).read_bytes()).hexdigest()
    for name, pin in [
        ("iii", releases["0.28.0"]["platforms"][nodes[node]]["binarySha256"]),
        ("node", node),
    ]:
        target = folder / name
        shutil.copyfile(os.environ["LINUX_" + name.upper()], target)
        assert sha256(target.read_bytes()).hexdigest() == pin, name
        target.chmod(0o555)
    for path in (HERE / "engine.yaml", HERE.parent / "managed-engine.yaml", HERE / "probe.py", HERE.parent / "socket_access.py", HERE / "sidecar.py",
                 REPO / "node_modules/iii-sdk/package.json"):
        shutil.copyfile(path, folder / path.name)
        (folder / path.name).chmod(0o444)
    output = folder / "dist/stub.mjs"
    run(REPO / "node_modules/.bin/esbuild", HERE / "stub.mjs", "--platform=node", "--bundle",
        "--format=esm", "--banner:js=import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);",
        "--outfile=" + str(output), "--external:bufferutil", "--external:utf-8-validate")
    output.parent.chmod(0o755)
    output.chmod(0o444)
    folder.chmod(0o755)
    return sha256(output.read_bytes()).hexdigest()


def helper_faults(folder):
    # Only these isolated containers see the substitute /usr/bin directory.
    script = folder / "faults.mjs"
    run(REPO / "node_modules/.bin/esbuild", HERE / "faults.mjs", "--platform=node", "--bundle",
        "--format=esm", "--outfile=" + str(script))
    script.chmod(0o444)
    for fault in ("missing", "other-path", "other-platform", "nonzero", "malformed", "timeout", "closed"):
        directory = folder / fault
        directory.mkdir()
        directory.chmod(0o755)
        (folder / "fault").write_text(fault)
        (folder / "fault").chmod(0o644)
        if fault != "missing":
            target = directory / ("elsewhere" if fault == "other-path" else "python3")
            shutil.copyfile(HERE / "helper.mjs", target)
            target.chmod(0o555)
        name = "peer-fault-" + uuid.uuid4().hex
        label = "managed-fixture=" + name
        owned = ["docker", "container", "ls", "-aq", "--filter", "label=" + label]
        try:
            # Give Docker its usual startup budget. Keep fast exits until we read both status and output.
            ident = run("docker", "run", "--detach", "--pull", "never", "--label", label,
                        "--network", "none", "--read-only", "--cap-drop", "ALL", "--user", "10002:10004",
                        "--security-opt", "no-new-privileges:true", "--tmpfs", "/tmp:nosuid,nodev,noexec",
                        "-v", str(folder) + ":/proof:ro", "-v", str(directory) + ":/usr/bin:ro",
                        IMAGE, "/proof/node", "/proof/faults.mjs", fault)
            try:
                status = run("docker", "wait", ident, timeout=12)
            except subprocess.TimeoutExpired:
                print("Timed out waiting for", fault, flush=True)
                with suppress(subprocess.SubprocessError):
                    print(run("docker", "logs", "--tail", "10", ident, timeout=5))
                raise
            result = run("docker", "logs", ident)
            assert status == "0" and result == fault + " refused", (fault, status, result)
            print(result)
        finally:
            for ident in run(*owned).splitlines():
                run("docker", "rm", "-f", ident)
            assert not run(*owned)


def registration(dc, managed):
    expected = {"gateway", "other"} | ({"pools"} if managed else set())
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        data = dc("exec", "-T", "engine", *CLI, "engine::workers::list", "--engine", URL, "--no-follow")
        workers = {row["name"] for row in json.loads(data)["workers"] if row["status"] == "connected"}
        if expected <= workers:
            assert ("pools" in workers) == managed
            print("registered on same engine", sorted(expected))
            return
    raise TimeoutError("missing synthetic worker registration")


def replacement(project, dc, interrupt=False):
    # Only this short-lived test process can switch UIDs. No network, no host socket mount.
    name = project + "-replacement"
    label = "managed-fixture=" + project
    owned = ["docker", "container", "ls", "-aq", "--filter", "label=" + label]
    cmd = ["docker", "create", "--name", name, "--label", label, "--pull", "never", "--network", "none",
           "--read-only", "--cap-drop", "ALL", "--cap-add", "SETUID", "--user", "0:10004",
           "--security-opt", "no-new-privileges:true",
           "-v", project + "_managed-socket:/run/managed",
           "-v", os.environ["TEST_BIN"] + ":/proof:ro", IMAGE, *PROBE, "replace"]
    # The negative control can only use the isolated project's existing volume.
    assert run("docker", "volume", "inspect", "--format", '{{index .Labels "com.docker.compose.project"}}',
               project + "_managed-socket") == project
    assert not run(*owned)
    try:
        run(*cmd)
        if interrupt:
            assert run(*owned)
            raise InterruptedError("replacement created")
        run("docker", "start", name)
        end = time.monotonic() + 10
        while "listening" not in run("docker", "logs", name):
            if time.monotonic() > end:
                raise TimeoutError("replacement listener")
        print(dc("exec", "-T", "gateway", *PROBE, "replaced"))
        assert run("docker", "wait", name, timeout=18) == "0"
        print(run("docker", "logs", name))
    finally:
        # Even a client interruption after create can leave an owned container.
        for ident in run(*owned).splitlines():
            run("docker", "rm", "-f", ident)
        assert not run(*owned)


def teardown(project, dc):
    dc("down", "--volumes", "--timeout", "3")
    for kind, flag in (("container", "-aq"), ("volume", "-q"), ("network", "-q")):
        assert not run("docker", kind, "ls", flag, "--filter", "label=com.docker.compose.project=" + project)
    print("removed project containers, volumes and networks", project)


def show_logs(dc):
    # Without Docker's answer, the failure that led here still has to be the one reported.
    with suppress(subprocess.SubprocessError):
        print(dc("logs", "--tail", "50"))


def interrupt_startup(project, dc):
    os.environ["STARTUP_CASE"] = "interrupt"
    try:
        dc("up", "-d", "--no-build", "--pull", "never", "pools")
        deadline = time.monotonic() + 10
        while "bound before registration" not in dc("logs", "pools"):
            if time.monotonic() > deadline:
                raise TimeoutError("worker did not bind")
        dc("kill", "-s", "SIGKILL", "pools")
        ident = dc("ps", "-aq", "pools")
        assert run("docker", "inspect", "-f", "{{.State.ExitCode}}", ident) == "137"
        print("killed after bind and before registration")
    except BaseException:
        show_logs(dc)
        raise
    finally:
        os.environ["STARTUP_CASE"] = "normal"
        teardown(project, dc)


def check_layout(spec):
    validator = [sys.executable, "-IBS", HERE.parent / "check_layout.py"]
    subprocess.run(validator, input=json.dumps(spec), text=True, check=True)
    gateway = spec["services"]["gateway"]
    worker = spec["services"]["pools"]
    mounts = worker["volumes"]
    writer = next(m for m in mounts if m["target"] == "/private/pools.dsn")
    rest = [m for m in mounts if m != writer]
    shared = next(m for m in gateway["volumes"] if m["target"] == "/proof")
    proxy = spec["services"]["proxy"]
    inbound = next(m for m in mounts if m.get("source") == "inbound")
    for role, key, value in (
        ("proxy", "user", "10001:10001"),
        ("proxy", "network_mode", "service:engine"),
        ("proxy", "volumes", [*proxy["volumes"], {**inbound, "target": "/alias"}]),
        ("other", "volumes", [inbound]),
        ("pools", "volumes", [{**m,"read_only": False} if m==inbound else m for m in mounts]),
        ("other", "group_add", ["10004"]),
        ("gateway", "cap_drop", []),
        ("gateway", "security_opt", []),
        ("gateway", "environment", {**gateway["environment"], "POOL_DATABASE_URL_FILE": writer["target"]}),
        ("other", "environment", {"POOL_DATABASE_URL_FILE": writer["target"]}),
        ("pools", "environment", {**worker["environment"], "III_URL": URL}),
        ("pools", "volumes", rest),
        ("pools", "volumes", [*rest, {**writer, "read_only": False}]),
        ("pools", "volumes", [*rest, {**writer, "bind": {"create_host_path": True}}]),
        ("pools", "volumes", [*rest, {**writer, "source": shared["source"] + "/writer.dsn"}]),
        ("other", "volumes", [{**writer, "target": "/another-name"}]),
    ):
        invalid = json.loads(json.dumps(spec))
        invalid["services"][role][key] = value
        denied = subprocess.run(validator, input=json.dumps(invalid), capture_output=True, text=True)
        assert denied.returncode == 1 and denied.stderr.startswith("Invalid managed socket layout")
        assert not denied.stdout
        print("rejected invalid", role, key)


def sidecar(dc):
    cmd = ["/usr/bin/python3", "-IBS", "/proof/sidecar.py"]
    with ThreadPoolExecutor(max_workers=2) as jobs:
        sessions = [jobs.submit(dc, "exec", "-T", role, *cmd, role) for role in ("proxy", "pools")]
        for session in sessions:
            print(session.result())
    for role in ("pools", "proxy"):
        print(dc("exec", "-T", "--user", "10003:10004", role, *cmd, "denied"))
    print(dc("exec", "-T", "gateway", "/usr/bin/python3", "-IBS", "/proof/socket_access.py",
             "check", "gateway"))


def exercise(managed, digest):
    project = "peer-" + uuid.uuid4().hex
    args = ["docker", "compose", "--env-file", os.devnull, "-p", project, "-f", HERE / "base.yaml"]
    if managed:
        args += ["-f", HERE.parent / "compose.yaml", "-f", HERE / "stub.yaml"]

    def dc(*command):
        return run(*args, *command)

    print(project, "managed" if managed else "personal", digest)
    spec = json.loads(dc("config", "--format", "json"))
    assert set(spec["services"]) == {"engine", "gateway", "other", "proxy"} | ({"pools"} if managed else set())
    if managed:
        check_layout(spec)
    for role, service in spec["services"].items():
        assert not service.get("ports") and service["image"] == IMAGE
        assert service["network_mode"] == ("none" if role in ("engine", "proxy") else "service:engine")
        assert not service.get("group_add") and not service.get("cap_add") and service["cap_drop"] == ["ALL"]
        assert service["read_only"] and not service.get("privileged")
        assert service["security_opt"] == ["no-new-privileges:true"]
        mounts = [m for m in service["volumes"] if m["source"] == "managed-socket"]
        if managed and role in ("gateway", "pools"):
            assert len(mounts) == 1 and mounts[0].get("read_only", False) == (role == "gateway")
        else:
            assert not mounts
    if managed:
        # Reuse the project name. The worker requires an empty root before binding.
        interrupt_startup(project, dc)
    try:
        dc("up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "25")
        registration(dc, managed)
        print(dc("exec", "-T", "engine", *PROBE, "owner"))
        for name in (("engine", "other") if managed else ("engine", "other", "proxy")):
            print(name, dc("exec", "-T", name, "/usr/bin/python3", "-IBS", "-c",
                           (HERE / "probe.py").read_text(), "unmounted"))
        if not managed:
            print(dc("exec", "-T", "gateway", *PROBE, "personal"))
            return
        sidecar(dc)
        print(dc("exec", "-T", "pools", *PROBE, "writer"))
        print(dc("exec", "-T", "gateway", *PROBE, "client"))
        print(dc("exec", "-T", "--user", "10001:10001", "gateway", *PROBE, "unrelated"))
        print(dc("exec", "-T", "--user", "10005:10004", "gateway", *PROBE, "wrong-client"))
        dc("kill", "-s", "SIGKILL", "pools")
        print(dc("exec", "-T", "gateway", *PROBE, "stale"))
        try:
            replacement(project, dc, interrupt=True)
        except InterruptedError as error:
            assert str(error) == "replacement created"
            print("removed interrupted replacement")
        else:
            raise AssertionError("replacement was not interrupted")
        replacement(project, dc)
    except BaseException:
        show_logs(dc)
        raise
    finally:
        teardown(project, dc)


def run_tests(python, flags, names):
    for name in names:
        print("Running", name, flush=True)
        run(python, flags, "-m", "unittest", "discover", "-s", HERE.parents[1], "-p", name)


def main():
    if not __debug__:
        raise SystemExit("run with assertions enabled")
    tests = ("test_managed_front_control.py", "test_managed_front_peer.py",
             "test_managed_front_lifecycle.py", "test_managed_front_retire.py", "test_managed_front_dispatch.py",
             "test_managed_front_process.py", "test_managed_gateway_plan.py", "test_managed_console_port.py",
             "test_managed_console_release.py",
             "test_managed_provisioning_port.py",
             "test_managed_docker_version.py",
             "test_managed_office_lock.py",
             "test_managed_gateway_supervision.py", "test_managed_gateway_readiness.py",
             "test_managed_restart.py", "test_managed_restart_files.py",
             "test_managed_restart_loop.py", "test_managed_restart_stop.py", "test_managed_membership.py",
             "test_managed_terminal.py", "test_managed_supervision.py", "test_managed_launch.py", "test_managed_grace.py",
             "test_managed_failed_look.py", "test_managed_watch_end.py",
             "test_managed_entry.py", "test_managed_task.py", "test_managed_apps.py", "test_managed_engine.py",
             "test_managed_commands.py", "test_managed_front.py", "test_managed_release.py", "test_managed_host_control.py",
             "test_managed_first_start.py",
             "test_managed_release_modes.py", "test_managed_release_renewals.py",
             "test_managed_registry_cleanup.py", "test_managed_packaged.py",
             "test_managed_signals.py", "test_managed_trace_admission.py", "test_managed_trace_policy.py", "test_shutdown.py",
             "test_managed_host_probes.py", "test_managed_host_signals.py", "test_managed_outside_reader.py", "test_managed_outside_waits.py",
             "test_managed_proxy_exit.py",
             "test_managed_slack_alarms.py")
    yaml_tests = ("test_assemble.py", "test_offline_stock.py", "test_runtime.py", "test_managed_layout.py")
    # ci.yml runs the helper tests separately before preparing the engine.
    listed = {*tests, *yaml_tests, "test_helper_faults.py"}
    root = HERE.parents[1]
    found = {path.relative_to(root).as_posix() for path in root.rglob("test_*.py")}
    if found != listed:
        raise AssertionError(f"Unlisted pool runtime tests: {sorted(found - listed)}, missing: {sorted(listed - found)}")
    run_tests(sys.executable, "-IBS", tests)
    if sys.argv[1:] == ["--pull"]:
        # Only the network-enabled check fetches dependencies. Keep site packages out of the fixture.
        with tempfile.TemporaryDirectory() as env:
            python = Path(env) / "bin/python"
            run(sys.executable, "-IB", "-m", "venv", env)
            run(python, "-IB", "-m", "pip", "--isolated", "install", "--only-binary=:all:", "--no-deps", "PyYAML==6.0.3")
            run_tests(python, "-IB", yaml_tests)
        run("docker", "pull", IMAGE, timeout=180)
    os.environ.update(POOLS_IMAGE=IMAGE, TEST_IMAGE=IMAGE, STARTUP_CASE="normal")
    with tempfile.TemporaryDirectory() as tmp:
        # Keep the synthetic marker outside the shared fixture bundle.
        root = Path(tmp).resolve()
        marker = root / "writer.dsn"
        marker.write_bytes(b"synthetic marker")
        marker.chmod(0o444)
        os.environ["POOLS_DSN_FILE"] = str(marker)
        folder = root / "bundle"
        folder.mkdir()
        os.environ["TEST_BIN"] = str(folder)
        digest = bundle(folder)
        helper_faults(folder)
        for enabled in (False, True):
            assert sha256((folder / "dist/stub.mjs").read_bytes()).hexdigest() == digest
            exercise(enabled, digest)


@contextmanager
def annotate_failures():
    try:
        yield
    except Exception as error:
        # An annotation must never replace the failure or include command output.
        if os.environ.get("GITHUB_ACTIONS") == "true":
            with suppress(Exception):
                annotate(error)
        raise


def annotate(error):
    phases = {
        "main": "setup", "bundle": "bundle", "helper_faults": "helper",
        "check_layout": "layout", "interrupt_startup": "interrupt",
        "exercise": "compose", "registration": "registration",
        "replacement": "replacement", "teardown": "cleanup", "sidecar": "sidecar",
    }
    kinds = {
        AssertionError: "AssertionError", TimeoutError: "TimeoutError",
        FileNotFoundError: "FileNotFoundError", PermissionError: "PermissionError",
        json.JSONDecodeError: "JSONDecodeError", KeyError: "KeyError",
        subprocess.TimeoutExpired: "TimeoutExpired",
        subprocess.CalledProcessError: "CalledProcessError",
    }
    # Use the innermost fixture call site, skipping shared command wrappers.
    phase, line = "setup", 1
    for frame, number in traceback.walk_tb(error.__traceback__):
        name = frame.f_code.co_name
        if frame.f_globals is globals() and name in phases:
            phase, line = phases[name], number
    kind = kinds.get(type(error), "other")
    print(f"::error file=examples/pool-runtime/managed/tests/check.py,line={line}::"
          f"Linux peer {phase} {kind}", file=sys.stderr, flush=True)


if __name__ == "__main__":
    with annotate_failures():
        main()
