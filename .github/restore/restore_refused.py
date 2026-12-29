"""Backups that must not come back quietly: cut off, of another pool, of the earlier release, and one over another."""
from contextlib import contextmanager
import json
import re
import shutil
import subprocess
import time

import database
import first_start
import fixtures
import observe
import restore_steps
import routes
import sampling
from build import run
from cases import case, finish, wait_ready
from restore_steps import (Backup, Database, Recovery, backup_minute, empty_records, facts, initialize, new_cluster,
                           owner_files, restore_database, restore_files, restore_roles, tables)

# What recovery/README.md in the archive explains. Anything else is no clear answer.
CONTENT = {"missing_table", "missing_identity", "missing_inventory", "unexpected_table_or_permissions",
           "unclassified_schema", "missing_or_live_lease", "missing_access_history", "incomplete_read",
           "managed_content_changed", "state_mismatch", "untrusted_cutoff", "invalid_snapshot", "after_cutoff",
           "coverage_policy", "coverage_gap", "unsafe_reader_or_database", "database_read_failed", "delivery_missing",
           "delivery_extra", "delivery_changed", "seal_missing", "seal_extra", "seal_changed", "rates_changed",
           "invalid_watch_capture"}


def cut(source, target, share):
    data = source.read_bytes()
    target.write_bytes(data[:int(len(data) * share)])
    target.chmod(0o600)


def needed(size, complete):
    """The shortest beginning of a dump that still restores completely. A longer one always does."""
    low, high = 0, size
    while low < high:
        middle = (low + high) // 2
        low, high = (low, middle) if complete(middle) else (middle + 1, high)
    return low


def needed_bytes(dump, folder):
    """A dump can end with bytes that pg_restore never reads. Losing only those loses nothing."""
    data, probe = dump.read_bytes(), folder / "probe.dump"

    def complete(length):
        probe.write_bytes(data[:length])
        return not subprocess.run([database.PG_BIN / "pg_restore", "-f", "/dev/null", probe],
                                  capture_output=True, timeout=60).returncode

    assert complete(len(data))
    length = needed(len(data), complete)
    name = b"gateway_usage_progress"
    print("Dump bytes", len(data), "needed", length, "never read", len(data) - length,
          "| a table's name stands in the needed part", data[:length].count(name), "times and after it",
          data[length:].count(name))
    return length


def ready_run(supervise, host, release, task, *, sampling_inputs=True, **options):
    return supervise(host, release, task, "--sampling-inputs" if sampling_inputs else "--snapshot-only", **options)


def start_refused(supervise, host, release, task, what):
    """The pool must not become ready. Prints which of the launcher's fixed lines says so."""
    began = time.monotonic()
    with supervise(host, release, task, "--sampling-inputs", expected_result=1, diagnose=False) as (child, log):
        assert child.wait(timeout=400) == 1
    text = log.read_text()
    assert "Managed pool ready" not in text
    print("Start refused:", what, "after seconds", round(time.monotonic() - began))
    for line in text.splitlines():
        if line.startswith(("Preflight failed checking ", "Managed task failed during ", "The database host answers.",
                            "Managed preflight refused", "Managed service exit ")):
            print("   says:", line[:160])
    record = json.loads(first_start.CONTROL.read_bytes())
    if record["state"] != "stopped":
        first_start.retire(record["project"])
        first_start.acknowledge(release)


