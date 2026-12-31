"""Many requests in the same moment on fourteen accounts, with an office route whose proof takes 300 ms.

One member with a few agents sends twenty at once. Is anybody refused, how long do they wait, does the pool stay
ready, and what do the members' real clients make of a refusal? The yardstick for a release is 56 at once, none refused.
"""
from collections import Counter
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import threading
import time

import database
import inside_calls
import observe
import pool14
import routes
from cases import case, clean, finish
from pool14 import SLOTS, Answer, burst, check_ms, every_account, key, once, route_asked
from store_size import Load
from store_states import Table

HERE = Path(__file__).resolve().parent
STREAMS, PERSON, PEOPLE, ROUTE_MS = 8, 24, 14, 300


def withdrawn(pool, since):
    """When the supervisor took the pool's ready file away, and how long it was gone."""
    rows = [(at, value) for at, name, value in pool.changes if name == "admitted" and at >= since]
    gone = []
    for index, (at, value) in enumerate(rows):
        if value is False:
            back = rows[index + 1][0] if index + 1 < len(rows) else time.time()
            gone.append(f"at {round(at - since)} s for {round(back - at)} s")
    return gone


def questions(cluster):
    """How often each question was put to the pool's database since its start. BEGIN and COMMIT are not counted."""
    rows = json.loads(cluster.admin("""SELECT coalesce(json_object_agg(what, calls), '{}'::json) FROM (
        SELECT CASE WHEN query ILIKE '%pool_leases%' THEN 'lease ' ELSE 'other ' END || queryid || ' ' || left(regexp_replace(query, '\\s+', ' ', 'g'), 90) AS what, sum(calls)::bigint AS calls
        FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = 'managed')
        GROUP BY 1) found;"""))
    return Counter(rows)


def asked_for_one(pool, table, bearer, cluster, number=10):
    """What one request alone asks the database, without what the pool asks anyway."""
    def during(work):
        before, began = questions(cluster), time.time()
        work()
        return questions(cluster) - before, time.time() - began

    def requests():
        for _ in range(number):
            assert burst(pool, bearer, 1)["served"] == 1
            time.sleep(0.5)

    since = time.time()
    quiet, idle = during(lambda: time.sleep(15))
    table.note("quiet pool: the full ready answer, as the supervisor gets it", lambda: check_ms(pool.host, since, time.time()))
    seen, took = during(requests)
    each = {what: (calls - quiet[what] * took / idle) / number for what, calls in seen.items()}
    table.note("questions to the database for one request", lambda: {
        "all": round(sum(each.values())), "about the lease": round(sum(
            calls for what, calls in each.items() if what.startswith("lease"))),
        "a second when quiet": round(sum(quiet.values()) / idle, 1)})
    for what, calls in sorted(each.items(), key=lambda row: -row[1])[:8]:
        print("   ", round(calls, 1), "times for one request:", what.split(" ", 2)[2])


def bursts(pool, table, host, cluster):
    bearer, since, spans = key(host), time.time(), {}
    alone = []
    for _ in range(10):
        began = time.time()
        alone += burst(pool, bearer, 1)["first byte s"][:1]
        spans.setdefault("one alone", []).append((began, time.time()))
        time.sleep(0.5)
    table.note("one alone, seconds to the first byte, ten times", sorted(alone))
    asked_for_one(pool, table, bearer, cluster)
    for number in (14, 28, 56):
        began = time.time()
        seen = burst(pool, bearer, number)
        spans[f"{number} at once"] = [(began, time.time())]
        table.cell(f"{number} at once, none refused", seen["served"] == number, seen)
        time.sleep(5)
    three = time.time()
    for turn in range(1, 4):
        began = time.time()
        seen = burst(pool, bearer, 56)
        table.cell(f"burst {turn} of three, 56 at once, none refused", seen["served"] == 56, seen)
        time.sleep(max(0, began + 10 - time.time()))
    table.cell("the ready file stays through three bursts", not withdrawn(pool, three), withdrawn(pool, three))
    table.note("ready file gone in all of this part", lambda: withdrawn(pool, since))
    for name, times in spans.items():
        table.note(f"asked for the state of the office line, {name}",
                   [(round(1000 * (until - began)), "ms", route_asked(host, began, until)) for began, until in times])


