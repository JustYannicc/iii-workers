"""Local synthetic TLS through the existing sidecar's UDS SOCKS transport."""

import contextlib, http.client, http.server, json, os, secrets, socket, socketserver, ssl
import subprocess, sys, tempfile, threading, time, urllib.parse
from pathlib import Path


class Local(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(5)
        self.sock.connect(self.host)


class Reply(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, body):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body.encode())


class Vault(Reply):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert data["account"] == "one"
        if not data["value"]:
            self.answer(self.server.record)
        else:
            assert data["expected"] == self.server.record
            self.server.record = data["value"]
            self.answer("swapped")


sonnet = "claude-sonnet-4-6"
opus = "claude-opus-4-6"
columns = [
    "five_hour",
    "seven_day",
    "seven_day_opus",
    "seven_day_sonnet",
    "seven_day_oauth_apps",
    "seven_day_cowork",
]
private = "X-Pool-Claude-Fallback"


class Provider(Reply):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        assert private not in self.headers
        if self.path == "/v1/messages?beta=true":
            request = json.loads(body)
            assert request["model"] == sonnet
            assert private.lower().encode() not in body.lower()
            if (self.server.root / "hidden").exists():
                self.server.called.append("hidden")
                self.send_response(429)
                self.send_header("Retry-After", "1")
                self.end_headers()
                self.wfile.write(b'{"error":{"message":"hidden"}}')
                return
            self.server.called.append("inference")
            message = dict(
                id="msg",
                model=sonnet,
                type="message",
                role="assistant",
                content=[dict(type="text", text="hello")],
                usage=dict(input_tokens=3, output_tokens=2),
            )
            if not request.get("stream"):
                self.answer(json.dumps(message))
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            events = [
                dict(
                    type="message_start",
                    message={
                        **message,
                        "content": [],
                        "usage": dict(input_tokens=3, output_tokens=0),
                    },
                ),
                dict(
                    type="content_block_start",
                    index=0,
                    content_block=dict(type="text", text=""),
                ),
                dict(
                    type="content_block_delta",
                    index=0,
                    delta=dict(type="text_delta", text="hello"),
                ),
                dict(type="content_block_stop", index=0),
                dict(
                    type="message_delta",
                    delta=dict(stop_reason="end_turn"),
                    usage=dict(output_tokens=2),
                ),
                dict(type="message_stop"),
            ]
            for event in events:
                self.wfile.write(
                    (
                        "event: "
                        + event["type"]
                        + "\r\ndata: "
                        + json.dumps(event)
                        + "\r\n\r\n"
                    ).encode()
                )
            return
        assert self.path == "/v1/oauth/token"
        self.server.called.append("token")
        self.answer(
            json.dumps(
                dict(
                    access_token="synthetic-access",
                    refresh_token="synthetic-grant",
                    expires_in=36000,
                    account={"uuid": "sample"},
                    organization={"uuid": "example"},
                )
            )
        )

    def do_GET(self):
        assert self.path in (
            "/api/oauth/profile",
            "/api/oauth/claude_cli/roles",
            "/api/oauth/usage",
        )
        if self.path.endswith("/usage"):
            self.server.called.append("usage")
            self.answer(
                json.dumps(
                    {
                        k: dict(
                            utilization=100 if k in self.server.exhausted else 10,
                            resets_at=time.strftime(
                                "%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600)
                            ),
                        )
                        for k in columns
                    }
                )
            )
        else:
            self.answer(
                '{"account":{"uuid":"sample"},"organization":{"uuid":"example"}}'
            )


class Socks(socketserver.UnixStreamServer):
    def get_request(self):
        s, addr = super().get_request()
        s.settimeout(4)

        def get(n):
            return s.recv(n, socket.MSG_WAITALL)

        try:
            assert get(3) == bytes([5, 1, 0])
            s.sendall(bytes([5, 0]))
            assert get(4) == bytes([5, 1, 0, 3])
            host = get(get(1)[0])
            assert host in [b"platform.claude.com", b"api.anthropic.com"] and get(
                2
            ) == bytes([1, 187])
            s.sendall(bytes([5, 0, 0, 1, 127, 0, 0, 1, 1, 187]))
            return self.ctx.wrap_socket(s, server_side=True), addr
        except ssl.SSLError:
            self.failed += 1
            s.close()
            raise


