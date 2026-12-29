"""One model family's week is nearly or quite used up. The others go on, on an ordinary account and on a plan without a common week."""
from collections import Counter
import json
from pathlib import Path
import threading
import time

import gateway
import inside_calls
import members
import slack_delivery
from cases import case, finish, open_front
from members import FABLE, FIRST, OPUS, SECOND
from pools import prepared

AGENTS = 8
# One of two accounts is at its five-hour limit all the time, so a warning about low capacity can be true.
LOW = ["low", "capacity over"]
# A real refusal of that family from public reports: the week is over its end, both common limits have room, and it ends
# in 33 hours. It names no date for the family's week.
HOURS = 33
REFUSAL = {f"anthropic-ratelimit-unified-{name}": value for name, value in {
    "status": "rejected", "representative-claim": "seven_day_overage_included", "7d_oi-status": "rejected",
    "7d_oi-utilization": "1.02", "7d_oi-reset": None, "overage-status": "rejected",
    "overage-disabled-reason": "org_spend_cap_reached"}.items()}


def rests_family():
    """Whether this release rests the family alone. Its own source says so, on both sides or on neither."""
    proxy = any("X-Pool-Rests" in path.read_text() for path in Path("examples/cliproxy").glob("*.go")
                if not path.name.endswith("_test.go"))
    writer = any("x-pool-rests" in path.read_text().lower() for path in Path("workers/gateway/src").rglob("*.ts"))
    assert proxy == writer, "Only one side knows that a family can rest alone"
    print("THE RELEASE rests", "the family alone" if proxy else "the whole account", "after a family's refusal", flush=True)
    return proxy


def first(provider):
    provider.words.update(cost=0.002)
    provider.figures(FIRST, fable=95)
    provider.seat(SECOND, session=100)


def exercise(*handed):
    failures = []
    alone = rests_family()
    # Room for eight agents and the family's own request on ONE account.
    with prepared(*handed, first=first, streams=AGENTS + 4, person=AGENTS + 4) as pools:
        cold(failures, pools)
        agents(failures, pools)
        refused(failures, pools, alone)
    finish(failures)


def cold(failures, pools):
    """Nothing is judged here. Eight agents at once from the first second after a start, on one account whose family's week has room.
    Whoever is refused here is refused because the pool books 1 % for each request until it has learned what they take."""
    provider, host = pools.provider, pools.host
    provider.figures(FIRST, fable=10)
    provider.seat(SECOND, session=100)
    provider.all(hold=[2500, 3500], holdFable=[500, 1000])
    with case(failures, "0: eight agents right after a start, only written down", release=pools.new.directory), pools.pool("cold") as (_, _, _):
        key, rows, seen, lock, at = inside_calls.signed_in_key(host), [], [], threading.Lock(), time.monotonic()

        def agent():
            while time.monotonic() - at < 240:
                row = members.ask(provider, key, OPUS, pace=1)
                with lock:
                    rows.append((round(time.monotonic() - at), row["status"], row["wait"]))

        threads = [threading.Thread(target=agent, daemon=True) for _ in range(AGENTS)]
        for thread in threads:
            thread.start()
        while any(thread.is_alive() for thread in threads):
            time.sleep(15)
            seen.append((round(time.monotonic() - at), max(members.booked(pools.cluster, FIRST).get("five_hour", [0]))))
        refused = [row for row in rows if row[1] != 200]
        print("RIGHT AFTER A START | requests", len(rows), "| refused", len(refused), "| from second", refused[0][0] if refused else None,
              "to", refused[-1][0] if refused else None, "| waits", sorted({row[2] for row in refused}, key=str),
              "| booked for one request, second and basis points", seen, flush=True)
    provider.figures(FIRST, fable=95)
    provider.seat(SECOND, session=100)


