"""Two Claude accounts whose usage page refuses for hours. Everything is made up."""
from contextlib import contextmanager
import json
import subprocess
import time

import database
import fixtures
import gateway
import inside_calls
import observe
import routes
import seats
from cases import case, finish, open_front, wait_ready

SLOTS = seats.SLOTS
# Written in by prepare.py, since the tests run in an environment of their own.
MODE = "@MODE@"
# Minutes: the page falls silent, a five-hour limit ends, extra usage is switched on at a2, the page answers for a
# moment and the pool restarts, the page is silent again, the pool restarts once more without an answer, the end.
PLAN = {"long": dict(silent=10, session=130, extra=235, opens=255, again=262, blind=290, end=300, pause=12),
        "middle": dict(silent=10, session=60, extra=100, opens=112, again=119, blind=137, end=144, pause=8),
        "quick": dict(silent=4, session=14, extra=22, opens=27, again=30, blind=36, end=42, pause=5),
        "before": dict(end=75, pause=12)}[MODE]


def start(provider):
    now = time.time() * 1000
    for index, slot in enumerate(SLOTS):
        provider.put(f"claude-{slot}.json", json.dumps({
            "session": 30, "sessionEnd": now + (PLAN.get("session", 180) + index * 7) * 60_000,
            "week": 20 + index, "weekEnd": now + 80 * 3_600_000, "fable": 10}))
        (provider.state / f"claude-{slot}.json").chmod(0o666)


def control(provider, *, refuse, extra=()):
    provider.put("control.json", json.dumps({"refuse": refuse, "extra": list(extra), "cost": 0.05}))


def pages(release, task):
    found = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                           cwd=release, capture_output=True, timeout=10, check=False)
    said = json.loads(found.stdout)
    return {"usagePages": said.get("usagePages"), "leftOut": (said.get("leftOut") or {}).get("accounts"),
            "accountsOut": said.get("accountsOut"), "checked": said["usageShape"]["checked"], "codes": said["usageShape"]["codes"]}


def captures(cluster, since):
    """Stored minutes from here on: how many, how many without any account, and the longest gap in seconds."""
    row = cluster.admin(f"""SELECT json_build_object('all', count(*), 'lost', count(*) FILTER (WHERE payload::jsonb ? 'unavailable'),
        'gap', coalesce(max(at_ms - before), 0) / 1000) FROM (SELECT at_ms, payload, lag(at_ms) OVER (ORDER BY at_ms) AS before
        FROM public.watch_readings WHERE at_ms >= {int(since * 1000)}) AS minutes;""", db="managed")
    return json.loads(row)


# A member's key lasts 15 minutes. A client gets the next one before that, and the one before stays good meanwhile.
KEY_SECONDS = 600


class HarnessFault(Exception):
    """This script did something wrong. It says nothing about the pool."""


class Load:
    """One request every few seconds, for two models in turn. A line every ten minutes, one a minute on what the proxy
    shows, and one for every caller who was refused."""

    def __init__(self, provider, host, project, began):
        self.provider, self.host, self.project, self.began = provider, host, project, began
        self.number, self.rows, self.failed, self.looked = 0, [], [], None
        self.sign_in()

    def sign_in(self):
        self.key, self.signed = inside_calls.signed_in_key(self.host), time.monotonic()
        print("SIGNED IN at minute", round(self.minutes(), 1), flush=True)

    def look(self):
        if self.looked is None or time.monotonic() - self.looked >= 60:
            self.looked = time.monotonic()
            print("SHOWN minute", round(self.minutes(), 1), json.dumps(seats.shown(self.project)), flush=True)

    def answers(self, before, seconds=240):
        """Until the made-up page has given both accounts an answer since then. Without that a step shows only the silence."""
        end = time.monotonic() + seconds
        while any(self.provider.count("page-answered", slot) == before[slot] for slot in SLOTS):
            if time.monotonic() > end:
                print("SHOWN", json.dumps(seats.shown(self.project)), json.dumps(self.provider.seen("page-refused")), flush=True)
                raise AssertionError
            time.sleep(1)
        print("THE PAGE HAS ANSWERED both accounts at minute", round(self.minutes(), 1), flush=True)

    def minutes(self):
        return (time.monotonic() - self.began) / 60

    def until(self, minute, name):
        block, line = [], self.minutes()
        while self.minutes() < minute:
            if time.monotonic() - self.signed >= KEY_SECONDS:
                self.sign_in()
            self.look()
            self.number += 1
            row = seats.ask(self.provider, self.key, seats.FABLE if self.number % 4 == 0 else seats.OPUS)
            if row["status"] == 401:
                print("HARNESS FAULT: the member's key ran out at minute", round(self.minutes(), 1), row["code"], flush=True)
                raise HarnessFault
            block.append(row["status"])
            if row["status"] != 200:
                self.failed.append((round(self.minutes(), 1), row["status"], row["wait"], row["code"], name))
                print("REFUSED minute", round(self.minutes(), 1), row["status"], row["code"], "wait", row["wait"],
                      "asked", json.dumps(row["asked"]), flush=True)
            if self.minutes() - line >= 10 or self.minutes() >= minute:
                self.tell(name, block)
                self.rows += block
                block, line = [], self.minutes()
            time.sleep(PLAN["pause"])
        self.rows += block

    def tell(self, name, block):
        seen = {kind: self.provider.seen(kind) for kind in ("page-answered", "page-refused", "empty", "paid", "renewed", "served")}
        print("MINUTE", round(self.minutes()), "|", name, "|", block.count(200), "of", len(block), "served |", json.dumps(seen), flush=True)


