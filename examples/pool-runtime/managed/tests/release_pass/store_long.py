"""Does a pool on a slow machine stand still for a moment when it gets ten new requests a second for a long time, and does the release
before it do that too?

The run that was red had a slow machine: its writer used about one processor for ten requests a second, twice as much as on a fast one.
Here both releases take turns on ONE machine and its database, half of the jobs with the candidate first. Each pool begins like the red
one: 3, 5 and 7 a second for a minute each, then ten a second, for fifteen minutes without a break.

On a fast machine both pools' Gateway and writer get only as much processor time as a slow machine would give them. Those results are
printed as SLOWED BY HAND and are a hint, no proof: one thread by itself is still as fast as before.

Nothing here judges a pool. Red means only that it wasn't measured. What stopped, if something did, is in the seconds around it.
"""
import json
import subprocess
import threading
import time

import database
import observe
import pool14
import routes
import store_quarter
from cases import case, clean, finish
from pool14 import every_account
from store_burst import PEOPLE, ROUTE_MS, STREAMS
from store_quarter import LOGS, RATE, Database, People, Seconds, by_second, costs, database_seconds, dearest, own_log, send, tell, used
from store_slow import looks
from store_states import Table
from watch_closely import ROLES, Closely, Disk, disk_seconds, figures, late_helpers, line, loop_seconds

SMALLER = ((3, 60), (5, 60), (7, 60))
LONG, KEYS_AFTER, AROUND, SLOW_S = 900, 300, 5, 1.5
# The writer's processors at seven a second, in the runs before: about 0.35 on a fast machine, about 0.75 on a slow one.
SLOW, SLOW_USUAL, INSTALLED = .56, .75, 2


def speed(rows, since, until):
    """The writer's processors on average between two moments, or None if it wasn't seen. Pure."""
    values = [parts["pools"] for parts, *_ in used(rows, since, until).values() if "pools" in parts]
    return round(sum(values) / len(values), 2) if values else None


def share(found):
    """How many processors a container may use here so that it gets as much done as with two on a slow machine. Pure."""
    return round(INSTALLED * found / SLOW_USUAL, 2)


def troubled(rows):
    """The seconds around each one in which something was refused, waited long or piled up. Pure."""
    bad = [second for second, row in rows.items() if row[4] or row[2] >= 25 or row[5] >= SLOW_S]
    return sorted({near for second in bad for near in range(second - AROUND, second + AROUND + 1) if near in rows})


def slowed(pool, cpus):
    """Only these two containers, and only on this disposable machine."""
    rows = observe.processes(pool.project)
    for role in ROLES:
        subprocess.run(["docker", "update", "--cpus", str(cpus), rows[role]["Id"]], check=True, capture_output=True, timeout=30)


def ended(answers):
    for answer in answers:
        answer.join(timeout=60)
    return sum(answer.complete for answer in answers), len(answers)


def renewed(people):
    """New keys during the long phase, since one lasts 15 minutes. The old ones are used until all new ones are there."""
    time.sleep(KEYS_AFTER)
    try:
        people.fresh()
        print("    New keys for everybody", flush=True)
    except Exception as error:  # noqa: BLE001 - told: the old keys end soon after, and the refusals would show it
        print("NEW KEYS FAILED", type(error).__name__, flush=True)


def around(name, pool, answers, since, until, seconds, base, closely, disk):
    """What stopped: every second around a trouble, beside what `tell` prints of it."""
    now = time.time()
    rows = by_second(answers, since, until, now)
    shown = troubled(rows)
    print(f"    {name}: seconds around a trouble:", len(shown), flush=True)
    if not shown:
        return
    own, data = used(seconds.rows, since, until), database_seconds(base.rows, since, until)
    loops, saved = {role: loop_seconds(closely.loops[role], since, until) for role in ROLES}, disk_seconds(disk.saves, disk.rows, since, until)
    for second in shown[:400]:
        print("   ", store_quarter.text(rows[second], own.get(second), data.get(second), [], None, second), flush=True)
        print("   ", line(second, loops, saved), flush=True)
    first, last = shown[0], shown[-1]
    print("    Helpers of half a second or more in that time (side, started, ended, seconds):", flush=True)
    for role, began, end, took in [row for row in late_helpers(closely.helpers, since, until, now) if first <= row[1] <= last + 1][:300]:
        print("      ", ROLES[role], began, end, took, "MISSED ITS 2 s" if took >= 1.95 else "", flush=True)
    path = pool.host / "calls-failed.all"
    asked = looks(path.read_text().splitlines(), since, until) if path.exists() else []
    print("    The supervisor's questions in that time (second, whom, ms, answer):", " ".join(
        f"{at}:{who}:{ms}:{word}" for at, who, ms, word in asked if first <= at <= last + 1), flush=True)


