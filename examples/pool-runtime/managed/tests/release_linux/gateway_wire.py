"""Harness arrangement, not an operator instruction. Synthetic traffic only."""
import http.client
import http.server
import io
import json
import os
import signal
from pathlib import Path
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager, nullcontext

import grace
import observe
from build import run
from gateway_runtime import HERE, container, door, request, response, wait_ready

# Each hop has its own identity. The instrumented peer is explicitly trusted
# as 10010, never as Pools. Only the separate client sees the writer mount.
LISTEN = """
import os, socket, sys
s = socket.socket(fileno=int(sys.argv[1]))
s.bind(sys.argv[2])
os.chmod(sys.argv[2], 0o660)
s.listen()
"""
CLIENT = """
import socket, struct, sys
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(155)
    s.connect('/run/managed/worker.sock')
    assert struct.unpack('iII', s.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1:] == (10002, 10004)
    data = sys.stdin.buffer.read()
    s.sendall(data)
    with s.makefile('rb') as src:
        if data.startswith(b'GET /v1/responses '):
            # A successful upgrade stays open. Collect the head, send no turn.
            for _ in range(100):
                line = src.readline(8192)
                assert line
                sys.stdout.buffer.write(line)
                if line == b'\\r\\n':
                    break
        else:
            sys.stdout.buffer.write(src.read(262145))
"""


@contextmanager
def identity_outage(access):
    # Hold only this task's disposable Access process past the five-second
    # verification deadline. Keep the pause below the supervisor grace.
    # The installed task uses init: true. State.Pid belongs to the init
    # process. Pin and verify its one worker child before touching it.
    init = access["State"]["Pid"]
    assert init > 1 and access["HostConfig"]["Init"] is True
    assert access["Config"]["Entrypoint"] == ["node", "/opt/pool/worker/dist/index.js"]
    children = Path(f"/proc/{init}/task/{init}/children")
    pid, = map(int, children.read_text().split())
    fd = os.pidfd_open(pid)
    try:
        proc = Path(f"/proc/{pid}")
        assert (proc / "exe").readlink().name == "node"
        assert (proc / "cmdline").read_bytes().split(b"\0")[1:] == [b"/opt/pool/worker/dist/index.js", b""]
        assert int(run("docker", "inspect", "-f", "{{.State.Pid}}", access["Id"], timeout=3)) == init
        assert children.read_text().split() == [str(pid)]
        signal.pidfd_send_signal(fd, signal.SIGSTOP)
        try:
            until = time.monotonic() + 1
            while grace.process_state(pid) != "T":
                assert time.monotonic() < until
                time.sleep(0.005)
            print("Confirmed the disposable Access worker paused before verification")
            yield
        finally:
            signal.pidfd_send_signal(fd, signal.SIGCONT)
    finally:
        os.close(fd)


class Bytes:
    def __init__(self, raw):
        self.raw = raw

    def makefile(self, mode):
        return io.BytesIO(self.raw)


