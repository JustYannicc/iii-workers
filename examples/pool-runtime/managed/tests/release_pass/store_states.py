"""What an installed pool does while its secret store is over its limit, away, silent or refuses it, and afterwards.

The table is "When the store fails" in workers/gateway/TEAM.md. The real 1Password worker stands between the pool and
a made-up 1Password, so the pool learns of a trouble the way it would at a site. The 60 minutes are really waited for
while the store is unreachable. In the other jobs the writer's last reads are made older instead, no clock is moved.
"""
from collections import Counter
from contextlib import suppress
import json
import re
import subprocess
import sys
import threading
import time

import observe
import outside
import replacements
import routes
import database
from cases import case, clean, finish
import pool14
from pool14 import KEPT, MODELS, command, every_account, key, once, said

MINUTE = 60
# The operator's word for it, and whether the documents promise that requests go on.
STATES = {"limited": ("limited", True), "unreachable": ("unreachable", True), "silent": ("unreachable", True),
          "refused": ("refused", False)}
# 1Password's worker has to say by itself that its store is away, however long the client hangs (D302). Until then the
# pool stopped: every time with errors after 30 or 60 seconds, by chance with none at all.
# `paced`: no connection comes about, and somebody beside the pool asks for a fresh status until the store is back.
LATE = {"late30": 30_000, "late60": 60_000, "paced": 10_500}
# The pool looks at its store every five minutes. Without the fix half of the silent hangs end the pool in this time.
WAITS = 32 * MINUTE
REPLACED, SIGNED_OUT, RENEWING, STAYS = "claude-i", "claude-j", "codex-d", "claude-a"
# Half of it is the longest wait for a renewal. A key lasts 15 minutes, and so may an answer that runs meanwhile.
SHORT_LIFE = 20 * MINUTE


class Asker(threading.Thread):
    """Somebody who asks for a fresh status as often as that really asks 1Password, until told to stop."""

    def __init__(self, pool):
        super().__init__(daemon=True)
        self.pool, self.quiet, self.rows = pool, threading.Event(), []
        self.start()

    def run(self):
        while not self.quiet.wait(31):
            asked = time.time()
            try:
                said_now = self.pool.call("onepassword::status", fresh=True)
            except (subprocess.SubprocessError, ValueError):
                said_now = {}
            self.rows.append((asked, said_now.get("reason", "no answer"), "next_check_at" in said_now, round(time.time() - asked, 1)))

    def tell(self, table, lost):
        repeated = [round(at - lost) for at, _, again, _ in self.rows if again]
        table.cell("a status asked again and again repeats its last answer and says so", bool(repeated),
                   f"{len(self.rows)} asked, {len(repeated)} repeated, the first {repeated[:1]} s after the loss")
        table.note("what the statuses said, and the longest one in seconds",
                   (dict(Counter(word for _, word, _, _ in self.rows)), max((took for *_, took in self.rows), default=None)))

    def stop(self):
        self.quiet.set()
        self.join(timeout=60)


class Table:
    """Every cell stands alone: what was promised, what was seen."""

    def __init__(self, state, failures):
        self.state, self.failures = state, failures

    def cell(self, name, good, seen):
        print("CELL", self.state, "|", name, "|", "as promised" if good else "NOT AS PROMISED", "|", seen, flush=True)
        if not good:
            self.failures.append(f"{self.state}: {name}")

    def sign_ins(self):
        """A member whose sign-in is refused for no reason of the test is a result."""
        refused = pool14.SIGN_INS_REFUSED
        self.cell("every member sign-in worked the first time", not refused, refused)

    def note(self, name, seen):
        """Only written down. `seen` can be a function: one that fails is written down too, and never makes the job red."""
        if callable(seen):
            try:
                seen = seen()
            except Exception as error:
                seen = f"NOT MEASURED: {type(error).__name__} {str(error)[:120]}"
        print("NOTE", self.state, "|", name, "|", seen, flush=True)


