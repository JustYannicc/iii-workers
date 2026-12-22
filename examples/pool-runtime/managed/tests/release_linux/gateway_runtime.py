"""Harness arrangement, not an operator instruction. All listeners use runner loopback."""
import http.client
import json
from pathlib import Path
import socket
import subprocess
import time
from contextlib import contextmanager, ExitStack

from build import run

HERE = Path(__file__).resolve().parent
ENGINE = "ws://127.0.0.1:39869"
BASE = ("docker", "run", "--pull", "never", "-d", "--read-only", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges:true", "--log-driver", "none")
PUBLIC = {"content-type", "content-length", "cache-control", "retry-after", "x-should-retry"}


@contextmanager
def container(*args):
    ident = run(*BASE, *args)
    try:
        yield ident
    finally:
        run("docker", "stop", "-t", "8", ident, timeout=15)
        run("docker", "rm", ident)


@contextmanager
def manager(host, images):
    # No manager port is published. The disposable VM is the trust boundary.
    config = host / "gateway.yaml"
    config.write_bytes((HERE.parent / "engine.yaml").read_bytes())
    config.chmod(0o444)
    target = host / "source"
    target.write_text("absent")
    with container("--network", "host", "--user", "10001:10001", "--tmpfs", "/tmp:mode=1777",
                   "--workdir", "/tmp", "-e", "HOME=/tmp", "-e", "III_TELEMETRY_ENABLED=false",
                   "-v", f"{config}:/engine.yaml:ro", "--entrypoint", "iii", images["engine"],
                   "--no-update-check", "--config", "/engine.yaml") as engine:
        for _ in range(80):
            try:
                with socket.create_connection(("127.0.0.1", 39869), timeout=1):
                    break
            except OSError:
                time.sleep(0.25)
        else:
            raise TimeoutError
        with ExitStack() as reads:
            yield engine, target, reads


@contextmanager
def bridge(target):
    with subprocess.Popen(["node", HERE / "gateway-reads.mjs", target], stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as child:
        try:
            yield
            assert child.poll() is None
        finally:
            child.terminate()
            child.wait(timeout=10)


def without_status(engine, project):
    # The installed supervisor owns its registry. Leave it alone. A second
    # manager has settings, but no packaged way to reach pools::status.
    listing = run("docker", "exec", engine, "iii", "--no-update-check", "call", "engine::functions::list",
                  "include_internal=true", "prefix=pools::", "--engine", ENGINE, "--no-follow", timeout=10)
    assert not any(row["function_id"] == "pools::status" for row in json.loads(listing)["functions"])
    wait_ready(False)
    time.sleep(11)
    wait_ready(False, 2)
    unavailable()
    result = run("docker", "exec", engine_id(project), "iii", "--no-update-check", "call",
                 "pools::status", "--engine", ENGINE, "--no-follow", timeout=10)
    assert json.loads(result) == {"protocol": 1, "ready": True}
    print("Pool ready. Separate manager without pools::status, Gateway live 200, ready false 503, "
          "device start text 503 without Retry-After after 11 seconds with real socket mounted")


def panel_names():
    names = [entry["name"] for entry in json.loads((HERE / "panels.json").read_bytes())]
    assert {"pool", "gauges", "forecast", "tools"} <= set(names)
    return names


def panels(engine):
    # These contracts accept only the app. A command-line call cannot stand
    # in for a console read. Assert the actual registrations separately.
    names = panel_names()
    listing = run("docker", "exec", engine, "iii", "--no-update-check", "call", "engine::functions::list",
                  "include_internal=true", "prefix=gateway::team::", "--engine", ENGINE, "--no-follow", timeout=10)
    owned = {row["function_id"] for row in json.loads(listing)["functions"] if row.get("worker_name") == "gateway"}
    assert {"gateway::team::" + name for name in names} <= owned
    print("Confirmed", len(names), "team panel registrations. Reads not exercised, require the console.")


def response(reply):
    body = reply.read(131073)
    assert len(body) <= 131072 and not reply.length
    headers = sorted((k.lower(), v) for k, v in reply.getheaders() if k.lower() in PUBLIC)
    return reply.status, headers, body


def request(path, data=None, headers=None):
    connection = http.client.HTTPConnection("127.0.0.1", 8317, timeout=165)
    try:
        connection.request("POST" if data is not None else "GET", path, data, headers or {})
        reply = connection.getresponse()
        assert not any(k.lower().startswith("x-pool-") for k in reply.headers)
        result = response(reply)
        for marker in (b"proof-member", b"proof-admin", b"ref-a1", b"ref-a2", b'"a1"', b'"a2"'):
            assert marker not in result[2] and marker not in str(reply.headers).encode()
        return result
    finally:
        connection.close()


def wait_ready(ready, seconds=35):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            status, _, body = request("/readyz")
            if status == (200 if ready else 503) and json.loads(body) == {"ready": ready}:
                assert request("/livez")[0] == 200
                return
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.3)
    raise TimeoutError


def local(reply, status):
    code, headers, body = reply
    assert code == status
    assert dict(headers).get("content-type") == "text/plain"
    assert body == b"Gateway could not confirm the outcome."
    assert "retry-after" not in dict(headers)
    if status == 502:
        assert dict(headers).get("x-should-retry") == "false"


def unavailable():
    local(request("/access/v1/device/start", b"{}", {"Content-Type": "application/json"}), 503)


@contextmanager
def door(image, project=None, *, directory=None, peer=10002):
    if directory is None:
        assert project
        path = "/run/managed"
        mount = f"type=volume,source={project}_managed-socket,target={path},readonly,volume-nocopy"
    else:
        path = str(directory)
        mount = f"type=bind,source={path},target={path},readonly"
    with container("--network", "host", "--user", "10003:10004", "--mount", mount,
                   "-e", "III_URL=" + ENGINE, "-e", "GATEWAY_MODE=managed", "-e", "III_DISABLE_TRACE_PAYLOADS=1",
                   "-e", "GATEWAY_MANAGED_LOCAL_UID=10003", "-e", f"GATEWAY_MANAGED_PEER_UID={peer}",
                   "-e", "GATEWAY_MANAGED_PEER_GID=10004", "-e", f"GATEWAY_MANAGED_SOCKET={path}/worker.sock",
                   image) as ident:
        row, = json.loads(run("docker", "inspect", ident))
        assert row["Image"] == run("docker", "image", "inspect", "-f", "{{.Id}}", image)
        assert row["Config"]["User"] == "10003:10004" and row["HostConfig"]["ReadonlyRootfs"]
        socket_mount, = row["Mounts"]
        assert socket_mount["Destination"] == path and not socket_mount["RW"]
        if project:
            assert socket_mount["Name"] == project + "_managed-socket"
        yield ident
        assert run("docker", "inspect", "-f", "{{.State.Running}}", ident) == "true"


def direct(images, project, engine, target):
    with door(images["gateway"], project):
        wait_ready(True)
        target.write_text("starting")
        wait_ready(False)
        unavailable()
        target.write_text(engine_id(project))
        wait_ready(True)
        target.write_text("absent")
        time.sleep(11)
        wait_ready(False)
        unavailable()
        target.write_text(engine_id(project))
        wait_ready(True)
        print("Verified real peer, nonready status, lost reads past freshness limit and recovery")
    with door(images["gateway"], project, peer=10010):
        wait_ready(False)
        # Give the first successful status poll time to arrive.
        time.sleep(7)
        wait_ready(False, 2)
        unavailable()
        print("Mismatched peer refused with a working status source")
    with door(images["gateway"], project):
        wait_ready(True)
        panels(engine)


def engine_id(project):
    from routes import _gateway
    return _gateway(project)
