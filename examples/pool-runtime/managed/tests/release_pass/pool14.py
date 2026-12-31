"""An installed pool of fourteen made-up accounts whose records are kept by the real 1Password worker."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import base64
import hmac
from http.client import HTTPConnection, HTTPException
import json
import os
import re
from pathlib import Path
import secrets
import shutil
import signal
import ssl
import subprocess
import sys
import threading
import time
import uuid

import first_start
import gateway_cases
import gateway_wire
import inside_calls
import observe
import trace_checks
from cases import open_front, wait_ready

HERE = Path(__file__).resolve().parent
CLAUDE = ["claude-" + letter for letter in "abcdefghij"]
CODEX = ["codex-" + letter for letter in "abcd"]
SLOTS = CLAUDE + CODEX
MODELS = {"claude": ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"], "codex": ["gpt-5", "gpt-5-codex"]}
WINDOWS = ["five_hour", "seven_day", "seven_day_cowork", "seven_day_oauth_apps", "seven_day_opus", "seven_day_sonnet"]
TEN_DAYS, VAULT = 864_000, "madeupvaultaaaaaaaaaaaaaaa"
KEPT = "The credential clear is unconfirmed."


def provider_of(slot):
    return slot.split("-")[0]


def item_of(slot):
    return "madeup" + format(SLOTS.index(slot), "020d")


def private(path, data, mode=0o600, uid=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = data if isinstance(data, bytes) else data.encode()
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "wb") as output:
        output.write(data)
        os.fchmod(output.fileno(), mode)
        if uid is not None:
            os.fchown(output.fileno(), uid, uid)


def shown(path, value):
    """Replace a file the containers read, whole and at once."""
    fresh = path.with_name(path.name + ".new")
    fresh.write_text(json.dumps(value))
    fresh.chmod(0o444)
    fresh.replace(path)


def seal(host, lifetimes):
    output = host / ("sealed-" + secrets.token_hex(4))
    subprocess.run(["node", HERE / "records14.mjs", host / "inputs/vault.key", output, json.dumps(lifetimes)],
                   check=True, capture_output=True)
    try:
        return json.loads(output.read_bytes())
    finally:
        output.unlink()


def prepare(host, ca, *, lifetimes=None, week_starts_on=1, streams=2, person=400):
    """Inputs and engine directory as the guide lists them, for fourteen accounts."""
    inputs, engine = host / "inputs", host / "engine"
    accounts = [{"provider": provider_of(slot), "account": slot, "bucket": "quota-" + slot, "shared": False,
                 "maxStreams": streams, "models": [{"model": model, "aliases": [], "restriction": None}
                                             for model in MODELS[provider_of(slot)]]} for slot in SLOTS]
    egress = {"route": "proof", "port": 19080, "exits": {"exit-a": ["192.0.2.9"]},
              "hosts": ["platform.claude.com", "api.anthropic.com", "auth.openai.com", "chatgpt.com"]}
    watch = {"delivery": None, "policy": {
        "zone": "UTC", "weekStartsOn": week_starts_on, "annualLimit": None, "otherMonthlyUsd": None,
        "prices": [{"provider": name, "equivalentAccount": name + "-a", "priceAsOf": None,
                    "monthlyUsdPerAccount": None, "fixedMonthlyUsd": None} for name in ("claude", "codex")]}}
    for name, value in (("accounts", accounts), ("egress", egress), ("watch", watch)):
        private(inputs / f"{name}.json", json.dumps(value))
    private(inputs / "routing.key", secrets.token_hex(32))
    private(inputs / "vault.key", secrets.token_hex(32))
    # Everybody here is one made-up person, who fills the whole pool at once.
    access = json.loads((inputs / "access.json").read_bytes())
    access["policy"].update(maxConcurrent=person, staticPerMinute=600)
    (inputs / "access.json").write_text(json.dumps(access))

    engine.mkdir(mode=0o700)
    for name in ("state", "vault", "config", "data", "state/store", "state/provider", "state/provider/end"):
        (engine / name).mkdir(mode=0o700)
        os.chown(engine / name, 10001, 10001)
    values = seal(host, {slot: (lifetimes or {}).get(slot, TEN_DAYS) for slot in SLOTS})
    now, key = int(time.time() * 1000), secrets.token_bytes(32)

    def fingerprint(value):
        return hmac.new(key, value, "sha256").hexdigest()[:16]

    created = "2026-01-01T00:00:00Z"
    private(engine / "state/store/items.json", json.dumps(
        {item_of(slot): {"title": "pool." + slot, "tags": ["iii-secret"], "value": values[slot], "at": now}
         for slot in SLOTS}), uid=10001)
    records = {f"pool.{slot}": {
        "name": f"pool.{slot}", "description": None, "consumers": ["pools"], "created_at": created,
        "updated_at": created, "last_resolved_at": None, "last_resolved_by": None, "hint": "fixture",
        "fingerprint": fingerprint(values[slot].encode()), "nonce": "", "ciphertext": "",
        "backend": {"worker": "onepassword", "reference": f"{VAULT}/{item_of(slot)}"}} for slot in SLOTS}
    private(engine / "vault/vault.json", json.dumps({
        "version": 2, "vault_id": str(uuid.uuid4()), "cipher": "xchacha20poly1305",
        "key_check": fingerprint(b"iii-secrets/key-check/v1"), "secrets": records}), uid=10001)
    private(engine / "secrets.key", base64.b64encode(key) + b"\n", uid=10001)
    private(engine / "bootstrap", "made-up-token-1\n", uid=10001)
    private(engine / "tailscale.yaml", "proof: made-up local route\n", uid=10001)
    ext = ca / "provider.ext"
    ext.write_text("subjectAltName=" + ",".join("DNS:" + name for name in egress["hosts"])
                   + "\nextendedKeyUsage=serverAuth\n")
    subprocess.run(["openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
                    "-subj", "/CN=MadeUpProvider", "-keyout", engine / "state/usage.key", "-out", ca / "provider.csr"],
                   capture_output=True, check=True)
    subprocess.run(["openssl", "x509", "-req", "-in", ca / "provider.csr", "-CA", ca / "ca.crt", "-CAkey",
                    ca / "ca.key", "-CAcreateserial", "-days", "1", "-extfile", ext, "-out", engine / "state/usage.crt"],
                   capture_output=True, check=True)
    for name in ("usage.key", "usage.crt"):
        (engine / "state" / name).chmod(0o600)
        os.chown(engine / "state" / name, 10001, 10001)


class Store:
    """The made-up 1Password behind the real worker."""

    def __init__(self, host):
        self.folder = host / "engine/state/store"

    def behave(self, **words):
        shown(self.folder / "behaviour.json", words)
        print("Store behaves", json.dumps(words, sort_keys=True))

    def asked(self, since=0.0, until=float("inf")):
        """What reached 1Password: seconds since the epoch, what, and how it answered."""
        path = self.folder / "requests"
        rows = [line.split() for line in path.read_text().splitlines()] if path.exists() else []
        return [(int(at) / 1000, kind, word) for at, kind, word in rows if since <= int(at) / 1000 < until]

    def count(self, since=0.0, until=float("inf")):
        # A sign-in of 1Password's client is no request for a record. It is shown apart.
        return Counter(kind for _, kind, _ in self.asked(since, until))


def total(count):
    return sum(number for kind, number in count.items() if kind != "sign-in")


def route_takes(host, ms):
    """How long the made-up office route needs for one proof: the check page through the exit and once directly."""
    path = host / "engine/state/route-ms"
    path.write_text(str(ms))
    path.chmod(0o444)


class Provider:
    def __init__(self, host):
        self.folder = host / "engine/state/provider"

    def settings(self, **values):
        shown(self.folder / "settings.json", values)

    def events(self, what=None, slot=None, since=0.0):
        path = self.folder / "events"
        rows = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
        return [row for row in rows if row["at"] / 1000 >= since and what in (None, row["what"])
                and slot in (None, row["slot"])]

    def end(self, name):
        (self.folder / "end" / name).touch()


# Gateway lets one address start three sign-ins at once and six a minute, for members and administrators apart.
STARTS = {"member": [], "administrator": []}
SIGN_INS_REFUSED = []
# Every member's key of this run, and how each made-up secret begins. Only to look for them, never to print them.
ISSUED = []
NAMED = {"access token": "made-up-access.", "refresh token": "made-up-refresh.", "sign-in code": "made-up-code-"}


def pace(kind):
    """Wait until Gateway lets another sign-in start, so that its limit is never taken for an answer of the pool."""
    starts = STARTS[kind]
    while len([at for at in starts if at > time.time() - 33]) >= 3:
        time.sleep(0.5)
    starts.append(time.time())


def command(host, *args, paced=False):
    """A command of the members' CLI against the installed Gateway. How it ended, and what it said."""
    if not paced:
        pace("member" if args[0] == "login" else "administrator")
    config = json.loads((host / "issuer-config.json").read_bytes())
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(config["cert"], config["tlsKey"])
    keys = []

    def forward(path, data, headers):
        reply = inside_calls.request(path, data, headers)
        if path == inside_calls.ISSUE and reply[0] == 200:
            keys.append(json.loads(reply[2])["key"])
        return reply

    with gateway_wire.LocalServer(("127.0.0.1", 0), gateway_wire.Front) as server:
        server.error, server.forward = None, forward
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        worker = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        worker.start()
        try:
            asked = {"home": str(host), "issuer": config["origin"],
                     "origin": f"https://127.0.0.1:{server.server_port}", "args": args}
            result = subprocess.run(["node", HERE / "commands14.mjs"], input=json.dumps(asked).encode(),
                                    capture_output=True, timeout=200)
        finally:
            server.shutdown()
            worker.join(timeout=5)
    if server.error:
        print("  The way to Gateway failed with", type(server.error).__name__)
    if result.returncode:
        words = re.search(rb"^(?:Uncaught )?([A-Z][A-Za-z]*Error)", result.stderr, re.M)
        return "failed", "The command crashed with " + (words[1].decode() if words else "no error name"), keys
    reply = json.loads(result.stdout)
    return reply["ended"], " ".join(reply["told"]), keys