def crowd(pools, key, slot, seconds):
    """Eight agents with Opus on this one account, while the other family's week goes from 95 to 99 % and its last
    percent is held by a request that runs."""
    provider, told, at = pools.provider, pools.told, time.monotonic()
    provider.all(hold=[2500, 3500], holdFable=[500, 1000])
    # After a start the pool books 1 % for each request until it has three readings (workers/gateway/src/routing/README.md). Eight
    # agents on ONE account send about 90 requests in the 45 seconds of the first one and book it full: on 29 December 38 of 1,203
    # were refused in one stretch of six seconds and one of one. That limit is known and has nothing to do with another family's
    # week, so one agent goes first for two and a half minutes, until the pool has learned what such a request takes.
    warm = members.many(provider, key, OPUS, 30, "until the pool knows what they take", pace=2)
    assert warm["statuses"] == [200], "Refused although hardly anybody asks"
    before = {kind: provider.count(kind, slot) for kind in ("asked", "served")}
    rows, times, fable, lock, end = [], [], [], threading.Lock(), time.monotonic() + seconds

    def agent():
        while time.monotonic() < end:
            row = members.ask(provider, key, OPUS, pace=1)
            with lock:
                rows.append((row["status"], row["wait"], *row["code"]))
                if row["status"] != 200:
                    times.append((round(time.monotonic() - at), row["status"], row["wait"]))

    threads = [threading.Thread(target=agent, daemon=True) for _ in range(AGENTS)]
    for thread in threads:
        thread.start()
    # The first of their requests run now. 100 would mean that the pool still knows nothing.
    time.sleep(1.5)
    cost = members.booked(pools.cluster, slot)
    print("LEARNED before the eight | booked for each running request, basis points", json.dumps(cost), flush=True)
    assert max(cost.get("five_hour", [100])) < 100, "The pool had not learned what a request takes"
    # Only this family's own answers name its week, so each step is told by one of them.
    seat = provider.words["accounts"][slot]["seat"]
    for used in (96, 97, 98, 99):
        time.sleep(15)
        provider.move(slot, fable=used)
        fable.append(members.ask(provider, key, FABLE, pace=0)["status"])
    print("SHOWN with the family at 99 %", members.shown(pools.project), flush=True)
    provider.all(holdFable=[60_000, 60_000])
    while time.monotonic() < end - 65:
        fable.append(members.ask(provider, key, FABLE, pace=1)["status"])
    for thread in threads:
        thread.join(timeout=60)
    served = provider.count("served", slot) - before["served"]
    most = provider.most_at_once()
    print("EIGHT AGENTS on", "a plan without a common week" if seat else "an ordinary account", "| seconds", round(time.monotonic() - at),
          "| Opus", dict(Counter(rows)), "| the family itself", dict(Counter(fable)), "| served there", served, "| most at once", most, flush=True)
    print("REFUSED Opus requests: second, status, wait", times[:60], flush=True)
    assert rows and all(row[0] == 200 for row in rows), "Somebody with another model was refused"
    assert len(rows) > AGENTS * seconds / 10, "The agents hardly worked"
    # The family has 5 to 1 % left, so at least the first of its requests are served, and one holds the last percent.
    assert fable[0] == 200 and 200 in fable[4:], "The family's last percent was never held"
    assert most >= AGENTS - 1, "The requests did not run beside each other"


