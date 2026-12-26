"""Synthetic managed Gateway calls against the listener and task engine."""

import base64
import json
import os
import select
import secrets
import signal
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, wait
from http.client import HTTPConnection, HTTPException
from pathlib import Path

import gateway_cases
import gateway_wire
import gateway_runtime
import observe
from build import run

HOST = "127.0.0.1"
PORT = 18317
MODEL = "/v1/responses"
TURN = b'{"model":"gpt-5","input":"hello","stream":false}'
ISSUE = "/access/v1/keys/issue"
FRONT = Path("/var/lib/managed-pool/operator/front.json")


def request(path, data=None, headers=None, *, timeout=165):
    connection = HTTPConnection(HOST, PORT, timeout=timeout)
    try:
        connection.request("POST" if data is not None else "GET", path, data, headers or {})
        reply = connection.getresponse()
        assert not any(key.lower().startswith("x-pool-") for key in reply.headers)
        result = gateway_runtime.response(reply)
        markers = (b"proof-member", b"proof-admin", b"ref-a1", b"ref-a2", b'"a1"', b'"a2"')
        assert not any(marker in result[2] for marker in markers)
        return result
    finally:
        connection.close()


def signed_in_key(host):
    # Use the CLI dispatcher with a synthetic issuer and an in-memory keychain.
    gateway_wire.cli(host, request, ["admin", "status", "a1"])

    # Keep the synthetic member credential inside this process. It never reaches
    # argv, logs, a file or the harness output.
    keys = []

    def capture(path, data, headers):
        reply = request(path, data, headers)
        if path == ISSUE and reply[0] == 200:
            key = json.loads(reply[2]).get("key")
            assert isinstance(key, str) and len(key) == 43
            keys.append(key)
        return reply

    gateway_wire.cli(host, capture, ["login"])
    key, = keys
    return key


def model_turn(host, cluster, key):
    state = host / "engine" / "state"
    (state / "serve-turns").touch(exist_ok=True)
    before = gateway_cases.quota(cluster, state)
    status, _, body = request(MODEL, TURN, gateway_cases.headers(key))
    assert status == 200 and json.loads(body)["status"] == "completed"
    served_at = time.time_ns()
    after = gateway_cases.quota(cluster, state)
    assert after[0] == before[0] + 1
    print("Synthetic member sign-in completed one authenticated model turn")
    return served_at


def exercise(host, cluster):
    return model_turn(host, cluster, signed_in_key(host))


def timed(call, *args, **kwargs):
    try:
        reply = call(*args, **kwargs)
        return time.monotonic(), reply
    except (OSError, HTTPException) as error:
        return time.monotonic(), type(error).__name__


