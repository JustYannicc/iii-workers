"""One question: can a database backup that is cut off come back as if it were whole? No long wait for a backup minute."""
import json
import os
from pathlib import Path
import subprocess
import time

import database
import fixtures
import observe
import routes
import sampling
import seeded_weeks
from build import run
from cases import case, finish, wait_ready
from restore_steps import QUARTER, Backup, Database, Recovery, new_cluster, restore_database, restore_roles

HERE = Path(__file__).resolve().parent
SHARES = (0.3, 0.6, 0.8, 0.9, 0.95, 0.98, 0.999)


def seal(host, start, end):
    result = subprocess.run(["node", "--input-type=module", "-"], input=(HERE / "seal_gap.mjs").read_bytes(),
                            cwd=HERE.parents[4] / "workers/pools", capture_output=True, timeout=120,
                            env={**os.environ, "PROOF_INPUTS": str(host / "inputs"), "PROOF_CUTOFF": str(start),
                                 "PROOF_FIRST": str(end)})
    assert result.returncode == 0 and b"GAP CLOSED" in result.stdout


def rows(db):
    """Rows of every table the pool owns, by name."""
    if not db.exists():
        return None
    names = db.ask("""SELECT schemaname||'.'||tablename FROM pg_tables
                      WHERE schemaname IN ('public','pool_access','pool_watch') ORDER BY 1;""").split()
    if not names:
        return {}
    counts = db.ask("SELECT " + ",".join(f"(SELECT count(*) FROM {name})" for name in names) + ";").split("|")
    return dict(zip(names, map(int, counts)))


def compared(whole, found):
    if found is None:
        return "no database"
    differ = [f"{name} {count}->{found.get(name, 'missing')}" for name, count in whole.items() if found.get(name) != count]
    return f"{len(differ)} of {len(whole)} tables differ: " + ", ".join(differ[:6])


def drop(db):
    db.ask("DROP DATABASE IF EXISTS managed WITH (FORCE);", db="postgres")


def tool(db, *options):
    return ["runuser", "-u", "postgres", "--", str(database.PG_BIN / "pg_restore"), "-h", str(db.cluster.sockets),
            "-p", str(db.cluster.port), *options]


def ended(command, stream=None):
    with open(stream or os.devnull, "rb") as source:
        result = subprocess.run(command, stdin=source, capture_output=True, timeout=300)
    said = [word.decode() for word in (b"end of file", b"could not read", b"too short", b"error", b"warning")
            if word in result.stderr]
    return result.returncode, said


def ways(db, dump):
    """The same file by name, as a stream, through a shell pipe in front of pg_restore and behind it."""
    with dump.open("rb") as source:
        seen = subprocess.run(["runuser", "-u", "postgres", "--", "stat", "-L", "-c", "%s %i", "/proc/self/fd/0"],
                              stdin=source, capture_output=True).stdout.decode().split()
    print("  bytes on disk", dump.stat().st_size, "bytes the restore sees", *seen[:1],
          "same file", seen[1:] == [str(dump.stat().st_ino)])
    print("  list only", *ended([str(database.PG_BIN / "pg_restore"), "--list"], dump))
    print("  by name, no database", *ended([str(database.PG_BIN / "pg_restore"), "-f", "/dev/null", str(dump)]))
    line = " ".join(tool(db, "--create", "-d", "postgres"))
    for name, text in (("pipe in front", f"cat '{dump}' | {line}"), ("pipe behind", f"{line} < '{dump}' 2>&1 | cat"),
                       ("pipe behind, pipefail", f"set -o pipefail; {line} < '{dump}' 2>&1 | cat")):
        drop(db)
        print(" ", name, *ended(["bash", "-c", text]))
    drop(db)


