"""Report a dead, blocked, unhealthy or recovered pool from the host to one webhook."""
import sys

if sys.version_info < (3, 10):
    sys.exit("The managed pool host requires Python 3.10 or newer.")

import argparse
from dataclasses import replace
import fcntl
import getpass
import http.client
from itertools import zip_longest
import json
import os
from pathlib import Path
import secrets
import selectors
import signal
import socket
import stat
import subprocess
from threading import Event
import time
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from managed import host_control, host_store, reader_rules as rules, signals
from managed.task_files import UID
from supervise import unique_fields

ROOT = Path("/var/lib/managed-pool-reader")
BOOT = Path("/proc/sys/kernel/random/boot_id")
POLL_SECONDS = 5
SEND_SECONDS = 10
NEXT_ADDRESS_SECONDS = 0.5
HEARTBEAT_SECONDS = 60
RETRY_SECONDS = 60
# An off-host check must notice when messages no longer get out.
UNSENT_SECONDS = 600
QUEUE = 100
BROKEN = (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, RuntimeError)


def address(text):
    """Accept HTTPS, or plain HTTP on this host only."""
    url = urlsplit(text)
    if (not text.isascii() or not text.isprintable() or " " in text or len(text) > 2048
            or url.scheme not in ("https", "http") or not url.hostname or url.username is not None or url.fragment
            or (url.scheme == "http" and url.hostname not in ("127.0.0.1", "localhost")) or url.port == 0):
        raise ValueError
    return text


def connect(endpoint, timeout, _source=None):
    """Connect to whichever address of a name answers first, trying IPv6 and IPv4 in turn.

    A firewall may swallow packets, so the next address does not wait for the last one to fail.
    """
    families = {}
    for family, _, _, _, where in socket.getaddrinfo(*endpoint, type=socket.SOCK_STREAM):
        families.setdefault(family, []).append((family, where))
    waiting = [one for turn in zip_longest(*families.values()) for one in turn if one]
    with selectors.DefaultSelector() as trying:
        while waiting or trying.get_map():
            if waiting:
                family, where = waiting.pop(0)
                try:
                    attempt = socket.socket(family, socket.SOCK_STREAM)
                    attempt.setblocking(False)
                    attempt.connect(where)
                except BlockingIOError:
                    pass
                except OSError:
                    continue
                trying.register(attempt, selectors.EVENT_WRITE)
            ready = trying.select(NEXT_ADDRESS_SECONDS if waiting else timeout)
            if not ready and not waiting:
                break
            for key, _ in ready:
                trying.unregister(key.fileobj)
                if key.fileobj.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR) == 0:
                    key.fileobj.settimeout(timeout)
                    return key.fileobj
    raise OSError


def send():
    """Child process. The address arrives on stdin, so no process list or log can show it."""
    target, body = json.loads(sys.stdin.buffer.read())
    url = urlsplit(address(target))
    kind = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    connection = kind(url.hostname, url.port, timeout=SEND_SECONDS)
    # Only the way to the host changes. The certificate is still checked against its name.
    connection._create_connection = connect
    path = (url.path or "/") + ("?" + url.query if url.query else "")
    # Redirects are refused. They would hand the message to another address.
    if body is None:
        connection.request("GET", path)
    else:
        connection.request("POST", path, json.dumps(body), {"Content-Type": "application/json"})
    return 0 if 200 <= connection.getresponse().status < 300 else 1


