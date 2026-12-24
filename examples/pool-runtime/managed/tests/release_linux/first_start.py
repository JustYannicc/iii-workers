"""Fail the first start of a new installed pool in each expected way, then start it without a workaround."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import time

import database
import fixtures
import gateway
import observe
import routes
import trace_checks
from build import run

CONTROL = Path("/var/lib/managed-pool/control.json")
REFUSED = "Engine trace policy refused."


@contextmanager
def variant(host, change):
    """A private copy of the inputs with one mistake in it."""
    inputs = host / "inputs-wrong"
    shutil.copytree(host / "inputs", inputs, copy_function=shutil.copy2)
    inputs.chmod(0o700)
    try:
        change(inputs)
        yield inputs
    finally:
        shutil.rmtree(inputs)


def replace(inputs, pattern, value):
    for path in (*inputs.glob("*.dsn"), inputs / "access.json"):
        text = path.read_text()
        changed = re.sub(pattern, value, text)
        assert changed != text
        path.write_text(changed)


def acknowledge(release):
    record = json.loads(CONTROL.read_bytes())
    assert record["state"] in ("active", "blocked") and not observe.containers(record["project"])
    run(sys.executable, "-IBS", "managed/host_control.py", "--acknowledge-stopped", record["project"], cwd=release)


def retire(project):
    """What the guide asks of a person after the supervisor was killed."""
    until = time.monotonic() + 60
    # A Compose command can outlive the supervisor and still create a container.
    while subprocess.run(["pgrep", "-f", project], capture_output=True, check=False).returncode == 0:
        assert time.monotonic() < until
        time.sleep(0.2)
    for ident in observe.containers(project):
        run("docker", "rm", "-f", ident)
    for volume in run("docker", "volume", "ls", "-q", "--filter",
                      "label=com.docker.compose.project=" + project).splitlines():
        run("docker", "volume", "rm", volume)
    for network in run("docker", "network", "ls", "-q", "--filter",
                       "label=com.docker.compose.project=" + project).splitlines():
        run("docker", "network", "rm", network)


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release = candidate.directory
    assert candidate.traces_off and gateway.declared(release, approval, 2)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        scenario(host, tasks, release, candidate.images, cluster, supervise, wait_ready)


def scenario(host, tasks, release, images, cluster, supervise, wait_ready):
    settings = host / "engine/config/iii-observability.yaml"
    used = host / "engine/engine-used"

    def fails(name, *expected, inputs=None, front=False):
        task = tasks / name
        with supervise(host, release, task, "--snapshot-only", inputs=inputs, expected_result=1,
                       diagnose=False, supervised_front=front) as (child, log):
            assert child.wait(timeout=270) == 1
        text = log.read_text()
        assert all(line in text for line in expected), name
        assert "Managed pool ready" not in text
        acknowledge(release)
        print("First start failed as expected and was acknowledged:", name)
        return text

    audit = "Preflight failed checking shared audit outbox for writer and Access."
    with variant(host, lambda path: replace(path, r":[0-9a-f]{48}@", ":" + "0" * 48 + "@")) as inputs:
        fails("password", audit, "The database host answers.", inputs=inputs)
    with socket.socket() as closed:
        # Bound without listening, so nothing else can take the port.
        closed.bind((cluster.address, 0))
        port = closed.getsockname()[1]
        with variant(host, lambda path: replace(path, f":{cluster.port}/", f":{port}/")) as inputs:
            fails("unreachable", audit, "Cannot connect to the database host.", inputs=inputs)
    with variant(host, lambda path: (path / "vault.key").write_bytes(b"a" * 64 + b"\n")) as inputs:
        fails("key", "Preflight failed checking vault.key.", inputs=inputs)
    assert not settings.exists() and not used.exists()
    assert not list((host / "engine/config").iterdir())
    assert (CONTROL.parent / "engine.unused").read_text().split()[0] == "3"
    print("Three failures before the engine left no trace settings")

    with socket.create_server(("127.0.0.1", 18317)):
        text = fails("port", "Port 18317 on 127.0.0.1 is already in use.", front=True)
    assert "New engine directory. Created its trace settings." in text
    assert settings.is_file() and used.is_file() and not (CONTROL.parent / "engine.unused").exists()
    run("docker", "image", "rm", "-f", images["proxy"])
    fails("image", "Docker cannot find the image for proxy.")
    run(sys.executable, "-IBS", "managed/installed.py", "pull", cwd=release)

    task = tasks / "killed"
    with supervise(host, release, task, "--snapshot-only", expected_result=-signal.SIGKILL,
                   diagnose=False) as (child, log):
        until = time.monotonic() + 120
        while True:
            assert child.poll() is None and time.monotonic() < until
            project = json.loads(CONTROL.read_bytes())["project"]
            if "proxy" in observe.processes(project):
                break
            time.sleep(0.2)
        child.kill()
        child.wait(timeout=10)
    retire(project)
    acknowledge(release)
    print("Killed supervisor retired and acknowledged")

    # As if the engine had been killed while rewriting its entry.
    left = settings.with_name(settings.name + ".tmp")
    left.write_bytes(b"id: iii-obs")
    os.chown(left, 10001, 10001)
    task = tasks / "started"
    with supervise(host, release, task, "--snapshot-only") as (child, log):
        project, _ = wait_ready(child, task, log)
        observe.verify(project, images, task, 2, host / "engine", False)
        trace_checks.configuration(observe.processes(project)["engine"]["Id"], True)
        print("The same pool started after six failures without a workaround")

    original = settings.read_bytes()
    info = settings.stat()
    # The engine wrote its own YAML on registration.
    changed, count = re.subn(rb"(?m)^(  sampling_ratio: )0(\.0)?$", rb"\g<1>1.0", original)
    assert count == 1
    settings.unlink()
    for name, wrong, expected in (("missing", None, "Engine trace settings are missing"),
                                  ("changed", changed, REFUSED)):
        if wrong is not None:
            settings.write_bytes(wrong)
            os.chown(settings, info.st_uid, info.st_gid)
            settings.chmod(0o600)
        text = fails(name, expected)
        assert "New engine directory" not in text
        assert (settings.read_bytes() if settings.exists() else None) == wrong
    settings.write_bytes(original)
    print("A used pool without its settings, or with changed ones, stayed refused")

    # Empty mount points in place of the storage of a used pool.
    used.unlink()
    for name in ("config", "state", "data"):
        path = host / "engine" / name
        path.rename(host / ("away-" + name))
        path.mkdir(mode=0o700)
        os.chown(path, 10001, -1)
    text = fails("unmounted", "Engine trace settings are missing")
    assert "New engine directory" not in text and not settings.exists() and not used.exists()
    print("A used pool whose storage was not mounted stayed refused")
