"""A plan without a common week had one, it is at 100 %, and then the answers say null. The account stays out and is named."""
import json
import time

import inside_calls
import members
from cases import case, finish
from members import FABLE, FIRST, OPUS, SECOND
from pools import prepared

# The proxy asks the page again 25 to 35 minutes after its last answer.
NEXT_PAGE = 37 * 60
ENDS = 50 * 60


def first(provider):
    # Short answers, so that twenty of them fit well into the wait beside a refusal.
    provider.words.update(hold=[300, 800], holdFable=[300, 800])
    provider.figures(FIRST)
    provider.seat(SECOND)


def exercise(*handed):
    failures = []
    with prepared(*handed, first=first, person=8) as pools:
        by_answer(failures, pools)
        by_page(failures, pools)
    finish(failures)


def named(end):
    """The one entry of `accountsOut`: its place, why, and until when, to the minute."""
    def right(row):
        out = row["accountsOut"]
        return (out is not None and len(out) == 1 and (out[0]["position"], out[0]["provider"], out[0]["reason"]) == (2, "claude", "empty_limit")
                and abs(out[0].get("until", 0) - end) <= 60_000 and "estimated" not in out[0] and "partly" not in out[0])
    return right


def by_answer(failures, pools):
    """The page shows null all the time. The provider's own refusal names the week."""
    provider, told, release, host = pools.provider, pools.told, pools.new.directory, pools.host
    provider.seat(SECOND, week_ends=ENDS)
    end = provider.end_of(SECOND, "week")
    prefix = "anthropic-ratelimit-unified"
    provider.refuse(SECOND, 60, headers={
        f"{prefix}-status": "rejected", f"{prefix}-representative-claim": "seven_day", f"{prefix}-7d-status": "rejected",
        f"{prefix}-7d-utilization": "1.0", f"{prefix}-7d-reset": str(end // 1000)})
    with case(failures, "1: an answer says that the common week is empty, the page says null", release=release), pools.pool("by-answer") as (child, task, project):
        at = time.monotonic()
        key = inside_calls.signed_in_key(host)
        members.until(provider, key, OPUS, lambda row: row["asked"][SECOND] == 1, "it is asked and refuses", seconds=180)
        members.reported(release, task, named(end), "the week is empty")
        # Longer than the wait beside the refusal. The week holds it, not that wait.
        time.sleep(75)
        for model in (OPUS, FABLE):
            got = members.many(provider, key, model, 15, "after that wait", pace=0.5)
            assert got["statuses"] == [200] and got["served"] == {FIRST: 15, SECOND: 0} and got["asked"][SECOND] == 0, "It was asked again"
        members.reported(release, task, named(end), "still")
        time.sleep(60)
        told.exactly("one account waits for its week", at)


def by_page(failures, pools):
    provider, told, release, host = pools.provider, pools.told, pools.new.directory, pools.host
    provider.seat(SECOND, week=100, week_ends=ENDS)
    end = provider.end_of(SECOND, "week")
    with case(failures, "2: the page shows the week at 100, then null", release=release), pools.pool("by-page") as (child, task, project):
        at = time.monotonic()
        key = inside_calls.signed_in_key(host)
        got = members.many(provider, key, OPUS, 10, "common week at 100", pace=0.5)
        assert got["statuses"] == [200] and got["served"] == {FIRST: 10, SECOND: 0}
        before = provider.count("page-answered", SECOND)
        provider.move(SECOND, week=None)
        signed, statuses, until = time.monotonic(), [], time.monotonic() + NEXT_PAGE
        while provider.count("page-answered", SECOND) == before:
            assert time.monotonic() < until, "The page was not asked again"
            if time.monotonic() - signed > 600:
                key, signed = inside_calls.signed_in_key(host), time.monotonic()
            statuses.append(members.ask(provider, key, OPUS, pace=15)["status"])
        print("THE PAGE said null after minutes", round((time.monotonic() - at) / 60, 1), "| requests meanwhile", len(statuses),
              "| statuses", sorted(set(statuses)), flush=True)
        assert set(statuses) == {200}
        key = inside_calls.signed_in_key(host)
        members.reported(release, task, named(end), "null, and the week is remembered")
        got = members.many(provider, key, OPUS, 20, "that week is null now", pace=0.5)
        assert got["statuses"] == [200] and got["served"] == {FIRST: 20, SECOND: 0} and got["asked"][SECOND] == 0, "It opened"
        told.exactly("one account waits for its week, half an hour", at)
    # Known and in the guide: a restart forgets it. The provider still knows, and refuses without naming the week.
    provider.refuse(SECOND, 90)
    with case(failures, "3: after a restart that week is forgotten, and a refusal costs nobody anything", release=release), pools.pool("forgotten") as (child, task, project):
        key = inside_calls.signed_in_key(host)
        found = members.reported(release, task, lambda row: row["withoutWeek"] == [2] and row["accountsOut"] == [], "after the restart")
        print("FORGOTTEN", json.dumps(found["accountsOut"]), flush=True)
        members.until(provider, key, OPUS, lambda row: row["asked"][SECOND] == 1, "it is asked and refuses", seconds=180)
        got = members.many(provider, key, OPUS, 20, "it has refused once", pace=0.5)
        assert got["statuses"] == [200] and got["served"] == {FIRST: 20, SECOND: 0} and got["asked"][SECOND] == 0
        # The same without a waiting time, for five minutes: it is tried about once a minute.
        provider.refuse(SECOND, None)
        members.until(provider, key, OPUS, lambda row: row["asked"][SECOND] == 1, "asked again after its rest", seconds=180)
        began, rows = time.monotonic(), []
        while time.monotonic() - began < 300:
            rows.append(members.ask(provider, key, OPUS, pace=4))
        tries = sum(row["asked"][SECOND] for row in rows)
        print("REST without a time: tried", tries, "times in seconds", round(time.monotonic() - began), "with", len(rows), "requests | statuses",
              sorted({row["status"] for row in rows}), flush=True)
        assert {row["status"] for row in rows} == {200} and 1 <= tries <= 6, "It does not rest a minute"
        provider.accept(SECOND)
        members.until(provider, inside_calls.signed_in_key(host), OPUS, lambda row: row["served"][SECOND] == 1, "it serves again by itself", seconds=180)