def baseline(pool, table, bearer):
    """Everything works while the store is well, or nothing later means anything."""
    end = time.time() + 4 * MINUTE
    while not pool.provider.events("renewal", RENEWING) and time.time() < end:
        time.sleep(1)
    time.sleep(10)
    with case(table.failures, "store fine, a request on each account"):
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


def in_trouble(pool, table, mode, late=0):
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
    if late:
        behaviour["late"] = late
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
    pool14.pace("administrator")
    asked = time.time()
    ended, words, _ = command(pool.host, "admin", "disconnect", SIGNED_OUT, paced=True)
    table.cell("sign-out says that it is not finished", ended == "refused" and KEPT in words, said(words))
    answer = kept[SIGNED_OUT][1]
    answer.join(timeout=20)
    table.cell("sign-out ends a live answer at once", answer.ended is not None and not answer.complete,
               f"after {round(answer.ended - asked)} s" if answer.ended else "still running after 20 s")
    _, words, _ = command(pool.host, "admin", "status", SIGNED_OUT)
    table.cell("the account's status after it", "disconnecting" in words or KEPT in words, said(words))
    return time.time()


def soon(look):
    """200 at once, or on a second look six seconds later. Both answers are kept."""
    seen = [look()]
    if seen[0] != 200:
        time.sleep(6)
        seen.append(look())
    return seen, seen[-1] == 200


def checks(pool, table, bearer, kept, began):
    # While one account is in doubt and the store hangs, single looks of up to five seconds may find the pool not ready.
    seen, ready = soon(pool.readyz)
    table.cell("readiness", ready, seen)
    for provider in MODELS:
        seen, served = soon(lambda provider=provider: once(provider, bearer))
        table.cell(f"new {provider} request", served, seen)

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


def hold(pool, began, last_read, *, minutes):
    """Real requests go on. Returns when the pool stopped being ready, if it did."""
    until = time.time() + minutes * MINUTE
    print("Holding for up to minutes", round(minutes))
    bearer, taken, refused = key(pool.host), time.time(), []
    served = []
    while time.time() < until:
        if lost := pool.lost(began):
            return lost, served, refused
        if time.time() - taken > 10 * MINUTE:
            with suppress(AssertionError):
                bearer, taken = key(pool.host), time.time()
        for provider in MODELS:
            status = once(provider, bearer)
            minute = round((time.time() - last_read) / MINUTE, 1)
            if status == 200:
                served.append(minute)
            else:
                refused.append((minute, provider, status))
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


def after_loss(pool, table, lost, messages, seconds=6 * MINUTE, hangs=0, paced=None):
    """The pool is not ready any more. What do people see, does it stay up and say what it waits for?"""
    for provider in MODELS:
        table.note(f"{provider} request after readiness was lost", once(provider, "x" * 43))
    began, next_look = time.time(), time.time() + 2 * MINUTE
    end = began + seconds
    words, answers = [], []
    while pool.child.poll() is None and time.time() < end:
        word = (pool.report().get("outside") or {}).get("state")
        if not words or words[-1][1] != word:
            words.append((round(time.time() - lost), word))
        if hangs and time.time() > next_look:
            # Asked beside the pool's own looks: what the worker says, and how long the call takes with everything around it.
            next_look, asked = time.time() + 7 * MINUTE, time.time()
            try:
                said_now = pool.call("onepassword::status").get("reason", "no answer")
            except (subprocess.SubprocessError, ValueError):
                said_now = "no answer"
            answers.append((round(asked - lost), said_now, round(time.time() - asked, 1)))
        time.sleep(1)
    stopped = pool.child.poll() is not None
    if paced:
        paced.tell(table, lost)
    table.cell("the pool waits for its store instead of being stopped", not stopped, f"still up after {round((time.time() - lost) / MINUTE)} minutes" if not
               stopped else f"ended {round((pool.seen('supervisor', False, lost) or time.time()) - lost)} s after")
    if hangs:
        table.cell("the worker says by itself that its store is away, within 15 seconds",
                   stopped or (len(answers) > 2 and all(word == "unreachable" and took < 15 for _, word, took in answers)),
                   f"second, answer, seconds it took: {answers}")
        sent = sorted(at for at, _, _ in pool.store.asked(began, time.time()))
        most = max((sum(at - hangs < other <= at for other in sent) for at in sent), default=0)
        table.cell("hanging requests leave places at the worker free", most < 4, f"at most {most} of 4 taken, asked at "
                   f"seconds {[round(at - lost) for at in sent][:40]}")
    table.cell("the report says that it waits for the secret store", bool(words) and words[-1][1] == "secret_store", words)
    if stopped:
        pool14.gave_up(pool)
    table.note("control record", pool.control())
    table.note("terminal A", [line for line in pool14.lines(pool)][-6:])
    table.note("host report", host_report(pool))
    table.note("operator report", pool.report().get("secretStore"))
    time.sleep(90)
    said_outside = [text.partition(" UTC ")[2] for text in messages.texts()[1:]]
    table.cell("the outside reader names the store", any("secret store" in text for text in said_outside), said_outside)
    return stopped


