"""Every account is used up and fifty agents go on asking. Does the writer stay, and is every refusal in the records?

Fifty agents of fourteen people ask once a second for five minutes, over the end of a quarter hour, whatever the pool says about
waiting. In the middle two of the fourteen accounts come back, so that served and refused requests mix. Then the same once more
for a short time, with a planned stop in the middle of it, and a start with full accounts. A round of the earlier release comes
first. It is only printed: it shows whether this load is one that matters.
"""
from collections import Counter
import json
import threading
import time

import database
import pool14
import routes
from cases import case, clean, finish
from pool14 import CLAUDE, SLOTS, Answer, ended_for_good, every_account, is_open, key, operator
from store_agents import Keys
from store_burst import KINDS, PEOPLE, PERSON, ROUTE_MS, STREAMS
from store_busy import Writer
from store_refusals import QUARTER, WRITTEN, Log, lost, matches, recorded, refusals, rows_since, undisturbed, what, written
from store_restarts import compare, control, once_each, quarter_after, seals, writer
from store_states import MINUTE, Table

AGENTS, LOAD, SHORT, ALONE = 50, 5 * MINUTE, 40, MINUTE
# The load begins so long before the end of the quarter hour.
BEFORE = 150
# The two come back a minute after their limit ends, since the pool relies on no such end earlier. So nobody is served before the
# quarter hour is over, and its refusals can be compared one by one.
BACK = CLAUDE[:2]
ENDS = 30
# A start, fourteen sign-ins at six a minute, and something to spare. A writer never seals the quarter hour it started in.
START = 5 * MINUTE


def lasts(number, turn):
    """Milliseconds of an answer, between five and twenty seconds. Long ones, so that the places of the two are soon taken."""
    return 5000 + int((number * 7 + turn) * 0.6180339887 % 1 * 15000)


def ask(bearer_of, agents, seconds):
    """Each agent asks once a second, or as soon as its last answer is over, and takes no notice of what it is told."""
    answers, end, lock = [], time.time() + seconds, threading.Lock()

    def agent(number):
        time.sleep(number / agents)
        turn = 0
        while time.time() < end:
            answer = Answer(KINDS[number % 4], bearer_of(number), last=lasts(number, turn))
            with lock:
                answers.append(answer)
            answer.join(timeout=170)
            turn += 1
            time.sleep(max(0, answer.asked + 1 - time.time()))

    threads = [threading.Thread(target=agent, args=(number,), daemon=True) for number in range(agents)]
    for thread in threads:
        thread.start()
    return answers, threads


def over(threads, seconds):
    end = time.time() + seconds
    for thread in threads:
        thread.join(timeout=max(0, end - time.time()))
    return not any(thread.is_alive() for thread in threads)


def empty(host, back):
    """All accounts used up, the two of them until then."""
    pool14.Provider(host).settings(returns=dict.fromkeys(BACK, back), quota={"round": 1, "answer": 0, "used": {
        slot: 100 for slot in SLOTS if slot not in BACK}})


def seen_of(answers):
    return dict(Counter(f"{answer.status} {answer.code}, Retry-After {'long' if int(answer.retry_after or 0) > 60 else answer.retry_after}"
                        if not answer.complete else "served" for answer in answers))


def shown_load(table, name, pool, answers, began, closed, watch):
    table.note(f"{name}: what callers got", seen_of(answers))
    table.note(f"{name}: closings (second, for seconds)", closed.finish())
    table.note(f"{name}: the writer", watch.between(began, time.time()))
    watch.stop.set()
    table.note(f"{name}: what the host's history says", dict(Counter(
        f"{row['state']} {row['cause']}" for row in operator(pool.release) if (row.get("at") or 0) / 1000 >= began)))


