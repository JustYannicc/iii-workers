"""Two Claude accounts whose usage page refuses for hours, with Slack and the outside reader on. Everything is made up."""
import json
import time

import captures as regular
import chosen
import gateway
import inside_calls
import members
from cases import case, finish
from members import SECOND, SLOTS, HarnessFault
from pools import prepared

# Minutes: the page falls silent, a five-hour limit ends, extra usage is switched on at the second account, the page
# answers for a moment and the pool restarts, the page is silent again, the pool restarts without an answer, the page
# answers again and the pool restarts, the end.
PLAN = {"long": dict(silent=10, session=130, extra=235, opens=255, again=262, blind=290, end=300, back=308, pause=12),
        "middle": dict(silent=10, session=60, extra=100, opens=112, again=119, blind=137, end=146, back=154, pause=8),
        "quick": dict(silent=4, session=14, extra=22, opens=29, again=32, blind=38, end=47, back=55, pause=5)}.get(chosen.JOB)
# A member's key lasts 15 minutes. A client gets the next one before that, and the one before stays good meanwhile.
KEY_SECONDS = 600


def first(provider):
    for index, slot in enumerate(SLOTS):
        provider.figures(slot, session=30, session_ends=PLAN["session"] + index * 7, week=20 + index, week_ends=80 * 60, fable=10)


def captures(cluster, since):
    """Stored minutes from here on: how many, how many without any account, and the longest gap in seconds."""
    row = cluster.admin(f"""SELECT json_build_object('all', count(*), 'lost', count(*) FILTER (WHERE payload::jsonb ? 'unavailable'),
        'gap', coalesce(max(at_ms - before), 0) / 1000) FROM (SELECT at_ms, payload, lag(at_ms) OVER (ORDER BY at_ms) AS before
        FROM public.watch_readings WHERE at_ms >= {int(since * 1000)}) AS minutes;""", db="managed")
    return json.loads(row)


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
            print("SHOWN minute", round(self.minutes(), 1), json.dumps(members.shown(self.project)), flush=True)

    def answers(self, before, seconds=240):
        """Until the made-up page has given both accounts an answer since then. Without that a step shows only the silence."""
        end = time.monotonic() + seconds
        while any(self.provider.count("page-answered", slot) == before[slot] for slot in SLOTS):
            if time.monotonic() > end:
                print("SHOWN", json.dumps(members.shown(self.project)), json.dumps(self.provider.seen("page-refused")), flush=True)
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
            row = members.ask(self.provider, self.key, members.FABLE if self.number % 4 == 0 else members.OPUS)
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
        seen = {kind: self.provider.seen(kind) for kind in members.KINDS}
        print("MINUTE", round(self.minutes()), "|", name, "|", block.count(200), "of", len(block), "served |", json.dumps(seen), flush=True)


def exercise(*handed):
    failures = []
    with prepared(*handed, first=first) as pools:
        story(failures, pools)
    finish(failures)


