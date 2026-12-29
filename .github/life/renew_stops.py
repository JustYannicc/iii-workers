"""A pool that is stopped, or whose writer is replaced, in the middle of a renewal."""
import time

import host_observer
import inside
import inside_replacements
import life
import verdicts
from cases import finish

SHARED = ["gpt-5", "claude-sonnet-5-6"]
OWN = {"k3": "claude-opus-5-5", "k4": "claude-opus-5", "k5": "claude-sonnet-5-5", "k6": "claude-sonnet-5"}
REFUSES = "engine/state/refuse-puts"
# What the later cases need from the earlier ones.
KEYS = {}


def arm(pool, slot, what, child):
    """The next renewal of this account does that. The one after it is far away. Returns when it has started."""
    life.switch(pool.host, f"life-{slot}", 7200)
    life.switch(pool.host, f"exchange-{slot}", what)
    before = len(life.renewals(pool.host, slot))
    life.until(f"{slot}'s renewal", 420, lambda: len(life.renewals(pool.host, slot)) > before, every=0.1, child=child)
    started = life.renewals(pool.host, slot)[-1]
    assert started["what"] == what.split()[0], "The renewal came before the switch"


def replace(pool, reader, key, child, task, project, token):
    def serve(task, project, token):
        assert inside.wait_front(child, token)["available"]
        for model in SHARED:
            life.serves(pool.host, key, model, seconds=90, child=child)
        return time.time_ns()

    return inside_replacements.replacement(child, reader, pool.cluster, task, project, token, 0, 81, serve)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        key = None
        with pool.case("first start", release=pool.release), pool.first() as (child, task, project, token):
            life.until("a renewal of every account", 150, lambda: all(
                life.grants(host, slot) for slot in life.pooled()), child=child)
            pool.directory(project)
            life.declare(host, pool.release, project)

        with pool.case("planned stop in the middle of a renewal", release=pool.release):
            with pool.run("stopped") as (child, task, project, token):
                key = life.key_of(host)
                assert life.serves(host, key, "claude-opus-5-6", seconds=60, child=child)
                arm(pool, "k1", "slow 15", child)
                stopping = time.time()
            end = life.events(host, slot="k1", kind="renewal", step="end")[-1]
            print("Stopped cleanly", round(time.time() - stopping), "s after TERM. The renewal ended as", end["result"],
                  "after", round(end["at"] / 1000 - stopping, 1), "s. Journal", life.journal(pool.cluster)["k1"])
            verdicts.check(verdicts.stopped(end["result"], end["at"] / 1000 - stopping))
            assert not life.held(pool.cluster)

        # One replacement for each start: the harness follows only the first one of a run.
        reader = host_observer.HostObserver(pool.release)
        with pool.case("replaced while the answer of the store is lost", release=pool.release), \
                pool.run("lost-answer") as (child, task, project, token):
            with pool.case("the new sign-in of before the stop serves"):
                before = len(life.renewals(host, "k1"))
                assert life.serves(host, key, "claude-opus-5-6", seconds=60, child=child)
                assert len(life.renewals(host, "k1")) == before
            arm(pool, "k2", "lose-commit", child)
            life.until("the held read of the new record", 30, lambda: (host / "engine/state/held-readback").exists(),
                       child=child)
            time.sleep(20)
            # The writer may go on looking for its write. It must not find it before it is replaced.
            assert life.journal(pool.cluster)["k2"][1] != "applied", "The old writer found the sign-in by itself"
            print("Before the replacement: journal", life.journal(pool.cluster)["k2"], "held", life.held(pool.cluster),
                  "serves", life.serves(host, key, "claude-haiku-5-5"))
            count = len(life.renewals(host, "k2"))
            replace(pool, reader, key, child, task, project, token)
            assert life.serves(host, key, "claude-haiku-5-5", seconds=90, child=child)
            assert len(life.renewals(host, "k2")) == count and not life.held(pool.cluster)
            print("The next writer found the stored sign-in by itself. Journal", life.journal(pool.cluster)["k2"])

        with pool.case("replaced while the provider answers", release=pool.release), \
                pool.run("lost-writer") as (child, task, project, token):
            arm(pool, "c2", "slow 23", child)
            _, project, _ = replace(pool, reader, key, child, task, project, token)
            state = life.account_state(host, "c2")
            print("After the replacement: journal", life.journal(pool.cluster)["c2"], "held", life.held(pool.cluster),
                  "status", state)
            verdicts.check(verdicts.alone(life.held(pool.cluster), "c2", state))
            assert not life.serves(host, key, "gpt-5.2")
            count = len(life.renewals(host, "c2"))
            with life.Load(key, SHARED) as load:
                time.sleep(150)
            load.report("one account held", longest=10)
            assert len(life.renewals(host, "c2")) == count
            print("The account is out alone. Nobody asked the provider again.")
            with pool.case("one renewal at a time"):
                life.one_at_a_time(host)
            with pool.case("nothing secret"):
                life.nothing_secret(host, tasks, project, pool.cluster)
        if life.JOB["fixed"] and key:
            refused_commits(pool, key)
        elif life.JOB["fixed"]:
            pool.failures.append("refused commits, not reached")
        else:
            print("Not on this release: a commit that the store refuses is not tried again")
    finish(pool.failures)