def unread(answers, end):
    """When callers were told that the accounts can't be read, in seconds after the limit of the two ended. Pure."""
    at = sorted(round(answer.ended - end) for answer in answers if what(answer) == "inventory")
    return {"answers": len(at), "first, median, last": [at[0], at[len(at) // 2], at[-1]] if at else []}


def earlier_round(table, host, release, task, cluster):
    """The same load for the release before. Only printed."""
    end = round(time.time()) + START
    empty(host, end)
    with pool14.started(host, release, task) as pool:
        pool.ready()
        pool.front()
        keys, first = Keys(host), int(time.time() // QUARTER * QUARTER)
        before = Counter(tuple(row) for row in rows_since(cluster, first))
        closed, watch, began = pool14.Closings(lambda: is_open(pool), .1), Writer(pool.project), time.time()
        answers, threads = ask(keys.of, AGENTS, LOAD)
        over(threads, LOAD + 200)
        keys.stop.set()
        table.note("TO KNOW, the earlier release: ended for good", ended_for_good(pool, began))
        table.note("TO KNOW, the earlier release: replaced by itself", control()["launches"])
        shown_load(table, "TO KNOW, the earlier release", pool, answers, began, closed, watch)
        table.note("TO KNOW, the earlier release: 503 inventory_unavailable, seconds after the limit ended", unread(answers, end))
        rows = [list(row) for row in (Counter(tuple(row) for row in written(cluster, first)[0]) - before).elements()]
        table.note("TO KNOW, the earlier release: refusals and records", matches(refusals(answers), recorded(rows), 0)[1])
    clean(release)


def one_key(table, bearer, answers):
    """Fifty requests a second with one key. Nobody has an answer running, so it is never the person's own limit."""
    own, threads = ask(lambda _: bearer, AGENTS, ALONE)
    table.cell("one key alone: every agent got its answers", over(threads, ALONE + 60), len(own))
    got = Counter(answer.code for answer in own)
    table.cell("one key alone, no account free: nobody is told that it is their own limit", got["capacity"] > 0 and not got["rate_limited"], (
        len(own), dict(got), seen_of(own)))
    answers += own


def sealed(cluster, bucket, seconds=WRITTEN):
    """Until the quarter hour is closed: open records, certificates, whether the pool is past it, and seconds after its end."""
    end = max(time.time(), bucket + QUARTER) + seconds
    while (seen := seals(cluster, bucket)) != (0, 1, True) and time.time() < end:
        time.sleep(1)
    return seen, round(time.time() - bucket - QUARTER)


def losses(cluster, bucket):
    return int(cluster.admin(f"SELECT count(*) FROM public.ledger_usage_losses WHERE bucket = {bucket * 1000};", db="managed"))


def candidate_round(table, failures, host, candidate, task, cluster, checked):
    release = candidate.directory
    first = quarter_after(time.time() + START)
    end = first + QUARTER
    empty(host, end - ENDS)
    answers = []
    with pool14.started(host, release, task) as pool:
        table.note("seconds to ready", round(pool.ready(), 1))
        table.cell("ready before the quarter hour begins", time.time() < first - 10, round(first - time.time()))
        checked(pool)
        pool.front()
        keys, log, there, launched = Keys(host), Log(pool.project), writer(pool.project), time.time()
        time.sleep(max(0, first + 5 - time.time()))
        with case(failures, "one key alone"):
            one_key(table, keys.of(0), answers)
        time.sleep(max(0, end - BEFORE - time.time()))
        closed, watch, began = pool14.Closings(lambda: is_open(pool), .1), Writer(pool.project), time.time()
        load, threads = ask(keys.of, AGENTS, LOAD)
        table.cell("every agent got its answers", over(threads, LOAD + 200), len(load))
        answers += load
        shown_load(table, "all accounts used up", pool, load, began, closed, watch)
        table.note("503 inventory_unavailable, seconds after the limit ended", unread(load, end - ENDS))
        table.cell("busy enough: at least thirty requests a second until the two come back", sum(
            answer.asked < end for answer in load) >= 30 * BEFORE, sum(answer.asked < end for answer in load))
        rude = sum(answer.code == "rate_limited" for answer in load)
        table.cell("nobody is told that it is their own limit", not rude, rude)
        history = [row for row in operator(release) if (row.get("at") or 0) / 1000 >= launched]
        ended = [f"{row['state']} {row['cause']}" for row in history if row["state"] in ("writer_exit", "restart_waiting", "restart_blocked", "terminal")
                 or row["cause"] == "readiness_grace_expired"]
        table.cell("the writer stays", writer(control()["project"]) == there and not control()["launches"] and not ended, ended)
        turns = pool.provider.events("turn", since=launched) + pool.provider.events("full", since=launched)
        early = [row["slot"] for row in turns if row["at"] / 1000 < end - ENDS]
        table.cell("nothing reached a provider while every account was used up", not early, Counter(early))
        by = Counter(row["slot"] for row in turns)
        table.cell("the two that came back serve, and nothing reached the other twelve", set(by) == set(BACK), dict(by))
        table.note("they serve again, seconds after their limit ended", round(min((row["at"] / 1000 for row in turns), default=0) - end + ENDS, 1))
        rows, took, most, waiting = written(cluster, first)
        table.cell("Ledger has every record two minutes later", not waiting, {"waiting at the end": waiting, "most at once": most, "seconds": took})
        got, noted = refusals(answers), recorded(rows)
        table.note("refusals callers got, by quarter hour", {time.strftime("%H:%M", time.gmtime(at)): dict(row) for at, row in got.items()})
        table.note("refusals written down, by quarter hour", {time.strftime("%H:%M", time.gmtime(at)): dict(row) for at, row in noted.items()})
        own, wrote = got.get(first, Counter()), noted.get(first, Counter())
        table.cell("the first quarter hour: every refusal that names an end is written as denied, and no other", abs(
            own["full, long wait"] - wrote["denied"]) <= own["near an end"] + got.get(end, Counter())["near an end"] + own["unknown"], (
                own["full, long wait"], wrote["denied"], "near its end", own["near an end"]))
        seen, after = sealed(cluster, first)
        table.cell("the first quarter hour is sealed once, with nothing open and nothing lost", seen == (0, 1, True) and not losses(cluster, first), (
            seen, "seconds after its end", after, "marked as lost", losses(cluster, first)))
        kept = sum(row[4] == first * 1000 for row in rows)
        # The planned stop in the middle of a load.
        # Nobody signs in while the pool stops. A key that is renewed after nine of its fifteen minutes lasts until then.
        keys.stop.set()
        keys.join(timeout=120)
        last, threads = ask(keys.of, AGENTS, SHORT)
        time.sleep(SHORT / 2)
        stopping = time.time()
        print("  The planned stop begins", flush=True)
    table.note("the planned stop took seconds", round(time.time() - stopping))
    over(threads, SHORT + 180)
    answers += last
    table.note("around the planned stop: what callers got", seen_of(last))
    table.cell("the planned stop was one", control()["state"] == "stopped", control()["state"])
    said, whole = log.finish()
    missing = lost(said) if said else None
    # Judged only now, since the log is whole only now.
    fine, numbers = undisturbed(got, noted, missing)
    table.cell("RESULT, before the planned stop: every refusal is written down exactly once, or said to be lost", fine, numbers)
    table.note("the writer's log: lines, whole, lines about lost refusals", (len(said), whole, [line[:300] for line in said if "denial_record" in line][:20]))
    return answers, first, missing, kept


def exercise(work, host, tasks, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    earlier, candidate = installer(work, host, one, 1, 1), installer(work, host, two, 2, 2)
    failures = []
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in earlier.images}))
    table = Table("denied", failures)
    with database.provision(host, earlier.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)
        seeded = []

        def checked(pool, release):
            # The directory is filled once, by whichever pool comes first.
            if not seeded:
                check(pool.project, release.images, directory_only=True, seeded=PEOPLE - 1)
                seeded.append(True)

        # Its round makes nothing red. But without it nobody is in the directory.
        with pool14.started(host, earlier.directory, tasks / "people") as pool:
            pool.ready()
            checked(pool, earlier)
        with case([], "to know, not judged: the earlier release", release=earlier.directory):
            earlier_round(table, host, earlier.directory, tasks / "earlier", cluster)
        found = None
        with case(failures, "every account used up", release=candidate.directory):
            found = candidate_round(table, failures, host, candidate, tasks / "candidate", cluster, lambda pool: checked(pool, candidate))
        if found:
            answers, first, missing, kept = found
            with case(failures, "a start with full accounts", release=candidate.directory):
                pool14.Provider(host).settings()
                with pool14.started(host, candidate.directory, tasks / "again") as pool:
                    pool.ready()
                    pool.front()
                    rows, *_ , waiting = written(cluster, first)
                    good, numbers = matches(refusals(answers), recorded(rows), missing)
                    # If the numbers don't fit, these say on which side to look.
                    table.note("the whole run: records by place, status and whether anything was sent", dict(Counter(
                        f"{row[0]}, {row[1]}, {'nothing sent' if row[2] == 0 else 'sent'}, {'last' if row[5] else 'moved on'}" for row in rows)))
                    for name, by in (("callers got", refusals(answers)), ("written down", recorded(rows))):
                        table.note(f"the whole run, by quarter hour: {name}", {time.strftime("%H:%M", time.gmtime(at)): dict(row) for at, row in sorted(by.items())})
                    table.cell("RESULT, every refusal of the whole run is written down exactly once, or said to be lost", good and not waiting, numbers)
                    table.cell("the sealed quarter hour did not change", sum(row[4] == first * 1000 for row in rows) == kept, kept)
                    received = [answer.tokens for answer in answers if answer.complete]
                    turns = [row["tokens"] for row in pool.provider.events("turn", since=first)]
                    seen = compare([row[:4] for row in rows], turns, received)
                    table.cell("every answer's usage is booked exactly once", once_each(seen), seen)
                    every_account(pool, [key(host), key(host, "proof-person-2")])
    table.sign_ins()
    finish(failures)