def back(pool, table, messages, paced=None):
    """The store answers again."""
    if paced:
        paced.stop()
    since = time.time()
    pool.store.behave()
    if pool.child.poll() is not None:
        time.sleep(3 * MINUTE)
        table.note("three minutes after the store came back", f"control {pool.control()}, ready {pool.readyz()}. "
                   "Nobody started the pool again")
        return False
    known = pool.until("store", "ok", since, 12 * MINUTE)
    table.cell("the report says that the store is back", known is not None, f"ok after {known} s")
    # Usually within five minutes. If only the worker's word says that the store is back, up to eleven.
    ready = pool.until("front", 200, since, 12 * MINUTE)
    table.cell("the pool is ready again by itself", ready is not None, f"ready after {ready} s")
    # The worker asks 1Password for four things at once. One that hangs keeps its place for five minutes.
    table.note("requests at the store around its return (second, what, how it answered)",
               [(round(at - since), kind, word) for at, kind, word in pool.store.asked(since - 310, time.time())][:60])
    return True


def recovered(pool, table, began):
    """Everything the trouble held up is finished, and every account serves."""
    end = time.time() + 7 * MINUTE
    while not (renewed := pool.provider.events("renewal", RENEWING, since=began)) and time.time() < end:
        time.sleep(5)
    table.cell("the renewal that waited is made", len(renewed) >= 1 and not pool.provider.events("reused"),
               f"renewals {len(renewed)}")
    ended, words, _ = command(pool.host, "admin", "disconnect", SIGNED_OUT)
    table.cell("the repeated sign-out finishes", ended == "ok", said(words))
    ended, words, _ = command(pool.host, "sign-in", SIGNED_OUT)
    table.cell("the account signs in again", ended == "ok", said(words))
    time.sleep(75)
    with case(table.failures, "afterwards a request on each account"):
        every_account(pool, key(pool.host))


def promised_time(pool, table, began, oldest, aged, *, promise, name):
    """Requests go on until the promised time after the last read, and not much longer."""
    last = oldest - aged * MINUTE
    left = promise - (time.time() - last) / MINUTE
    lost, served, refused = hold(pool, began, last, minutes=left + 8)
    minutes = round(((lost or time.time()) - last) / MINUTE, 1)
    table.note(f"{name}: requests while holding", f"{len(served)} served, refused {len(refused)}, first {refused[:6]}")
    table.cell(f"serves for {name} after the last read, then not",
               lost is not None and promise - 5 <= minutes <= promise + 4,
               f"{minutes} minutes, of which {round(aged)} by making the reads older")
    return lost


def served_again(pool, table):
    """After the limit's 25 hours."""
    end, bearer = time.time() + 12 * MINUTE, key(pool.host)
    while not (good := all(once(provider, bearer) == 200 for provider in MODELS)) and time.time() < end:
        time.sleep(5)
    table.cell("after 25 hours requests are served again by themselves", good, "both providers" if good else "not in 12 minutes")


