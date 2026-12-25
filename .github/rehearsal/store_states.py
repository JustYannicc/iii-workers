"""What an installed pool does while its secret store is over its limit, away, silent or refuses it, and afterwards.

The table is "When the store fails" in workers/gateway/TEAM.md. The real 1Password worker stands between the pool and
a made-up 1Password, so the pool learns of a trouble the way it would at a site. All times are real: the 60 minutes
are waited for, the 25 hours of a limit are not.
"""
from contextlib import suppress
import json
import subprocess
import sys
import time

import outside
import routes
import database
from cases import case, clean, finish
import pool14
from pool14 import KEPT, MODELS, command, every_account, key, once, said

MINUTE = 60
# The operator's word for it, and whether the documents promise that requests go on.
STATES = {"limited": ("limited", True), "unreachable": ("unreachable", True), "silent": ("unreachable", True),
          "refused": ("refused", False)}
REPLACED, SIGNED_OUT, RENEWING, STAYS = "claude-i", "claude-j", "codex-d", "claude-a"
# Half of it is the longest wait for a renewal. A key lasts 15 minutes, and so may an answer that runs meanwhile.
SHORT_LIFE = 20 * MINUTE
# A supervisor that gives up on an unready pool stops it. That is known of this release, so it does not end the job.
KNOWN_STOP = "KNOWN: the supervisor stopped the pool after the store was lost"


class Table:
    """Every cell stands alone: what was promised, what was seen."""

    def __init__(self, state, failures):
        self.state, self.failures = state, failures

    def cell(self, name, good, seen):
        print("CELL", self.state, "|", name, "|", "as promised" if good else "NOT AS PROMISED", "|", seen, flush=True)
        if not good:
            self.failures.append(f"{self.state}: {name}")

    def note(self, name, seen):
        print("NOTE", self.state, "|", name, "|", seen, flush=True)


def ago(since):
    return round(time.time() - since)


def baseline(pool, table, bearer):
    """Everything works while the store is well, or nothing later means anything."""
    end = time.time() + 4 * MINUTE
    while not pool.provider.events("renewal", RENEWING) and time.time() < end:
        time.sleep(1)
    time.sleep(10)
    every_account(pool, bearer)
    for args in (("admin", "disconnect", "codex-b"), ("sign-in", "codex-b")):
        ended, words, _ = command(pool.host, *args)
        table.cell("store fine, " + " ".join(args[:-1]), ended == "ok", said(words))
    renewed = pool.provider.events("renewal", RENEWING)
    table.cell("store fine, renewal", len(renewed) == 1, f"renewals {len(renewed)}")
    table.note("requests since the start", dict(pool.store.count(pool.began)))


def trouble_time(pool):
    """Begin just before the worker looks the vault up again. It remembers the vault for ten minutes."""
    looked = [at for at, kind, _ in pool.store.asked() if kind == "vaults"][-1]
    begin = looked + 9 * MINUTE
    while begin < time.time() + 20:
        begin += 10 * MINUTE
    print("Waiting", round(begin - time.time()), "seconds for the vault lookup to come near")
    time.sleep(max(0, begin - 20 - time.time()))


def due(pool):
    """When the short-lived sign-in has to be renewed next, and when it expires."""
    last = pool.provider.events("renewal", RENEWING)[-1]["at"] / 1000
    return last + SHORT_LIFE / 2, last + SHORT_LIFE


def in_trouble(pool, table, mode):
    word, serves = STATES[mode]
    bearer = key(pool.host)
    held = pool14.fill(pool, bearer, name="run")
    kept, complete, ending = pool14.end_answers(pool, held, keep=(STAYS, REPLACED, SIGNED_OUT, RENEWING))
    assert set(kept) == {STAYS, REPLACED, SIGNED_OUT, RENEWING} and complete == ending
    print("Four answers run on", ", ".join(sorted(kept)))

    began = time.time()
    # Reads fail first. The write of the new record still lands, as it can where the two have limits of their own.
    behaviour = {"read": mode, "write": "ok", "token": "ok"}
    if mode == "limited":
        behaviour["retry"] = "5 minutes"
    pool.store.behave(**behaviour)
    try:
        pool14.replace_record(pool, REPLACED)
        replaced = time.time()
    except subprocess.CalledProcessError:
        replaced = None
        table.note("replacing a record at the start of the trouble", "the secrets worker reported an error")
    answer = kept[REPLACED][1]
    answer.join(timeout=30)
    if replaced:
        table.cell("live answer on a replaced record", answer.ended is not None and not answer.complete,
                   f"ended after {round(answer.ended - replaced)} s" if answer.ended else "still running after 30 s")
    pool.store.behave(**{**behaviour, "write": mode, "token": mode})

    known = pool.until("store", word, began, 6 * MINUTE)
    table.cell("the report names the trouble", known is not None, f"{word} after {known} s")
    if not serves:
        return began, kept, bearer
    checks(pool, table, bearer, kept, began)
    return began, kept, bearer


