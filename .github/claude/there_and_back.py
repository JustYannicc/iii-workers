"""The road there and back with Claude accounts and a member at work on both releases. Everything is made up.

The earlier release with four weeks that its own source stored, the candidate on the same database, back, up again,
one start of the earlier one with --snapshot-only, a plan without a common week declared and taken back, and at last
the Claude accounts taken out first, as the guide says, and back once more."""
from contextlib import contextmanager
import json
import time

import database
import fixtures
import gateway_cases
import gateway_wire
import inside_calls
import members
import routes
import seeds
from cases import case, finish, wait_ready
from members import CHAT, FIRST, OPUS, SECOND, SLOTS
from pools import Pools

COMMON = ["five_hour", "seven_day"]
MOVES = seeds.MOVES


def key_of(host):
    """A member's key. The shared helper asks for the state of an account first, which is no longer listed at the end."""
    keys = []

    def capture(path, data, headers):
        reply = inside_calls.request(path, data, headers)
        if path == inside_calls.ISSUE and reply[0] == 200:
            keys.append(json.loads(reply[2])["key"])
        return reply

    gateway_wire.cli(host, capture, ["login"])
    key, = keys
    return key


def state_of(host, slot):
    """What `pools admin status` is told of this account."""
    states = []

    def capture(path, data, headers):
        reply = inside_calls.request(path, data, headers)
        if path == "/pool/v1/sign-in/status" and reply[0] == 200:
            states.append(json.loads(reply[2])["state"])
        return reply

    gateway_wire.cli(host, capture, ["admin", "status", slot])
    state, = states
    return state