def plain(text):
    """The CLI's own fixed words without the notice in front of every answer. Look for words here, never in `said`."""
    text = re.sub(r"Approve only an administrator .*? can use it to finish\.", "", text, flags=re.S)
    return text.replace("--url <same-origin>", "").strip() or "nothing"


def said(text):
    """The same, short enough for a log."""
    return plain(text)[:150]


def key(host, who="proof-member"):
    """A member's own key. The made-up sign-in service says that everybody who asks now is this person."""
    (host / "issuer-config.json.who").write_text(who)
    for tries in range(1, 5):
        ended, words, keys = command(host, "login")
        if ended == "ok" and len(keys) == 1:
            ISSUED.append(keys[0])
            return keys[0]
        # What the client printed, what the Gateway says of itself right then, and how long after ready.
        SIGN_INS_REFUSED.append((tries, said(words), f"readyz {Pool.readyz(None)}",
                                 f"{round(time.time() - Pool.ready_at, 1)} s after ready"))
        print("MEMBER SIGN-IN FAILED, try", tries, ended, said(words), flush=True)
        time.sleep(5)
    raise AssertionError("A member could not sign in")


class Answer(threading.Thread):
    """One streamed answer. It stays open until the provider is told to end it."""

    def __init__(self, provider, bearer, name=None, model=None, last=None, request=None):
        super().__init__(daemon=True)
        self.status, self.complete, self.ended, self.first, self.code = None, False, None, None, None
        self.retry_after = None
        # Whether anybody took the connection at all. If not, the pool can't know of this request.
        self.connected = False
        # The number of input tokens this answer reported, which no other answer has.
        self.tokens = None
        self.started = threading.Event()
        words = f"stay-{name}" if name else f"last-last{last}" if last else "hello"
        if request is not None:
            words += f" only-{request}"
        body = {"model": model or MODELS[provider][0], "stream": True}
        self.path = "/v1/messages" if provider == "claude" else inside_calls.MODEL
        if provider == "claude":
            body.update(max_tokens=32, messages=[{"role": "user", "content": words}])
        else:
            body.update(input=words)
        self.body = json.dumps(body).encode()
        self.headers = {**gateway_cases.headers(bearer), "anthropic-version": "2023-06-01"}
        self.asked = time.time()
        self.start()

    def run(self):
        connection = HTTPConnection(inside_calls.HOST, inside_calls.PORT, timeout=170)
        seen = b""
        try:
            connection.connect()
            self.connected = True
            connection.request("POST", self.path, self.body, self.headers)
            reply = connection.getresponse()
            self.status, self.retry_after = reply.status, reply.getheader("Retry-After")
            while part := reply.read1(65536):
                self.first = self.first or time.time()
                seen = (seen + part)[-4096:]
                if self.tokens is None and (used := re.search(rb'"input_tokens":(\d{4,})[,}]', seen)):
                    self.tokens = int(used[1])
                self.started.set()
        except (OSError, HTTPException):
            pass
        finally:
            connection.close()
            self.ended = time.time()
            self.complete = self.status == 200 and (b"message_stop" in seen or b"response.completed" in seen)
            if self.status not in (None, 200) and (code := re.search(rb'"(?:code|type)":"([a-z_]{1,40})"', seen)):
                self.code = code[1].decode()
            self.started.set()

    @property
    def waited(self):
        """Seconds until the first byte of the answer, or until the refusal."""
        return round((self.first or self.ended or time.time()) - self.asked, 2)