def refused(pool, slot, child):
    """The provider has renewed the account, and the store refuses to keep the new sign-in until the file is gone."""
    arm(pool, slot, "refuse-commit", child)
    time.sleep(45)
    assert (pool.host / REFUSES).exists() and not life.serves(pool.host, KEYS["key"], OWN[slot])
    status = life.account_status(pool.host, slot)
    store = life.only_told("the store in the report", lambda: life.writer_report(pool.release, KEYS["task"])[0]["store"])
    print("Store refuses", slot, "| journal", life.journal(pool.cluster).get(slot), "| status", status, "| store", store)
    # The report can say "ok" while the store refuses this one account. The account's own status must not.
    if life.JOB["told"]:
        verdicts.check(verdicts.waits_for_the_store(True, status))
    return len(life.renewals(pool.host, slot)), turns(pool, slot)


def saved_unread(pool, child):
    """The store says that it saved the new sign-in and refuses to show it for a while. The same writer goes on."""
    host, slot, model, state = pool.host, "k6", OWN["k6"], pool.host / "engine/state"
    before = len(life.renewals(host, slot))
    life.switch(host, f"life-{slot}", 420)
    life.switch(host, f"exchange-{slot}", "unread-commit")
    life.until(f"{slot}'s renewal", 420, lambda: len(life.renewals(host, slot)) > before, every=0.1, child=child)
    assert life.renewals(host, slot)[before]["what"] == "unread-commit", "The renewal came before the switch"
    life.until("a refused look at the saved record", 40, lambda: (state / "refused-reads").exists(), child=child)
    # Shown again well before the writer's look after 85 seconds. The one after that comes when the next renewal is due.
    time.sleep(20)
    out, status = not life.serves(host, KEYS["key"], model), life.account_status(host, slot)
    print("Saved but not shown", slot, "| journal", life.journal(pool.cluster).get(slot), "| status", status, "| report",
          life.only_told("the report", lambda: life.listed_report(pool.release, KEYS["task"], 10)[0]), "| refused looks",
          len((state / "refused-reads").read_text().splitlines()), "| out", out)
    (state / "refuse-reads").unlink()
    back = time.time()
    if not life.looks_again(pool.release):
        time.sleep(100)
        print("Not on this release: the writer does not look again. Afterwards serves", life.serves(host, KEYS["key"], model),
              "| status", life.account_status(host, slot), "| journal", life.journal(pool.cluster).get(slot),
              "| renewals", len(life.renewals(host, slot)) - before)
        return
    verdicts.check(verdicts.waits_for_the_store(out, status))
    # The writer looks again after 1, 5, 21, 85 and 341 seconds, as after a refusal.
    life.until("the account to serve again by itself", 330, lambda: life.serves(host, KEYS["key"], model), every=3, child=child)
    asked = len(life.renewals(host, slot)) - before
    print("Serves again", round(time.time() - back), "s after the store showed it. The provider was asked", asked, "time. Journal",
          life.journal(pool.cluster)[slot], "| status", life.account_status(host, slot))
    verdicts.check(verdicts.back_by_itself(asked, life.journal(pool.cluster)[slot][1]))
    assert slot not in life.held(pool.cluster)
    ended = life.next_renewal(host, slot, 330, child)
    print("Its next renewal ended as", ended["result"], round(ended["at"] / 1000 - life.renewals(host, slot)[before]["at"] / 1000),
          "s after the first")
    assert ended["result"] == "sent"
    life.until("the account to serve after its next renewal", 60, lambda: life.serves(host, KEYS["key"], model), every=3, child=child)
    assert slot not in life.held(pool.cluster)