def run(root, trust):
    folder = str(root)
    env = {
        k: folder + "/" + name
        for k, name in [
            ("POOL_PROXY_SOCKET", "proxy"),
            ("POOL_SOCKS_SOCKET", "socks"),
            ("POOL_VAULT_SOCKET", "vault"),
            ("POOL_PROXY_KEY_FILE", "key"),
            ("POOL_VAULT_KEY_FILE", "master"),
            ("POOL_ACCOUNTS_FILE", "slots"),
        ]
    }
    key = secrets.token_hex(32)
    (root / "key").write_text(key)
    (root / "master").write_text(secrets.token_hex(32))
    (root / "slots").write_text(
        json.dumps(
            [
                dict(
                    provider="claude",
                    account="one",
                    bucket="one",
                    maxStreams=1,
                    models=[
                        dict(model=sonnet, aliases=["alias"], restriction=None),
                        dict(model=opus, aliases=[], restriction=None),
                    ],
                )
            ]
        )
    )
    if trust:
        (root / "empty").mkdir()
        env.update(
            SSL_CERT_FILE=folder + "/cert",
            SSL_CERT_DIR=folder + "/empty",
            GODEBUG="x509sslcertoverrideplatform=1",
        )
    subprocess.run(
        [
            "openssl",
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:prime256v1",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=synthetic",
            "-addext",
            "subjectAltName=DNS:platform.claude.com,DNS:api.anthropic.com",
            "-keyout",
            "server.key",
            "-out",
            "cert",
        ],
        cwd=root,
        check=True,
        stderr=subprocess.DEVNULL,
    )
    with (
        socketserver.UnixStreamServer(folder + "/vault", Vault) as vault,
        Socks(folder + "/socks", Provider) as provider,
        contextlib.ExitStack() as tasks,
    ):
        provider.ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        provider.ctx.load_cert_chain(root / "cert", root / "server.key")
        vault.record = "empty"
        provider.failed = 0
        provider.root = root
        provider.exhausted = {"seven_day_opus"}
        provider.called = []
        for srv in [vault, provider]:
            threading.Thread(
                target=srv.serve_forever, args=(0.05,), daemon=True
            ).start()
            tasks.callback(srv.shutdown)
        logs = tasks.enter_context(tempfile.TemporaryFile())
        child = subprocess.Popen(
            [sys.argv[1]], env=env, cwd=root, stdout=logs, stderr=logs
        )
        tasks.callback(child.wait, 5)
        tasks.callback(child.terminate)
        until = time.monotonic() + 5
        while not (root / "proxy").exists():
            assert time.monotonic() < until and child.poll() is None
            threading.Event().wait(0.01)

        def call(path, data, extra=None):
            with contextlib.closing(Local(folder + "/proxy")) as c:
                c.request(
                    "POST",
                    path,
                    json.dumps(data) if data else "",
                    {
                        "Authorization": "Bearer " + key,
                        "X-Pool-Account": "one",
                        "Host": "localhost",
                        **(extra or {}),
                    },
                )
                r = c.getresponse()
                return r.status, r.read()

        session = secrets.token_hex(32)
        status, body = call("/start", dict(session=session))
        assert status == 200, status
        params = urllib.parse.parse_qs(
            urllib.parse.urlparse(json.loads(body)["url"]).query
        )
        callback = params["redirect_uri"][0] + "?code=test&state=" + params["state"][0]
        status, _ = call("/complete", dict(session=session, callback=callback))
        if trust:
            assert status == 204, (status, provider.called, provider.failed)
            code, data = call("/inventory", None)
            rows = json.loads(data)
            assert (
                code == 200
                and len(rows) == 2
                and all(r["healthy"] and len(r["windows"]) == 6 for r in rows)
            )
            assert provider.called == ["token", "usage"] and provider.failed == 0
            fields = {"X-Pool-Provider": "claude", "X-Pool-Model": sonnet}
            request = dict(
                model=sonnet,
                messages=[dict(role="user", content="hello")],
                max_tokens=16,
            )
            for _ in range(10):
                assert call("/v1/messages", request, fields)[0] == 503
            assert provider.called == ["token", "usage"]
            print(
                "Without preflight evidence, 0/10 ordinary Sonnet dispatches and zero provider calls",
                flush=True,
            )
            subprocess.run(
                ["node", "workers/gateway/tests/claude-proof.mjs", folder],
                check=True,
                timeout=60,
            )
            assert provider.called == ["token", "usage"] + ["inference"] * 10 + [
                "hidden"
            ], provider.called
            print(
                "10 successful provider calls with zero 429s, one isolated hidden-change control",
                flush=True,
            )
            # The synthetic server observes a second, applicable exhaustion.
            # Wait until the active probe can obtain a new observation.
            provider.exhausted.add("seven_day_sonnet")
            row = next(r for r in rows if r["model"] == sonnet)
            import hashlib

            terms = sorted(
                ":".join(
                    map(
                        str,
                        [
                            w["bucket"],
                            w["periodMs"],
                            w["resetAt"],
                            w["remaining"],
                            int(not w["bucket"].endswith("-seven_day_opus")),
                        ],
                    )
                )
                for w in row["windows"]
            )
            fingerprint = hashlib.sha256(
                "|".join(
                    ["v1", "claude", "one", sonnet, str(row["observedAt"]), *terms]
                ).encode()
            ).hexdigest()
            deadline = row["observedAt"] / 1000 + 45.1
            threading.Event().wait(max(0, deadline - time.time()))
            code, change = call("/inventory", None)
            assert code == 200 and provider.called.count("usage") == 2
            assert all(
                any(
                    w["bucket"] == "one-seven_day_sonnet" and not w["remaining"]
                    for w in r["windows"]
                )
                for r in json.loads(change)
            )
            assert (
                call("/v1/messages", request, {**fields, private: fingerprint})[0]
                == 503
            )
            assert (
                provider.called.count("hidden") == 1
                and provider.called.count("inference") == 10
            )
            child.terminate()
            child.wait(5)
            logs.seek(0)
            output = logs.read().lower()
            assert (
                private.lower().encode() not in output
                and fingerprint.encode() not in output
            )
            print(
                "Observed Sonnet exhaustion after preflight refused at final admission, no additional provider call or private evidence logged"
            )
        else:
            assert status != 204 and not provider.called and provider.failed > 0
            print("Untrusted test root refused before any provider operation")


os.umask(0o077)
for use in [False, True]:
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="quota-") as tmp:
        run(Path(tmp), use)
    assert not Path(tmp).exists()