def oldest_read(pool, before):
    """The account read longest ago decides. Without a later read that is the end of the start."""
    return max(at for at, kind, word in pool.store.asked(pool.began, before) if kind == "read" and word == "ok"
               and at < pool.began + 3 * MINUTE)


def limit_for_a_day(pool, table):
    """The limit once more, now to the end of the 25 hours a pool may serve through it."""
    began = time.time()
    pool.store.behave(read="limited", write="limited", token="ok", retry="5 minutes")
    # Every record is due now, so the next look meets the limit.
    pool.age(46)
    known = pool.until("store", "limited", began, 5 * MINUTE)
    table.cell("a record that is due meets the limit", known is not None, f"limited after {known} s")
    pool.age(24 * 60 + 9)
    # The records were last read around the recovery, some minutes ago. Close enough for an end of 25 hours.
    reads = [at for at, kind, word in pool.store.asked(0, began) if kind == "read" and word == "ok"]
    return began, promised_time(pool, table, began, reads[-1], 24 * 60 + 55, promise=25 * 60, name="25 hours")


def pauses(pool, table, began, until):
    """How often and how long the pool closed before its time. Until D288 it did in the round of all accounts."""
    rows, since = [], None
    for at, name, value in pool.changes:
        if name != "front" or not began <= at <= until:
            continue
        if value != 200 and since is None:
            since = at
        elif value == 200 and since is not None:
            rows.append((round(since - began), round(at - since)))
            since = None
    table.note("FIGURES, closed before the 60 minutes were over (second of the trouble, for seconds)", (
        len(rows), sum(length for _, length in rows), rows))
    # Since the second release terminal A names the look that closed the pool each time.
    table.note("FIGURES, what closed it, as terminal A says", lambda: dict(Counter(
        re.sub(r" \(this look took.*", "", line)[:120] for line in pool14.lines(pool) if "Admission is closed" in line)))


def odd_words(pool, table, messages):
    """The store refuses in words that nobody knows: once, then for good, then it is over its limit as well."""
    # The client's sign-in works. Where it is refused as well, the worker's reads end there and none reaches the store.
    odd = {"read": "odd", "write": "odd", "token": "ok"}
    began = time.time()
    pool.store.behave(**odd)
    known = pool.until("store", "not_understood", began, 6 * MINUTE)
    table.cell("the report names an answer nobody understands", known is not None, f"after {known} s")
    pool.store.behave()
    since = time.time()
    good = pool.until("store", "ok", since, 6 * MINUTE)
    table.cell("a single one ends by itself", good is not None, f"ok after {good} s")
    closed = [value for at, name, value in pool.changes if name == "front" and at >= began and value != 200]
    table.cell("a single one closes nothing", not closed, closed)

    trouble_time(pool)
    began = time.time()
    pool.store.behave(**odd)
    known = pool.until("store", "not_understood", began, 6 * MINUTE)
    named = began + (known or 0)
    lost, served, refused = hold(pool, began, began, minutes=22)
    table.note("requests while it is in doubt", f"{len(served)} served, refused {len(refused)}, first {refused[:4]}")
    took = round(((lost or time.time()) - named) / MINUTE, 1)
    table.cell("it serves for ten minutes and closes within fifteen", lost is not None and 9.5 <= took <= 16, f"{took} minutes")
    if not lost:
        return began, False
    table.cell("requests are served until then", bool(served) and served[-1] >= 9, f"last after {served[-1:]} minutes")
    kinds = Counter(kind for _, kind, _ in pool.store.asked(named, lost))
    reads = kinds["read"]
    table.note("everything asked of the store while it was in doubt", dict(kinds))
    table.cell("it tried to read records before that, and not without end", 1 <= reads <= 18, f"{reads} reads")
    stopped = after_loss(pool, table, lost, messages)
    said_now = [text for text in messages.texts()[1:] if "secret store" in text]
    table.cell("the outside reader says what kind of answer it was", bool(said_now) and "does not understand" in said_now[-1], said_now[-1:])
    if stopped:
        return began, True

    # Now it is over its limit too. Nothing may open the pool, and people hear why nobody can check anything.
    since = time.time()
    pool.store.behave(read="limited", write="limited", token="ok", retry="20 minutes")
    known = pool.until("store", "not_understood_limited", since, 7 * MINUTE)
    table.cell("the report names the limit as well", known is not None, f"after {known} s")
    time.sleep(12 * MINUTE)
    opened = [round(at - since) for at, name, value in pool.changes if name == "front" and at >= since and value == 200]
    table.cell("a limit opens nothing", not opened and pool.child.poll() is None, f"open at seconds {opened}")
    said_now = [text for text in messages.texts()[1:] if "request limit now" in text]
    table.cell("the outside reader says once that the limit is in the way", len(said_now) == 1, said_now)
    word = (pool.report().get("outside") or {}).get("state")
    table.cell("the pool still says that it waits for the store", word == "secret_store", word)
    everything = json.dumps([pool.report(), messages.texts(), list(pool14.lines(pool))])
    table.cell("no word of the store reaches the report, a message or the terminal",
               "madeupodd" not in everything and "Legal" not in everything, "searched")
    pool.store.behave(retry="20 minutes")
    left = since + (known or 0) + 21 * MINUTE - time.time()
    print("Waiting", round(max(0, left)), "seconds until the limit's pause is over")
    time.sleep(max(0, left))
    return began, False