def turns(pool, slot):
    return len(life.events(pool.host, slot=slot, kind="turn", step="start"))


def stays_out(pool, slot, seen, child):
    """Nobody uses the old sign-in again: no renewal, no request, and a person is told."""
    for model in SHARED:
        assert life.serves(pool.host, KEYS["key"], model, seconds=90, child=child)
    time.sleep(130)
    state = life.account_state(pool.host, slot)
    since = len(life.renewals(pool.host, slot)) - seen[0], turns(pool, slot) - seen[1]
    print("Afterwards", slot, "| journal", life.journal(pool.cluster).get(slot), "| status", state,
          "| renewals", since[0], "requests", since[1])
    assert not life.serves(pool.host, KEYS["key"], OWN[slot]) and slot in life.held(pool.cluster)
    verdicts.check(verdicts.stays_out(state, len(life.renewals(pool.host, slot)) - seen[0], turns(pool, slot) - seen[1]))
    life.one_at_a_time(pool.host)


def refused_commits(pool, key):
    """The writer keeps the new sign-in in memory and tries again for up to 65 minutes, with the account closed."""
    KEYS["key"] = key
    seen = None
    with pool.case("the store refuses the new sign-in and takes it later", release=pool.release), \
            pool.run("refused") as (child, task, project, token):
        KEYS["task"] = task
        with pool.case("the store takes writes again"):
            count, _ = refused(pool, "k3", child)
            with life.Load(key, SHARED) as load:
                time.sleep(100)
            load.report("while the store refuses", longest=30)
            (pool.host / REFUSES).unlink()
            # The writer asks the store again after 1, 5, 21, 85 and 341 seconds, then every ten minutes.
            back = time.time()
            life.until("the account to serve again by itself", 330, lambda: life.serves(pool.host, key, OWN["k3"]), every=3,
                       child=child)
            print("Served again", round(time.time() - back), "s after the store took writes. Journal",
                  life.journal(pool.cluster)["k3"])
            assert len(life.renewals(pool.host, "k3")) == count and "k3" not in life.held(pool.cluster)
        with pool.case("the store saves the new sign-in and does not show it"):
            saved_unread(pool, child)
        seen = refused(pool, "k4", child)
        stopping = time.time()
    with pool.case("a planned stop does not wait for the store", release=pool.release):
        assert seen, "The case before did not get that far"
        print("Planned stop with a refused commit took", round(time.time() - stopping), "s")
        assert time.time() - stopping < 120
        (pool.host / REFUSES).unlink()
        with pool.run("after-the-stop") as (child, task, project, token):
            KEYS["task"] = task
            stays_out(pool, "k4", seen, child)
            with pool.case("the writer is replaced while the store refuses"):
                seen = refused(pool, "k5", child)
                replace(pool, host_observer.HostObserver(pool.release), key, child, task, project, token)
                (pool.host / REFUSES).unlink()
                stays_out(pool, "k5", seen, child)