def once(provider, bearer):
    answer = Answer(provider, bearer)
    answer.join(timeout=175)
    return answer.status if answer.status != 200 or answer.complete else "cut"


class Pool:
    """A started pool, and what a watcher sees of it every second."""

    ready_at = 0.0

    def __init__(self, host, release, task, child, log):
        self.host, self.release, self.task, self.child, self.log = host, release, task, child, log
        self.store, self.provider = Store(host), Provider(host)
        self.changes, self.stop, self.last = [], threading.Event(), {}
        self.project = self.token = None
        # Every writer of a run reports here, also one that replaced the first and has a task folder of its own.
        self.health = task / "pools-health"
        self.missed = set()
        self.began = time.time()

    def ready(self):
        self.project, self.token = wait_ready(self.child, self.task, self.log)
        Pool.ready_at = (self.task / "ready").stat().st_mtime
        return Pool.ready_at - self.began

    def front(self):
        open_front(self.project, self.child, self.token)

    @property
    def engine(self):
        return observe.processes(self.project)["engine"]["Id"]

    def call(self, function, **data):
        return trace_checks.call(self.engine, function, data)

    def report(self):
        """The operator's report, by the packaged command."""
        result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--writer-health",
                                 self.health], cwd=self.release, capture_output=True, timeout=10)
        try:
            return json.loads(result.stdout)
        except ValueError:
            return {}

    def readyz(self):
        connection = HTTPConnection(inside_calls.HOST, inside_calls.PORT, timeout=8)
        try:
            connection.request("GET", "/readyz")
            return connection.getresponse().status
        except (OSError, HTTPException):
            return "none"
        finally:
            connection.close()

    def control(self):
        return json.loads(first_start.CONTROL.read_bytes())["state"]

    def watch(self):
        while not self.stop.is_set():
            report = self.report()
            self.name_missed(report)
            now = {"front": self.readyz(), "store": (report.get("secretStore") or {}).get("state", "none"),
                   "admitted": (self.task / "ready").exists(), "supervisor": self.child.poll() is None}
            for name, value in now.items():
                if self.last.get(name) != value:
                    self.changes.append((time.time(), name, value))
                    print("  seen at second", round(time.time() - self.began), name, value, flush=True)
            self.last = now
            self.stop.wait(1)

    def name_missed(self, report):
        """Say so if one of the writer's inventories, one at each second 35, gave nothing. Only told, never judged here."""
        for row in report.get("rows") or []:
            if row.get("code") not in ("scheduled_inventory_unavailable", "scheduled_inventory_skipped"):
                continue
            slot = (row.get("observedAt", 0) - 35_000) // 60_000
            if slot * 60 < self.began or slot in self.missed:
                continue
            self.missed.add(slot)
            word, reason = row["code"].rsplit("_", 1)[1], (report.get("missedInventory") or {}).get("reason")
            at = time.strftime("%H:%M:35 UTC", time.gmtime(slot * 60))
            # As the release's own check says it. A store in trouble can miss one a minute, so only the first few stand out.
            print("::warning title=Scheduled inventory missed::" if len(self.missed) < 6 else "Scheduled inventory missed: ",
                  f"The scheduled inventory of {at} gave nothing ({word}{', ' + reason if reason else ''}).", sep="", flush=True)

    def seen(self, name, value, since):
        return next((at for at, what, word in self.changes if what == name and word == value and at >= since), None)

    def age(self, minutes):
        """Make the last read of every record this much older, in the running writer's memory and nowhere else."""
        members = observe.processes(self.project)
        writer = inside_calls._node_pid(members["pools"])
        os.kill(writer, signal.SIGUSR1)
        end = time.monotonic() + 10
        line = ["nsenter", "--target", str(members["engine"]["State"]["Pid"]), "--net", "node", HERE / "age14.mjs",
                str(minutes)]
        while (result := subprocess.run(line, stdin=subprocess.DEVNULL, capture_output=True, timeout=20)).returncode:
            # The debugger needs a moment to listen.
            assert time.monotonic() < end, "The writer's reads could not be made older"
            time.sleep(0.3)
        assert result.stdout == f"OLDER {len(SLOTS)}".encode(), "Not every record was found"
        print("Last reads made older by minutes", round(minutes, 1))

    def lost(self, since):
        """When the front last stopped being ready, once that has lasted. While a store hangs, one pause took 19 seconds."""
        rows = [(at, value) for at, name, value in self.changes if name == "front" and at >= since]
        if self.child.poll() is not None:
            return next((at for at, value in rows if value != 200), time.time())
        if not rows or self.last.get("front") == 200:
            return None
        good = [i for i, (_, value) in enumerate(rows) if value == 200]
        at = rows[good[-1] + 1 if good else 0][0]
        return at if time.time() - at > 45 else None

    def until(self, name, value, since, seconds):
        """Wait until the watcher sees it. The seconds it took, or nothing."""
        end = time.time() + seconds
        while time.time() < end:
            if self.last.get(name) == value:
                return max(0, round((self.seen(name, value, since) or since) - since))
            time.sleep(0.5)
        return None


