"""Take one entry of the list away at a time: what a running pool does, what a start says, and what people notice."""
import json
import secrets
import subprocess
import time
from http.client import HTTPException

import gateway_cases
import guide
import inside_calls
import lab
import locked
from build import run
from cases import clean, finish
from pool import CONTROL, reader, shell, spoken

# Which half of the list this machine takes. The assembler fills it in.
PART = "PART"
ENTRIES = {"without-1": (("ipify", 150), ("database", 240)), "without-2": (("1password", 200), ("sign-in", 60), ("dns", 150))}


class Look:
    """One short line whenever something a person could notice changes."""

    def __init__(self, pool, mail, key):
        self.pool, self.mail, self.key = pool, mail, key
        self.last, self.began = {}, time.monotonic()
        self.messages = len(mail.texts())

    def member(self):
        try:
            status, _, body = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(self.key), timeout=8)
            if status == 200:
                return "answer"
            code = json.loads(body).get("error", {}).get("code") if body[:1] == b"{" else None
            return f"{status} {code if isinstance(code, str) and len(code) < 40 else ''}".strip()
        except (OSError, HTTPException, ValueError, AttributeError) as error:
            return "no answer, " + type(error).__name__

    def report(self):
        result = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", self.pool.task / "pools-health"],
                                cwd=self.pool.release, capture_output=True, text=True, timeout=10, check=False)
        try:
            value = json.loads(result.stdout)
        except ValueError:
            return "none"
        store = value.get("secretStore")
        return f"{value.get('status')}, store {store.get('state') if isinstance(store, dict) else store}"

    def step(self):
        ended = self.pool.child.poll()
        now = {
            "a member's request": self.member() if ended is None else "no answer, the pool is down",
            "writer_report": self.report(),
            "the supervisor": "runs" if ended is None else f"ended with {ended}",
            "control.json": f"{(record := json.loads(CONTROL.read_bytes()))['state']}, replacements {record['launchOrdinal']}",
        }
        at = round(time.monotonic() - self.began)
        for name, value in now.items():
            if self.last.get(name) != value:
                print(f"  {at:4}s {name}: {value}", flush=True)
        for line in self.pool.news():
            print(f"  {at:4}s the start's terminal: {line}")
        kinds = self.mail.kinds()
        for kind in kinds[self.messages:]:
            print(f"  {at:4}s message from the outside reader: {kind}")
        self.messages = len(kinds)
        self.last = now
        return now

    def through(self, seconds, *, until=None):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            now = self.step()
            if until and until(now):
                return True
            time.sleep(3)
        return False


def serving(now):
    return now["a member's request"] == "answer"


def down(now):
    return now["the supervisor"] != "runs"


def running(wall, pool, mail, cluster, entry, seconds):
    """The entry goes while the pool serves, and comes back."""
    pool.recover()
    locked.turn_again(pool, cluster, 120)
    key = inside_calls.signed_in_key(pool.host)
    look = Look(pool, mail, key)
    pool.news()
    print("WHILE RUNNING without", entry, flush=True)
    assert look.through(30, until=serving)
    with wall.without(entry):
        gone = look.through(seconds, until=down)
        sign_in = new_sign_in()
        print("  a new sign-in meanwhile:", sign_in)
    print("  the entry is back", flush=True)
    if gone or down(look.step()):
        look.through(60)
        pool.by_hand()
        pool.start()
        print("  needed a person and a new start")
        return
    back = time.monotonic()
    assert look.through(300, until=serving), "The pool did not serve again after the entry came back"
    print("  serves again by itself, seconds after the entry came back", round(time.monotonic() - back))
    look.through(20)


def new_sign_in():
    """The first request of `pools login`, as a member's computer sends it."""
    try:
        status, _, body = inside_calls.request("/access/v1/device/start", b"{}", {"content-type": "application/json"}, timeout=30)
        code = json.loads(body).get("error") if status != 200 else None
        return f"{status} {code if isinstance(code, str) else ''}".strip()
    except (OSError, HTTPException, ValueError, AttributeError) as error:
        return "no answer, " + type(error).__name__