def sign_out(pool, table, kept):
    asked = time.time()
    ended, words, _ = command(pool.host, "admin", "disconnect", SIGNED_OUT)
    table.cell("sign-out says that it is not finished", ended == "refused" and KEPT in words, said(words))
    answer = kept[SIGNED_OUT][1]
    answer.join(timeout=20)
    table.cell("sign-out ends a live answer at once", answer.ended is not None and not answer.complete,
               f"after {round(answer.ended - asked)} s" if answer.ended else "still running after 20 s")
    _, words, _ = command(pool.host, "admin", "status", SIGNED_OUT)
    table.cell("the account's status after it", "disconnecting" in words or KEPT in words, said(words))
    return time.time()


def checks(pool, table, bearer, kept, began):
    ready = pool.call("pools::status")
    table.cell("readiness", pool.readyz() == 200 and ready.get("ready") is True, json.dumps(ready))
    for provider in MODELS:
        status = once(provider, bearer)
        table.cell(f"new {provider} request", status == 200, status)

    exchanges = len(pool.provider.events("exchange"))
    ended, words, _ = command(pool.host, "sign-in", "codex-b")
    table.cell("sign-in is refused before the provider is asked",
               ended == "refused" and len(pool.provider.events("exchange")) == exchanges, said(words))
    status, words, _ = command(pool.host, "admin", "status", "codex-b")
    table.note("status of the account whose sign-in was refused", said(words))
    out = sign_out(pool, table, kept)

    renew, expires = due(pool)
    wait = renew + 2 * MINUTE - time.time()
    print("Waiting", round(max(0, wait)), "seconds until a renewal has been due for two minutes")
    time.sleep(max(0, wait))
    renewals = pool.provider.events("renewal", RENEWING, since=began)
    answer = kept[RENEWING][1]
    table.cell("a renewal that is due is not sent", not renewals, f"renewals {len(renewals)}")
    table.cell("no live answer ends for it", answer.ended is None, "still running" if answer.ended is None else "ended")
    for slot in (RENEWING, STAYS):
        pool.provider.end(kept[slot][0])
        kept[slot][1].join(timeout=30)
        table.cell(f"the answer that ran through it on {slot} completes", kept[slot][1].complete,
                   f"ran {round(kept[slot][1].ended - kept[slot][1].asked)} s")
    after = {row["slot"] for row in pool.provider.events("turn", since=out)}
    table.cell("nothing is sent on the signed-out account", SIGNED_OUT not in after, "accounts " + str(len(after)))

    held = pool14.fill(pool, key(pool.host), name="mid")
    _, complete, ending = pool14.end_answers(pool, held)
    missing = sorted(set(pool14.SLOTS) - set(held))
    table.cell("only the replaced and the signed-out account are out", missing == [REPLACED, SIGNED_OUT],
               f"out {missing}, answers complete {complete} of {ending}")
    wait = expires + 90 - time.time()
    print("Waiting", round(max(0, wait)), "seconds until the sign-in that could not be renewed has expired")
    time.sleep(max(0, wait))
    since = time.time()
    held = pool14.fill(pool, key(pool.host), name="old")
    pool14.end_answers(pool, held)
    table.cell("an account stops when its sign-in expires", RENEWING not in held
               and not pool.provider.events("turn", RENEWING, since=since), "accounts left " + str(len(held)))
    table.note("tries and lookups at the store so far", dict(pool.store.count(began)))


def hold(pool, table, began, last_read, *, until):
    """Real requests go on. Returns when the pool stopped being ready, if it did."""
    print("Holding until minute", round((until - pool.began) / MINUTE), "of the pool's life")
    bearer, taken, refused = key(pool.host), time.time(), []
    served = 0
    while time.time() < until:
        if lost := pool.lost(began):
            return lost, served, refused
        if ago(taken) > 10 * MINUTE:
            with suppress(AssertionError):
                bearer, taken = key(pool.host), time.time()
        for provider in MODELS:
            status = once(provider, bearer)
            served += status == 200
            if status != 200:
                refused.append((round((time.time() - last_read) / MINUTE, 1), provider, status))
        for _ in range(20):
            if pool.child.poll() is not None or pool.last.get("front") != 200:
                break
            time.sleep(1)
    return None, served, refused


def host_report(pool):
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state",
                             "/var/lib/managed-pool/operator"], cwd=pool.release, capture_output=True, timeout=15)
    try:
        report = json.loads(result.stdout)
    except ValueError:
        return "unreadable"
    rows = report.get("history") or []
    return [{name: row.get(name) for name in ("state", "cause", "stage") if row.get(name)} for row in rows][-4:]


