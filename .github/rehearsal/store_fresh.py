"""Eight fresh starts, each with one renewal due at once and the first member signing in at the first moment.

Twice a pool in this situation failed within seconds of being ready, and each time in another way. How often, and why?
"""
import subprocess
import time

import database
import outside
import pool14
import routes
from cases import case, clean, finish
from pool14 import key, once
from store_states import RENEWING, SHORT_LIFE, MINUTE, Table

STARTS, WATCHED = 8, 45


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("fresh", failures)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check, \
            outside.installed(release) as messages:
        pool14.prepare(host, ca, lifetimes={RENEWING: 100 * MINUTE})
        pool14.Provider(host).settings(expires={RENEWING: SHORT_LIFE})
        ready, kept = [], 0
        for number in range(1, STARTS + 1):
            with case(failures, f"start {number}", release=release), \
                    pool14.started(host, release, tasks / f"start-{number}") as pool:
                ready.append(round(pool.ready(), 1))
                if number == 1:
                    check(pool.project, candidate.images, directory_only=True)
                pool.front()
                refused = len(pool14.SIGN_INS_REFUSED)
                bearer = key(host)
                table.note(f"start {number}: ready, first sign-in", (ready[-1], pool14.SIGN_INS_REFUSED[refused:] or "ok"))
                end = time.time() + WATCHED
                while time.time() < end:
                    assert pool.child.poll() is None, "The supervisor gave up on a fresh pool"
                    time.sleep(1)
                lost = [row for row in pool.changes if row[1] == "front" and row[2] != 200 and row[0] > pool.began + 20]
                table.cell(f"start {number}: stays ready, and serves", not lost and once("claude", bearer) == 200,
                           [(round(at - pool.began), value) for at, _, value in lost])
                # The next start finds a renewal due again.
                try:
                    pool14.replace_record(pool, RENEWING, 100 * MINUTE)
                except subprocess.CalledProcessError:
                    table.note(f"start {number}", "no renewal could be made due for the next one")
                kept += 1
                bad = pool14.failed_calls(host, pool.began + ready[-1])
                table.note(f"start {number}: failed engine calls after ready", [row.partition(" ")[2][:200] for row in bad][:6])
            if pool.control() != "stopped":
                clean(release)
        table.cell("every fresh pool stayed up", kept == STARTS, f"{kept} of {STARTS}, ready after {ready}")
        table.note("outside reader", [text.partition(" UTC ")[2] for text in messages.texts()[1:]])
    table.sign_ins()
    finish(failures)
