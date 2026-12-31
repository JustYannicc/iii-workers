"""Use that would be paid is told once and never spent, and plans without a common week serve beside ordinary ones. Everything is made up."""
import json
import time

import gateway
import inside_calls
import members
from cases import case, finish
from members import FABLE, FIRST, OPUS, SECOND, SLOTS
from pools import prepared

# The page is asked ten minutes after the last question while extra usage can be spent, then Watch and the reader follow.
BACK = 1200


def first(provider):
    for slot in SLOTS:
        provider.figures(slot)


def exercise(*handed):
    failures = []
    with prepared(*handed, first=first, person=8) as pools:
        extra(failures, pools)
        seats(failures, pools)
        refused_with_money(failures, pools)
    finish(failures)


def extra(failures, pools):
    provider, told, release, host = pools.provider, pools.told, pools.new.directory, pools.host
    signed = [None, 0.0]

    def key():
        # A member's key lasts 15 minutes.
        if signed[0] is None or time.monotonic() - signed[1] > 600:
            signed[:] = [inside_calls.signed_in_key(host), time.monotonic()]
        return signed[0]

    def calm(seconds, name):
        """Somebody works meanwhile."""
        end, rows = time.monotonic() + seconds, []
        while time.monotonic() < end:
            rows.append(members.ask(provider, key(), OPUS, pace=6))
        print("MEANWHILE", name, "|", len(rows), "requests | statuses", sorted({row["status"] for row in rows}), flush=True)
        return rows

    with case(failures, "1: extra usage on at one account, then at both, then off", release=release), pools.pool("extra") as (child, task, project):
        began = time.monotonic()
        told.healthy(child)
        got = members.many(provider, key(), OPUS, 10, "nobody has extra usage", pace=0.5)
        assert got["statuses"] == [200]
        told.exactly("nobody has extra usage", began)

        at = time.monotonic()
        provider.change(FIRST, extra=True)
        members.until(provider, key(), OPUS, lambda row: row["asked"][FIRST] == 1, "the first account says that it can be spent", seconds=180)
        asked = provider.count("asked", FIRST)
        told.wait("one account is left out", at, slack=["account"], outside=["account"], child=child)
        found = members.reported(release, task, lambda row: row["leftOut"] == [
            {"position": 1, "provider": "claude", "reason": "extra_usage_enabled"}] and row["unserved"] == [], "one is out")
        assert found["accountsOut"] == []
        rows = calm(300, "one account is left out")
        assert {row["status"] for row in rows} == {200} and provider.count("asked", FIRST) == asked, "The account was asked again"
        told.exactly("one account is left out", at, slack=["account"], outside=["account"])

        at = time.monotonic()
        provider.change(SECOND, extra=True)
        members.until(provider, key(), OPUS, lambda row: row["asked"][SECOND] == 1, "the second account says it too", seconds=60)
        both = provider.seen("asked")
        assert both == provider.seen("served")
        row = members.ask(provider, key(), OPUS)
        print("A REQUEST while nobody can use it:", row, flush=True)
        assert row["status"] in (429, 503) and provider.seen("asked") == both, "A request left"
        told.wait("nobody can use Claude", at, slack=["nobody", "account"], outside=["account", "unserved_claude"],
                  seconds=510, child=child)
        members.reported(release, task, lambda row: row["unserved"] == ["claude"] and [
            entry["position"] for entry in row["leftOut"]] == [1, 2], "both are out")
        time.sleep(120)
        told.exactly("nobody can use Claude", at, slack=["nobody", "account"], outside=["account", "unserved_claude"])
        assert provider.seen("asked") == both and provider.seen("paid") == {slot: 0 for slot in SLOTS}

        at = time.monotonic()
        for slot in SLOTS:
            provider.change(slot, extra=False)
        told.wait("both are used again", at, slack=["account over", "account over", "nobody over"],
                  outside=["account_back", "unserved_claude_back"], seconds=BACK, child=child)
        members.reported(release, task, lambda row: row["leftOut"] == [] and row["unserved"] == [], "none is out")
        rows = calm(200, "both are used again")
        assert {row["status"] for row in rows} == {200}
        members.until(provider, key(), OPUS, lambda _: all(provider.count("served", slot) > both[slot] for slot in SLOTS), "both serve again", seconds=300)
        # The two pages can answer minutes apart. The reader then says it for each account.
        told.exactly("both are used again", at, slack=["account over", "account over", "nobody over"],
                     outside=["account_back", "unserved_claude_back"], allow_outside=["account_back"])
        print("MONEY paid", provider.seen("paid"), "| questions to the page", provider.seen("page-answered"), flush=True)


