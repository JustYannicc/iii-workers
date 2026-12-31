"""Every account is used up, fifty agents go on asking, and the database is slow. Does a writer that only refuses end over it?

The same load as in `denied`, for ninety seconds. Every answer of the database reaches the pool later, for all its parts and for both
releases alike: 8 ms, and 16 ms. Three rounds of each release with each of them, each round with a fresh start. What a simple question
to the database really takes that way is measured before each round.

What counts was fixed before the first of these rounds. With 8 ms the candidate never ends for good. A database 16 ms away is no setup
that is supported: an end there is red and stays a known limit, as long as the candidate ends in no more rounds than the earlier release.
And as long as the candidate's writer lives through a round, every refusal of it is in the records, not one missing and not one more.
If it ends, what is missing is printed and doesn't count: a crash may lose the last second.
"""
from collections import Counter
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import time
from urllib.parse import unquote, urlsplit

import database
import pool14
import routes
from cases import case, clean, finish
from pool14 import SLOTS, ended_for_good, is_open, operator
from store_burst import PEOPLE, PERSON, ROUTE_MS, STREAMS
from store_busy import Keys, Writer, noted
from store_denied import AGENTS, ask, over, shown_load
from store_refusals import QUARTER, matches, recorded, refusals, written
from store_restarts import control, writer
from store_states import Table

HERE = Path(__file__).resolve().parent
LOAD, NEAR, FAR = 90, 8, 16
# (ms, release). The order is swapped every round.
PLAN = [(ms, name) for ms in (NEAR, FAR) for name in ("earlier", "candidate", "candidate", "earlier", "earlier", "candidate")]
QUESTIONS = 200
# What the host's history says of a writer that did not go on by itself.
ENDINGS = {"writer_exit", "restart_waiting", "restart_starting", "restart_blocked", "terminal"}
CAUSES = {"settlement_failed", "settlement_deadline", "writer_fault", "readiness_grace_expired"}


@contextmanager
def slower(host, cluster, ms, program=("node", HERE / "slow_database.mjs")):
    """The pool's own files name the relay's port instead of the database's. Afterwards they are as before."""
    files = {path: path.read_text() for path in sorted((host / "inputs").iterdir()) if path.is_file() and path.suffix in (".dsn", ".json")}
    direct = f"@{cluster.address}:{cluster.port}/"
    ours = {path: text for path, text in files.items() if direct in text}
    assert {path.name for path in ours} >= {"writer.dsn", "access.json"}, "The database is named elsewhere"
    with subprocess.Popen([*program, cluster.address, str(cluster.port), str(ms)], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True) as relay:
        try:
            port = int(relay.stdout.readline())
            for path, text in ours.items():
                # The same file with the same owner and mode.
                path.write_text(text.replace(direct, f"@{cluster.address}:{port}/"))
            yield relay
        finally:
            for path, text in ours.items():
                path.write_text(text)
            relay.terminate()
            print("  The slow database, ms for each answer", ms, relay.stdout.readline().strip(), flush=True)


def endings(history, began):
    """What says that a writer ended, or was about to be ended, with the second of the load. Pure."""
    return [(round((row.get("at") or 0) / 1000 - began, 1), f"{row['state']} {row['cause']}") for row in history
            if (row.get("at") or 0) / 1000 >= began and (row["state"] in ENDINGS or row["cause"] in CAUSES)]


