"""Accounts whose sign-in ends within minutes: rounds, running answers and two accounts at the same moment."""
import time

import crowd
import life
import refusals
import verdicts
from cases import finish

SHARED = ["gpt-5", "claude-sonnet-5-6"]
CROWDED = ["a1", "k1"]
# Nobody served for longer than this means that a renewal costs more than a pause.
GAP = 30


def before_due(pool, slot, child, seconds=10):
    """Return shortly before this account is due. A moment already too near is left to pass."""
    while (left := life.due(pool.host, slot) - time.time()) < seconds + 2:
        life.next_renewal(pool.host, slot, 200, child)
    time.sleep(left - seconds)
    return len(life.renewals(pool.host, slot))


def waits(pool, key, slot, model, seconds, child):
    """An answer that ends in time is never cut. The renewal waits for it."""
    before = before_due(pool, slot, child)
    began, ended, complete = life.running_answer(pool.host, key, model, seconds)
    life.until(f"{slot}'s renewal after its answer", 420, lambda: len(life.renewals(pool.host, slot)) > before, child=child)
    first = life.renewals(pool.host, slot)[before]["at"] / 1000
    print("Answer of", seconds, "s on", slot, "complete", complete, "ran", round(ended - began),
          "s, renewal started after its end by", round(first - ended, 1), "s")
    verdicts.check(verdicts.waited(complete, first - ended))
    life.until(f"{slot} serving again", 60, lambda: life.serves(pool.host, key, model), every=3, child=child)


def is_cut(pool, key, slot, model, child):
    """An answer that outlasts the drain in the last nine minutes is cut once, as the guide of the proxy says."""
    before = before_due(pool, slot, child)
    began, ended, complete = life.running_answer(pool.host, key, model, 300)
    life.until(f"{slot}'s renewal after the cut", 60, lambda: len(life.renewals(pool.host, slot)) > before, child=child)
    print("Endless answer on", slot, "complete", complete, "cut after", round(ended - began), "s")
    verdicts.check(verdicts.cut(complete, ended - began))
    life.until(f"{slot} serving again", 60, lambda: life.serves(pool.host, key, model), every=3, child=child)


def same_moment(pool, key, child):
    at = int(time.time()) + 400
    names = ["a1", "c2", "k1", "k2"]
    for slot in names:
        life.switch(pool.host, f"due-{slot}", at)
    life.until("all four to share one moment", 330, lambda: not any(
        (life.folder(pool.host) / f"due-{slot}").exists() for slot in names), child=child)
    for slot in names:
        life.switch(pool.host, f"exchange-{slot}", "slow 5")
        # For the crowd afterwards: one account of each provider renews every eighty seconds, the other stays free.
        life.switch(pool.host, f"life-{slot}", 160 if slot in CROWDED else 7200)
    before = {slot: len(life.grants(pool.host, slot)) for slot in names}
    life.until("all four renewals", at - time.time() + 100, lambda: all(
        len(life.grants(pool.host, slot)) > before[slot] for slot in names), child=child)
    spans = {}
    for slot in names:
        end = life.grants(pool.host, slot)[before[slot]]["at"] / 1000
        spans[slot] = (max(row["at"] / 1000 for row in life.renewals(pool.host, slot) if row["at"] / 1000 <= end), end)
    print("Renewed together, seconds after the shared moment",
          {slot: [round(value - at, 1) for value in span] for slot, span in spans.items()})
    for one, two in (("a1", "c2"), ("k1", "k2")):
        assert max(spans[one][0], spans[two][0]) < min(spans[one][1], spans[two][1]), "They did not overlap"
    time.sleep(20)
    return at - 5


def exercise(work, host, tasks, install, node_trust, supervise, _):
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        with pool.case("first start renews every account at once", release=pool.release), \
                pool.first() as (child, task, project, token):
            life.until("a renewal of every account", 150, lambda: all(
                life.grants(host, slot) for slot in life.pooled()), child=child)
            pool.directory(project)
            life.declare(host, pool.release, project)
        with pool.case("renewals while people work", release=pool.release), \
                pool.run("renew") as (child, task, project, token):
            key = life.key_of(host)
            with refusals.Load(key, SHARED, host, pool.cluster) as load, life.threads(3) as others:
                started = time.time()
                long = others.submit(waits, pool, key, "c3", "gpt-5.3", 130, child)

                def both(slot, model):
                    waits(pool, key, slot, model, 45, child)
                    is_cut(pool, key, slot, model, child)

                codex = others.submit(both, "c2", "gpt-5.2")
                claude = others.submit(both, "k2", "claude-haiku-5-5")
                with pool.case("several rounds, Codex and Claude"):
                    life.until("five renewals each", 1200, lambda: all(
                        len(life.grants(host, slot)) >= 5 for slot in ("a1", "k1")), child=child)
                    for slot, model in (("a1", "gpt-5.1"), ("k1", "claude-opus-5-6")):
                        assert life.serves(host, key, model, seconds=60, child=child)
                    print("Rounds", {slot: len(life.grants(host, slot)) for slot in life.pooled()})
                for name, answer in (("answers on a Codex account", codex), ("answers on a Claude account", claude),
                                     ("a long answer with time left", long)):
                    with pool.case(name):
                        answer.result(timeout=1500)
                with pool.case("load during the rounds"):
                    try:
                        load.explain("rounds", since=started)
                    finally:
                        load.report("rounds", longest=GAP, since=started)
                with pool.case("both accounts of a provider at the same moment"):
                    since = same_moment(pool, key, child)
                    try:
                        load.explain("same moment", since=since)
                    finally:
                        load.report("same moment", longest=GAP, since=since)
            with pool.case("many requests at once while accounts renew"):
                crowd.exercise("many at once", host, pool.cluster, key, SHARED, CROWDED, 4, child)
            for slot in CROWDED:
                life.switch(host, f"life-{slot}", 7200)
            with pool.case("one renewal at a time"):
                life.one_at_a_time(host)
                assert not life.held(pool.cluster)
            with pool.case("operator report and readings"):
                life.healthy_report(pool.release, task, ["claude", "codex"], child=child)
                life.recorded(pool.release, task, child=child)
            with pool.case("nothing secret"):
                life.nothing_secret(host, tasks, project, pool.cluster)
            assert child.poll() is None and int((task / "ready").read_text()) == token
            print("The same writer ran through all of it")
    finish(pool.failures)