def exercise(work, host, tasks, installer, node_trust, *, job):
    late = LATE.get(job, 0)
    mode = "unreachable" if late else job
    # How long one request hangs, where the wait for it is what this is about.
    hangs = late / 1000 or (300.75 if job == "silent" else 0)
    aged = bool(late)
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table(job, failures)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check, \
            outside.installed(release) as messages:
        # Due at once, so that a fresh one with a short life takes its place.
        pool14.prepare(host, ca, lifetimes={RENEWING: 100 * MINUTE})
        pool14.Provider(host).settings(expires={RENEWING: SHORT_LIFE})
        restart, paced = False, None
        with case(failures, mode, release=release), pool14.started(host, release, tasks / "trouble") as pool:
            print("Ready after seconds", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True)
            pool.front()
            project = pool.project
            baseline(pool, table, key(host))
            trouble_time(pool)
            if mode == "odd":
                began, restart = odd_words(pool, table, messages)
                if back(pool, table, messages):
                    recovered(pool, table, began)
            else:
                began, kept, _ = in_trouble(pool, table, mode, late)
                oldest = oldest_read(pool, began)
                if mode == "limited":
                    pool.age(65 - (time.time() - oldest) / MINUTE)
                    lost, served, refused = hold(pool, began, time.time() - 65 * MINUTE, minutes=3)
                    table.cell("at a limit, serves longer than 60 minutes after the last read", lost is None,
                               f"{len(served)} served, refused {refused[:6]}")
                    if back(pool, table, messages):
                        recovered(pool, table, began)
                    began, lost = limit_for_a_day(pool, table)
                elif mode == "silent" or aged:
                    aged = max(0, 55 - (time.time() - oldest) / MINUTE)
                    pool.age(aged)
                    lost = promised_time(pool, table, began, oldest, aged, promise=60, name="60 minutes")
                elif mode == "unreachable":
                    lost = promised_time(pool, table, began, oldest, 0, promise=60, name="60 minutes")
                else:
                    unready = pool.until("front", 503, began, MINUTE)
                    lost = pool.seen("front", 503, began) or time.time()
                    table.cell("not ready while the store refuses", unready is not None,
                               f"{round(lost - began)} s after the trouble began")
                    for slot, (_, answer) in kept.items():
                        answer.join(timeout=200)
                        table.note(f"live answer on {slot}", "still running" if answer.ended is None else
                                   f"ended {round(answer.ended - began)} s after the trouble began")
                if lost:
                    pauses(pool, table, began, lost)
                    paced = Asker(pool) if job == "paced" else None
                    restart = after_loss(pool, table, lost, messages, WAITS if hangs else 6 * MINUTE, hangs, paced)
                if back(pool, table, messages, paced):
                    if mode == "limited":
                        served_again(pool, table)
                        waits = [text for text in messages.texts()[1:] if "waits for its secret store" in text]
                        table.cell("people are told of the wait once, with the limit named",
                                   len(waits) == 1 and "request limit" in waits[0], waits)
                    recovered(pool, table, began)
        if restart:
            with case(failures, "restart by hand after the store came back", release=release):
                outside.restart_by_hand(release, project)
                with pool14.started(host, release, tasks / "again") as pool:
                    print("Ready again after seconds", round(pool.ready(), 1))
                    pool.front()
                    recovered(pool, table, began)
        else:
            clean(release)
        table.note("everything the outside reader said", [text.partition(" UTC ")[2] for text in messages.texts()[1:]])
    table.sign_ins()
    finish(failures)


