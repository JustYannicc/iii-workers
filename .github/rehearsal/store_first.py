"""One real first start: a machine, a database and images nobody used before, one renewal due at once.

Twice a pool in this situation failed within seconds of being ready, and each time in another way. Every call the
supervisor makes is noted. "slow" keeps the processors busy, as the machines were on which it happened.
"""
import os
import subprocess
import time

import database
import outside
import pool14
import routes
from cases import case, finish
from pool14 import key, once
from store_states import RENEWING, SHORT_LIFE, MINUTE, Table

WATCHED = 90


def exercise(work, host, tasks, installer, node_trust, slow):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("slow" if slow else "first", failures)
    busy = []
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check, \
            outside.installed(release) as messages:
        pool14.prepare(host, ca, lifetimes={RENEWING: 100 * MINUTE})
        pool14.Provider(host).settings(expires={RENEWING: SHORT_LIFE})
        try:
            busy = [subprocess.Popen(["sh", "-c", "while :; do :; done"]) for _ in range(os.cpu_count() if slow else 0)]
            with case(failures, "a first start", release=release), \
                    pool14.started(host, release, tasks / "first") as pool:
                try:
                    table.note("ready after s", round(pool.ready(), 1))
                    check(pool.project, candidate.images, directory_only=True)
                    pool.front()
                    bearer = key(host)
                    table.note("first sign-in at second", (round(time.time() - pool.began, 1), pool14.SIGN_INS_REFUSED or "ok"))
                    while time.time() < pool.began + WATCHED:
                        assert pool.child.poll() is None, "The supervisor gave up on a fresh pool"
                        time.sleep(1)
                    lost = [row for row in pool.changes if row[1] in ("front", "admitted") and row[2] not in (200, True)
                            and row[0] > pool.began + 20]
                    table.cell("stays ready, and serves", not lost and once("claude", bearer) == 200,
                               [(round(at - pool.began), name, value) for at, name, value in lost])
                finally:
                    table.note("renewals at second", [round(event["at"] / 1000 - pool.began, 1)
                                                      for event in pool.provider.events("renewal", RENEWING)])
                    table.note("failed calls", [row.partition(" ")[2][:300] for row in pool14.failed_calls(host, pool.began)][:12])
                    pool14.all_calls(pool)
        finally:
            for one in busy:
                one.kill()
                one.wait()
        table.note("outside reader", [text.partition(" UTC ")[2] for text in messages.texts()[1:]])
    table.sign_ins()
    finish(failures)