def wait_held(timeout=5):
    """The supervisor has begun its stop and keeps Gateway for the writer's answers."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        front = json.loads(FRONT.read_bytes())
        if front["history"][-1]["phase"] == "withdrawing" and not front["available"]:
            return
        time.sleep(0.05)
    raise TimeoutError("The supervisor did not begin its stop")


def silent(host, cluster, project, child, waiting):
    """Leave one real HTTP request and one real upgrade pending when Gateway is ended in a hurry."""
    key = signed_in_key(host)
    state = host / "engine" / "state"
    (state / "serve-turns").touch(exist_ok=True)
    gate = state / "hold-reply"
    active = observe.processes(project)
    engine = active["engine"]
    writer = active["pools"]
    engine_pid = engine["State"]["Pid"]
    writer_pid = _node_pid(writer)
    gateway_pid = _node_pid(active["gateway"])
    before = gateway_cases.quota(cluster, state)
    held = False
    descriptor = os.pidfd_open(writer_pid)
    with ThreadPoolExecutor(max_workers=2) as clients:
        gate.touch(exist_ok=False)
        try:
            http = clients.submit(timed, request, MODEL, TURN, gateway_cases.headers(key), timeout=12)
            deadline = time.monotonic() + 3
            turns = state / "turns"
            while time.monotonic() < deadline:
                if turns.exists() and turns.stat().st_size > before[0]:
                    break
                if http.done():
                    raise AssertionError("Synthetic provider did not hold the HTTP model request")
                time.sleep(0.02)
            else:
                raise TimeoutError("Synthetic provider did not receive the HTTP model request")

            signal.pidfd_send_signal(descriptor, signal.SIGSTOP)
            held = True
            _wait_stopped(writer_pid)
            upgrade = clients.submit(timed, _upgrade, key)
            _wait_queued_request(engine_pid, gateway_pid, upgrade)
            assert not http.done() and not upgrade.done(), "A request completed before TERM"

            if waiting:
                assert waiting()
                print("Dashboard tools read confirmed in flight at TERM")
            init = os.pidfd_open(active["gateway"]["State"]["Pid"])
            try:
                exited = select.poll()
                exited.register(init, select.POLLIN)
                assert not exited.poll(0) and not http.done() and not upgrade.done()
                child.terminate()
                wait_held()
                # The frozen writer cannot end. Nothing else may end Gateway or a request.
                assert not exited.poll(500) and not http.done() and not upgrade.done()
                term = time.monotonic()
                run("docker", "kill", "--signal", "TERM", active["gateway"]["Id"])
                gone = bool(exited.poll(6500))
                elapsed_exit = round((time.monotonic() - term) * 1000)
                print("Gateway process exit ms after TERM", elapsed_exit if gone else "not observed")
            finally:
                os.close(init)
            wait([http, upgrade], timeout=max(0, term + 7 - time.monotonic()))
            failed = []
            for call, name in ((http, "HTTP"), (upgrade, "upgrade")):
                try:
                    received, reply = call.result(timeout=0)
                    elapsed = round((received - term) * 1000)
                    if isinstance(reply, str):
                        print(name, "no response", reply, "ms after TERM", elapsed)
                        failed.append(name)
                        continue
                    status, headers, _ = reply
                    print(name, "status", status, "ms after TERM", elapsed,
                          "retry and framing headers", headers)
                    assert received >= term
                    _term_unconfirmed(reply, name)
                except (AssertionError, OSError, HTTPException) as error:
                    print(name, "failed on TERM", type(error).__name__)
                    failed.append(name)
            return not failed and gone and elapsed_exit < 5000
        finally:
            gate.unlink(missing_ok=True)
            try:
                if held:
                    signal.pidfd_send_signal(descriptor, signal.SIGCONT)
                    _wait_running(writer_pid)
            finally:
                os.close(descriptor)


def _node_pid(container):
    # Pools is a child of the socket wrapper, which itself runs under init.
    rows = run("docker", "top", container["Id"], "-eo", "pid,comm").splitlines()
    candidates = [int(line.split()[0]) for line in rows[1:]]
    matches = []
    for pid in candidates:
        proc = Path(f"/proc/{pid}")
        try:
            command = proc.joinpath("cmdline").read_bytes().split(b"\0")
            if proc.joinpath("exe").readlink().name == "node" and b"/opt/pool/worker/dist/index.js" in command:
                matches.append(pid)
        except (FileNotFoundError, ProcessLookupError):
            continue
    assert len(matches) == 1, "The running Pools Node process was not unique"
    return matches[0]


def _wait_stopped(pid):
    deadline = time.monotonic() + 1
    status = Path(f"/proc/{pid}/status")
    while time.monotonic() < deadline:
        if not status.exists():
            raise AssertionError("The disposable writer exited while being suspended")
        state = next(line for line in status.read_text().splitlines() if line.startswith("State:"))
        if state.split()[1] in ("T", "t"):
            return
        time.sleep(0.005)
    raise TimeoutError("The disposable writer did not suspend")


def _wait_running(pid):
    deadline = time.monotonic() + 1
    status = Path(f"/proc/{pid}/status")
    while time.monotonic() < deadline:
        if not status.exists():
            raise AssertionError("The disposable writer exited before resume")
        state = next(line for line in status.read_text().splitlines() if line.startswith("State:"))
        if state.split()[1] not in ("T", "t"):
            return
        time.sleep(0.005)
    raise TimeoutError("The disposable writer did not resume")


def _upgrade(key):
    fields = {
        **gateway_cases.headers(key),
        "Connection": "Upgrade",
        "Upgrade": "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": base64.b64encode(secrets.token_bytes(16)).decode("ascii"),
    }
    connection = HTTPConnection(HOST, PORT, timeout=8)
    try:
        connection.request("GET", MODEL, headers=fields)
        reply = connection.getresponse()
        return gateway_runtime.response(reply)
    finally:
        connection.close()


def _wait_queued_request(engine_pid, gateway_pid, upgrade):
    deadline = time.monotonic() + 1
    while time.monotonic() < deadline:
        if upgrade.done():
            raise AssertionError("The synthetic provider or Gateway answered the upgrade before TERM")
        result = subprocess.run(
            ["nsenter", "--target", str(engine_pid), "--net", "ss", "-xapnH"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=1,
            check=False,
        )
        if result.returncode != 0:
            raise RuntimeError("Could not inspect the disposable writer socket queue")
        # Before accept(), the writer has no fd for the new connection.
        # Check its listener backlog and the Gateway's nonempty send queue.
        rows = [line.split() for line in result.stdout.decode("utf-8", "replace").splitlines()]
        pending = any(len(row) > 4 and row[1] == "LISTEN" and row[4].endswith("/worker.sock")
                      and int(row[2]) > 0 for row in rows)
        sent = any(len(row) > 5 and row[1] == "ESTAB" and int(row[3]) > 0
                   and f"pid={gateway_pid}," in " ".join(row) for row in rows)
        if pending and sent:
            return
        time.sleep(0.01)
    raise TimeoutError("The real writer did not receive queued upgrade bytes")


def _term_unconfirmed(reply, name):
    gateway_runtime.local(reply, 502)
    assert dict(reply[1]).get("x-should-retry") == "false", f"{name} allowed retry after TERM"