def seats(failures, pools):
    provider, release, host = pools.provider, pools.new.directory, pools.host
    # The page is asked at a start, so each of these states gets one of its own.
    provider.figures(FIRST)
    provider.seat(SECOND)
    with case(failures, "2: a plan without a common week beside an ordinary account", release=release), pools.pool("seats") as (child, task, project):
        gateway.sample(release, task, (task / "ready").stat().st_mtime_ns // 1_000_000)
        members.reported(release, task, lambda row: row["withoutWeek"] == [2] and row["leftOut"] == []
                         and "claude" in row["checked"] and not row["codes"], "it is named by its place")
        key = inside_calls.signed_in_key(host)
        got = members.many(provider, key, OPUS, 20, "both free", pace=0.5)
        # An account ranks by its tightest limit (packages/pool-routing, select). Without a common week only the five hours count,
        # so with one caller after another this one gets every request while it has room, as in three runs on 29 December.
        assert got["statuses"] == [200] and got["served"][SECOND] >= 1, "The plan without a common week serves nobody"
        there = members.windows(project)
        print("ACCOUNTS both free |", there, flush=True)
        assert [there[slot][0] for slot in SLOTS] == [True, True], "One of them is not ready to serve"
        # And with 3 % of its five hours left the ordinary account takes over. One of its own answers has to tell that first.
        provider.move(SECOND, session=97)
        members.until(provider, key, OPUS, lambda row: row["served"][FIRST] == 1, "the ordinary account takes over", seconds=120)
        got = members.many(provider, key, OPUS, 10, "after that", pace=0.5)
        assert got["statuses"] == [200] and got["served"][FIRST] >= 1, "The ordinary account serves nobody"
    provider.figures(FIRST, session=100)
    provider.seat(SECOND, fable=100)
    with case(failures, "3: only that plan has room, and its Fable week is used up", release=release), pools.pool("full-family") as (child, task, project):
        key = inside_calls.signed_in_key(host)
        got = members.many(provider, key, OPUS, 10, "Opus", pace=0.5)
        assert got["statuses"] == [200] and got["served"] == {FIRST: 0, SECOND: 10}
        got = members.many(provider, key, FABLE, 5, "Fable in the same state", pace=0.5)
        assert 200 not in got["statuses"] and got["asked"] == {FIRST: 0, SECOND: 0}, "Fable reached the provider"
        gateway.sample(release, task, time.time_ns() // 1_000_000)
    provider.figures(FIRST)
    provider.seat(SECOND, fields={"new_limit": {"percent": 40}})
    with case(failures, "4: a field nobody knows closes that plan alone", release=release), pools.pool("unknown") as (child, task, project):
        key = inside_calls.signed_in_key(host)
        members.reported(release, task, lambda row: "claude_week_unclear" in (row["codes"] or []) and row["withoutWeek"] == [], "unknown field")
        got = members.many(provider, key, OPUS, 20, "unknown field", pace=0.5)
        assert got["statuses"] == [200] and got["served"] == {FIRST: 20, SECOND: 0}
        provider.change(SECOND, fields={})
        # The proxy asks an account it can't use again after 15 seconds, then after twice that, ten minutes at most.
        members.reported(release, task, lambda row: row["withoutWeek"] == [2] and "claude_week_unclear" not in row["codes"],
                         "the field is gone", seconds=720)
        members.until(provider, inside_calls.signed_in_key(host), OPUS, lambda row: row["served"][SECOND] == 1, "it serves again", seconds=180)


def refused_with_money(failures, pools):
    """A family's refusal that also says that extra usage can be spent. Last, since the account may rest for hours."""
    provider, release, host = pools.provider, pools.new.directory, pools.host
    provider.figures(FIRST, week=69, fable=90, week_ends=33 * 60)
    provider.figures(SECOND, session=100)
    prefix = "anthropic-ratelimit-unified"
    provider.refuse(FIRST, 118_800, family="fable", headers={
        f"{prefix}-status": "rejected", f"{prefix}-representative-claim": "seven_day_overage_included",
        f"{prefix}-7d_oi-status": "rejected", f"{prefix}-7d_oi-utilization": "1.02",
        f"{prefix}-overage-status": "allowed", f"{prefix}-overage-disabled-reason": None})
    with case(failures, "5: a refusal for one family that says extra usage can be spent", release=release), pools.pool("refused-money") as (child, task, project):
        key = inside_calls.signed_in_key(host)
        one = members.ask(provider, key, FABLE)
        assert one["status"] in (429, 503) and one["asked"][FIRST] == 1
        before = provider.count("asked", FIRST)
        rows = [members.ask(provider, key, model, pace=2) for model in (OPUS, FABLE) * 6]
        print("AFTER A REFUSAL with extra usage:", one, "| then", json.dumps(sorted({(row["status"], row["wait"]) for row in rows}, key=str)[:6]), flush=True)
        assert 200 not in {row["status"] for row in rows} and provider.count("asked", FIRST) == before, "A request left"
        members.reported(release, task, lambda row: row["leftOut"] == [
            {"position": 1, "provider": "claude", "reason": "extra_usage_enabled"}], "left out after the refusal")
