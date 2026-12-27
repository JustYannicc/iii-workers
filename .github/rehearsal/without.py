"""Take one entry of the list away at a time: what a running pool does, what a start says, and what people notice."""
from contextlib import contextmanager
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
# "today": the pool stops for good when the office route or the address check is away.
# "after-fix": it closes, waits, says so once, and serves again by itself.
EXPECT = "EXPECT"
ROUTE = "office-route"
ENTRIES = {"without-1": ((ROUTE, 180), ("ipify", 180), ("database", 240)),
           "without-2": (("1password", 200), ("sign-in", 60), ("dns", 150))}
# Entry -> what a running pool does today, and after the fix. None: write down what happens, nobody has promised anything.
RUNNING = {ROUTE: ("stops", "waits"), "ipify": ("stops", "waits"), "database": ("replaced", "replaced"),
           "1password": ("serves", "serves"), "sign-in": ("serves", "serves"), "dns": (None, None)}
# Name lookups again, with names that stand in the host's own list. The second row is a control: with the address check
# answered as well, whatever still goes wrong comes from something else.
FIXED = {"dns, but the database is in the host's list": ("database",),
         "dns, but the database and the address check are in the host's list": ("database", "ipify")}
# What the outside reader calls the wait, about a minute after the pool closed. A cut line can begin as the one and
# become the other. It is one outage either way, so one message.
WAITS = ("office_route", "address_check")
# Not enforced, only compared: what reading the code says about lookups, today and after the fix. The host's own look
# at the lease cannot find the database's name, so the pool ends at once.
PREDICTED = {"dns": ("stops", "stops"), **dict(zip(FIXED, (("stops", "waits"), ("serves", "serves"))))}
# A start does the same before and after.
STARTS = {ROUTE: False, "ipify": False, "database": False, "1password": False, "sign-in": True, "dns": None}


@contextmanager
def missing(wall, pool, entry):
    """The office route belongs to its stand-in, which reports it as down. Everything else is a rule of the firewall."""
    if entry != ROUTE:
        with wall.without(entry.partition(",")[0]):
            yield
        return
    switch = pool.host / "engine/state/route-away"
    switch.touch()
    switch.chmod(0o444)
    try:
        yield
    finally:
        switch.unlink()


def wanted(entry):
    today, after = RUNNING.get(entry, (None, None))
    return {"today": today, "after-fix": after}[EXPECT]


class Look:
    """One short line whenever something a person could notice changes."""

    def __init__(self, pool, mail, key):
        self.pool, self.mail, self.key = pool, mail, key
        self.last, self.began = {}, time.monotonic()
        self.messages = len(mail.texts())
        self.reopened = 0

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
        def state(name):
            field = value.get(name)
            return field.get("state") if isinstance(field, dict) else field

        return f"{value.get('status')}, store {state('secretStore')}, outside {state('outside')}"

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
            self.reopened += line.startswith("Managed pool ready at")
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


def launches():
    record = json.loads(CONTROL.read_bytes())
    return record["project"], record["launchOrdinal"]


def running(wall, pool, mail, cluster, entry, seconds):
    """The entry goes while the pool serves, and comes back."""
    pool.recover()
    locked.turn_again(pool, cluster, 120)
    look = Look(pool, mail, inside_calls.signed_in_key(pool.host))
    pool.news()
    print("WHILE RUNNING without", entry, "expected", EXPECT, wanted(entry), flush=True)
    assert look.through(30, until=serving)
    before, told, refused = launches(), len(mail.kinds()), []
    clock, logins, began = cluster.admin("SELECT clock_timestamp()").decode().strip(), {}, time.monotonic()

    def watch(now):
        refused.append(not serving(now))
        if entry in ("dns", *FIXED):
            # New connections, by login, that the database accepted since the lookups went away.
            for line in cluster.admin("SELECT usename, max(backend_start - '" + clock + "') FROM pg_stat_activity WHERE usename LIKE 'pool_%' "
                                      "AND backend_start > '" + clock + "' GROUP BY 1").decode().splitlines():
                login, _, at = line.partition("|")
                logins.setdefault(login, []).append(at)
        return down(now)

    with missing(wall, pool, entry):
        gone = look.through(seconds, until=watch)
        if not gone:
            print("  a new sign-in meanwhile:", new_sign_in())
    if entry in ("dns", *FIXED):
        print("  watched for seconds", round(time.monotonic() - began), "new database connections meanwhile, login and latest time",
              {login: at[-1] for login, at in sorted(logins.items())} or "none")
    print("  the entry is back", flush=True)
    said = mail.kinds()[told:]
    if gone or down(look.step()):
        found = "stops"
        look.through(60)
        pool.by_hand()
        pool.start()
        print("  needed a person and a new start")
    else:
        back = time.monotonic()
        assert look.through(300, until=serving), "The pool did not serve again after the entry came back"
        returned = round(time.monotonic() - back)
        # One request of twenty may be refused and the pool still counts as serving. The number is printed.
        share = sum(refused) / len(refused)
        found = "replaced" if launches() != before else "waits" if share > 0.05 else "serves"
        print("  requests while it was away", len(refused), "refused", sum(refused), "admission closed and opened again",
              look.reopened, "times")
        print("  serves again by itself, seconds after the entry came back", returned)
        if found == "waits":
            # Three minutes without a problem and a fresh reading of Watch, then the good news.
            look.through(380, until=lambda _: len(mail.kinds()) > told + len(said))
            later = mail.kinds()[told + len(said):]
            print("  told while waiting", said, "and afterwards", later)
            if wanted(entry) == "waits":
                assert len(said) == 1 and said[0] in WAITS and later == ["cleared"], "Expected one message for the wait and one for its end"
                assert returned <= 60, "The return took too long"
        else:
            look.through(20)
        if entry == "1password" and EXPECT != "today":
            # With records younger than an hour a store that is away or slow must not be noticed at all.
            assert not sum(refused) and not look.reopened, "The pool refused requests or closed while its store was away"
    # Names of kinds and severities only.
    noticed = cluster.admin("SELECT kind, severity, state FROM pool_watch.watch_incidents WHERE opened_at >= extract(epoch FROM '"
                            + clock + "'::timestamptz) * 1000 ORDER BY opened_at", db="managed").decode().split()
    print("  Watch opened by itself meanwhile", noticed or "nothing")
    if entry in PREDICTED:
        predicted = PREDICTED[entry][EXPECT != "today"]
        print("  predicted from the code", predicted, "found", found, "" if found == predicted else "DIFFERENT, not an error of the job")
    print("OUTCOME running without", entry, found, "" if wanted(entry) in (None, found) else "NOT AS EXPECTED")
    assert wanted(entry) in (None, found)


