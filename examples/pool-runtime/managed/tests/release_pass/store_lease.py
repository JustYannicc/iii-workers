"""Why does the pool close in the middle of a flood although the writer answers in time?

The lease on the pool is confirmed every five seconds by a statement that wants its row alone. Every booking holds the same row
together with others. PostgreSQL lets a new one in beside those that hold it already, also while somebody waits for it alone. So
with enough bookings at once a confirmation could wait until it gives up, and the pool closes. This looks at PostgreSQL itself,
several times a second, while one script floods the pool, and prints what it saw around each closing.

Only the candidate, many rounds, and the writer a little slower than usual, so that it happens more often. Nothing here judges.
"""
from collections import Counter
import json
import os
import re
import subprocess
import tempfile
import threading
import time

import captures
import database
import observe
import store_greedy
from store_burst import PERSON

ROUNDS, EVERY, BEFORE, AFTER = 12, .15, 15, 5
SAMPLE = """
WITH one AS (
  SELECT pid, extract(epoch FROM clock_timestamp() - query_start) * 1000 AS ms, coalesce(wait_event_type || ':' || wait_event, 'runs') AS why,
    cardinality(pg_blocking_pids(pid)) AS by
  FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND query LIKE '%UPDATE pool\\_leases AS lease%'
  ORDER BY query_start LIMIT 1)
SELECT concat_ws(' ', 'lease', round(extract(epoch FROM clock_timestamp())::numeric, 3),
  (SELECT round(extract(epoch FROM max(expires_at))::numeric, 3) FROM SCHEMA.pool_leases),
  (SELECT count(DISTINCT pid) FROM pg_locks WHERE relation = 'SCHEMA.pool_leases'::regclass AND mode = 'RowShareLock' AND granted
     AND pid NOT IN (SELECT pid FROM one)),
  coalesce((SELECT round(ms) FROM one), -1), coalesce((SELECT why FROM one), '-'), coalesce((SELECT by FROM one), 0),
  (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active'),
  (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'IO'
     OR datname = current_database() AND wait_event IN ('WalSync', 'WALWrite', 'SyncRep')))
\\watch EVERY
"""


def parsed(lines):
    """(when, until when the lease holds, bookings that hold its row, ms the confirmation has waited or -1, for what, how many block
    it, statements that run, of those waiting for the disk). Pure."""
    rows = [line.split() for line in lines]
    return [(float(row[1]), float(row[2]), int(row[3]), int(row[4]), row[5], int(row[6]), int(row[7]), int(row[8]))
            for row in rows if len(row) == 9 and row[0] == "lease"]


def confirmations(rows):
    """When the lease was confirmed, as seen by its new end: (seen at, seconds since the one before). Pure."""
    found, last = [], None
    for at, until, *_ in rows:
        if last is None or until > last[1] + .5:
            found.append((at, None if last is None else round(at - last[0], 1)))
            last = (at, until)
    return found