def starting(wall, pool, entry, seconds=460):
    """A start while the entry is missing. The person at the terminal sees these lines."""
    if pool.child.poll() is None:
        pool.stop()
    print("AT A START without", entry, flush=True)
    began = time.monotonic()
    with wall.without(entry):
        pool.begin("--sampling-inputs")
        ready = pool.task / "ready"
        while pool.child.poll() is None and not (ready.is_file() and ready.read_text().strip()):
            for line in pool.news():
                print(f"  {round(time.monotonic() - began):4}s {line}", flush=True)
            assert time.monotonic() - began < seconds, "The start neither ended nor got ready"
            time.sleep(1)
        after = round(time.monotonic() - began)
        for line in pool.news():
            print(f"  {after:4}s {line}")
        result = pool.child.poll()
        print("  the pool started all the same" if result is None else f"  the start gave up with {result} after seconds {after}")
    if result is None:
        pool.end()
        pool.forget()
    else:
        clean(pool.release)
        pool.forget()
    return result


def registry(wall, pool, failures):
    with pool.step(failures, "without the registry"), wall.without("registry"):
        pool.start()
        print("AT A START without registry: the pool starts from images that are already here")
        result = shell(guide.CONSOLE, name="console", timeout=300)
        print("  the console's first start: exit", result.returncode, spoken(result.stdout + result.stderr))
        began = time.monotonic()
        result = shell(f'cd "{pool.release}"\n' + guide.PULL, name="pull", timeout=300)
        print("  pull: exit", result.returncode, "after seconds", round(time.monotonic() - began))


def webhook(wall, pool, mail, cluster, failures):
    with pool.step(failures, "without the webhook"):
        pool.recover()
        known = len(mail.texts())
        with wall.without("webhook"):
            locked.replaced_quietly(pool, cluster)
            time.sleep(45)
            assert len(mail.texts()) == known
            said = run("journalctl", "--unit", "managed-pool-reader", "--no-pager", "--output", "cat", "--lines", "4").splitlines()
            print("WHILE RUNNING without webhook. The reader's own journal:", [line for line in said if line.startswith("The ")])
        lab.wait(lambda: len(mail.texts()) > known, 120, "The held message never arrived")
        print("  the message arrived once the entry was back:", mail.kinds()[known:])


def heartbeat(wall, pool, mail, failures):
    with pool.step(failures, "without the heartbeat address"):
        pool.recover()
        lab.wait(lambda: mail.beats() > 0, 70, "No heartbeat at all")
        with wall.without("heartbeat"):
            time.sleep(5)
            before, texts = mail.beats(), len(mail.texts())
            time.sleep(130)
            print("WHILE RUNNING without heartbeat: beats in 130 seconds", mail.beats() - before, "messages",
                  len(mail.texts()) - texts, "so only the heartbeat service itself can raise the alarm")
            assert mail.beats() == before


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures = []
    wall = lab.Firewall()
    wall.close()
    traffic = lab.Traffic()
    with locked.watching(traffic), locked.site(work, install, node_trust, host, wall, traffic) as (pool, candidate, cluster, identity):
        mail = reader(pool, "private-" + secrets.token_hex(12))
        locked.first(pool, candidate, identity)
        pool.stop()

        if PART == "without-1":
            registry(wall, pool, failures)
        for entry, seconds in ENTRIES[PART]:
            with pool.step(failures, f"running without {entry}"):
                running(wall, pool, mail, cluster, entry, seconds)
            with pool.step(failures, f"start without {entry}"):
                pool.recover()
                starting(wall, pool, entry)
        if PART == "without-1":
            webhook(wall, pool, mail, cluster, failures)
        else:
            heartbeat(wall, pool, mail, failures)
        if pool.child.poll() is None:
            pool.stop()
        traffic.report("of the whole job")
    finish(failures)