def gave_up(pool):
    print("SUPERVISOR ENDED BY ITSELF, exit", pool.child.returncode, "at second", round(time.time() - pool.began))
    evidence(pool)


def evidence(pool):
    """Everything the supervisor left that names a cause, and nothing private: fixed words only."""
    for line in lines(pool)[-14:]:
        print("   terminal A:", line[:200])
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state",
                             "/var/lib/managed-pool/operator"], cwd=pool.release, capture_output=True, timeout=15)
    try:
        report = json.loads(result.stdout)
        for row in (report.get("history") or [])[-12:]:
            print("   host record:", json.dumps({name: value for name, value in row.items() if value is not None}))
        print("   host report:", json.dumps({name: value for name, value in report.items() if name != "history"})[:900])
    except ValueError:
        print("   host report unreadable")
    for row in failed_calls(pool.host, pool.began)[-12:]:
        at, _, text = row.partition(" ")
        print("   failed engine call at second", round(float(at) - pool.began, 1), text[:500])
    writer = pool.report()
    print("   writer report:", json.dumps({name: writer.get(name) for name in (
        "status", "firstFault", "stopRequested", "secretStore", "generation", "phase")}))
    for event in pool.provider.events()[-6:]:
        print("   provider:", round(event["at"] / 1000 - pool.began, 1), event["what"], event["slot"])