def everybody_says(pool, bearer, messages):
    report = pool.report()
    return {"readyz": pool.readyz(), **{provider: once(provider, bearer) for provider in MODELS},
            "secretStore": (report.get("secretStore") or {}).get("state"),
            "outside": (report.get("outside") or {}).get("state"),
            "renewals": dict(Counter(row["reason"] for row in report.get("renewals") or [])),
            "messages": len(messages.texts()) - 1}


def until_nobody_serves(pool, table, began, messages):
    """Ask both providers until neither serves. When the last answer came, and when the pool said it isn't ready."""
    bearer, taken, rows, served = key(pool.host), time.time(), [], began
    while time.time() < began + 32 * MINUTE and pool.child.poll() is None and not pool.seen("front", 503, began):
        asked = time.time()
        now = everybody_says(pool, bearer, messages)
        if 200 in [now[provider] for provider in MODELS]:
            served = asked
        if not rows or rows[-1][1] != now:
            rows.append((round(asked - began), now))
        if time.time() - taken > 10 * MINUTE:
            # A key lasts 15 minutes. A fresh one, so that a refusal is the pool's.
            with suppress(AssertionError):
                bearer, taken = key(pool.host), time.time()
        # Closer looks once the first provider is out.
        time.sleep(15 if all(now[provider] == 200 for provider in MODELS) else 3)
    for row in rows:
        table.note("second of the trouble, what everybody says", row)
    lost = pool.seen("front", 503, began)
    table.cell("the pool isn't ready within about a minute after the last access ended", lost is not None and lost - served <= 75,
               "never" if lost is None else f"last answer at second {round(served - began)}, not ready at {round(lost - began)}")
    # A look takes a moment, so the last answer can begin just before the pool closes.
    table.cell("it was ready for as long as one provider still served", lost is None or lost >= served - 1,
               [row for row in rows if 200 in (row[1]["claude"], row[1]["codex"]) and row[1]["readyz"] != 200])
    one_out = [second for second, now in rows if (now["claude"] == 200) != (now["codex"] == 200) and now["readyz"] == 200]
    table.note("ready while one provider was out and the other served, at seconds", one_out)
    return lost


def replaced(pool, table, cluster):
    """The writer loses its lease during the wait. The supervisor replaces it, and nobody else does anything."""
    begun, task = time.time(), pool.task
    writer, sibling = observe.processes(pool.project)["pools"]["Id"], task.with_name(f"{task.name}.restart-1")
    with replacements.reject_renewal(cluster, pool.token):
        code = subprocess.run(["docker", "wait", writer], capture_output=True, text=True, timeout=90).stdout.strip()
    table.note("the writer lost its lease and ended with", code)
    end, ready = time.time() + 260, sibling / "ready"
    while pool.child.poll() is None and time.time() < end and not (ready.is_file() and ready.read_text().strip()):
        time.sleep(0.5)
    up = pool.child.poll() is None and ready.is_file() and bool(ready.read_text().strip())
    table.cell("a new writer starts although nobody can be served", up, f"after {round(time.time() - begun)} s")
    if not up:
        return
    pool.task, pool.token = sibling, int(ready.read_text())
    pool.project = json.loads(pool14.first_start.CONTROL.read_bytes())["project"]
    pool.front()
    started = time.time()
    table.note("the new writer says", (pool.until("front", 200, started, MINUTE), "s until ready"))
    lost = None
    while time.time() < started + 14 * MINUTE and pool.child.poll() is None and lost is None:
        lost = pool.seen("front", 503, started + 5)
        time.sleep(1)
    table.cell("the new writer waits for its store too, after its start", lost is not None and lost - started > 7 * MINUTE,
               "never" if lost is None else f"after {round((lost - started) / MINUTE, 1)} minutes")
    time.sleep(2 * MINUTE)
    table.cell("the report of the new writer names the store", (pool.report().get("outside") or {}).get("state") == "secret_store",
               {name: pool.report().get(name) for name in ("outside", "secretStore")})