def exercise(work, base, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(base, ca)
    one, two = json.loads((work / "approved.json").read_bytes())
    host = base / "first"
    host.mkdir(mode=0o700)
    original, candidate = install(work, host, one, 1, 1), install(work, host, two, 2, 2)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in original.images}))
    failures = []
    # A later release may name more reasons. What its own README explains is a clear answer too.
    CONTENT.update(re.findall(r"`([a-z]+(?:_[a-z]+)+)`", (release / "recovery/README.md").read_text(encoding="utf-8")))
    recovery = Recovery(base / "provisioning-host", database.POOL)
    store = {}
    with database.provision(host, original.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        db = Database(cluster, original.directory)
        recovery.create_reader(db)
        fixtures.prepare(host, ca)
        task = tasks / "earlier"
        with ready_run(supervise, host, original.directory, task, sampling_inputs=False) as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, original.images, task, 1, host / "engine", False)
            sampling.bootstrap(host, original.directory, project, task, writer)
            check(project, original.images)
            backup_minute(db, child)
        old = Backup(base / "backup-earlier").make(host, db, recovery, original.directory)
        store["old"] = keep_store(host, base / "store-earlier")

        # The guide's upgrade. Its backup is the one above.
        database._setup(release, host / "provision", host / "inputs/watch-alias.key")
        task = tasks / "upgraded"
        with ready_run(supervise, host, release, task, previous=one) as (child, log):
            project, token = wait_ready(child, task, log)
            assert token > old.generation
            check(project, images)
            backup_minute(db, child)
        db = Database(cluster, release)
        new = Backup(base / "backup-release").make(host, db, recovery, release)
        store["new"] = keep_store(host, base / "store-release")
        other = another_pool(work, base, ca, two, install, supervise, tasks, failures)

        @contextmanager
        def place(name, backup=None):
            """An empty place. With a backup, its database is restored there."""
            with new_cluster(ca) as fresh:
                target = Database(fresh, release)
                if backup:
                    restore_roles(backup, target)
                    restore_database(backup, target)
                yield target

        def files(name, backup, target, kept, source):
            where = base / name
            where.mkdir(mode=0o700)
            restore_files(backup, where, store[kept] if isinstance(kept, str) else kept, source, target.cluster)
            return where

        def lead(name, where, target):
            initialize(release, owner_files(base / name, host / "provision", where / "inputs", cluster, target.cluster),
                       database.POOL)

        whole = new.files / "managed.dump"
        length = needed_bytes(whole, base)
        for share in (0.5, 0.9, 0.999, 1):
            with case(failures, f"a database backup cut off at {share} of what is needed"), place("cut") as target:
                restore_roles(new, target)
                short = base / "short.dump"
                short.write_bytes(whole.read_bytes()[:int(length * share)])
                short.chmod(0o600)
                code = restore_database(new, target, dump=short, accept=(0, 1))
                answer = recovery.check(target, release, new) if target.exists() else "no database"
                print("Cut-off database: pg_restore ends with", code, "and the check says", answer)
                if share == 1:
                    assert code == 0 and answer == "matches"
                else:
                    assert code == 1 and (answer in CONTENT or answer == "no database")
        with case(failures, "engine files that are cut off"):
            archive = base / "short.tar"
            cut(new.files / "engine.tar", archive, 0.6)
            (base / "short-engine").mkdir(mode=0o700)
            unpacked = subprocess.run(["tar", "--numeric-owner", "-xpf", archive, "-C", base / "short-engine"],
                                      capture_output=True, timeout=120).returncode
            print("Cut-off engine files: tar ends with", unpacked)
            assert unpacked != 0
        with case(failures, "evidence that is cut off, and the wrong record of the latest backup"), \
                place("evidence", new) as target:
            folder = base / "short-evidence"
            folder.mkdir(mode=0o700)
            cut(new.evidence, folder / "evidence.json", 0.6)
            answers = [recovery.check(target, release, new, evidence=folder / "evidence.json"),
                       recovery.check(target, release, new, latest=old.latest),
                       recovery.check(target, release, new, evidence=old.evidence)]
            print("Cut-off evidence, the older record, the older evidence:", answers)
            assert answers == ["untrusted_cutoff"] * 3
            assert recovery.check(target, release, new) == "matches"
        with case(failures, "the older database with the newer evidence"), place("mixed", old) as target:
            answer = recovery.check(target, release, new)
            print("The older database with the newer evidence:", answer)
            assert answer in CONTENT

        with case(failures, "another pool's database", release=release), place("foreign") as target:
            assert other is not None, "The other pool never ran"
            restore_roles(other["backup"], target)
            restore_database(other["backup"], target)
            target.ask("CREATE ROLE pool_restore NOLOGIN;", db="postgres")
            target.ask(f"ALTER ROLE pool_restore PASSWORD '{recovery.reader}';", db="postgres")
            answer = recovery.check(target, release, new)
            print("Another pool's database with our evidence:", answer)
            assert answer in CONTENT
            # The person who skips the check: our files, our passwords, the other pool's history.
            for path in new.custodian.glob("*.dsn"):
                role, word = path.read_text().split("//")[1].split("@")[0].split(":")
                target.ask(f"ALTER ROLE {role} PASSWORD '{word}';", db="postgres")
            where = files("foreign-database", new, target, "new", cluster)
            role, word = json.loads((new.custodian / "access.json").read_bytes())["databaseUrl"].split(
                "//")[1].split("@")[0].split(":")
            target.ask(f"ALTER ROLE {role} PASSWORD '{word}';", db="postgres")
            start_refused(supervise, where, release, tasks / "foreign-database", "another pool's database")
        with case(failures, "another pool's engine files", release=release), place("foreign-files", new) as target:
            assert other is not None, "The other pool never ran"
            where = files("foreign-engine", new, target, "new", cluster)
            lead("lead-foreign", where, target)
            shutil.rmtree(where / "engine/vault")
            run("cp", "-a", other["engine"] / "vault", where / "engine/vault")
            start_refused(supervise, where, release, tasks / "foreign-engine", "another pool's list of records")

        with case(failures, "a second restore over the first"), place("twice", new) as target:
            before = facts(target, new.fence)
            code = restore_database(new, target, accept=(0, 1))
            print("Restored again with --create: pg_restore ends with", code)
            assert code == 1 and facts(target, new.fence) == before
            assert recovery.check(target, release, new) == "matches"
            code = restore_database(new, target, options=(), target="managed", accept=(0, 1))
            answer = recovery.check(target, release, new)
            print("Restored again into the full database, errors ignored: ends with", code, "check", answer,
                  "history unchanged", facts(target, new.fence) == before)
            assert code == 1 and (answer in CONTENT or facts(target, new.fence) == before)
            code = restore_database(new, target, options=("--create", "--clean", "--if-exists", "--exit-on-error"))
            assert code == 0 and recovery.check(target, release, new) == "matches"
            print("Restored again with --clean --create: replaced, and the check matches")

        with case(failures, "sign-ins that were replaced since the backup", release=release), \
                place("dead", new) as target:
            # Every renewal writes a new record and deletes the old one. So the backup's list names records that are gone.
            gone = base / "store-gone"
            run("cp", "-a", store["new"], gone)
            path = gone / "proof-vault.json"
            info = path.stat()
            path.write_text("{}")
            assert path.stat().st_uid == info.st_uid
            where = files("dead-records", new, target, gone, cluster)
            lead("lead-dead", where, target)
            start_refused(supervise, where, release, tasks / "dead-records", "records that are gone, step 5 left out")
            empty_records(where, release, ["a1", "a2"])
            task = tasks / "emptied"
            with ready_run(supervise, where, release, task) as (child, log):
                wait_ready(child, task, log)
                print("After step 5 the same place starts")

        # The backup a real site brings along: made by the release that is installed there.
        with case(failures, "the earlier release's backup", release=release), place("old", old) as target:
            had = tables(target)
            with case(failures, "the earlier release's backup is accepted"):
                answer = recovery.check(target, release, old)
                own = recovery.check(target, original.directory, old)
                print("The earlier release's backup: this release's check says", answer,
                      "and the earlier release's own", own)
                assert own == "matches", "The backup itself is not whole"
                assert answer == "matches", "An intact backup of the installed release is refused"
            where = files("from-earlier", old, target, "old", cluster)
            lead("lead-old", where, target)
            with case(failures, "the same check once more after this release's init"):
                added = sorted(tables(target) - had)
                again = recovery.check(target, release, old)
                print("Tables this release's init adds", added, "| the check after it says", again)
                # The guide asks for a second match. With a new table in place the backup's list can't name it.
                assert added or again == "matches"
                if again != "matches":
                    print("FINDING after an init that adds tables the second check no longer matches. The guide has to say so")
            task = tasks / "from-earlier"
            with ready_run(supervise, where, release, task) as (child, log):
                project, token = wait_ready(child, task, log)
                assert token > old.generation
                sampling.observations(observe.processes(project)["pools"]["Id"], "complete")
                print("The earlier release's backup starts with this release at generation", token)
                print("FINDING a backup whose records 1Password still holds serves without a new sign-in")
            assert facts(target, old.fence) == old.facts, "History changed"
            print("Its history is unchanged")
        # Whatever makes that backup acceptable must not let a changed one in.
        with case(failures, "the earlier release's backup is refused once it is changed"), place("old-changed", old) as target:
            said = {}
            target.ask("CREATE TABLE public.not_in_the_backup(x int);")
            said["a table nobody knows"] = recovery.check(target, release, old)
            target.ask("DROP TABLE public.not_in_the_backup;")
            assert target.ask("SELECT count(*) > 0 FROM public.ledger_intervals;") == "t"
            target.ask("DELETE FROM public.ledger_intervals WHERE ctid=(SELECT ctid FROM public.ledger_intervals LIMIT 1);")
            said["one row less"] = recovery.check(target, release, old)
            target.ask("DROP TABLE public.ledger_intervals CASCADE;")
            said["a table gone"] = recovery.check(target, release, old)
            print("The earlier release's backup, changed:", said)
            assert "matches" not in said.values(), "A changed backup is accepted"
    finish(failures)


