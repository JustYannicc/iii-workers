"""Every account is used up, fifty agents go on asking, and the database is slow. Does a writer that only refuses end over it?

The same load as in `denied`, for ninety seconds. Every answer of the database reaches the pool later, for all its parts and for both
releases alike. How much later is found with the earlier release alone: 8 ms, and if its writer lives through that, 16 ms, never
more. Then the candidate has to live through exactly that, and every refusal has to be in its records or be named as lost.

If the earlier release lives through 16 ms as well, this job shows no difference between the two, and says so.
"""
from collections import Counter
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import time

import database
import pool14
import routes
from cases import case, clean, finish
from pool14 import SLOTS, ended_for_good, is_open, operator
from store_burst import PEOPLE, PERSON, ROUTE_MS, STREAMS
from store_busy import Keys, Writer
from store_denied import AGENTS, ask, over, shown_load
from store_refusals import QUARTER, Log, lost, matches, recorded, refusals, written
from store_restarts import control, writer
from store_states import Table

HERE = Path(__file__).resolve().parent
LOAD, STRENGTHS = 90, (8, 16)
# What the host's history says of a writer that did not go on by itself.
ENDINGS = {"writer_exit", "restart_waiting", "restart_starting", "restart_blocked", "terminal"}
CAUSES = {"settlement_failed", "settlement_deadline", "writer_fault", "readiness_grace_expired"}


@contextmanager
def slower(host, cluster, ms):
    """The pool's own files name the relay's port instead of the database's. Afterwards they are as before."""
    files = {path: path.read_text() for path in sorted((host / "inputs").iterdir()) if path.is_file() and path.suffix in (".dsn", ".json")}
    direct = f"@{cluster.address}:{cluster.port}/"
    ours = {path: text for path, text in files.items() if direct in text}
    assert {path.name for path in ours} >= {"writer.dsn", "access.json"}, "The database is named elsewhere"
    with subprocess.Popen(["node", HERE / "slow_database.mjs", cluster.address, str(cluster.port), str(ms)], stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, text=True) as relay:
        try:
            port = int(relay.stdout.readline())
            for path, text in ours.items():
                # The same file with the same owner and mode.
                path.write_text(text.replace(direct, f"@{cluster.address}:{port}/"))
            yield
        finally:
            for path, text in ours.items():
                path.write_text(text)
            relay.terminate()
            print("  The slow database, ms for each answer", ms, relay.stdout.readline().strip(), flush=True)


def endings(history, began):
    """What says that a writer ended, or was about to be ended, with the second of the load. Pure."""
    return [(round((row.get("at") or 0) / 1000 - began, 1), f"{row['state']} {row['cause']}") for row in history
            if (row.get("at") or 0) / 1000 >= began and (row["state"] in ENDINGS or row["cause"] in CAUSES)]


def by_the_load(said):
    """Whether the first of them falls into the load. One before it isn't in there, and one after it says nothing about the load. Pure."""
    return bool(said) and said[0][0] <= LOAD


def one_round(table, pool, host, cluster, name, keys):
    bearers = keys.fresh()
    since = int(time.time() // QUARTER * QUARTER)
    before = Counter(tuple(row) for row in written(cluster, since)[0])
    log, there = Log(pool.project), writer(pool.project)
    assert there, "No writer runs before the load"
    closed, watch, began = pool14.Closings(lambda: is_open(pool), .1), Writer(pool.project), time.time()
    answers, threads = ask(lambda number: bearers[number % PEOPLE], AGENTS, LOAD)
    all_over = over(threads, LOAD + 200)
    shown_load(table, name, pool, answers, began, closed, watch)
    # A writer that has given up may need a moment to be gone.
    time.sleep(20)
    said = endings(operator(pool.release), began)
    state = {"the same writer": writer(control()["project"]) == there, "started anew by itself": control()["launches"], "ended for good": ended_for_good(pool, began),
             "the host's history, second of the load": said, "ended by the load": by_the_load(said)}
    lived = state["the same writer"] and not state["started anew by itself"] and not state["ended for good"] and not said
    table.note(f"RESULT, {name}: the writer", ("stays" if lived else "ENDED", state))
    rows, took, most, waiting = written(cluster, since)
    table.note(f"{name}: records that waited for Ledger at most, and at the end, seconds", (most, waiting, took))
    rows = [list(row) for row in (Counter(tuple(row) for row in rows) - before).elements()]
    return {"lived": lived, "answers": answers, "rows": rows, "log": log, "all over": all_over, "state": state}


def round_of(table, host, cluster, release, task, name, keys, ms):
    with slower(host, cluster, ms), pool14.started(host, release, task) as pool:
        table.note(f"{name}: seconds to ready", round(pool.ready(), 1))
        pool.front()
        found = one_round(table, pool, host, cluster, name, keys)
    # The log is whole only once the writer is gone.
    lines, whole = found["log"].finish()
    found["missing"] = lost(lines) if lines else None
    table.note(f"{name}: the writer's log: lines, whole, about lost refusals", (len(lines), whole, [line[:300] for line in lines if "denial_record" in line][:20]))
    found["fits"], found["numbers"] = matches(refusals(found["answers"]), recorded(found["rows"]), found["missing"])
    table.note(f"{name}: refusals and records", found["numbers"])
    clean(release)
    return found


def exercise(work, host, tasks, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    earlier, candidate = installer(work, host, one, 1, 1), installer(work, host, two, 2, 2)
    failures, keys = [], Keys(host, PEOPLE)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in earlier.images}))
    table = Table("denied-slow", failures)
    with database.provision(host, earlier.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)
        with pool14.started(host, earlier.directory, tasks / "people") as pool:
            pool.ready()
            check(pool.project, earlier.images, directory_only=True, seeded=PEOPLE - 1)
        pool14.Provider(host).settings(quota={"round": 1, "answer": 0, "used": dict.fromkeys(SLOTS, 100)})
        strength, lived = STRENGTHS[-1], True
        for ms in STRENGTHS:
            with case(failures, f"the earlier release, {ms} ms", release=earlier.directory):
                found = round_of(table, host, cluster, earlier.directory, tasks / f"earlier-{ms}", f"the earlier release, {ms} ms", keys, ms)
                lived = found["lived"]
            if failures:
                # Without this the strength for the candidate is a guess.
                finish(failures)
            if not lived:
                # Otherwise it ended for another reason, and says nothing about the strength.
                table.cell(f"the earlier release, {ms} ms: its writer ended during the {LOAD} seconds of the load", found["state"]["ended by the load"], found["state"])
                if failures:
                    finish(failures)
                strength = ms
                break
        table.note("RESULT, what this job shows", f"no difference: the earlier release lives through {strength} ms as well, so nothing here proves that the writer survives more"
                   if lived else f"the earlier release's writer ends at {strength} ms")
        with case(failures, f"the candidate, {strength} ms", release=candidate.directory):
            name = f"the candidate, {strength} ms"
            found = round_of(table, host, cluster, candidate.directory, tasks / "candidate", name, keys, strength)
            table.cell(f"{name}: every agent got its answers", found["all over"], len(found["answers"]))
            table.cell(f"{name}: the writer stays", found["lived"], found["state"])
            table.cell(f"{name}: every refusal is written down, or said to be lost", found["fits"], found["numbers"])
    table.sign_ins()
    finish(failures)