def ended(work, host, tasks, installer, node_trust, *, job="ended"):
    """The access of every account ends while the store takes no renewal, long before the 25 hours."""
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    name, writes_only, word = job, job != "ended", "limited" if job == "ended" else "read_only"
    table = Table(name, failures)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check, \
            outside.installed(release) as messages:
        pool14.prepare(host, ca, lifetimes=dict.fromkeys(pool14.SLOTS, 100 * MINUTE))
        pool14.Provider(host).settings(expires=dict.fromkeys(pool14.SLOTS, SHORT_LIFE))
        with case(failures, name, release=release), pool14.started(host, release, tasks / name) as pool:
            table.note("seconds to ready", round(pool.ready()))
            check(pool.project, candidate.images, directory_only=True)
            pool.front()
            end = time.time() + 9 * MINUTE
            while len(renewed := {row["slot"] for row in pool.provider.events("renewal")}) < len(pool14.SLOTS) and time.time() < end:
                time.sleep(2)
            table.cell("every account has a short access", len(renewed) == len(pool14.SLOTS), len(renewed))
            began = time.time()
            pool.store.behave(read="ok" if writes_only else "limited", write="limited", token="ok", retry="5 minutes")
            pool.age(46)
            lost = until_nobody_serves(pool, table, began, messages)
            if lost:
                after_loss(pool, table, lost, messages, 4 * MINUTE)
                if job == "endedreplaced":
                    replaced(pool, table, cluster)
                table.cell("the report names the store's trouble", (pool.report().get("secretStore") or {}).get("state") == word,
                           pool.report().get("secretStore"))
            since = time.time()
            if back(pool, table, messages):
                end, bearer = time.time() + 6 * MINUTE, key(pool.host)
                while not (good := all(once(provider, bearer) == 200 for provider in MODELS)) and time.time() < end:
                    time.sleep(3)
                table.cell("both providers serve again by themselves", good, f"after {round(time.time() - since)} s")
                table.cell("no sign-in was lost or used twice", not pool.provider.events("reused"), "none")
                # The other accounts renew in the minutes after, and the problem has to count as over.
                time.sleep(5 * MINUTE)
                table.note("accounts that are still late", everybody_says(pool, bearer, messages)["renewals"])
            table.cell("the supervisor was up the whole time", pool.child.poll() is None and
                       not pool.seen("supervisor", False, began), f"control {pool.control()}")
            launches = json.loads(pool14.first_start.CONTROL.read_bytes())["launchOrdinal"]
            table.cell("nobody replaced the pool but this job", launches == (job == "endedreplaced"), f"{launches} replacements")
            told = [text.partition(" UTC ")[2] for text in messages.texts()[1:]]
            waits = [text for text in told if "waits for its secret store" in text]
            # A replacement is said as always, and the wait after it is another run's.
            table.cell("people are told exactly once that the pool waits for its store, and once more after a replacement",
                       len(waits) == 1 + (job == "endedreplaced"), waits)
            allowed = ("waits for its secret store", "sign-in of an account could not be renewed", "reported problems have cleared",
                       *(["replaced itself after a fault"] if job == "endedreplaced" else []))
            table.cell("nothing else is said but one account's renewal before and the end", all(
                any(words in text for words in allowed) for text in told), told)
        clean(release)
    table.sign_ins()
    finish(failures)