def fixed_database(wall, pool, mail, cluster, image, failures):
    """Can a site keep the database reachable without any lookup? Only written down, except that the way itself works."""
    with pool.step(failures, "names in the host's own list"):
        if pool.child.poll() is None:
            pool.stop()
        with lab.fixed_names("database"), wall.without("dns"):
            print("A container finds the database from the host's list alone:", lab.container_knows(image, "database"))
        lab.host_resolver()
        kept = [line for line in lab.inside("poolhost", "iptables", "--wait", "-S", "DOCKER-USER").splitlines() if "LIST" in line]
        print("The site's rules in DOCKER-USER after a restart of Docker alone:", len(kept))
        wall.close()
        assert lab.container_knows(image, "ipify"), "Containers get no answers from the host's resolver"
        with lab.fixed_names("database"), wall.without("dns"):
            found = lab.container_knows(image, "database")
            print("A container finds it when the host's resolver answers containers too:", found, "and a name outside the list:",
                  lab.container_knows(image, "ipify"))
            assert found
    if "names in the host's own list" in failures:
        return
    for entry, names in FIXED.items():
        with pool.step(failures, "running without " + entry), lab.fixed_names(*names):
            running(wall, pool, mail, cluster, entry, 150)


def reason(body):
    """The gateway's short word for a refusal, never its text."""
    try:
        value = json.loads(body).get("error")
        value = value.get("code") if isinstance(value, dict) else value
        return value if isinstance(value, str) and len(value) < 40 else ""
    except (ValueError, AttributeError):
        return ""


def new_sign_in():
    """The first request of `pools login`, as a member's computer sends it."""
    try:
        status, _, body = inside_calls.request("/access/v1/device/start", b"{}", {"content-type": "application/json"}, timeout=30)
        return f"{status} {reason(body) if status != 200 else ''}".strip()
    except (OSError, HTTPException, ValueError, AttributeError) as error:
        return "no answer, " + type(error).__name__


def starting(wall, pool, entry, seconds=460):
    """A start while the entry is missing. The person at the terminal sees these lines."""
    if pool.child.poll() is None:
        pool.stop()
    print("AT A START without", entry, flush=True)
    began = time.monotonic()
    with missing(wall, pool, entry):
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
    print("OUTCOME start without", entry, "starts" if result is None else "gives up", "" if STARTS[entry] in (None, result is None) else "NOT AS EXPECTED")
    assert STARTS[entry] in (None, result is None)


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


def heartbeat_lines():
    """The reader's own journal. Nobody is sent this line."""
    lines = run("journalctl", "--unit", "managed-pool-reader", "--no-pager", "--output", "cat").splitlines()
    return lines.count("The heartbeat address did not answer.")


def heartbeat(wall, pool, mail, failures):
    with pool.step(failures, "without the heartbeat address"):
        pool.recover()
        # A new one, so that whatever was wrong before is over.
        beats = mail.beats()
        lab.wait(lambda: mail.beats() > beats, 130, "No heartbeat at all")
        known = heartbeat_lines()
        with wall.without("heartbeat"):
            time.sleep(5)
            before, texts = mail.beats(), len(mail.texts())
            time.sleep(130)
            print("WHILE RUNNING without heartbeat: beats in 130 seconds", mail.beats() - before, "messages",
                  len(mail.texts()) - texts, "so only the heartbeat service itself can raise the alarm")
            assert mail.beats() == before
            told = heartbeat_lines() - known
            print("  the reader's own journal says so, times", told)
            assert told == 1


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures = []
    wall = lab.Firewall()
    wall.close()
    traffic = lab.Traffic()
    with locked.watching(traffic), locked.site(work, install, node_trust, host, wall, traffic) as (pool, candidate, cluster):
        mail = reader(pool, "private-" + secrets.token_hex(12))
        locked.first(pool)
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
            fixed_database(wall, pool, mail, cluster, candidate.images["engine"], failures)
        if pool.child.poll() is None:
            pool.stop()
        traffic.report("of the whole job")
    finish(failures)