def summary(rows):
    """One round's figures. Pure."""
    waits = [row[3] for row in rows if row[3] >= 0]
    held = sorted(row[2] for row in rows)
    gaps = sorted(gap for _, gap in confirmations(rows) if gap is not None)
    return {"looks": len(rows), "bookings that hold the row, median, 95 %, most": held and [held[len(held) // 2], held[int(len(held) * .95)], held[-1]],
            "looks that found a confirmation waiting": len(waits), "longest such wait, ms": max(waits, default=0),
            "longest wait for a lock, ms": max((row[3] for row in rows if row[4].startswith("Lock:")), default=0),
            "looks with a wait over 1 s": sum(ms > 1000 for ms in waits), "waits for": dict(Counter(row[4] for row in rows if row[3] >= 100)),
            "confirmations": len(gaps) + 1, "seconds between two, median, longest": gaps and [gaps[len(gaps) // 2], gaps[-1]]}


def second_by_second(rows, since, until):
    """For each second: longest wait of the confirmation so far in ms, most bookings at once, seconds the lease still holds. Pure."""
    seen = {}
    for at, end, held, ms, why, by, runs, disk in rows:
        if since <= at <= until:
            own = seen.setdefault(int(at - since), [-1, 0, 99.0, "-", 0, 0])
            if ms > own[0]:
                own[0], own[3] = ms, why
            own[1], own[2], own[4], own[5] = max(own[1], held), min(own[2], round(end - at, 1)), max(own[4], runs), max(own[5], disk)
    return {second: seen[second] for second in sorted(seen)}


class Follow:
    """A program whose lines are kept, each with the time at which it came."""

    def __init__(self, line, stdin=None):
        self.rows, self.child = [], subprocess.Popen(line, stdin=subprocess.PIPE if stdin else subprocess.DEVNULL, stdout=subprocess.PIPE,
                                                    stderr=subprocess.STDOUT, text=True, errors="replace")
        if stdin:
            self.child.stdin.write(stdin)
            self.child.stdin.flush()
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.child.stdout:
            self.rows.append((time.time(), line.rstrip()))

    def finish(self):
        self.child.kill()
        self.child.wait(timeout=20)
        return self.rows


def sampler(cluster):
    schema = cluster.admin("SELECT schemaname FROM pg_tables WHERE tablename = 'pool_leases';", db="managed").decode().strip()
    assert re.fullmatch("[a-z_]+", schema), "No lease table"
    return Follow(["runuser", "-u", "postgres", "--", str(database.PG_BIN / "psql"), "-XAtq", "-h", str(cluster.sockets), "-p", str(cluster.port),
                   "-d", "managed"], SAMPLE.replace("SCHEMA", schema).replace("EVERY", str(EVERY)))


def writer_log(project, folder):
    """What the writer prints from now on. Its containers keep no log, so nobody else can read it later."""
    program = os.path.join(folder, "follow-writer")
    if not os.path.lexists(program):
        os.symlink(captures.program("docker"), program)
    return Follow([program, "attach", "--no-stdin", "--sig-proxy=false", observe.processes(project)["pools"]["Id"]])


def status_words(rows, since, until):
    """The writer's own events about its status and its looks: (second, words). Only fixed words and figures. Pure."""
    found = []
    for at, line in rows:
        if since <= at <= until and re.search(r"pools::status|notOnlyBusy|scheduled inventory|Scheduled inventory|denial_record_failed", line):
            words = dict(re.findall(r'"?(ready|reason|notOnlyBusy|duration|durationMs|lost|ownRefusals)"?\s*[:=]\s*"?([\w.]+)', line))
            found.append((round(at - since, 1), words or re.sub(r"\x1b\[[0-9;]*m", "", line)[:160]))
    return found


def exercise(work, host, tasks, installer, node_trust):
    usual, clusters = store_greedy.one_round, []
    provided = database.provision

    def provision(*given, **more):
        manager = provided(*given, **more)

        class Kept:
            def __enter__(self):
                found = manager.__enter__()
                clusters.append(found[1])
                return found

            def __exit__(self, *error):
                return manager.__exit__(*error)
        return Kept()

    def slower(table, pool, keys, _measure=store_greedy.measure):
        cpus = _measure(table, pool, keys)
        cpus = round(cpus * .85, 2) if cpus else 1.0
        table.note("RESULT, the writer in every round may use", cpus)
        return cpus

    def watched(table, pool, host_, release, name, kind, open_, cpus):
        with tempfile.TemporaryDirectory() as folder:
            lease, said = sampler(clusters[-1]), writer_log(pool.project, folder)
            try:
                row = usual(table, pool, host_, release, name, kind, open_, cpus)
            finally:
                looks, lines = lease.finish(), said.finish()
        rows = parsed(line for _, line in looks)
        # Without a single renewal seen the figures would only say that nobody looked.
        table.note(f"{name}: looks that met a renewal at all", sum(row[3] >= 0 for row in rows))
        began = row["clock"]
        if not rows:
            print("   PostgreSQL said:", [line[:200] for _, line in looks[:3]], flush=True)
        table.note(f"{name}: the lease during the load", summary([one for one in rows if began <= one[0] <= began + store_greedy.LOAD]))
        table.note(f"{name}: lines the writer printed", len(lines))
        for second, length in row["closed (second, for seconds)"]:
            shut = began + second
            since, until = shut - BEFORE, shut + (length if isinstance(length, float) else 10) + AFTER
            table.note(f"{name}: around the closing at second {second} for {length}, {BEFORE} s before it is 0. For each second: longest wait of the "
                       "confirmation in ms, most bookings that hold the row, seconds the lease still holds, what it waits for, statements, on the disk",
                       second_by_second(rows, since, until))
            table.note(f"{name}: what the writer said then", status_words(lines, since, until))
            print("   confirmations then:", [(round(at - since, 1), gap) for at, gap in confirmations(rows) if since <= at <= until], flush=True)
        if not row["closed (second, for seconds)"]:
            table.note(f"{name}: what the writer said, first lines", status_words(lines, began, began + 20)[:4])
        return row

    database.provision, store_greedy.one_round, store_greedy.measure, store_greedy.QUIET = provision, watched, slower, 20
    store_greedy.exercise(work, host, tasks, installer, node_trust,
                          plan=[("candidate", "at once, more than can wait", 200)] * ROUNDS)
