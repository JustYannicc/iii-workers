"""A pool that is stopped, or whose writer is replaced, in the middle of a renewal."""
import time

import host_observer
import inside
import inside_replacements
import life
from cases import finish

SHARED = ["gpt-5", "claude-sonnet-5-6"]


def arm(pool, slot, what, child):
    """The next renewal of this account does that. The one after it is far away. Returns when it has started."""
    life.switch(pool.host, f"life-{slot}", 7200)
    life.switch(pool.host, f"exchange-{slot}", what)
    before = len(life.renewals(pool.host, slot))
    life.until(f"{slot}'s renewal", 260, lambda: len(life.renewals(pool.host, slot)) > before, every=0.1, child=child)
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
            assert end["result"] == "sent" and end["at"] / 1000 > stopping and not life.held(pool.cluster)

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
            assert set(life.held(pool.cluster)) == {"c2"} and state == "uncertain"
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
    finish(pool.failures)
