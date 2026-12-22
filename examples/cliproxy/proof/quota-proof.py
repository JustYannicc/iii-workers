"""The real sidecar over UDS, SOCKS and TLS against a synthetic provider."""

import contextlib, http.client, http.server, json, os, secrets, socket, socketserver, ssl
import subprocess, sys, tempfile, threading, time, urllib.parse
from pathlib import Path

binary, kind = sys.argv[1:]
candidate = kind == "candidate"
sonnet = "claude-sonnet-4-6"
accounts = ["one", "two", "zed"]
drained = b'{"status":"not_rotated","reason":"drain_timeout"}'


class Local(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(40)
        self.sock.connect(self.host)


class Reply(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, body, status=200, extra=()):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        for name, value in extra:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body if isinstance(body, bytes) else body.encode())


class Vault(Reply):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        records, name = self.server.records, data["account"]
        if not data["value"]:
            return self.answer(records[name])
        if self.headers["X-Pool-Step"] == "claim":
            assert name == "zed"
            self.server.claimed.set()
            assert self.server.drain.wait(120)
            return self.answer(drained, 409)
        assert data["expected"] == records[name]
        records[name] = data["value"]
        self.answer("swapped")


class Provider(Reply):
    def who(self):
        return self.headers["Authorization"].removeprefix("Bearer synthetic-")

    def do_POST(self):
        s = self.server
        body = self.rfile.read(int(self.headers["Content-Length"]))
        assert not any(k.lower().startswith("x-pool-") for k in self.headers)
        if self.path == "/v1/oauth/token":
            name = s.signing
            return self.answer(
                json.dumps(
                    dict(
                        access_token="synthetic-" + name,
                        refresh_token="grant-" + name,
                        expires_in=260 if name == "zed" else 36000,
                        account={"uuid": name},
                        organization={"uuid": "example"},
                    )
                )
            )
        assert self.path == "/v1/messages?beta=true"
        assert json.loads(body)["model"] == sonnet
        name = self.who()
        if name in s.exhausted:
            s.calls.append((name, 429))
            return self.answer("{}", 429, [("Retry-After", "60")])
        s.calls.append((name, 200))
        self.answer(
            json.dumps(
                dict(
                    id="msg",
                    model=sonnet,
                    type="message",
                    role="assistant",
                    content=[dict(type="text", text="hello")],
                    usage=dict(input_tokens=3, output_tokens=2),
                )
            )
        )

    def do_GET(self):
        s, name = self.server, self.who()
        if not self.path.endswith("/usage"):
            return self.answer(
                json.dumps(
                    dict(account={"uuid": name}, organization={"uuid": "example"})
                )
            )
        week = 10
        with s.lock:
            held = s.park == name
            if held:
                s.park = None
        if held:
            s.parked.set()
            assert s.release.wait(11)
            week = 100
        limits = dict(five_hour=10, seven_day=week)
        self.answer(
            json.dumps(
                {k: dict(utilization=v, resets_at=s.reset) for k, v in limits.items()}
            )
        )