class Witness:
    """One sequential synthetic exchange at a time, never log request or response data."""
    def __init__(self, path, client, access):
        self.access = access
        self.path = path
        self.client = client
        self.fault = None
        self.written = 0
        self.completed = []
        self.error = None
        self.stop = threading.Event()

    def exchange(self, stream):
        assert struct.unpack("iII", stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1:] == (10003, 10004)
        stream.settimeout(8)
        with stream.makefile("rb") as source:
            line = source.readline(4096)
            if not line:
                return  # readiness peer check
            method, path, version = line.split()
            assert method in (b"GET", b"POST") and version == b"HTTP/1.1"
            fields = []
            while True:
                field = source.readline(8192)
                assert field and len(fields) < 100
                fields.append(field)
                if field == b"\r\n":
                    break
            parsed = http.client.parse_headers(io.BytesIO(b"".join(fields)))
            size = int(parsed.get("Content-Length", "0"))
            if method == b"GET":
                assert size == 0 and path in (b"/v1/models", b"/v1/responses")
            else:
                assert 0 < size <= 16384
            data = source.read(size)
            assert len(data) == size
        self.written += 1
        if self.fault == "timeout":
            stream.settimeout(160)
            assert not stream.recv(1)
            return
        if self.fault == "oversize":
            stream.sendall(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 16385\r\n\r\n")
            return
        outage = self.fault == "identity"
        with identity_outage(self.access) if outage else nullcontext():
            raw = subprocess.run(["docker", "exec", "-i", self.client, "python3", "-IBS", "-c", CLIENT],
                                 input=line + b"".join(fields) + data, capture_output=True,
                                 check=True, timeout=9 if outage else 160).stdout
        assert 0 < len(raw) <= 262144
        reply = http.client.HTTPResponse(Bytes(raw))
        reply.begin()
        self.completed.append((path.decode(), response(reply)))
        if self.fault != "lost":
            stream.sendall(raw)

    def serve(self, listener):
        listener.settimeout(0.25)
        while not self.stop.is_set():
            try:
                stream, _ = listener.accept()
            except socket.timeout:
                continue
            try:
                with stream:
                    self.exchange(stream)
            except Exception as error:
                self.error = error
                return

    def exchange_http(self, path, data, headers, fault=None):
        if self.error:
            raise self.error
        before = self.written
        previous = len(self.completed)
        self.fault = fault
        down = self.path.with_suffix(".down")
        if fault == "down":
            self.path.rename(down)
        try:
            result = request(path, data, headers)
        finally:
            if fault == "down":
                down.rename(self.path)
            self.fault = None
        if self.error:
            raise self.error
        assert self.written - before == (0 if fault == "down" else 1)
        if fault in ("down", "timeout", "oversize"):
            assert len(self.completed) == previous
        else:
            assert len(self.completed) == previous + 1 and self.completed[-1][0] == path
            if fault != "lost":
                assert self.completed[-1][1] == result
        return result


@contextmanager
def instrumented(images, project):
    image = images["gateway"]
    with tempfile.TemporaryDirectory(dir="/tmp") as folder, socket.socket(socket.AF_UNIX) as listener:
        directory = Path(folder)
        os.chown(folder, 10010, 10004)
        directory.chmod(0o710)
        path = directory / "worker.sock"
        run("/usr/bin/python3", "-IBS", "-c", LISTEN, str(listener.fileno()), path,
            user=10010, group=10004, extra_groups=[], pass_fds=(listener.fileno(),))
        with container("--network", "none", "--user", "10003:10004", "--entrypoint", "sleep",
                       "--mount", f"type=volume,source={project}_managed-socket,target=/run/managed,readonly",
                       image, "infinity") as client:
            witness = Witness(path, client, observe.processes(project)["access"])
            worker = threading.Thread(target=witness.serve, args=(listener,), daemon=True)
            worker.start()
            try:
                with door(image, directory=directory, peer=10010):
                    wait_ready(True)
                    yield witness
            finally:
                witness.stop.set()
                worker.join(timeout=5)
                if witness.error:
                    raise witness.error
                assert not worker.is_alive()


class LocalServer(http.server.HTTPServer):
    def handle_error(self, request, client_address):
        self.error = sys.exception()


class Front(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        size = int(self.headers["Content-Length"])
        assert 0 < size <= 16384
        headers = {k: v for k, v in self.headers.items() if k.lower() not in ("host", "connection")}
        code, public, body = self.server.forward(self.path, self.rfile.read(size), headers)
        self.send_response_only(code)
        for k, v in public:
            self.send_header(k, v)
        try:
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ssl.SSLEOFError):
            # A CLI timeout can precede the Gateway deadline by one network hop.
            self.close_connection = True


def cli(host, forward, args, *, expected="ok"):
    config = json.loads((host / "issuer-config.json").read_bytes())
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(config["cert"], config["tlsKey"])
    with LocalServer(("127.0.0.1", 0), Front) as server:
        server.error = None
        server.forward = forward
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        origin = f"https://127.0.0.1:{server.server_port}"
        worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        try:
            data = {"home": str(host), "issuer": config["origin"], "origin": origin, "args": args}
            result = subprocess.run(["node", HERE / "gateway-cli.mjs"], input=json.dumps(data).encode(),
                                    capture_output=True, timeout=200)
        finally:
            server.shutdown()
            worker.join(timeout=5)
        if server.error:
            raise server.error
        if result.returncode != (0 if expected == "ok" else 1) or result.stdout.decode() != expected:
            print("CLI result mismatch, exit", result.returncode)
        assert result.returncode == (0 if expected == "ok" else 1)
        assert result.stdout.decode() == expected
