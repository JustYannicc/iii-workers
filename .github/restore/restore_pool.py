"""The emergency: a pool with history is backed up, goes on, loses its machine and comes back on an empty second place."""
import json
import os
from pathlib import Path
import signal
import subprocess
import threading
import time

import database
import first_start
import fixtures
import gateway
import gateway_cases
import inside
import inside_calls
import inside_provisioning
import observe
import routes
import sampling
import seeded_weeks
from cases import case, finish, open_front, wait_ready
from restore_people import Address, Administrator, Person, active, join, listed, models, push, turn
from restore_steps import (Backup, Database, Recovery, backup_minute, change_policy, empty_records, facts, initialize,
                           lose_machine, new_cluster, old_sessions, outside_word, owner_files, printed, records, restore_database, restore_files,
                           restore_in_two, restore_roles, create_logins, same_rights)

HERE = Path(__file__).resolve().parent
MEMBER, SIGNS_OUT, STAYS = "proof-member", "proof-second", "proof-third"
LEFT_BEFORE, LEFT_AFTER, JOINED_AFTER = "left-before-backup", "left-after-backup", "joined-after-backup"


def turns(host):
    path = host / "engine/state/turns"
    return path.stat().st_size if path.exists() else 0


def used(host):
    """The credentials the made-up provider saw, by account."""
    path = host / "engine/state/credentials-used"
    return [line.split(" ", 1) for line in path.read_text().splitlines()] if path.exists() else []


class OldDoors:
    """Asks with every old key from before the start on, until each was refused three times. Judges nothing itself."""

    def __init__(self, keys):
        self.keys, self.seen, self.stop = dict(keys), {name: [] for name in keys}, threading.Event()
        self.began, self.thread = time.monotonic(), threading.Thread(target=self.ask, daemon=True)

    def ask(self):
        while not self.stop.is_set() and any(self.said(name).count(401) < 3 for name in self.keys):
            for name, key in self.keys.items():
                try:
                    status = inside_calls.request("/v1/models", headers=gateway_cases.headers(key), timeout=5)[0]
                except Exception as error:  # Nobody listens yet, or not properly. Only its name is kept.
                    status = type(error).__name__
                self.seen[name].append((round(time.monotonic() - self.began, 1), status))
            self.stop.wait(0.3)

    def said(self, name):
        return [status for _, status in self.seen[name]]

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stop.set()
        self.thread.join(timeout=40)