def keep_store(host, target):
    run("cp", "-a", host / "engine" / restore_steps.STORE, target)
    return target


def another_pool(work, base, ca, approval, install, supervise, tasks, failures):
    """A pool with another name, keys and database, stopped cleanly. Only its files and its database matter."""
    host = base / "other"
    host.mkdir(mode=0o700)
    pool = database.POOL
    found = None
    release = install(work, host, approval, 2, 1)
    with case(failures, "run another pool", release=release.directory):
        database.POOL = "other"
        try:
            (host / "limits.json").write_text(json.dumps(
                {name: {"cpus": 2, "memoryMiB": 2048} for name in release.images}))
            with database.provision(host, release.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
                fixtures.prepare(host, ca)
                task = tasks / "other"
                with supervise(host, release.directory, task, "--snapshot-only", new_engine=True) as (child, log):
                    project, _ = wait_ready(child, task, log)
                    check(project, release.images, directory_only=True)
                db = Database(cluster, release.directory)
                backup = Backup(base / "backup-other")
                for name, command in (("roles.sql", ("pg_dumpall", "--globals-only")),
                                      ("managed.dump", ("pg_dump", "-Fc", "-d", "managed"))):
                    with (backup.files / name).open("wb") as out:
                        db.tool(*command, output=out)
                found = {"backup": backup, "engine": host / "engine"}
        finally:
            database.POOL = pool
    return found