def request(target, body=None):
    # Socket timeouts do not cover name lookups or a reply that trickles in.
    # Killing a child does, so a bad destination cannot hold up the reader.
    environment = {key: os.environ[key] for key in ("PATH", "SSL_CERT_FILE", "SSL_CERT_DIR") if key in os.environ}
    try:
        return subprocess.run([sys.executable, "-IBS", str(HERE / "outside_reader.py"), "send"],
                              input=json.dumps([target, body]).encode(), env=environment, timeout=SEND_SECONDS,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def private_root(*, create=False):
    if ROOT.parent.resolve(strict=True) != ROOT.parent:
        raise ValueError
    if create:
        ROOT.mkdir(mode=0o700, exist_ok=True)
    info = ROOT.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != host_control.ADMIN or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError


def load(name):
    with os.fdopen(os.open(ROOT / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        host_control.private_file(source.fileno())
        return json.loads(source.read(signals.MAX_BYTES), object_pairs_hook=unique_fields)


def save(name, value):
    temporary = ROOT / f".{name}-{secrets.token_hex(12)}"
    try:
        with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "w") as out:
            json.dump(value, out)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, ROOT / name)
        directory = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        temporary.unlink(missing_ok=True)


def remembered():
    """What was already said. Without it the reader repeats an open problem once."""
    try:
        # `remind` is stored only while a wait is open. An earlier reader refuses the key.
        state = {"remind": None, **load("state.json")}
        fresh = rules.Rules().state
        down, queue, names = state["down"], state["queue"], state["open"]
        if (state.keys() != fresh.keys() or state["version"] != 1 or state["reported"] not in ("", "problem", "outage")
                or type(down) is not list or not all(
                    type(item) is list and len(item) == 2 and item[0] in rules.SENTENCES for item in down)
                or any(state[key] is not None and type(state[key]) is not int for key in ("recovered", "remind"))
                or type(names) is not list or not set(names) <= rules.SENTENCES.keys()
                or type(queue) is not list or not all(type(text) is str for text in queue)):
            raise ValueError
        return state
    except FileNotFoundError:
        return None
    except BROKEN:
        print("The reader's own record was unusable. Starting without it.", file=sys.stderr, flush=True)
        return None


def left_out():
    """Which accounts out because of paid use were already said. In a file of its own, which an earlier reader ignores."""
    try:
        names = load("left-out.json")
        if type(names) is not list or not all(
                type(name) is str and name.split()[:1] and name.split()[0] in rules.SENTENCES for name in names):
            raise ValueError
        return names
    except FileNotFoundError:
        return []
    except BROKEN:
        print("The reader's record of accounts left out was unusable. Starting without it.", file=sys.stderr, flush=True)
        return []


class Reader:
    def __init__(self, settings, state=None):
        self.webhook, self.heartbeat = settings["webhook"], settings["heartbeat"]
        self.rules = rules.Rules(state, left_out())
        self.saved = json.dumps(state)
        self.saved_out = list(self.rules.out)
        self.last = {}
        self.said = set()
        self.delay = POLL_SECONDS
        self.retry = self.beat = 0.0
        self.unsent = None

    def once(self, name, failed, text):
        """Print a failure of the reader itself when it starts, not on every attempt."""
        if failed and name not in self.said:
            print(text, file=sys.stderr, flush=True)
        (self.said.add if failed else self.said.discard)(name)

    def reading(self, folder, role, leaf, flags):
        """The newest valid sample. An unreadable file simply gets older."""
        try:
            value = json.loads(signals._read_private(folder / (role + "-health"), leaf + ".json", UID[role]),
                               object_pairs_hook=unique_fields)
            now = time.time_ns() // 1_000_000
            if type(value["checkedAt"]) is int and value["checkedAt"] <= now and all(
                    type(value[flag]) is bool for flag in flags):
                self.last[folder, leaf] = value
        except BROKEN:
            pass
        return self.last.get((folder, leaf))

    def problems(self, view, snapshot, task, front):
        found = {"unrecorded"} if snapshot["publicationFailed"] else set()
        if rules.losing(snapshot, time.time_ns() // 1_000_000):
            found.add("losing")
        since = max(view.ready, self.rules.awake)
        # A reported account stays reported while nobody can say how it is.
        reported = {"renewal"} & set(self.rules.state["open"])
        if (task or {}).get("runSequence") != view.run:
            return {"problems": found | reported | {"unfound"}, "judged": True}
        folder = Path(task["task"])
        self.last = {key: value for key, value in self.last.items() if key[0] == folder}
        watch = self.reading(folder, "watch", "watch", ("healthy", "deliveryFailed"))
        audit = self.reading(folder, "pools", "audit", ("healthy",))
        usage = self.reading(folder, "pools", "usage", ("expiredPending",))
        now = time.time_ns() // 1_000_000

        def old(value, limit):
            return now - max(since, value["checkedAt"] if value else 0) > limit

        def current(value):
            return value is not None and value["checkedAt"] >= view.ready

        # After a start Watch needs a capture and its next minute check before it can look healthy.
        judged = watch is not None and watch["checkedAt"] - view.ready >= rules.WATCH_MS
        if old(watch, rules.WATCH_MS):
            found.add("watch_silent")
        elif current(watch):
            if judged and not watch["healthy"]:
                found.add("unhealthy")
            if watch["deliveryFailed"]:
                found.add("undelivered")
        if old(audit, rules.WRITER_MS) or old(usage, rules.WRITER_MS):
            found.add("writer_silent")
        if current(audit) and not audit["healthy"]:
            found.add("audit")
        if current(usage) and usage["expiredPending"]:
            found.add("usage")
        report, _ = signals.check_writer(folder / "pools-health", expected_uid=UID["pools"], now_ms=now)
        late = report.get("renewals")
        out = any(row["reason"] in rules.GONE for row in late or ())
        soon = any(row["reason"] not in rules.GONE and row["until"] - now <= rules.RENEWAL_MS for row in late or ())
        if reported and (out or soon):
            self.rules.still_reported()
        if (late is None and reported and now - since > rules.UNLISTED_MS
                and (report.get("inventoryEvidence") or {}).get("state") == "available"
                and not (folder / "pools-health/operator.json.renewals").exists()):
            # A writer from before the list. Nothing would ever end that report.
            self.rules.state["open"].remove("renewal")
        elif late is None or out:
            # Nobody can say, or it is out, which Watch reports. Neither is good news.
            found |= reported
        if soon:
            found.add("renewal")
        if task["gateway"] and rules.gateway_down(front, snapshot, now, since):
            found.add("gateway")
        told = self.left(report.get("leftOut"))
        pages = report.get("usagePages")
        # ChatGPT's silent pages are in a list of their own. An older writer has none.
        answers = report.get("answers")
        unsure = answers is None and (folder / "pools-health/operator.json.answers").exists()
        if pages is not None:
            pages = [*pages, *(row for row in answers or () if "since" in row)]
        if told and pages is not None:
            if any(now - row["since"] >= rules.PAGE_MS for row in pages if row["answered"]):
                told["left"] |= {"page"}
            elif not unsure and all(row["answered"] for row in pages):
                # After a restart a page can still wait for its first answer. That ends no silence.
                told["back"] |= {"page"}
        return {"problems": found, "judged": judged, **told}

    def left(self, report):
        """What the writer says is left out because of paid use. An account that merely can't be read is not back."""
        if report is None:
            return {}
        order = report["order"]
        # After a change of the accounts file a place can be another account's. Forget those, and say what is out now.
        self.rules.out = [name for name in self.rules.out if not name.startswith("account ") or name.endswith(" " + order)]
        read = {f"account {row['position']} {order}" for row in report["read"]}
        serving = {f"unserved_{row['provider']}" for row in report["read"] if row["left"]}
        return {"left": frozenset([*(f"account {row['position']} {order}" for row in report["accounts"]),
                                   *(f"unserved_{name}" for name in report["unserved"])]),
                "back": frozenset(read | serving)}

    def view(self):
        try:
            control, snapshot, task, front = host_store.evidence()
            view = rules.host(control, snapshot, time.time_ns() // 1_000_000)
            if view.down == "secret_store" and (task or {}).get("runSequence") == view.run:
                report, _ = signals.check_writer(Path(task["task"]) / "pools-health", expected_uid=UID["pools"],
                                                 now_ms=time.time_ns() // 1_000_000)
                store = (report.get("secretStore") or {}).get("state")
                return replace(view, store={"not_understood": "_unclear", "not_understood_limited": "_unclear_limited"}
                               .get(store, ""))
            if view.ready is None:
                return view
            seen = self.problems(view, snapshot, task, front)
            return replace(view, **{**seen, "problems": frozenset(seen["problems"])})
        except FileNotFoundError:
            # Nothing was ever started here, unless a trace of it is left.
            started = self.rules.state["recovered"] is not None or (host_control.ROOT / host_control.CONTROL).exists()
            return rules.View(down="unreadable" if started else None)
        except BROKEN:
            return rules.View(down="unreadable")

    def look(self, boot):
        now = time.time_ns() // 1_000_000
        self.rules.look(now)
        stamp = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(now / 1000))
        for text in self.rules.step(self.view(), now, boot):
            print(text, flush=True)
            self.rules.state["queue"].append(f"{stamp} {text}")
        # Months without a working destination must not fill the disk.
        del self.rules.state["queue"][:-QUEUE]
        self.remember()

    def remember(self):
        kept = {key: value for key, value in self.rules.state.items() if key != "remind" or value is not None}
        data = json.dumps(kept)
        if data != self.saved:
            try:
                save("state.json", kept)
                self.saved = data
            except OSError:
                pass
        # After the queue: a crash in between repeats a message and never loses one.
        if data == self.saved and self.rules.out != self.saved_out:
            try:
                save("left-out.json", self.rules.out)
                self.saved_out = list(self.rules.out)
            except OSError:
                pass
        self.once("state", data != self.saved or self.rules.out != self.saved_out,
                  "The reader cannot save its own record. A restart may repeat a message.")

    def deliver(self):
        queue, now = self.rules.state["queue"], time.monotonic()
        if queue and now >= self.retry:
            if request(self.webhook, {"text": queue[0]}):
                del queue[0]
                self.delay, self.unsent = POLL_SECONDS, None
                self.remember()
            else:
                self.unsent = now if self.unsent is None else self.unsent
                self.retry = time.monotonic() + self.delay
                self.delay = min(RETRY_SECONDS, 2 * self.delay)
            self.once("webhook", self.unsent is not None, "The webhook accepted no message. Messages stay queued.")
        if self.heartbeat and now >= self.beat and (self.unsent is None or now - self.unsent < UNSENT_SECONDS):
            self.beat = now + HEARTBEAT_SECONDS
            self.once("heartbeat", not request(self.heartbeat), "The heartbeat address did not answer.")


def setup():
    def ask(label):
        return (getpass.getpass(label) if sys.stdin.isatty() else sys.stdin.readline()).strip()

    try:
        webhook = address(ask("Webhook address (hidden): "))
        heartbeat = ask("Off-host heartbeat address (hidden, empty for none): ")
        heartbeat = address(heartbeat) if heartbeat else None
    except ValueError:
        sys.exit("Give one HTTPS address per line. Nothing was saved.")
    if not request(webhook, {"text": "Test message from the managed pool's outside reader."}):
        sys.exit("The webhook did not accept a test message. Nothing was saved.")
    if heartbeat and not request(heartbeat):
        sys.exit("The heartbeat address did not answer. Nothing was saved.")
    private_root(create=True)
    save("settings.json", {"webhook": webhook, "heartbeat": heartbeat})
    print("Test message accepted. Addresses saved for root only. Restart the reader to use them.")


def run():
    private_root()
    settings = load("settings.json")
    address(settings["webhook"])
    if settings["heartbeat"] is not None:
        address(settings["heartbeat"])
    with open(os.open(ROOT / "lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)) as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("Another outside reader is running.")
        for leftover in ROOT.glob(".*.json-*"):
            leftover.unlink(missing_ok=True)
        reader = Reader(settings, remembered())
        boot = BOOT.read_text(encoding="ascii").strip()
        # Finish a send in progress before stopping. Otherwise its message is repeated.
        stopping = Event()
        for name in (signal.SIGTERM, signal.SIGINT):
            signal.signal(name, lambda *_: stopping.set())
        print("Outside reader started.", flush=True)
        while not stopping.is_set():
            reader.look(boot)
            reader.deliver()
            stopping.wait(POLL_SECONDS)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("setup", "run", "send"),
                        help="setup asks for the addresses, run reports until stopped, send is internal")
    action = parser.parse_args().action
    try:
        if action != "send" and os.geteuid() != host_control.ADMIN:
            sys.exit("Run the outside reader as root on the pool's host.")
        sys.exit({"setup": setup, "run": run, "send": send}[action]())
    except (*BROKEN, http.client.HTTPException):
        # An exception's own text could hold an address.
        sys.exit("The outside reader cannot start. Run setup as root, then check its private folder.")