def story(failures, pools):
    provider, told, release, host = pools.provider, pools.told, pools.new.directory, pools.host
    began = time.monotonic()
    with case(failures, "1: silent page, renewal, the end of five hours, extra usage", release=release), pools.pool("silent") as (child, task, project):
        since = time.time()
        load = Load(provider, host, project, began)
        load.until(PLAN["silent"], "the page answers")
        provider.page(refuse=True)
        load.until(PLAN["session"] + 12, "silent, over the end of both sessions")
        assert all(provider.ended(slot) >= 1 for slot in SLOTS)
        load.until(PLAN["extra"], "silent")
        print("REPORT |", json.dumps(members.report(release, task)))
        assert not load.failed or len(load.failed) <= sum(provider.seen("renewed").values()), load.failed
        assert min(provider.seen("renewed").values()) >= 1, "No sign-in was renewed"
        assert provider.seen("empty") == {slot: 0 for slot in SLOTS} == provider.seen("paid")
        found = members.report(release, task)
        if chosen.JOB in ("long", "middle"):
            assert [row["answered"] for row in found["usagePages"]] == [True, True], "Nobody is told of the silence"
        assert found["leftOut"] == [] and found["accountsOut"] == []
        # Neither the silent page nor a session that ends as planned nor a renewal is worth a word.
        told.exactly("the page answers, is silent, both sessions end", began)

        served, at = provider.count("served", SECOND), time.monotonic()
        provider.change(SECOND, extra=True)
        load.until(PLAN["opens"], "extra usage is on at the second account")
        more = provider.count("served", SECOND) - served
        found = members.report(release, task)
        print("EXTRA USAGE | the second account served", more, "more, paid", provider.seen("paid"), "|", json.dumps(found))
        assert more <= 2 and provider.seen("paid") == {slot: 0 for slot in SLOTS}
        assert [(row["position"], row["reason"]) for row in found["leftOut"]] == [(2, "extra_usage_enabled")]
        told.exactly("extra usage is on at one account", at, slack=["account"], outside=["account"])
        stored = captures(pools.cluster, since + 120)
        print("CAPTURES |", json.dumps(stored))
        due, gone = regular.lost(pools.cluster, (since + 120) * 1000)
        print("REGULAR CAPTURES, judged | minutes", due, "| lost", len(gone), [regular.clock(at) for at in gone], flush=True)
        assert stored["lost"] == 0 and due >= load.minutes() - 5 and not gone, "Watch lost a minute"
        asked = {kind: provider.seen(kind) for kind in ("page-answered", "page-refused")}
        print("QUESTIONS |", json.dumps(asked), "in minutes", round(load.minutes()))
        assert all(asked["page-answered"][slot] + asked["page-refused"][slot] <= 12 + 3 * load.minutes() / 60 for slot in SLOTS)
    # From here on the page answers, also if step 1 ended early. The proxy asks it as soon as it starts.
    provider.change(SECOND, extra=False)
    provider.page(refuse=False)
    before, at = provider.seen("page-answered"), time.monotonic()
    with case(failures, "2: a restart while the page answers, and silence after it", release=release), pools.pool("again") as (child, task, project):
        load = Load(provider, host, project, began)
        # Whatever step 1 did: the page has to answer after this start, or the step shows nothing.
        load.answers(before)
        load.until(max(PLAN["again"], load.minutes() + 2), "after the restart")
        provider.page(refuse=True)
        load.until(max(PLAN["blind"], load.minutes() + 6), "silent again")
        assert len(load.failed) <= 2 + sum(provider.seen("renewed").values()), load.failed
        gateway.sample(release, task, time.time_ns() // 1_000_000)
        told.exactly("extra usage is off again, the page falls silent", at, slack=["account over"], outside=["account_back"])
    # What the second step of that work closes. Shown, not hidden: nothing is known after a restart, and the page is silent.
    at = time.monotonic()
    with case(failures, "3: a restart while the page is silent", release=release), pools.pool("blind") as (child, task, project):
        load = Load(provider, host, project, began)
        load.until(max(PLAN["end"], load.minutes() + 8), "a restart without an answer")
        found = members.report(release, task)
        print("A RESTART IN THE SILENCE |", load.rows.count(200), "of", len(load.rows), "served |", json.dumps(found))
        assert 200 not in load.rows and [row["answered"] for row in found["usagePages"]] == [False, False]
        assert child.poll() is None, "The pool did not stay up"
        # Nobody is served, so somebody has to hear it: once from each. No current reading at all is one more true word.
        told.exactly("nobody is served", at, slack=["readings"], outside=["unhealthy"], allow=["heartbeat"])
    provider.page(refuse=False)
    before, at = provider.seen("page-answered"), time.monotonic()
    with case(failures, "4: a restart once the page answers again", release=release), pools.pool("back") as (child, task, project):
        load = Load(provider, host, project, began)
        load.answers(before)
        load.until(max(PLAN["back"], load.minutes() + 8), "the page answers again")
        assert load.rows.count(200) >= len(load.rows) - 2 and load.rows[-1] == 200, load.failed
        told.exactly("everybody is served again", at, slack=["readings over"], outside=["cleared"], allow=["heartbeat over"])
