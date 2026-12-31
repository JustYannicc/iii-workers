"""Does the pool that stopped once on 31 December stop again? The candidate alone, for as long as one machine is there.

Three pools one after the other, each begins like the red run: 3, 5 and 7 new requests a second for a minute each, then ten a second for
fifteen minutes without a break. The first one has a new database as the red one had, the other two go on with it. The readings and what
is printed around a trouble are those of `store_long`, and so is what happens on a fast machine: SLOWED BY HAND, a hint and no proof.

Nothing here judges a pool. Red means only that it wasn't measured.
"""
import database
import pool14
import routes
import store_quarter
from cases import case, clean, finish
from pool14 import every_account
from store_burst import PEOPLE, ROUTE_MS, STREAMS
from store_long import one_pool
from store_quarter import LOGS, People, own_log
from store_states import Table

POOLS = 3


def exercise(work, host, tasks, installer, node_trust):
    # Only the seconds around a trouble are printed.
    store_quarter.BEFORE = store_quarter.AFTER = 0
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table, people, cpus = Table("alone", failures), People(host), None
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        cluster.admin("".join(f"ALTER SYSTEM SET {row};\n" for row in LOGS) + "SELECT pg_reload_conf();")
        for number in range(1, POOLS + 1):
            with case(failures, f"pool {number}", release=release), pool14.started(host, release, tasks / f"alone-{number}") as pool:
                table.note(f"pool {number}: seconds to ready", round(pool.ready(), 1))
                if number == 1:
                    check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1)
                pool.front()
                people.fresh()
                every_account(pool, people.one(0))
                cpus = one_pool(table, "candidate", pool, people, cluster, cpus)
            clean(release)
        for at, words in own_log((cluster.directory / "postgres.log").read_text("utf-8", "replace").splitlines())[:400]:
            if not words.startswith("automatic"):
                print("   PostgreSQL:", at, words, flush=True)
    table.sign_ins()
    finish(failures)