def exercise(work, host, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(host, ca)
    earlier, later_one = json.loads((work / "approved.json").read_bytes())
    old = install(work, host, earlier, 1, 1)
    new = install(work, host, later_one, 2, 2)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in new.images}))
    failures = []
    with database.provision(host, new.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        seats.configure(host)
        path = host / "inputs/egress.json"
        egress = json.loads(path.read_bytes())
        egress["hosts"] = ["api.anthropic.com", "platform.claude.com"]
        path.write_text(json.dumps(egress, separators=(",", ":")) + "\n")
        provider = seats.Provider(host / "engine/state")
        start(provider)
        control(provider, refuse=False)
        task = tasks / "initial"
        with supervise(host, new.directory, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            observe.verify(project, new.images, task, 2, host / "engine", False)
            seats.declare(host, new.directory, project)
            print("LIMITS the proxy sees", json.dumps(seats.windows(project)))
            check(project, new.images, directory_only=True)

        @contextmanager
        def pool(release, name):
            place = tasks / name
            with supervise(host, release.directory, place, "--sampling-inputs", supervised_front=True) as (child, log):
                project, token = wait_ready(child, place, log)
                open_front(project, child, token)
                yield child, place, project
                assert child.poll() is None, "The pool ended by itself"

        if MODE == "before":
            before(failures, old, host, provider, pool, cluster)
        else:
            after(failures, new, host, provider, pool, cluster)
    finish(failures)


def before(failures, old, host, provider, pool, cluster):
    release = old.directory
    with case(failures, "the release before, under a page that answers 30 times an hour", release=release), pool(old, "earlier") as (child, task, project):
        load = Load(provider, host, project, time.monotonic())
        load.until(25, "the first 25 minutes")
        first = load.rows.count(200) / len(load.rows)
        load.until(60, "until the hour")
        so_far = len(load.rows)
        load.until(PLAN["end"], "the last quarter")
        last = load.rows[so_far:]
        print("THE RELEASE BEFORE | first 25 minutes", round(first, 3), "| last 15 minutes", last.count(200), "of", len(last),
              "| refused at", load.failed[:3])
        assert first > 0.95 and last.count(200) == 0, "This is not what was expected of the release before"


def after(failures, new, host, provider, pool, cluster):
    release = new.directory
    began = time.monotonic()
    with case(failures, "1: silent page, renewal, the end of five hours, extra usage", release=release), pool(new, "silent") as (child, task, project):
        since = time.time()
        load = Load(provider, host, project, began)
        load.until(PLAN["silent"], "the page answers")
        control(provider, refuse=True)
        load.until(PLAN["session"] + 12, "silent, over the end of both sessions")
        assert all(json.loads((provider.state / f"claude-{slot}.json").read_text()).get("ended", 0) >= 1 for slot in SLOTS)
        load.until(PLAN["extra"], "silent")
        print("REPORT |", json.dumps(pages(release, task)))
        assert not load.failed or len(load.failed) <= sum(provider.seen("renewed").values()), load.failed
        assert min(provider.seen("renewed").values()) >= 1, "No sign-in was renewed"
        assert provider.seen("empty") == {slot: 0 for slot in SLOTS} == provider.seen("paid")
        found = pages(release, task)
        if MODE in ("long", "middle"):
            assert [row["answered"] for row in found["usagePages"]] == [True, True], "Nobody is told of the silence"
        assert found["leftOut"] == [] and found["accountsOut"] == []

        served = provider.count("served", "a2")
        control(provider, refuse=True, extra=["a2"])
        load.until(PLAN["opens"], "extra usage is on at a2")
        more = provider.count("served", "a2") - served
        found = pages(release, task)
        print("EXTRA USAGE | a2 served", more, "more, paid", provider.seen("paid"), "|", json.dumps(found))
        assert more <= 2 and provider.seen("paid") == {slot: 0 for slot in SLOTS}
        assert [(row["position"], row["reason"]) for row in found["leftOut"]] == [(2, "extra_usage_enabled")]
        stored = captures(cluster, since + 120)
        print("CAPTURES |", json.dumps(stored))
        assert stored["lost"] == 0 and stored["gap"] < 130, "Watch lost a minute"
        asked = {kind: provider.seen(kind) for kind in ("page-answered", "page-refused")}
        print("QUESTIONS |", json.dumps(asked), "in minutes", round(load.minutes()))
        assert all(asked["page-answered"][slot] + asked["page-refused"][slot] <= 12 + 3 * load.minutes() / 60 for slot in SLOTS)
    # From here on the page answers, also if step 1 ended early. The proxy asks it as soon as it starts.
    control(provider, refuse=False)
    before = provider.seen("page-answered")
    with case(failures, "2: a restart while the page answers, and silence after it", release=release), pool(new, "again") as (child, task, project):
        load = Load(provider, host, project, began)
        # Whatever step 1 did: the page has to answer after this start, or the step shows nothing.
        load.answers(before)
        load.until(max(PLAN["again"], load.minutes() + 2), "after the restart")
        control(provider, refuse=True)
        load.until(PLAN["blind"], "silent again")
        assert len(load.failed) <= 2 + sum(provider.seen("renewed").values()), load.failed
        gateway.sample(release, task, time.time_ns() // 1_000_000)
    # What the second step of this work closes. Shown, not hidden: nothing is known after a restart, and the page is silent.
    with case(failures, "3: a restart while the page is silent", release=release), pool(new, "blind") as (child, task, project):
        load = Load(provider, host, project, began)
        load.until(max(PLAN["end"], load.minutes() + 5), "a restart without an answer")
        found = pages(release, task)
        print("A RESTART IN THE SILENCE |", load.rows.count(200), "of", len(load.rows), "served |", json.dumps(found))
        assert 200 not in load.rows and [row["answered"] for row in found["usagePages"]] == [False, False]
        assert child.poll() is None, "The pool did not stay up"