def looks(rows, since, until):
    """Every look of the supervisor that began in that time: (second, at whom, ms, what it heard). One without an end was given up. Pure."""
    begun, found = {}, []
    for row in rows:
        at, one, what, rest = row.split(" ", 3)
        name = rest.split(" ", 1)[0]
        if name not in ("pools::status", "access::status", "ledger::status", "generation"):
            continue
        if what == "begins":
            if since <= float(at) <= until:
                begun[one] = [float(at) - since, name.split("::")[0], None, "given up"]
                found.append(begun[one])
        elif one in begun:
            row_, reason = begun.pop(one), re.search(r'"(?:reason|state)":"([a-z_]{1,40})"', rest.replace(" ", ""))
            row_[2] = round(1000 * (float(at) - since - row_[0]))
            row_[3] = reason[1] if reason else "ready" if '"ready":true' in rest.replace(" ", "") else "not ready" if '"ready":false' in rest.replace(" ", "") else rest.split()[2] if len(rest.split()) > 2 else "nothing"
    # The length comes from the exact beginning. Only what is shown is rounded.
    return [(round(second, 1), *rest) for second, *rest in found]


def times(text):
    """(how many, median, 95 %, slowest) in ms, from what psql says of each question. Pure."""
    found = sorted(float(ms) for ms in re.findall(r"^Time: ([0-9.]+) ms", text, re.M))
    return (len(found), round(found[len(found) // 2], 1), round(found[int(len(found) * .95)], 1), round(found[-1], 1)) if found else (0, None, None, None)


def answer_time(host, ca):
    """What a simple question takes on an open connection, the way the pool reaches its database."""
    address = urlsplit((host / "inputs/writer.dsn").read_text().strip())
    # The password goes through the environment of this one program, never through its arguments.
    env = {**os.environ, "PGHOST": address.hostname, "PGPORT": str(address.port), "PGUSER": address.username, "PGPASSWORD": unquote(address.password),
           "PGDATABASE": address.path.strip("/"), "PGSSLMODE": "verify-full", "PGSSLROOTCERT": str(ca / "ca.crt"), "PGCONNECT_TIMEOUT": "10", "LC_ALL": "C"}
    done = subprocess.run([str(database.PG_BIN / "psql"), "-XAt"], input="\\timing on\n" + "SELECT 1;\n" * QUESTIONS, env=env, text=True,
                          capture_output=True, timeout=60)
    assert done.returncode == 0, "The database could not be asked"
    return times(done.stdout)


def verdict(rows):
    """(whether it holds the release back, why). None: a round is missing, so nobody can say. Only an end for good counts
    here. A writer that is replaced by itself is red in its own cell. `rows`: (ms, release, round). Pure."""
    own = [(ms, row) for ms, name, row in rows if name == "candidate"]
    ends = {(ms, name): sum(row["ended"] for at, who, row in rows if (at, who) == (ms, name)) for ms, name in PLAN}
    if ends[NEAR, "candidate"]:
        return True, f"with {NEAR} ms the candidate ended for good in {ends[NEAR, 'candidate']} rounds"
    if any(row["lived"] and not row["fits"] for _, row in own):
        return True, "the candidate's writer lived, and its records are not exactly the refusals. Until that is explained"
    if sorted((ms, name) for ms, name, _ in rows) != sorted(PLAN):
        return None, "a round is missing"
    if ends[FAR, "candidate"] > ends[FAR, "earlier"]:
        return True, f"with {FAR} ms the candidate ended in more rounds than the earlier release: {ends[FAR, 'candidate']} and {ends[FAR, 'earlier']}"
    return False, f"with {FAR} ms the candidate ended in {ends[FAR, 'candidate']} rounds, the earlier release in {ends[FAR, 'earlier']}: a known limit"


def one_round(table, pool, host, cluster, name, keys):
    bearers = keys.fresh()
    since = int(time.time() // QUARTER * QUARTER)
    before = Counter(tuple(row) for row in written(cluster, since)[0])
    there = writer(pool.project)
    assert there, "No writer runs before the load"
    closed, watch, began = pool14.Closings(lambda: is_open(pool), .1), Writer(pool.project), time.time()
    answers, threads = ask(lambda number: bearers[number % PEOPLE], AGENTS, LOAD)
    all_over = over(threads, LOAD + 200)
    shown_load(table, name, pool, answers, began, closed, watch)
    # A writer that has given up may need a moment to be gone.
    time.sleep(20)
    said = endings(operator(pool.release), began)
    state = {"the same writer": writer(control()["project"]) == there, "started anew by itself": control()["launches"], "ended for good": ended_for_good(pool, began),
             "the host's history, second of the load": said}
    lived = state["the same writer"] and not state["started anew by itself"] and not state["ended for good"] and not said
    table.note(f"RESULT, {name}: the writer", ("stays" if lived else "ENDED", state))
    table.note(f"{name}: every look of the supervisor (second, at whom, ms, what it heard)", looks(noted(host), began, time.time()))
    rows, took, most, waiting = written(cluster, since)
    table.note(f"{name}: records that waited for Ledger at most, and at the end, seconds", (most, waiting, took))
    rows = [list(row) for row in (Counter(tuple(row) for row in rows) - before).elements()]
    return {"lived": lived, "ended": state["ended for good"], "answers": answers, "rows": rows, "all over": all_over, "state": state}


def round_of(table, host, ca, cluster, release, task, name, keys, ms):
    with slower(host, cluster, ms):
        table.note(f"RESULT, {name}: what `SELECT 1` takes: (how many, median, 95 %, slowest) in ms", lambda: answer_time(host, ca))
        return started_round(table, host, cluster, release, task, name, keys)


def started_round(table, host, cluster, release, task, name, keys):
    with pool14.started(host, release, task) as pool:
        table.note(f"{name}: seconds to ready", round(pool.ready(), 1))
        pool.front()
        found = one_round(table, pool, host, cluster, name, keys)
    # No account has room at any time, so nothing is ever booked.
    found["fits"], found["numbers"] = matches(refusals(found["answers"], booked=False), recorded(found["rows"]))
    table.note(f"{name}: refusals and records", found["numbers"])
    clean(release)
    return found


def exercise(work, host, tasks, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": installer(work, host, one, 1, 1), "candidate": installer(work, host, two, 2, 2)}
    earlier, failures, rows, keys = releases["earlier"], [], [], Keys(host, PEOPLE)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in earlier.images}))
    table = Table("denied-slow", failures)
    with database.provision(host, earlier.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)
        with pool14.started(host, earlier.directory, tasks / "people") as pool:
            pool.ready()
            check(pool.project, earlier.images, directory_only=True, seeded=PEOPLE - 1)
        pool14.Provider(host).settings(quota={"round": 1, "answer": 0, "used": dict.fromkeys(SLOTS, 100)})
        table.note("RESULT, without the relay: what `SELECT 1` takes: (how many, median, 95 %, slowest) in ms", lambda: answer_time(host, ca))
        for number, (ms, name) in enumerate(PLAN, 1):
            release, called = releases[name], f"round {number}, {name}, {ms} ms"
            with case(failures, called, release=release.directory):
                rows.append((ms, name, round_of(table, host, ca, cluster, release.directory, tasks / f"round-{number}-{name}", called, keys, ms)))
    for ms, name, row in rows:
        table.note(f"RESULT, {name}, {ms} ms", ("lives" if row["lived"] else "ENDED", row["numbers"]))
    for number, (ms, name, row) in enumerate(rows, 1):
        if name == "candidate":
            table.cell(f"round {number}, {ms} ms: every agent got its answers", row["all over"], len(row["answers"]))
            table.cell(f"round {number}, {ms} ms: the writer stays", row["lived"], row["state"])
            if row["lived"]:
                table.cell(f"round {number}, {ms} ms: every refusal is written down exactly once", row["fits"], row["numbers"])
            else:
                table.note(f"round {number}, {ms} ms: the writer ended, so not judged: refusals and records", row["numbers"])
    holds, why = verdict(rows)
    table.note("RESULT, by the rule fixed before the run", ({True: "HOLDS THE RELEASE BACK", False: "does not hold the release back", None: "CAN'T BE SAID"}[holds], why))
    table.sign_ins()
    finish(failures)