@contextmanager
def started(host, release, task, mode="--snapshot-only"):
    """Start the installed pool as the guide does. Whatever happens, no supervisor is left behind."""
    log = host / f"{task.name}.log"
    line = [sys.executable, "-IBSu", "managed/installed.py", "start", "--engine", host / "engine", "--limits",
            host / "limits.json", "--inputs", host / "inputs", "--task", task, "--pool", "proof",
            "--origin", "https://console.example.org", "--profile", "supervised-front", mode]
    with log.open("xb") as output:
        child = subprocess.Popen(line, cwd=release, stdout=output, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    pool = Pool(host, release, task, child, log)
    watcher = threading.Thread(target=pool.watch, daemon=True)
    try:
        watcher.start()
        yield pool
    finally:
        pool.provider.end("all")
        if child.poll() is None:
            child.terminate()
        else:
            gave_up(pool)
        result = child.wait(timeout=300)
        pool.stop.set()
        watcher.join(timeout=30)
        (pool.provider.folder / "end/all").unlink(missing_ok=True)
        print("Supervisor ended with", result, "control", pool.control())
        print("Scheduled inventories missed by", task.name + ":", len(pool.missed), flush=True)


def lines(pool):
    """What terminal A showed, without the project's name."""
    return [line for line in pool.log.read_text().splitlines() if not line.startswith("Managed task project")]


def fill(pool, bearer, *, name="fill"):
    """Two long answers on every account. Returns each account's answers.

    They start three at a time. The pool decides on one request after the other, and who waits longer than five
    seconds for that decision is refused. What it does with all of them at once is measured on its own. `bearer` can be
    several people's keys, for a pool in which one person may not have so many answers at once.
    """
    bearers = [bearer] if isinstance(bearer, str) else bearer
    since, refused = time.time(), []
    names = [f"{name}{number}" for number in range(2 * len(SLOTS))]
    kinds = ["claude"] * (2 * len(CLAUDE)) + ["codex"] * (2 * len(CODEX))

    def begin(row):
        for _ in range(3):
            answer = Answer(row[1], bearers[names.index(row[0]) % len(bearers)], row[0])
            answer.started.wait(60)
            if answer.status != 429:
                break
            refused.append((answer.code, answer.waited))
        return answer

    with ThreadPoolExecutor(max_workers=3) as starting:
        answers = dict(zip(names, starting.map(begin, zip(names, kinds))))
    print("  Two answers for each account began in seconds", round(time.time() - since, 1), "refused on the way",
          len(refused), dict(Counter(code for code, _ in refused)))
    odd = Counter(f"{answer.status} {answer.code}" for answer in answers.values() if answer.status not in (200, 429))
    if odd:
        print("  Neither served nor refused for capacity:", dict(odd), "at second", [
            (name, round(answer.asked - since, 1)) for name, answer in answers.items() if answer.status not in (200, 429)])
    held = {}
    for row in pool.provider.events("turn", since=since):
        if row.get("stay") in answers:
            held.setdefault(row["slot"], []).append((row["stay"], answers[row["stay"]]))
    return held


def burst(pool, bearer, number):
    """So many short requests in the same moment. Who is served, who is refused, and after how long."""
    kinds = [("claude", "claude", "claude", "codex")[index % 4] for index in range(number)]
    answers = [Answer(kind, bearer) for kind in kinds]
    for answer in answers:
        answer.join(timeout=170)
    good = sorted(answer.waited for answer in answers if answer.complete)
    bad = Counter((answer.status, answer.code, answer.retry_after) for answer in answers if not answer.complete)
    slow = sorted(answer.waited for answer in answers if not answer.complete)
    return {"at once": number, "served": len(good), "first byte s": [good[0], good[len(good) // 2], good[-1]]
            if good else [], "refused": {f"{status} {code}, Retry-After {after}": count
                                         for (status, code, after), count in bad.items()},
            "refused after s": [slow[0], slow[-1]] if slow else [], "one turn ms": turns(answers)}


def turns(answers):
    """The pool admits one request after the other, so the time between two first bytes is about one turn."""
    first = sorted(answer.first for answer in answers if answer.complete)
    gaps = sorted(round(1000 * (after - before)) for before, after in zip(first, first[1:]))
    return {"median": gaps[len(gaps) // 2], "slowest": gaps[-1]} if gaps else {}


def route_asked(host, since, until):
    """How often the pool asked for the state of its office line in that time, and the usual gap between two."""
    path = host / "engine/state/route-asked"
    rows = [int(row) / 1000 for row in path.read_text().split()] if path.exists() else []
    rows = sorted(at for at in rows if since <= at <= until)
    gaps = sorted(round(1000 * (after - before)) for before, after in zip(rows, rows[1:]))
    return {"asked": len(rows), "gap ms": gaps[len(gaps) // 2] if gaps else None}


def end_answers(pool, held, keep=()):
    """End every answer but one on each account named in `keep`. Returns those, and how many completed."""
    kept, ending = {}, []
    for slot, rows in held.items():
        for name, answer in rows:
            if slot in keep and slot not in kept:
                kept[slot] = (name, answer)
            else:
                pool.provider.end(name)
                ending.append(answer)
    for answer in ending:
        answer.join(timeout=30)
    return kept, sum(answer.complete for answer in ending), len(ending)


def every_account(pool, bearer, *, without=(), even=True):
    """Two requests for each account, all at the same time. `even`: two on each one. After a load the pool still counts
    each ended Claude request no figure includes yet, on some accounts more than on others. Those wait until the rest has caught
    up, which two for each account don't reach. Then it is enough that all are served."""
    held = fill(pool, bearer, name="all" + secrets.token_hex(2))
    counts = {slot: len(rows) for slot, rows in held.items()}
    _, complete, ending = end_answers(pool, held)
    print("Accounts that served at once", len(counts), "answers", ending, "complete", complete)
    wanted = {slot: 2 for slot in SLOTS if slot not in without}
    if counts != wanted:
        print("Not as expected:", {slot: counts.get(slot, 0) for slot in SLOTS if counts.get(slot) != wanted.get(slot)})
    shared = counts == wanted if even else sum(counts.values()) == sum(wanted.values())
    assert shared and complete == ending


def replace_record(pool, slot, life=TEN_DAYS):
    """What another writer does: store a different, valid record for the account through the secrets worker."""
    value = seal(pool.host, {slot: life})[slot]
    pool.call("secrets::set", name="pool." + slot, value=value, consumers=["pools"])


def operator(release):
    """The last rows of the host's own history: fixed words only."""
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state", "/var/lib/managed-pool/operator"],
                            cwd=release, capture_output=True, timeout=15)
    return (json.loads(result.stdout).get("history") or [])


def is_open(pool):
    """The file that lets requests in, also that of a task which replaced the first."""
    return any((task / "ready").exists() for task in (pool.task, *(pool.task.with_name(f"{pool.task.name}.restart-{n}") for n in (1, 2, 3))))


def for_good(alive, opened, history):
    """Whether the pool needs a person. One that has given up can still let answers finish for 85 seconds, so its own process
    says nothing yet. Pure, so it can be tried."""
    gave_up = any(entry.get("cause") == "readiness_grace_expired" for entry in history)
    return not opened and (gave_up or not alive and any(entry.get("needsPerson") for entry in history))


def ended_for_good(pool, since):
    return for_good(pool.child.poll() is None, is_open(pool), [entry for entry in operator(pool.release) if (entry.get("at") or 0) / 1000 >= since])


def watch_docker(host):
    """In front of Docker on this disposable host. It only notes what went wrong with a call of the engine, which the
    supervisor throws away: exit code, error text, or an answer that is no JSON. What the supervisor gets is the same."""
    text = (HERE / "docker_notes.sh").read_text()
    for name in ("docker", "node"):
        wrapper = host / "bin" / name
        # The host already has a node of its own there, which trusts the test's certificates.
        real = wrapper.rename(wrapper.with_name(name + "-unwatched")) if wrapper.exists() else shutil.which(name)
        wrapper.write_text(text.replace("@DOCKER@", str(real)).replace("@LOG@", str(host / "calls-failed")))
        wrapper.chmod(0o500)


def all_calls(pool, seconds=25):
    """Every call of the supervisor from the ready answer on, with its end. Fixed words and the pool's ready answers."""
    path, begun = pool.host / "calls-failed.all", {}
    rows = [row.split(" ", 3) for row in path.read_text().splitlines()] if path.exists() else []
    ready = next((at for at, name, value in pool.changes if name == "admitted" and value), pool.began)
    for at, one, what, rest in rows:
        second = float(at) - pool.began
        if what == "begins":
            begun[one] = second, rest
            continue
        since, _ = begun.pop(one, (second, rest))
        if ready - 3 <= float(at) <= ready + seconds:
            print("   call", round(since, 2), "took", round(second - since, 2), rest[:260])
    for since, rest in begun.values():
        print("   call", round(since, 2), "NEVER ENDED", rest[:120])


def booked(cluster):
    """What the pool itself has booked on each account since the provider's last word, in percent, and answers running."""
    state = json.loads(cluster.admin("SELECT body FROM public.gateway_route_state WHERE pool = 'proof';", db="managed"))
    running, most = Counter(row["account"] for row in state["active"]), dict.fromkeys(SLOTS, 0)
    for row in state["settled"]:
        slot = next((slot for slot in SLOTS if f"-{slot}-" in f"-{row['bucket']}-"), None)
        if slot is not None and not row.get("metered"):
            most[slot] = max(most[slot], row["amount"] / 100)
    return {slot: (round(most[slot]), running[slot]) for slot in SLOTS}


class Booked(threading.Thread):
    """Prints that every minute. The made-up provider says 10 % used, on its page and in its answers, whatever happens."""

    def __init__(self, cluster, name):
        super().__init__(daemon=True)
        self.cluster, self.word, self.stop, self.seen = cluster, name, threading.Event(), []
        self.start()

    def run(self):
        while not self.stop.wait(60):
            rows = booked(self.cluster)
            self.seen.append(max(share for share, _ in rows.values()))
            print(f"  {self.word}, minute {len(self.seen)}: booked % (running), the provider says 10 % used:",
                  " ".join(f"{slot} {share} ({live})" for slot, (share, live) in rows.items()), flush=True)

    def finish(self, table):
        self.stop.set()
        self.join(timeout=30)
        table.cell(f"{self.word}: the bookings do not pile up on any account", bool(self.seen) and max(self.seen) < 85,
                   f"most on one account in each minute: {self.seen}")


def check_ms(host, since, until):
    """How long the supervisor waited for the pool's full ready answer in that time, without what any call costs."""
    path, begun, took = host / "calls-failed.all", {}, {"pools::status": [], "access::status": []}
    for row in path.read_text().splitlines() if path.exists() else []:
        at, one, what, rest = row.split(" ", 3)
        name = rest.split(" ", 1)[0]
        if what == "begins":
            begun[one] = float(at)
        elif name in took and one in begun and since <= float(at) <= until:
            took[name].append(round(1000 * (float(at) - begun[one])))
    full, bare = sorted(took["pools::status"]), sorted(took["access::status"])
    if not full or not bare:
        return "no look in that time"
    each = [max(0, value - bare[len(bare) // 2]) for value in full]
    return {"looks": len(each), "median, 95 %, slowest ms": [each[len(each) // 2], each[int(len(each) * .95)], each[-1]],
            "taken off for the call itself": bare[len(bare) // 2]}


class Closings:
    """When something was closed, looked at several times a second. The watcher's one second is too coarse for this."""

    def __init__(self, is_open, every):
        self.is_open, self.every, self.stop, self.rows = is_open, every, threading.Event(), []
        self.began = time.time()
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def run(self):
        since = None
        while not self.stop.is_set():
            now, fine = time.time(), self.is_open()
            if not fine and since is None:
                since = now
            elif fine and since is not None:
                self.rows.append((round(since - self.began, 1), round(time.time() - since, 1)))
                since = None
            self.stop.wait(self.every)
        if since is not None:
            self.rows.append((round(since - self.began, 1), f"{round(time.time() - since, 1)} and still closed"))

    def finish(self):
        self.stop.set()
        self.thread.join(timeout=10)
        return self.rows


class Opening(threading.Thread):
    """Requests from the first second in which the pool calls itself ready, until every account has served once."""

    def __init__(self, pool, bearer, longest=120):
        super().__init__(daemon=True)
        self.pool, self.bearer, self.longest, self.began, self.answers = pool, bearer, longest, time.time(), []
        self.gateway = Closings(lambda: pool.readyz() == 200, 0.2)
        self.supervisor = Closings((pool.task / "ready").exists, 0.1)
        self.start()

    def served(self):
        first = {}
        for row in self.pool.provider.events("turn", since=self.began):
            first.setdefault(row["slot"], round(row["at"] / 1000 - self.began, 1))
        return first

    def run(self):
        while time.time() < self.began + self.longest and (
                time.time() < self.began + 30 or set(self.served()) != set(SLOTS)):
            self.answers.append(Answer(("claude", "claude", "claude", "codex")[len(self.answers) % 4], self.bearer))
            time.sleep(max(0, self.began + 0.5 * len(self.answers) - time.time()))

    def finish(self, table, name):
        self.join(timeout=self.longest + 30)
        for answer in self.answers:
            answer.join(timeout=60)
        first, bad = self.served(), [answer for answer in self.answers if not answer.complete]
        table.note(f"FIGURES, {name}: from the first second of ready", {
            "requests": len(self.answers), "refused or cut": dict(Counter(
                f"{answer.status} {answer.code}, Retry-After {answer.retry_after}" for answer in bad)),
            "those at second": [(round(answer.asked - self.began, 1), answer.status) for answer in bad][:60],
            "Gateway not ready (second, for seconds)": self.gateway.finish(),
            "supervisor closed (second, for seconds)": self.supervisor.finish(),
            "each account's first answer at second": sorted(first.items(), key=lambda row: row[1])})
        table.cell(f"{name}: every account has served within two minutes of ready", set(first) == set(SLOTS),
                   f"last one at second {max(first.values(), default=None)}, missing {sorted(set(SLOTS) - set(first))}")


def normal_service(pool, table, name, bearer, minutes):
    """Ordinary requests, two in three seconds, and nobody signs in or out."""
    switch = pool.store.folder / "status-asks"
    for what, length, begin in (
            ("nothing due", minutes[0], lambda: None),
            ("all accounts due to be read again, as every 45 minutes", minutes[1], lambda: pool.age(46)),
            ("the worker's status asks 1Password at every look", minutes[2], switch.touch)):
        begin()
        gateway_closed = Closings(lambda: pool.readyz() == 200, 0.2)
        supervisor_closed = Closings((pool.task / "ready").exists, 0.1)
        began, answers = time.time(), []
        while time.time() < began + length * 60:
            answers.append(Answer(("claude", "codex")[len(answers) % 2], bearer))
            time.sleep(max(0, began + 1.5 * len(answers) - time.time()))
        gateway_rows, supervisor_rows = gateway_closed.finish(), supervisor_closed.finish()
        for answer in answers:
            answer.join(timeout=60)
        bad = [answer for answer in answers if not answer.complete]
        good = sorted(answer.waited for answer in answers if answer.complete)
        asked = pool.store.asked(began, began + length * 60)
        table.note(f"FIGURES, {name}: {what}, {length} minutes", {
            "Gateway not ready (second, for seconds)": gateway_rows,
            "supervisor closed (second, for seconds), it stops the pool at 20": supervisor_rows,
            "requests": len(answers), "refused or cut": dict(Counter(
                f"{answer.status} {answer.code}, Retry-After {answer.retry_after}" for answer in bad)),
            "refused at second": [round(answer.asked - began) for answer in bad][:40],
            "first byte s, median and slowest": good and (good[len(good) // 2], good[-1]),
            "store asked": dict(Counter(kind for _, kind, _ in asked)),
            "vault lookups at second": [round(at - began) for at, kind, _ in asked if kind == "vaults"],
            "renewals": len(pool.provider.events("renewal", since=began))})
        # Since D288 a slow store holds nobody up. Before it the pool closed for seconds in the round of all accounts.
        point, never = f"{name}: {what}: never closed, nobody refused", not gateway_rows and not supervisor_rows and not bad
        figures = {"Gateway": gateway_rows, "supervisor": supervisor_rows, "refused": len(bad)}
        table.cell(point, never, figures)
    switch.unlink()


def failed_calls(host, since=0.0):
    path = host / "calls-failed"
    rows = path.read_text().splitlines() if path.exists() else []
    return [row for row in rows if float(row.split(" ", 1)[0]) >= since]


def install(work, host, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    watch_docker(host)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = installer(work, host, approval, 2, 1)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
    return ca, candidate