class Unix(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class Socks(Unix):
    def get_request(self):
        s, addr = super().get_request()
        s.settimeout(15)

        def get(n):
            return s.recv(n, socket.MSG_WAITALL)

        assert get(3) == bytes([5, 1, 0])
        s.sendall(bytes([5, 0]))
        assert get(4) == bytes([5, 1, 0, 3])
        assert get(get(1)[0]) in [b"platform.claude.com", b"api.anthropic.com"]
        assert get(2) == bytes([1, 187])
        s.sendall(bytes([5, 0, 0, 1, 127, 0, 0, 1, 1, 187]))
        return self.ctx.wrap_socket(s, server_side=True), addr


def run(root):
    folder = str(root)
    names = dict(
        POOL_PROXY_SOCKET="proxy",
        POOL_SOCKS_SOCKET="socks",
        POOL_VAULT_SOCKET="vault",
        POOL_PROXY_KEY_FILE="key",
        POOL_VAULT_KEY_FILE="master",
        POOL_ACCOUNTS_FILE="slots",
        SSL_CERT_FILE="cert",
        SSL_CERT_DIR="empty",
    )
    env = {k: folder + "/" + v for k, v in names.items()}
    env.update(GODEBUG="x509sslcertoverrideplatform=1", POOL_PROXY_SNAPSHOT="1")
    (root / "empty").mkdir()
    key = secrets.token_hex(32)
    (root / "key").write_text(key)
    (root / "master").write_text(secrets.token_hex(32))
    models = [dict(model=sonnet, aliases=[], restriction=None)]
    (root / "slots").write_text(
        json.dumps(
            [
                dict(provider="claude", account=a, bucket=a, maxStreams=1, models=models)
                for a in accounts
            ]
        )
    )
    subprocess.run(
        "openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes "
        "-days 1 -subj /CN=synthetic -addext "
        "subjectAltName=DNS:platform.claude.com,DNS:api.anthropic.com "
        "-keyout server.key -out cert".split(),
        cwd=root,
        check=True,
        stderr=subprocess.DEVNULL,
    )
    with (
        Unix(folder + "/vault", Vault) as vault,
        Socks(folder + "/socks", Provider) as provider,
        contextlib.ExitStack() as tasks,
    ):
        provider.ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        provider.ctx.load_cert_chain(root / "cert", root / "server.key")
        vault.records = dict.fromkeys(accounts, "empty")
        vault.claimed, vault.drain = threading.Event(), threading.Event()
        provider.lock, provider.park = threading.Lock(), None
        provider.exhausted, provider.calls = set(), []
        provider.reset = time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3600)
        )
        for srv in [vault, provider]:
            threading.Thread(
                target=srv.serve_forever, args=(0.05,), daemon=True
            ).start()
            tasks.callback(srv.shutdown)
        logs = tasks.enter_context(tempfile.TemporaryFile())
        child = subprocess.Popen([binary], env=env, cwd=root, stdout=logs, stderr=logs)
        tasks.callback(child.wait, 5)
        tasks.callback(child.terminate)
        until = time.monotonic() + 5
        while not (root / "proxy").exists():
            assert time.monotonic() < until and child.poll() is None
            time.sleep(0.01)

        def call(path, data=None, account="one", extra=None):
            with contextlib.closing(Local(folder + "/proxy")) as c:
                headers = {
                    "Authorization": "Bearer " + key,
                    "X-Pool-Account": account,
                    "Host": "localhost",
                    **(extra or {}),
                }
                c.request("POST", path, json.dumps(data) if data else "", headers)
                r = c.getresponse()
                return r.status, r.read(), r.headers

        def balances():
            status, body, _ = call("/inventory")
            assert status == 200
            return {
                r["account"]: [w["remaining"] for w in r["windows"]]
                for r in json.loads(body)
            }

        def ask(account, times=10):
            before = len(provider.calls)
            replies = []
            for _ in range(times):
                status, _, headers = call(
                    "/v1/messages",
                    dict(
                        model=sonnet,
                        messages=[dict(role="user", content="hello")],
                        max_tokens=16,
                    ),
                    account,
                    {"X-Pool-Provider": "claude", "X-Pool-Model": sonnet},
                )
                replies.append((status, headers["X-Pool-Refusal"]))
                if headers["X-Pool-Refusal"]:
                    assert 1 <= int(headers["Retry-After"]) <= 45
            return replies, provider.calls[before:]

        def report(name, replies, calls):
            print(
                f"RESULT {kind} {name}: {len(replies)} requests, {len(calls)} reached "
                f"the provider, {sum(c[1] == 429 for c in calls)} provider 429s, "
                f"answers {sorted(set(map(str, replies)))}",
                flush=True,
            )

        def stale(name, account):
            replies, calls = ask(account)
            report(name, replies, calls)
            if candidate:
                assert replies == [(503, "quota")] * 10 and calls == []
            else:
                assert replies == [(429, None)] * 10
                assert calls == [(account, 429)] * 10

        def healthy(name, account):
            replies, calls = ask(account)
            report(name, replies, calls)
            assert replies == [(200, None)] * 10 and calls == [(account, 200)] * 10

        def late(account):
            provider.parked, provider.release = threading.Event(), threading.Event()
            provider.park = account

        for name in accounts:
            provider.signing = name
            session = secrets.token_hex(32)
            status, body, _ = call("/start", dict(session=session), name)
            assert status == 200, status
            query = urllib.parse.urlparse(json.loads(body)["url"]).query
            params = urllib.parse.parse_qs(query)
            callback = (
                params["redirect_uri"][0] + "?code=test&state=" + params["state"][0]
            )
            status, _, _ = call(
                "/complete", dict(session=session, callback=callback), name
            )
            assert status == 204, status
        full = dict.fromkeys(accounts, [9000, 9000])
        started = time.monotonic()
        assert balances() == full

        def at(second):
            time.sleep(max(0, started + second - time.monotonic()))

        healthy("before any late reading", "one")

        # The scheduled read of one starts at 75 seconds. An active read
        # starts and finishes while it is out, then it returns a zero.
        at(65)
        late("one")
        assert provider.parked.wait(30)
        assert balances() == full
        provider.exhausted = {"one"}
        provider.release.set()
        time.sleep(1)
        assert balances() == full
        before = len(provider.calls)
        subprocess.run(
            ["node", "workers/gateway/tests/quota-proof.mjs", folder, kind],
            check=True,
            timeout=60,
        )
        report("managed writer", [], provider.calls[before:])
        assert provider.calls[before:] == (
            [] if candidate else [("one", 429)]
        ) + [("two", 200)] * 2
        stale("late scheduled zero", "one")
        healthy("neighbour of the exhausted account", "two")

        # Half of zed's short grant has passed: its probe claims a refresh.
        at(131)
        provider.exhausted = set()
        assert balances() == full
        assert vault.claimed.wait(5)
        healthy("after a new active reading", "one")
        # A probe of the rotation reads again, detached. The drain is then
        # refused, zed's cache fills, and the detached read returns a zero.
        at(178)
        late("zed")
        side = threading.Thread(target=balances)
        side.start()
        assert provider.parked.wait(5)
        vault.drain.set()
        time.sleep(2)
        provider.exhausted = {"zed"}
        provider.release.set()
        side.join(20)
        assert not side.is_alive()
        time.sleep(1)
        assert balances() == full
        stale("late rotation zero", "zed")

        # A change no read has observed can still be refused by the provider.
        provider.exhausted = {"two"}
        replies, calls = ask("two", 1)
        report("unobserved change", replies, calls)
        assert replies == [(429, None)] and calls == [("two", 429)]
        child.terminate()
        child.wait(5)
        logs.seek(0)
        output = logs.read()
        for private in [key, "synthetic-", "grant-", "X-Pool-Refusal"]:
            assert private.encode() not in output


os.umask(0o077)
with tempfile.TemporaryDirectory(dir="/tmp", prefix="quota-") as tmp:
    run(Path(tmp))