def after_loss(pool, table, lost, messages):
    """The pool is not ready any more. What do people see, does it stay up, and does it come back?"""
    for provider in MODELS:
        table.note(f"{provider} request after readiness was lost", once(provider, "x" * 43))
    end = time.time() + 6 * MINUTE
    while pool.child.poll() is None and time.time() < end:
        time.sleep(0.5)
    stopped = pool.child.poll() is not None
    if stopped:
        gone = pool.seen("supervisor", False, lost) or time.time()
        print(KNOWN_STOP)
        table.note("from not ready to the supervisor's end", f"{round(gone - lost)} s, exit {pool.child.returncode}")
    else:
        table.note("six minutes after readiness was lost", "the supervisor still runs")
    table.note("control record", pool.control())
    table.note("terminal A", [line for line in pool14.lines(pool)][-6:])
    table.note("host report", host_report(pool))
    table.note("operator report", pool.report().get("secretStore"))
    time.sleep(90)
    table.note("outside reader", [text.partition(" UTC ")[2] for text in messages.texts()[1:]])
    return stopped


def back(pool, table, messages):
    """The store answers again."""
    since = time.time()
    pool.store.behave()
    if pool.child.poll() is not None:
        time.sleep(3 * MINUTE)
        table.note("three minutes after the store came back", f"control {pool.control()}, ready {pool.readyz()}. "
                   "Nobody started the pool again")
        return False
    known = pool.until("store", "ok", since, 12 * MINUTE)
    table.cell("the report says that the store is back", known is not None, f"ok after {known} s")
    ready = pool.until("front", 200, since, 6 * MINUTE)
    table.cell("the pool is ready again by itself", ready is not None, f"ready after {ready} s")
    return True


def recovered(pool, table, began):
    """Everything the trouble held up is finished, and every account serves."""
    end = time.time() + 7 * MINUTE
    while not (renewed := pool.provider.events("renewal", RENEWING, since=began)) and time.time() < end:
        time.sleep(5)
    table.cell("the renewal that waited is made, once", len(renewed) == 1 and not pool.provider.events("reused"),
               f"renewals {len(renewed)}")
    ended, words, _ = command(pool.host, "admin", "disconnect", SIGNED_OUT)
    table.cell("the repeated sign-out finishes", ended == "ok", said(words))
    ended, words, _ = command(pool.host, "sign-in", SIGNED_OUT)
    table.cell("the account signs in again", ended == "ok", said(words))
    time.sleep(75)
    every_account(pool, key(pool.host))
    table.cell("all fourteen accounts serve", True, "two answers each")


def exercise(work, host, tasks, installer, node_trust, mode):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table(mode, failures)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check, \
            outside.installed(release) as messages:
        # Due at once, so that a fresh one with a short life takes its place.
        pool14.prepare(host, ca, lifetimes={RENEWING: 100 * MINUTE})
        provider = pool14.Provider(host)
        provider.settings(expires={RENEWING: SHORT_LIFE})
        started = pool14.started
        restart = False
        with case(failures, mode, release=release), started(host, release, tasks / "trouble") as pool:
            print("Ready after seconds", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True)
            pool.front()
            baseline(pool, table, key(host))
            trouble_time(pool)
            began, kept, _ = in_trouble(pool, table, mode)
            reads = [at for at, kind, word in pool.store.asked() if kind == "read" and word == "ok"]
            # The account read longest ago decides. Without a later read that is the end of the start.
            oldest = max(at for at in reads if at < pool.began + 3 * MINUTE)
            if STATES[mode][1]:
                limit = oldest + (70 if mode == "limited" else 75) * MINUTE
                lost, served, refused = hold(pool, table, began, oldest, until=limit)
                table.note("requests served and refused while holding", f"{served} served, refused {refused[:6]}")
                minutes = round(((lost or time.time()) - oldest) / MINUTE, 1)
                if mode == "limited":
                    table.cell("serves longer than 60 minutes after the last read", lost is None,
                               f"{minutes} minutes. The end after 25 hours was not waited for")
                else:
                    table.cell("serves for 60 minutes after the last read, then not", lost is not None
                               and 55 <= minutes <= 64, f"{minutes} minutes")
            else:
                lost = pool.seen("front", 503, began) or time.time()
                table.cell("not ready while the store refuses", pool.until("front", 503, began, 60) is not None,
                           f"{round(lost - began)} s after the trouble began")
                for slot, (_, answer) in kept.items():
                    answer.join(timeout=200)
                    table.note(f"live answer on {slot}", "still running" if answer.ended is None else
                               f"ended {round(answer.ended - began)} s after the trouble began")
            if lost:
                restart = after_loss(pool, table, lost, messages)
            if back(pool, table, messages):
                recovered(pool, table, began)
            project = pool.project
        if restart:
            with case(failures, "restart by hand after the store came back", release=release):
                outside.restart_by_hand(release, project)
                with started(host, release, tasks / "again") as pool:
                    print("Ready again after seconds", round(pool.ready(), 1))
                    pool.front()
                    recovered(pool, table, began)
        else:
            clean(release)
        table.note("everything the outside reader said", [text.partition(" UTC ")[2] for text in messages.texts()[1:]])
    finish(failures)