def agents(failures, pools):
    provider, told, release, host = pools.provider, pools.told, pools.new.directory, pools.host
    with case(failures, "1: eight agents beside a family at 95 to 99 %, ordinary account", release=release), pools.pool("ordinary") as (child, task, project):
        pools.project, at = project, time.monotonic()
        told.healthy(child)
        crowd(pools, inside_calls.signed_in_key(host), FIRST, 300)
        # Two checks of Watch after the last of it.
        time.sleep(130)
        gateway.sample(release, task, time.time_ns() // 1_000_000)
        told.exactly("eight agents, ordinary account", at, allow=LOW)
    provider.figures(FIRST, session=100)
    provider.seat(SECOND, fable=95)
    with case(failures, "2: the same on a plan without a common week, and an automatic replacement", release=release), pools.pool("seat") as (child, task, project):
        pools.project, at = project, time.monotonic()
        told.healthy(child)
        members.reported(release, task, lambda row: row["withoutWeek"] == [2], "the plan is named by its place")
        crowd(pools, inside_calls.signed_in_key(host), SECOND, 300)
        time.sleep(130)
        told.exactly("eight agents, plan without a common week", at, allow=LOW)

        # The writer ends with 81 and the supervisor replaces the whole pool, the proxy with it.
        provider.seat(SECOND, fable=50)
        provider.all(hold=[300, 800], holdFable=[300, 800])
        at = time.monotonic()
        token = int((task / "ready").read_text())
        project, token = slack_delivery.replace(child, pools.cluster, task, project, token, 0)
        open_front(project, child, token)
        members.reported(release, task, lambda row: row["withoutWeek"] == [2], "after the replacement")
        key = inside_calls.signed_in_key(host)
        got = members.many(provider, key, OPUS, 20, "after an automatic replacement", pace=0.5)
        assert got["statuses"] == [200] and got["served"] == {FIRST: 0, SECOND: 20}, "The plan without a common week no longer serves"
        got = members.many(provider, key, FABLE, 5, "the family after the replacement", pace=0.5)
        assert got["statuses"] == [200] and got["served"] == {FIRST: 0, SECOND: 5}
        # The pause of the replacement itself can open an incident that closes again. The replacement is said once.
        told.wait("the replacement is told", at, outside=["recovered"], child=child)
        time.sleep(240)
        told.exactly("the automatic replacement", at, outside=["recovered"],
                     allow=[*LOW, "readings", "readings over", "heartbeat", "heartbeat over"], allow_outside=["unhealthy", "cleared", "watch_silent"])


def refused(failures, pools, alone):
    """The last steps, since a release that rests the whole account rests it for 33 hours, over every restart."""
    provider, told, release, host = pools.provider, pools.told, pools.new.directory, pools.host
    wait = HOURS * 3600

    def near(row):
        """What the refusal said, or the end of the family's week on the page. A minute and a half either way."""
        ends = provider.end_of(FIRST, "week") / 1000 - time.time()
        return row["wait"] is not None and min(abs(int(row["wait"]) - end) for end in (wait, ends)) <= 90

    provider.all(hold=[300, 800], holdFable=[300, 800])
    provider.figures(FIRST, session=1, week=69, fable=90, week_ends=HOURS * 60)
    # The second account is out for this family for longer than the first one. With only its five hours empty the first caller
    # rightly heard the end of those, four hours, since that account can serve then.
    provider.seat(SECOND, session=100, fable=100, week_ends=6 * 1440)
    provider.refuse(FIRST, wait, family="fable", headers=REFUSAL)
    with case(failures, "3: the family is refused for 33 hours while the page shows room, one account", release=release), pools.pool("refused") as (child, task, project):
        at = time.monotonic()
        key, before = inside_calls.signed_in_key(host), provider.count("fable", FIRST)
        one = members.ask(provider, key, FABLE, pace=2)
        print("FIRST the family itself:", one, flush=True)
        assert one["status"] == 429 and near(one) and one["asked"][FIRST] == 1
        other = members.ask(provider, key, OPUS)
        print("TWO SECONDS LATER another family:", other, "| resting", members.resting(pools.cluster), flush=True)
        if alone:
            assert other["status"] == 200 and other["served"][FIRST] == 1, "The other family has to wait"
        else:
            assert other["status"] == 429 and near(other) and other["asked"][FIRST] == 0
        again = members.ask(provider, key, FABLE)
        print("THE FAMILY AGAIN:", again, flush=True)
        assert again["status"] in (429, 503) and provider.count("fable", FIRST) == before + 1, "The same request went out again"
        # An account that has to rest as a whole says its end. A family alone says the end of its week, or that nobody can say.
        assert again["status"] == 503 or near(again)
        if alone:
            rows = [members.ask(provider, key, OPUS, pace=10) for _ in range(28)]
            print("FIVE MINUTES of another family:", dict(Counter(row["status"] for row in rows)), flush=True)
            assert {row["status"] for row in rows} == {200} and provider.count("fable", FIRST) == before + 1
            time.sleep(60)
            told.exactly("one family rests alone", at, allow=LOW)
        else:
            print("NOT IN THIS RELEASE: a family that rests alone. The whole account waits, as before.", flush=True)
    provider.seat(SECOND)
    with case(failures, "4: the same, with a second account that has room", release=release), pools.pool("two") as (child, task, project):
        key = inside_calls.signed_in_key(host)
        before = provider.count("fable", FIRST)
        got = members.many(provider, key, FABLE, 15, "the family with a second account", pace=0.5)
        assert got["statuses"] == [200] and got["served"][SECOND] == 15
        # A restart forgets the family's rest, so one of them may find it out once more.
        assert provider.count("fable", FIRST) - before <= (1 if alone else 0), "The family is sent there again and again"
        got = members.many(provider, key, OPUS, 15, "another family with both accounts", pace=0.5)
        # Which of the two gets them is the ranking's own choice, unless the first one rests as a whole.
        assert got["statuses"] == [200] and (alone or got["asked"][FIRST] == 0)
        gateway.sample(release, task, time.time_ns() // 1_000_000)