def close_gap(host, cutoff, first):
    source = HERE / "seal_gap.mjs"
    result = subprocess.run(["node", "--input-type=module", "-"], input=source.read_bytes(),
                            cwd=HERE.parents[4] / "workers/pools", capture_output=True, timeout=120,
                            env={**os.environ, "PROOF_INPUTS": str(host / "inputs"), "PROOF_CUTOFF": str(cutoff),
                                 "PROOF_FIRST": str(first)})
    assert result.returncode == 0 and b"GAP CLOSED" in result.stdout
    print("Quarters without usage closed between the made-up weeks and the pool's own count",
          (first - cutoff) // 900_000)


def exercise(work, base, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(base, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    first, second = base / "first", base / "second"
    first.mkdir(mode=0o700)
    candidate = install(work, first, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (first / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    failures = []
    recovery = Recovery(base / "provisioning-host", database.POOL)
    with database.provision(first, release, ca) as (dsn, cluster), routes.issuer(first, ca, dsn) as check, \
            new_cluster(ca) as fresh:
        db = Database(cluster, release)
        recovery.create_reader(db)
        fixtures.prepare(first, ca)
        cutoff = seeded_weeks.configure(first)
        path = first / "inputs/egress.json"
        egress = json.loads(path.read_bytes())
        egress["hosts"] = ["auth.openai.com", "chatgpt.com"]
        path.write_text(json.dumps(egress, separators=(",", ":")) + "\n")
        address = Address(first)
        administrator = Administrator(address, base)
        people = {name: Person(address, base, name) for name in
                  (MEMBER, SIGNS_OUT, STAYS, LEFT_BEFORE, LEFT_AFTER, JOINED_AFTER)}

        task = tasks / "initial"
        with supervise(first, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 2, first / "engine", False)
            sampling.bootstrap(first, release, project, task, writer)
            check(project, images, directory_only=True, seeded=True)
        count_from = int(db.ask("SELECT first_bucket FROM gateway_usage_progress;"))
        while time.time() * 1000 < count_from + 5000:
            time.sleep(5)
        seeded_weeks.seed(first, cluster, cutoff)
        close_gap(first, cutoff, count_from)

        # The pool as it was: four weeks, a dial, people and keys, two accounts.
        keys = {}
        connector = inside_provisioning.Connector(first)
        task = tasks / "before-backup"
        with supervise(first, release, task, "--sampling-inputs", supervised_front=True, provisioning=True) as (child, log):
            project, token = wait_ready(child, task, log)
            open_front(project, child, token, provisioning=True)
            (first / "engine/state/serve-turns").touch()
            seeded_weeks.panels(task, project, token, release, cluster, "complete")
            print("Dial and forecast before the backup: complete, 40 percent spare")
            for name in (LEFT_BEFORE, LEFT_AFTER):
                join(connector, name)
            for name in (MEMBER, SIGNS_OUT, STAYS, LEFT_BEFORE, LEFT_AFTER):
                assert people[name].login()
                keys[name] = people[name].key(static=True)
                assert keys[name] and turn(keys[name]) == 200
            active(connector, LEFT_BEFORE, False)
            assert models(keys[LEFT_BEFORE]) == 401
            administrator.disconnect("a2")
            assert administrator.status("a2") == "admin_disconnected"
            print("Before the backup: five people with long keys, one of them left, one account taken out")
            backup_minute(db, child)
        backup = Backup(base / "backup").make(first, db, recovery, release, history_from=cutoff - 28 * seeded_weeks.DAY)
        at_backup = turns(first)

        # The guide's step 11. Then things happen that no backup knows.
        task = tasks / "after-backup"
        with supervise(first, release, task, "--sampling-inputs", supervised_front=True, provisioning=True,
                       expected_result=-signal.SIGKILL, diagnose=False) as (child, log):
            project, token = wait_ready(child, task, log)
            open_front(project, child, token, provisioning=True)
            later = people[MEMBER].key(static=True)
            assert turn(later) == 200
            unknown = join(connector, JOINED_AFTER)
            assert people[JOINED_AFTER].login()
            active(connector, LEFT_AFTER, False)
            assert models(keys[LEFT_AFTER]) == 401
            signed_out = people[SIGNS_OUT].stored
            people[SIGNS_OUT].logout()
            assert models(keys[SIGNS_OUT]) == 401
            # The backup holds this one as taken out. Its sign-in deletes the record the backup names.
            administrator.sign_in("a2")
            administrator.disconnect("a1")
            assert administrator.status("a1") == "admin_disconnected"
            print("After the backup: one more person left, one signed out, one joined, a new key, a turn, "
                  "the account from before is back, the other one is taken out")
            lost_turns = turns(first) - at_backup
            down = time.monotonic()
            store = lose_machine(first, child, task, project, cluster, first_start.retire, base / "lost")

        with case(failures, "the list of taken-out accounts from outside the backup"):
            said = outside_word(store)
            print("Items in the store after the loss, emptied by an administrator", said)
            assert said == {"pool.a1": [True], "pool.a2": [False]}

        # Second place, "Restore for real". The archive is unpacked again, with the same release.
        second.mkdir(mode=0o700)
        unpacked = install(work, second, approval, 2, 1)
        assert unpacked.images == images
        release = unpacked.directory
        db = Database(fresh, release)
        assert not db.exists()
        started = time.monotonic()
        if fresh.administrator == "postgres":
            restore_roles(backup, db)
            restore_database(backup, db)
        else:
            create_logins(cluster.passwords, recovery.reader, db, release)
            restore_in_two(backup, db, release)
            same_rights(db, backup.rights)
        print("Database restored in seconds", round(time.monotonic() - started, 1))
        restore_files(backup, second, store, cluster, fresh)
        for name in ("issuer-config.json", "route-probe"):
            subprocess.run(["cp", "-a", first / name, second / name], check=True)
        answer = recovery.check(db, release, backup)
        print("Check of the restored database:", answer)
        assert answer == "matches"
        initialize(release, owner_files(base / "database-lead", first / "provision", second / "inputs", cluster, fresh),
                   database.POOL)
        with case(failures, "the check once more after init"):
            answer = recovery.check(db, release, backup)
            print("Check after init:", answer)
            assert answer == "matches"
        # Step 5 for every slot, also for the one that the backup holds as taken out.
        empty_records(second, release, ["a1", "a2"])
        print("From the empty place to a pool that can start, seconds", round(time.monotonic() - started))

        # Step 8, before the restored pool has ever started. Run 3 on 54fcdc7c47 showed what the old policy lets in.
        change_policy(second)
        connector = inside_provisioning.Connector(second)
        old = dict(keys)
        task = tasks / "restored"
        with case(failures, "the restored pool", release=release), OldDoors(old) as watched, \
                supervise(second, release, task, "--sampling-inputs", supervised_front=True,
                          provisioning=True) as (child, log):
            project, token = wait_ready(child, task, log)
            text = log.read_text()
            assert "New engine directory" not in text and token > backup.generation
            print("Restored pool ready at generation", token, "after", backup.generation, "at the backup")
            with case(failures, "the guide's query right after the very first start"):
                stored = old_sessions(db)
                print("Policy changed before the first start: sessions and keys stored", stored)
                assert stored == 0, "An old session or key is still stored"
            open_front(project, child, token, provisioning=True)
            print("Listener kept its setting:", all(row["phase"] != "awaiting_configuration"
                                                    for row in inside.snapshot(token)["history"]))
            print("Machine lost to pool answering, seconds", round(time.monotonic() - down))
            with case(failures, "every old key is refused from the first second"):
                first_answers(watched)
            after_restore(failures, db, second, backup, people, keys, later, signed_out, administrator)
            doors(failures, second, release, people, keys, unknown, connector, administrator)
            back_in_service(failures, db, second, release, task, project, token, backup, people, keys, administrator,
                            lost_turns)
            with case(failures, "the outside list tells a signed-in account from a taken-out one"):
                said = outside_word(second / "engine/state/store")
                print("Items after the new sign-ins, emptied by an administrator", said)
                assert set(said) == {"pool.a1", "pool.a2"} and not any(items[-1] for items in said.values())
                print("FINDING items left over from before the loss", {name: len(items) - 1 for name, items in said.items()})
        task = tasks / "started-again"
        with case(failures, "the restored pool started once more", release=release), \
                supervise(second, release, task, "--sampling-inputs", supervised_front=True,
                          provisioning=True) as (child, log):
            project, again = wait_ready(child, task, log)
            assert again > token
            open_front(project, child, again, provisioning=True)
            now = {name: models(keys[name]) for name in (MEMBER, SIGNS_OUT, STAYS)}
            before = {name: models(key) for name, key in old.items()}
            print("After another stop and start: new keys", now, "old keys", before)
            assert set(now.values()) == {200} and set(before.values()) == {401}
            assert not people[LEFT_AFTER].login(), "The person who left is back"
            assert turn(keys[STAYS]) == 200
    finish(failures)


def first_answers(watched):
    """What the members' address said to every old key, from its very first answer on."""
    end = time.monotonic() + 60
    while any(watched.said(name).count(401) < 3 for name in watched.keys) and time.monotonic() < end:
        time.sleep(0.5)
    for name, seen in watched.seen.items():
        changes = [row for before, row in zip([(0, None), *seen], seen) if row[1] != before[1]]
        print("  Old key of", name, "| asked", len(seen), "times | answers",
              {str(status): watched.said(name).count(status) for status in dict.fromkeys(watched.said(name))},
              "| second and answer, when it changed", changes[-6:])
    opened = sorted(name for name in watched.keys if 200 in watched.said(name))
    assert not opened, "An old key opened: " + ", ".join(opened)
    assert all(watched.said(name).count(401) >= 3 for name in watched.keys), "An old key got no clear refusal"
    print("Nobody got in with an old key, the person who left after the backup included")


def after_restore(failures, db, host, backup, people, keys, later, signed_out, administrator):
    """The policy was changed before this first start. Who was in before has to sign in, and nobody else can."""
    with case(failures, "history as it was at the backup"):
        now = facts(db, backup.fence)
        print("Unchanged since the backup", {name: now[name] == row for name, row in backup.facts.items()})
        assert now == backup.facts, "History changed"
    with case(failures, "every old session and key is dead after the policy change"):
        for name in (LEFT_AFTER, SIGNS_OUT, MEMBER, STAYS, LEFT_BEFORE):
            if name == SIGNS_OUT:
                people[name].stored = signed_out
            assert models(keys[name]) == 401 and people[name].key() is None, "An old key or session still opens"
        print("Five people: every old long key answers 401 and no saved session gives a key")
    with case(failures, "nobody who may be here is locked out"):
        for name in (MEMBER, STAYS, SIGNS_OUT):
            assert people[name].login(), "Somebody who may be here cannot sign in"
            keys[name] = people[name].key(static=True)
            assert keys[name] and models(keys[name]) == 200
        print("Everybody who may be here signs in once and works")
    with case(failures, "a person who left before the backup stays out"):
        assert not people[LEFT_BEFORE].login()
        print("Left before the backup: old key, saved session and a new sign-in all refused")
    with case(failures, "what happened after the backup is forgotten"):
        assert models(later) == 401
        assert people[JOINED_AFTER].key() is None and not people[JOINED_AFTER].login()
        print("A key made after the backup is refused, and a person who joined after it is unknown")
    with case(failures, "no account serves before a new sign-in"):
        before = turns(host)
        states = {slot: administrator.status(slot) for slot in ("a1", "a2")}
        print("Accounts after the restore", states)
        assert states["a2"] == "admin_disconnected", "An account taken out before the backup came back"
        assert states["a1"] in ("disconnected", "admin_disconnected"), "An account taken out after the backup came back"
        asked, counted = time.monotonic(), records(db)
        assert counted == backup.records, "A record appeared before any request"
        status = turn(keys[STAYS])
        print("A request without any account answers", status, "after seconds", round(time.monotonic() - asked, 1))
        assert status not in (200, 401) and turns(host) == before
        end = time.monotonic() + 60
        while db.ask("SELECT count(*) FROM gateway_outbox;") != "0":
            assert time.monotonic() < end
            time.sleep(1)
        print("Usage records before this one refused request", counted, "and after it", records(db))
        assert used(host) == [], "A credential from the backup reached the provider"
        print("FINDING account taken out after the backup shows", states["a1"], "and not that somebody took it out")


def doors(failures, host, release, people, keys, unknown, connector, administrator):
    """The guide's steps 11 to 16: the people and groups as Okta has them, and the taken-out account."""
    with case(failures, "compare the people with Okta"):
        # Okta's assignments after everything that happened.
        okta = {MEMBER, SIGNS_OUT, STAYS, JOINED_AFTER}
        pool = listed(connector)
        print("In the pool but not in Okta", sorted(set(pool) - okta), "in Okta but not in the pool", sorted(okta - set(pool)))
        assert set(pool) - okta == {LEFT_AFTER} and okta - set(pool) == {JOINED_AFTER}
        shown = printed("people", host, release)
        assert shown == sorted(f"{name}  {ident}" for name, ident in pool.items())
        print("The guide's block lists the same people")
    with case(failures, "a full push from Okta"):
        kept = [pool[name] for name in (MEMBER, SIGNS_OUT, STAYS)]
        assert people[LEFT_AFTER].login(), "Only Okta itself keeps this person out"
        status = push(connector, [*kept, unknown])
        refused = people[LEFT_AFTER].key() is not None
        print("FINDING full push that names a person the pool does not know", status, "the leaver still gets a key", refused)
        if status != 400 or not refused:
            print("FINDING this is no longer what the guide says in step 14")
        # Taken off the app and assigned again, the new person gets a new ID.
        new = join(connector, JOINED_AFTER)
        assert push(connector, [*kept, new]) == 200
        assert people[LEFT_AFTER].key() is None and not people[LEFT_AFTER].login()
        assert people[JOINED_AFTER].login()
        print("After the new person was assigned again the full push passes and takes the leaver out")
        groups = dict(line.split(": ") for line in printed("groups", host, release))
        print("The guide's block lists the groups", groups)
        assert groups["proof-team"] == ", ".join(sorted((MEMBER, SIGNS_OUT, STAYS, JOINED_AFTER)))
        assert groups["proof-admins"] == MEMBER
        active(connector, JOINED_AFTER, False)
    with case(failures, "take the person out by hand"):
        active(connector, LEFT_AFTER, False)
        assert not people[LEFT_AFTER].login()
    with case(failures, "mark the account as taken out again"):
        administrator.disconnect("a1")
        assert administrator.status("a1") == "admin_disconnected"
        print("The account taken out after the backup is marked as taken out again")
    with case(failures, "the push threw nobody out who may be here"):
        still = {name: models(keys[name]) for name in (MEMBER, STAYS, SIGNS_OUT)}
        print("FINDING keys from the new sign-ins after the push and the leaver's removal", still)
        for name in [name for name, status in still.items() if status != 200]:
            assert people[name].login(), "Somebody who may be here cannot sign in"
            keys[name] = people[name].key(static=True)
            assert models(keys[name]) == 200


def back_in_service(failures, db, host, release, task, project, token, backup, people, keys, administrator, lost_turns):
    before = turns(host)
    with case(failures, "sign in the first account"):
        administrator.sign_in("a1")
        inside_calls.model_turn(host, db.cluster, keys[STAYS])
        assert {slot for slot, _ in used(host)} == {"a1"}, "The account that was taken out was used"
        assert administrator.status("a2") == "admin_disconnected"
        print("One account serves. The one taken out before the backup is still out")
    with case(failures, "sign in the second account"):
        # Held by the backup, with an empty record: the disconnect has to be repeated once before a sign-in.
        administrator.disconnect("a2")
        administrator.sign_in("a2")
        sampling.observations(observe.processes(project)["pools"]["Id"], "complete")
        seen = used(host)
        assert {slot for slot, _ in seen} == {"a1", "a2"} and all("new-" in bearer for _, bearer in seen)
        print("Both accounts read with every limit. The provider saw only credentials from the new sign-ins")
    with case(failures, "usage and history"):
        for _ in range(2):
            inside_calls.model_turn(host, db.cluster, keys[STAYS])
        # Everything still on its way into the usage records.
        end = time.monotonic() + 120
        while db.ask("SELECT count(*) FROM gateway_outbox;") != "0":
            assert time.monotonic() < end
            time.sleep(2)
        now = facts(db, backup.fence)
        # A new sign-in ends the entry of the account that was taken out. The journal was compared before.
        same = {name: now[name] == row for name, row in backup.facts.items() if name != "account journal"}
        print("Unchanged since the backup", same)
        served, found = turns(host) - before, records(db)
        print("Usage records and their tokens at the backup", backup.records, "now", found, "turns served since", served)
        assert all(same.values()), "History changed"
        assert db.ask("SELECT count(*) = count(DISTINCT delivery) FROM ledger_attempts;") == "t"
        # Five tokens a turn. A request that was refused may leave a record, but never a token.
        ok, tokens = backup.records["ok"]
        assert found["ok"] == (ok + served, tokens + 5 * served), "Something was counted twice or lost"
        assert all(row[1] == backup.records.get(status, (0, 0))[1] for status, row in found.items() if status != "ok"), \
            "A request that was not served counts tokens"
        print("Lost since the backup: turns", lost_turns, ", people who joined, new keys, and who was taken out")
    with case(failures, "the dial is what it was"):
        # A reading from before the sign-ins knows no account. Wait for one that is newer than both.
        gateway.sample(release, task, time.time_ns() // 1_000_000)
        seeded_weeks.panels(task, project, token, release, db.cluster, "complete")
        print("Dial and forecast after the restore: complete, 40 percent spare")