def exercise(work, host, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(host, ca)
    earlier, later = json.loads((work / "approved.json").read_bytes())
    old = install(work, host, earlier, 1, 1)
    new = install(work, host, later, 2, 2)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in new.images}))
    failures = []
    # The earlier release made this database, as in every pool that is installed now.
    with database.provision(host, old.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        members.configure(host, models=(OPUS,), person=8)
        cutoff = seeds.configure(host)
        provider = members.Provider(host / "engine/state")
        provider.words.update(hold=[300, 800])
        for slot in SLOTS:
            provider.figures(slot, fable=None, session_ends=285, week_ends=5 * 1440, moves=MOVES)
        pools = Pools(host, tasks, supervise, new, old, earlier, cluster, provider, slack=False)
        with pools.listening():
            with snapshot(pools, old, "initial") as project:
                members.declare(host, old.directory, project, {slot: COMMON for slot in SLOTS})
                check(project, old.images, directory_only=True, seeded=True)
            seeds.seed(host, cluster, cutoff)
            Road(failures, pools, install(work, host, earlier, 1, 3)).walk()
    finish(failures)


@contextmanager
def snapshot(pools, release, name):
    task = pools.tasks / name
    with pools.supervise(pools.host, release.directory, task, "--snapshot-only") as (child, log):
        project, _ = wait_ready(child, task, log)
        yield project


class Road:
    def __init__(self, failures, pools, original):
        self.failures, self.pools, self.original = failures, pools, original
        self.provider, self.host = pools.provider, pools.host

    def alone(self, name, release):
        return case(self.failures, name, release=release.directory)

    @contextmanager
    def visit(self, start, release, *, unread=None, **more):
        """One start of one release. The earlier one asks the page every minute, so each of its visits begins a new hour of
        the made-up provider: after about 25 minutes of it nobody would be served, which is known and in the guide."""
        self.provider.new_hour()
        before, refused, began = self.provider.seen("readings"), self.provider.seen("page-refused"), time.monotonic()
        with self.pools.pool(start, installed=release, **more) as (child, task, project):
            yield child, task, project
            now = self.provider.seen("readings")
            print("QUESTIONS to the page |", start, "|", {slot: now[slot] - before[slot] for slot in SLOTS}, "in minutes",
                  round((time.monotonic() - began) / 60, 1), "| refused", self.provider.seen("page-refused"), flush=True)
            new = {slot: self.provider.seen("page-refused")[slot] - refused[slot] for slot in SLOTS}
            # The earlier release asks for an account it can't read at nearly every request, 31 times in 1.8 minutes on 29 December.
            # So that one meets the page's limit. It serves nobody anyway.
            assert all(not count for slot, count in new.items() if slot != unread), "HARNESS FAULT: this visit was too long"

    def work(self, name, number=20):
        """A member's requests. Each one is served, by an account that is there."""
        for slot in SLOTS:
            members.awake(self.pools.cluster, slot, 200)
        got = members.many(self.provider, key_of(self.host), OPUS, number, name, pace=0.5)
        assert got["statuses"] == [200] and sum(got["served"].values()) == number, "Somebody was refused"
        return got["served"]

    def both(self, project, name):
        members.show(project, {slot: [True, COMMON] for slot in SLOTS}, name)

    def walk(self):
        old, new = self.original, self.pools.new
        with self.alone("1: the earlier release at work", self.pools.old), self.visit("earlier", self.pools.old) as (_, task, project):
            self.figures(self.pools.old, task, project, "the earlier release, before its requests")
            self.both(project, "the earlier release")
            self.work("the earlier release")
            # Its own bookings can cost it the figures (known), so these are written down and not judged.
            seeds.read(self.pools.old.directory, task, project, "the earlier release, after its requests")
        # From here on the candidate meets dates that lie up to a second off, as Claude's do.
        self.dates(True)
        with self.alone("2: the candidate on the same database", new), self.visit("candidate", new, previous=self.pools.earlier) as (_, task, project):
            self.figures(new, task, project, "the candidate, before its requests")
            self.both(project, "the candidate")
            self.work("the candidate")
            self.even(project)
            self.figures(new, task, project, "the candidate, after its requests")
        self.dates(MOVES)
        with self.alone("3: back to the earlier release", old), self.visit("back", old) as (_, task, project):
            self.both(project, "back")
            # The first figures judge nothing but what is stored: the live hour holds bookings of both releases by now.
            seeds.read(old.directory, task, project, "back to the earlier release")
            self.work("back to the earlier release")
        self.dates(True)
        with self.alone("4: up again", new), self.visit("again", new, previous=self.pools.earlier) as (_, task, project):
            self.figures(new, task, project, "up again")
            self.both(project, "up again")
            self.work("up again")
            self.even(project)
        self.dates(MOVES)
        with self.alone("5: the earlier release with --snapshot-only", old), self.visit("snapshot-only", old, sampling=False) as (_, task, project):
            self.both(project, "snapshot only")
            self.work("the earlier release with --snapshot-only")
        self.seat(old, new)
        self.without_claude(old, new)

    def figures(self, release, task, project, name):
        found = seeds.read(release.directory, task, project, name)
        if MOVES and release is not self.pools.new:
            assert seeds.none(found), "The earlier release was expected to have no figures with moving dates"
        else:
            assert seeds.exact(found), "Other figures than the count by hand"

    def dates(self, moves):
        for slot in SLOTS:
            self.provider.change(slot, moves=moves)

    def even(self, project):
        """The candidate shows the same end every time, on the whole minute, however the provider wrote it."""
        seen = set()
        for _ in range(4):
            rows = members.inside_writer(project, """
rows = (fetch() or {"inventory": []})["inventory"]
print(json.dumps([w["resetAt"] for r in rows for w in r["windows"]]))
""", check=True)
            seen.update((end + 30_000) % 60_000 - 30_000 for end in json.loads(rows.stdout))
            members.many(self.provider, key_of(self.host), OPUS, 3, "between two looks at the dates", pace=0.5)
        print("DATES the candidate | milliseconds from the whole minute", sorted(seen), flush=True)
        assert seen == {0}, "Its dates move"

    def seat(self, old, new):
        provider, host = self.provider, self.host
        provider.seat(SECOND, session_ends=285, week_ends=5 * 1440)
        with self.alone("6: a plan without a common week, declared by the candidate's own draft", new):
            provider.new_hour()
            with snapshot(self.pools, new, "draft-seat") as project:
                members.declare(host, new.directory, project, {FIRST: COMMON, SECOND: members.ALL})
        with self.alone("7: the candidate serves with it", new), self.visit("seat", new) as (_, task, project):
            members.reported(new.directory, task, lambda row: row["withoutWeek"] == [2], "it is named by its place")
            served = self.work("the candidate with that plan")
            # An account without a common week ranks by its five hours alone, so one caller after the other can get it every
            # time. Both have to be there, and it has to serve.
            there = members.windows(project)
            print("ACCOUNTS the candidate with that plan |", json.dumps(there), flush=True)
            assert [there[slot][0] for slot in SLOTS] == [True, True], "One of them is not ready to serve"
            assert served[SECOND] >= 1, "The account without a common week serves nobody"
            # Another set of limits starts Claude's history anew, so there may be no figures for up to four weeks.
            seeds.read(new.directory, task, project, "the candidate with that plan")
        with self.alone("8: the earlier release with that declaration", old), self.visit("seat-back", old, unread=SECOND) as (_, task, project):
            seeds.read(old.directory, task, project, "the earlier release with that declaration")
            members.show(project, {FIRST: [True, COMMON], SECOND: [False, []]}, "the earlier release with that declaration")
            served = self.work("the earlier release with that declaration")
            assert served == {FIRST: 20, SECOND: 0}
            # The ordinary account refuses once. The rest has to end by itself.
            provider.refuse(FIRST, 30)
            key, began, seen = key_of(host), time.monotonic(), []
            while True:
                row = members.ask(provider, key, OPUS)
                seen.append((round(time.monotonic() - began), row["status"], row["wait"]))
                provider.accept(FIRST)
                if row["status"] == 200:
                    break
                assert time.monotonic() - began < 200, "The earlier release never served again"
                time.sleep(3)
            print("REFUSED ONCE with 30 seconds | second, status, wait", seen, flush=True)
            assert seen[0][1] in (429, 503) and 28 <= seen[-1][0] <= 60

    def without_claude(self, old, new):
        provider, host = self.provider, self.host
        with self.alone("9: each Claude account is signed out by its administrator", new), self.visit("sign-out", new) as (_, task, project):
            key = key_of(host)
            states = {}
            for slot in SLOTS:
                # Gateway lets one address start three administrator sign-ins in a row and then one every ten seconds.
                time.sleep(12)
                gateway_wire.cli(host, inside_calls.request, ["admin", "disconnect", slot])
                time.sleep(12)
                states[slot] = state_of(host, slot)
            print("STATUS after signing out", json.dumps(states), flush=True)
            assert states == {slot: "admin_disconnected" for slot in SLOTS}
            before = provider.seen("asked")
            row = members.ask(provider, key, OPUS)
            print("SIGNED OUT both |", row, flush=True)
            assert row["status"] != 200 and provider.seen("asked") == before, "A signed-out account was asked"
        # Out of the accounts file, with the provider's prices and hosts, since they are its last ones.
        path = host / "inputs/accounts.json"
        account = {**json.loads(path.read_bytes())[0], "provider": "codex", "account": CHAT, "bucket": "proof-" + CHAT,
                   "models": [{"model": "gpt-5", "aliases": [], "restriction": None}]}
        path.write_text(json.dumps([account], separators=(",", ":")) + "\n")
        members.hosts(host, ["chatgpt.com"])
        path = host / "inputs/watch.json"
        config = json.loads(path.read_bytes())
        config["policy"]["prices"] = [seeds.price("codex", CHAT, time.time_ns() // 1_000_000)]
        path.write_text(json.dumps(config, separators=(",", ":")) + "\n")
        with self.alone("10: the accounts file without Claude, declared anew", new):
            with snapshot(self.pools, new, "draft-chat") as project:
                members.declare(host, new.directory, project, {CHAT: []})
        for name, start, release in (("11: the candidate without Claude", "chat", new), ("12: back to the earlier release without Claude", "chat-back", old)):
            with self.alone(name, release), self.visit(start, release) as (_, task, project):
                members.show(project, {CHAT: [True, ["primary", "secondary"]]}, name)
                self.chat(name)
                seeds.read(release.directory, task, project, name)

    def chat(self, name):
        key, before, claude = key_of(self.host), self.provider.count("served", CHAT), self.provider.seen("asked")
        statuses = []
        for _ in range(10):
            statuses.append(inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))[0])
            time.sleep(0.5)
        served = self.provider.count("served", CHAT) - before
        # Claude's models are gone. Whoever asks for one hears that, and nothing leaves.
        row = members.ask(self.provider, key, OPUS)
        print("REQUESTS", name, "| 10 for gpt-5 | statuses", sorted(set(statuses)), "| served there", served, "| Claude:", row, flush=True)
        assert set(statuses) == {200} and served == 10
        assert 400 <= row["status"] < 600 and self.provider.seen("asked") == claude