def try_cuts(failures, name, base, ca, release, recovery, backup, whole):
    whole_file = backup.files / "managed.dump"
    print(name, "dump bytes", whole_file.stat().st_size, "tables", len(whole), "rows", whole)
    short = base / "short.dump"
    for share in SHARES:
        with case(failures, f"{name}, cut at {share}"), new_cluster(ca) as fresh:
            db = Database(fresh, release)
            restore_roles(backup, db)
            data = whole_file.read_bytes()
            short.write_bytes(data[:int(len(data) * share)])
            short.chmod(0o600)
            # First exactly as in the run before, on a cluster nobody has used.
            code = restore_database(backup, db, dump=short, accept=(0, 1))
            answer = recovery.check(db, release, backup) if db.exists() else "no database"
            print("  as in the run before: ends with", code, "|", compared(whole, rows(db)), "| check", answer)
            bad = answer == "matches" or code == 0
            drop(db)
            code = restore_database(backup, db, dump=short, options=("--create",), accept=(0, 1))
            answer = recovery.check(db, release, backup) if db.exists() else "no database"
            print("  errors ignored: ends with", code, "|", compared(whole, rows(db)), "| check", answer)
            drop(db)
            ways(db, short)
            assert not bad and answer != "matches" and code == 1
    with case(failures, f"{name}, whole"), new_cluster(ca) as fresh:
        db = Database(fresh, release)
        restore_roles(backup, db)
        code = restore_database(backup, db)
        answer = recovery.check(db, release, backup)
        print("  whole file: ends with", code, "|", compared(whole, rows(db)), "| check", answer)
        assert answer == "matches"


def one_row_less(failures, ca, release, recovery, backup, whole):
    with case(failures, "one row less in each table"), new_cluster(ca) as fresh:
        db = Database(fresh, release)
        restore_roles(backup, db)
        passed = []
        for name in (name for name, count in whole.items() if count):
            drop(db)
            restore_database(backup, db)
            db.ask(f"DELETE FROM {name} WHERE ctid=(SELECT ctid FROM {name} LIMIT 1);")
            answer = recovery.check(db, release, backup)
            print("  one row less in", name, "check", answer)
            if answer == "matches":
                passed.append(name)
        assert not passed, "The check passed a database that is not whole"


def exercise(work, base, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(base, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    host = base / "first"
    host.mkdir(mode=0o700)
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    for name in ("pg_dump", "pg_restore"):
        print(run(database.PG_BIN / name, "--version"))
    failures = []
    recovery = Recovery(base / "provisioning-host", database.POOL)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        db = Database(cluster, release)
        recovery.create_reader(db)
        fixtures.prepare(host, ca)
        cutoff = seeded_weeks.configure(host)
        # Start, stop and both captures have to fit into one quarter of an hour, before the pool's own count begins.
        while not 60 <= time.time() % 900 <= 480:
            time.sleep(5)
        with supervise(host, release, tasks / "initial", "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, tasks / "initial", log)
            writer = observe.verify(project, images, tasks / "initial", 2, host / "engine", False)
            sampling.bootstrap(host, release, project, tasks / "initial", writer)
            check(project, images, directory_only=True, seeded=True)
        now = time.time_ns() // 1_000_000 // QUARTER * QUARTER
        assert int(db.ask("SELECT first_bucket FROM gateway_usage_progress;")) == now + QUARTER
        seal(host, now - 2 * QUARTER, now)
        small = Backup(base / "small").make(host, db, recovery, release, history_from=now - 2 * QUARTER)
        few = rows(db)
        seeded_weeks.seed(host, cluster, cutoff)
        seal(host, cutoff, now - 2 * QUARTER)
        large = Backup(base / "large").make(host, db, recovery, release, history_from=cutoff - 28 * seeded_weeks.DAY)
        many = rows(db)
        try_cuts(failures, "small", base, ca, release, recovery, small, few)
        one_row_less(failures, ca, release, recovery, small, few)
        try_cuts(failures, "four weeks", base, ca, release, recovery, large, many)
    finish(failures)