def long_phase(table, name, pool, people, seconds, base, prices, closely, disk):
    since, answers = time.time(), []
    until = since + LONG
    print("    The phase began at", time.strftime("%H:%M:%S UTC", time.gmtime(since)), "and seconds are counted from there", flush=True)
    threading.Thread(target=renewed, args=(people,), daemon=True).start()
    send(people, RATE, until, answers)
    ended(answers)
    table.note(f"{name}: the writer's processors on average", speed(seconds.rows, since, until))
    table.cell(f"{name}: could be measured", tell(table, pool, name, answers, since, since, until, seconds, base), base.odd)
    table.note(f"{name}: node, helpers and disk", lambda: figures(closely, disk, since, until, time.time()))
    around(name, pool, answers, since, until, seconds, base, closely, disk)
    # A statement whose plan has changed shows between the thirds.
    for part in range(0, LONG, 300):
        inside = [row for row in prices if since + part <= row[0] <= since + part + 300]
        if len(inside) > 1:
            table.note(f"{name}: dearest statements, seconds {part} to {part + 300} (ms in all, calls, ms for one)", dearest(inside[0][1], inside[-1][1], 4))
    if gone := pool14.ended_for_good(pool, since):
        table.note(f"{name}: THE POOL ENDED FOR GOOD", gone)
        pool14.evidence(pool)


def one_pool(table, which, pool, people, cluster, cpus):
    """The smaller paces, then the long one. Returns the share of the processors for the next pool: None as installed."""
    postgres = int((cluster.data / "postmaster.pid").read_text().split("\n", 1)[0])
    base, seconds, prices, over = Database(cluster), Seconds(pool.project, postgres), [], threading.Event()
    closely, disk = Closely(pool.project), Disk(cluster.directory)
    table.cell(f"{which}: node was found in both", all(closely.nodes.values()), closely.nodes)

    def follow():
        while not over.wait(30 - time.time() % 30):
            try:
                prices.append((time.time(), costs(cluster)))
            except Exception as error:  # noqa: BLE001 - told, never judged
                print("Statement costs not read:", type(error).__name__, flush=True)

    threading.Thread(target=follow, daemon=True).start()
    try:
        if cpus:
            slowed(pool, cpus)
        for rate, long in SMALLER:
            since = time.time()
            table.note(f"{which}: before, {rate} a second", ended(send(people, rate, since + long, [])))
            until = time.time()
            time.sleep(15)
        found = speed(seconds.rows, since, until)
        assert found, "The writer's processor time could not be read"
        table.note(f"{which}: the writer's processors at {SMALLER[-1][0]} a second", found)
        if cpus is None:
            # Only the first pool of a job decides, on the machine as it is.
            cpus = 0 if found >= SLOW else share(found)
            table.note("RESULT, this machine", {"counts as": "FAST, SLOWED BY HAND" if cpus else "slow",
                                                "Gateway and writer may use, each": cpus or f"{INSTALLED}, as installed"})
            if cpus:
                slowed(pool, cpus)
        long_phase(table, f"{which}, {'SLOWED BY HAND' if cpus else 'slow machine'}", pool, people, seconds, base, prices, closely, disk)
    finally:
        over.set()
        for thread in (seconds, disk):
            thread.stop.set()
        closely.finish()
        base.finish()
    return cpus


def exercise(work, host, tasks, installer, node_trust, first):
    # The window `tell` always prints is left out: here only the seconds around a trouble count.
    store_quarter.BEFORE = store_quarter.AFTER = 0
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": installer(work, host, one, 1, 1), "candidate": installer(work, host, two, 2, 2)}
    order = ("candidate", "earlier") if first == "candidate" else ("earlier", "candidate")
    (host / "limits.json").write_text(json.dumps({name: {"cpus": INSTALLED, "memoryMiB": 2048} for name in releases["earlier"].images}))
    failures = []
    table, people, cpus = Table(f"long, {first} first", failures), People(host), None
    with database.provision(host, releases["earlier"].directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        cluster.admin("".join(f"ALTER SYSTEM SET {row};\n" for row in LOGS) + "SELECT pg_reload_conf();")
        for number, which in enumerate(order, 1):
            release = releases[which]
            with case(failures, f"pool {number}, {which}", release=release.directory), \
                    pool14.started(host, release.directory, tasks / f"long-{number}") as pool:
                table.note(f"{which}: seconds to ready", round(pool.ready(), 1))
                if number == 1:
                    check(pool.project, release.images, directory_only=True, seeded=PEOPLE - 1)
                pool.front()
                people.fresh()
                every_account(pool, people.one(0))
                cpus = one_pool(table, which, pool, people, cluster, cpus)
            clean(release.directory)
        for at, words in own_log((cluster.directory / "postgres.log").read_text("utf-8", "replace").splitlines())[:400]:
            if not words.startswith("automatic"):
                print("   PostgreSQL:", at, words, flush=True)
    table.sign_ins()
    finish(failures)