def together(rows):
    """Short requests of several people in the same moment."""
    answers = [Answer(kind, bearer) for bearer, kind in rows]
    for answer in answers:
        answer.join(timeout=170)
    good = sorted(answer.waited for answer in answers if answer.complete)
    bad = [f"{answer.status} {answer.code}, Retry-After {answer.retry_after}" for answer in answers if not answer.complete]
    return len(good) == len(answers), {"served": f"{len(good)} of {len(answers)}", "median, slowest s": [
        good[len(good) // 2], good[-1]] if good else [], "refused": {word: bad.count(word) for word in set(bad)}}


KINDS = ("claude", "claude", "claude", "codex")
# New requests a second, and for how many seconds. The first that is not met shows where the limit is.
RATES = ((3, 60), (5, 60), (7, 60), (10, 180))
# To know, not judged: for how many people is one pool enough?
BEYOND = ((20, 60), (40, 60))


def steady(keys, seconds, seen):
    """Each of these people sends one request after the other."""
    def one(bearer):
        end = time.time() + seconds
        while time.time() < end:
            answer = Answer("claude", bearer)
            answer.join(timeout=60)
            seen.append((answer.waited, answer.complete))
            time.sleep(0.3)

    threads = [threading.Thread(target=one, args=(bearer,), daemon=True) for bearer in keys]
    for thread in threads:
        thread.start()
    return threads


def waits(seen):
    values = sorted(waited for waited, _ in seen)
    return {"requests": len(values), "median, slowest s": [values[len(values) // 2], values[-1]] if values else [],
            "refused": sum(not complete for _, complete in seen)}


def long_answers(pool, bearer, number):
    """So many answers of one person that run until they are told to end."""
    running = []
    for index in range(number):
        answer = Answer(KINDS[index % 4], bearer, f"own{index}")
        answer.started.wait(30)
        running.append(answer)
    return running


def people(pool, table, host):
    keys = [key(host)] + [key(host, f"proof-person-{number}") for number in range(2, PEOPLE + 1)]
    print("People signed in", len(keys))
    for name, rows in (("one person, 24 at once", [(keys[0], KINDS[index % 4]) for index in range(PERSON)]),
                       ("14 people, 4 each at once", [(bearer, KINDS[index]) for bearer in keys for index in range(4)])):
        good, seen = together(rows)
        table.cell(f"{name}, none refused", good, seen)
        time.sleep(8)

    # Four others work quietly while one person has 24 answers running and sends 20 more.
    quiet, during = [], []
    for thread in steady(keys[1:5], 10, quiet):
        thread.join(timeout=60)
    running = long_answers(pool, keys[0], PERSON)
    live = sum(answer.status == 200 and answer.ended is None for answer in running)
    threads = steady(keys[1:5], 10, during)
    time.sleep(2)
    _, beyond = together([(keys[0], KINDS[index % 4]) for index in range(20)])
    for thread in threads:
        thread.join(timeout=60)
    table.note("four others while the pool is quiet", waits(quiet))
    table.cell("four others beside one person's 24 running and 20 more", not waits(during)["refused"], waits(during))
    table.cell("beyond the own limit of 24: 429, and the answer says when to try again", live == PERSON and beyond[
        "served"] == "0 of 20" and all("429" in word and "Retry-After 1" in word for word in beyond["refused"]), (live, beyond))
    clients(pool, table, host, keys[0], running)


def client(name, bearer):
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        for file in (name, "real_client.py"):
            shutil.copyfile(HERE / file, home / file)
            (home / file).chmod(0o555)
        bridge = home / "gateway.sock"
        with subprocess.Popen(["socat", f"UNIX-LISTEN:{bridge},fork,mode=0600", "TCP:127.0.0.1:18317"],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as relay:
            try:
                while not bridge.is_socket():
                    time.sleep(0.05)
                for path in (bridge, home):
                    os.chown(path, 65534, 65534)
                result = subprocess.run(["unshare", "--net", "--pid", "--mount-proc", "--fork", "--kill-child",
                                         "/usr/bin/python3", "-IBS", home / "real_client.py", name], cwd=home,
                                        input=bearer.encode("ascii"), capture_output=True,
                                        env={"PATH": os.defpath + ":/usr/sbin"}, timeout=110)
            finally:
                relay.terminate()
    return json.loads(result.stdout) if result.returncode == 0 else {"exit": "the client could not be started"}


def clients(pool, table, host, bearer, running):
    """Codex and Claude Code of somebody who is at the own limit: for good, and for a few seconds."""
    for name in ("codex", "claude"):
        table.note(f"{name}, no place at all", lambda name=name: client(name, bearer))
    for name in ("codex", "claude"):
        if not all(answer.ended is None for answer in running):
            running = long_answers(pool, bearer, PERSON)
        # The places come free after five seconds, so whoever is through later was refused before.
        timer = threading.Timer(5, lambda: [pool.provider.end(f"own{index}") for index in range(PERSON)])
        timer.start()
        seen = client(name, bearer)
        timer.join()
        # The client's own clock starts at least half a second after the timer, for its line to the Gateway has to stand first (real_client.py).
        table.cell(f"{name} gets through once places are free", seen["exit"] == 0 and seen["seconds"] + .5 >= 5, seen)
        for answer in running:
            answer.join(timeout=30)
        for index in range(PERSON):
            (pool.provider.folder / f"end/own{index}").unlink(missing_ok=True)


def ready_again(pool, seconds):
    """Asks by itself: the watcher's last word can be from before. Seconds until it says 200 and still does 2 s later."""
    began, since = time.time(), None
    while (now := time.time()) < began + seconds:
        if pool.readyz() != 200:
            since = None
        elif since is None:
            since = now
        elif now - since >= 2:
            return round(since - began, 1)
        time.sleep(0.25)
    return None


def unavailable(pool, table, bearer):
    """The writer stands still for some seconds, well below the supervisor's twenty. The Gateway answers by itself."""
    writer = inside_calls._node_pid(observe.processes(pool.project)["pools"])
    answers, began = [], time.time()
    os.kill(writer, signal.SIGSTOP)
    try:
        while time.time() < began + 13 and sum(answer.status == 503 for answer in answers) < 3:
            answers.append(Answer(KINDS[len(answers) % 4], bearer))
            answers[-1].join(timeout=1)
    finally:
        os.kill(writer, signal.SIGCONT)
    stood = round(time.time() - began, 1)
    for answer in answers:
        answer.join(timeout=60)
    own = [answer.retry_after for answer in answers if (answer.status, answer.code) == (503, "managed_unavailable")]
    table.cell("the Gateway's own 503 says when to try again", bool(own) and set(own) == {"5"}, (
        f"writer stood still for {stood} s", dict(Counter(
            f"{answer.status} {answer.code}, Retry-After {answer.retry_after}" for answer in answers))))
    ready = ready_again(pool, 30)
    again = ready is not None and pool.child.poll() is None
    table.cell("ready again after it, on the same supervisor", again, ready)
    if not again:
        # Before anything is cleaned up.
        pool14.evidence(pool)


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("burst", failures)
    assert STREAMS * len(SLOTS) == 112
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        with case(failures, "bursts", release=release), pool14.started(host, release, tasks / "bursts") as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            with case(failures, "a request on each account"):
                every_account(pool, key(host))
            with case(failures, "the figures"):
                bursts(pool, table, host, cluster)
            table.note("failed engine calls", [row.partition(" ")[2][:160] for row in pool14.failed_calls(host)][:8])
        access = host / "inputs/access.json"
        config = json.loads(access.read_text())
        config["policy"]["maxConcurrent"] = PERSON
        access.write_text(json.dumps(config))
        with case(failures, "people with the guide's limits", release=release), \
                pool14.started(host, release, tasks / "people") as pool:
            pool.ready()
            pool.front()
            people(pool, table, host)
            with case(failures, "the Gateway without its writer"):
                unavailable(pool, table, key(host))
            table.cell("still serves", once("claude", key(host)) == 200, pool.readyz())
    table.sign_ins()
    finish(failures)


def at_rate(pool, table, bearers, rate, seconds, cluster, judged=True):
    """New short requests at a steady pace, whatever the pool does. Nothing is sent again."""
    def cell(name, good, seen):
        if judged:
            table.cell(name, good, seen)
        else:
            table.note("TO KNOW, NOT JUDGED: " + name, ("yes" if good else "no", seen))

    before = questions(cluster)
    answers, began = [], time.time()
    while (number := len(answers)) < rate * seconds:
        answers.append(Answer(KINDS[number % 4], bearers[number % len(bearers)]))
        time.sleep(max(0, began + (number + 1) / rate - time.time()))
    sent = time.time() - began
    for answer in answers:
        answer.join(timeout=60)
    asked, until = questions(cluster) - before, time.time()
    done = [answer for answer in answers if answer.complete]
    first = sorted(answer.waited for answer in done)
    bad = Counter(f"{answer.status} {answer.code}, Retry-After {answer.retry_after}" for answer in answers
                  if not answer.complete)
    seen = {"asked": len(answers), "served": len(done), "refused": dict(bad), "pace kept": round(len(answers) / sent, 1),
            "served a second": round(sum(answer.first <= began + sent for answer in done) / sent, 1),
            "first byte s, median, 95 %, slowest": [first[len(first) // 2], first[int(len(first) * .95)], first[-1]]
            if first else []}
    cell(f"{rate} new requests a second for {seconds} s, none refused", len(done) == len(answers), seen)
    cell(f"{rate} a second: median first byte under a second", bool(first) and first[len(first) // 2] < 1,
               first[len(first) // 2] if first else None)
    # What the pool asks anyway is in these. At a quiet moment it is measured on its own.
    line = route_asked(pool.host, began, until)["asked"]
    table.note(f"{rate} a second: asked for each request sent", lambda: {
        "database": round(sum(asked.values()) / len(answers), 1), "about the lease": round(sum(
            calls for what, calls in asked.items() if what.startswith("lease")) / len(answers), 1),
        "state of the office line": round(line / len(answers), 1)})
    table.note(f"{rate} a second: the full ready answer, as the supervisor gets it",
               lambda: check_ms(pool.host, began, began + sent))
    cell(f"{rate} a second: the ready file stays", not withdrawn(pool, began), withdrawn(pool, began))
    unready = [round(at - began) for at, name, value in pool.changes if name == "front" and value != 200 and at > began]
    cell(f"{rate} a second: Gateway says ready all the time", not unready, unready)


def steady_load(work, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table, limits = Table("steady", failures), json.loads((host / "limits.json").read_bytes())
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        with case(failures, "steady load", release=release), pool14.started(host, release, tasks / "steady") as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            bearers = [key(host)] + [key(host, f"proof-person-{number}") for number in range(2, PEOPLE + 1)]
            with case(failures, "a request on each account"):
                every_account(pool, bearers[0])
            with case(failures, "one alone"):
                asked_for_one(pool, table, bearers[0], cluster)
            for rate, seconds in RATES + BEYOND:
                load, began = Load(pool.project, limits), time.time()
                with case(failures, f"{rate} a second"):
                    at_rate(pool, table, bearers, rate, seconds, cluster, judged=(rate, seconds) in RATES)
                # Beyond what is asked of the pool this is only shown, and fails nothing.
                load.finish(table if (rate, seconds) in RATES else Table("steady, to know, not judged", []))
                time.sleep(15)
                # Not every pace is promised, but no pace may end the pool. Nothing after that would mean anything.
                gone = pool14.ended_for_good(pool, began)
                table.cell(f"{rate} a second: the pool doesn't end for good", not gone, pool.control())
                if gone:
                    pool14.evidence(pool)
                    break
            else:
                table.cell("still serves", once("claude", bearers[0]) == 200, pool.readyz())
        # A pool that waits for a person gets the guide's steps.
        clean(release)
    table.sign_ins()
    finish(failures)
