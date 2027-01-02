"""A new token for the secret store goes in while an installed pool runs.

1. The store refuses the old token. The pool has to wait instead of ending, and the outside reader has to say so.
2. The new token is written into the existing file with the operator's own commands. The pool has to serve again by
   itself: no restart, no replaced writer, every account there, and a renewal after it saved with the new token.
3. The wrong way: another file is moved over the old one. The container keeps the file it was started with, so the pool
   cannot see the new token. What an operator sees then, and how they get out.
"""
from collections import Counter
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import time

import database
import first_start
import observe
import outside
import pool14
import printed
import routes
from cases import case, clean, finish
from pool14 import Answer, every_account, key
from store_states import MINUTE, MODELS, RENEWING, SHORT_LIFE, STAYS, Table, host_report

FIRST, SECOND, THIRD = "made-up-token-1", "made-up-token-2", "made-up-token-3"
RUNNING = (STAYS, "claude-b", "codex-a", "codex-b")
NEW_FILE = Path("~root/new-token").expanduser()
# The operator's commands, as the guide gives them. ~root is the administrator's own folder.
PREPARE = "(umask 077 && printf '%s\\n' {} > ~root/new-token)"
WRITE = 'cat ~root/new-token > "$ENGINE/bootstrap"'
ASK = ("""docker exec "$ENGINE_ID" iii --no-update-check call onepassword::status --json '{"fresh":true}' """
       "--engine ws://127.0.0.1:39869 --no-follow")
MOVE = 'mv ~root/new-token "$ENGINE/bootstrap"'
OWN = 'chown 10001:10001 "$ENGINE/bootstrap" && chmod 600 "$ENGINE/bootstrap"'
# The worker asks 1Password itself at most once in this time, however often it is told to.
FRESH = 32
# Every word of the reader for a pool that does not serve or was replaced, and the all-clear.
OUTAGES = ("secret_store", "office_route", "address_check", "blocked", "exhausted", "silent", "unreadable", "rebooted",
           "waiting", "recovered", "unknown", "cleared")
# A renewal starts half its life after the last one, and up to a minute later, for each account at a second of its own.
SPREAD = MINUTE
# Until every record and reading is there again after a start, a return or a renewal.
SETTLED = 15


@contextmanager
def quiet_started(host, release, task):
    """A started pool, and none of its containers may print a secret: here the tokens for 1Password too, the old, the new and the third."""
    with printed.searched(task.name, host, {**pool14.NAMED, "token for 1Password": "made-up-token-"}, pool14.ISSUED), \
            pool14.started(host, release, task) as pool:
        yield pool


def shell(host, line, engine=""):
    result = subprocess.run(["bash", "-c", line], env={**os.environ, "ENGINE": str(host / "engine"), "ENGINE_ID": engine},
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=40, check=True)
    return result.stdout.decode()


def ask(pool):
    """The guide's look at 1Password itself."""
    try:
        reply = json.loads(shell(pool.host, ASK, pool.engine))
    except (subprocess.SubprocessError, ValueError):
        return False, "no answer"
    return reply.get("reachable"), reply.get("reason")


def file_seen(pool):
    """Whether the engine's container and the host see the same file. Compared by checksum, the token is never shown."""
    try:
        inside = shell(pool.host, 'docker exec "$ENGINE_ID" sha256sum /private/onepassword/bootstrap', pool.engine).split()[0]
        return "the same" if inside == shell(pool.host, 'sha256sum "$ENGINE/bootstrap"').split()[0] else "another file"
    except subprocess.SubprocessError:
        return "not compared"


def owner(host):
    info = (host / "engine/bootstrap").stat()
    return f"owner {info.st_uid}, mode {info.st_mode & 0o777:o}"


def with_tokens(pool, since):
    """What reached 1Password since then, with which token, and how it was answered."""
    rows = [line.split() for line in (pool.store.folder / "tokens").read_text().splitlines()]
    return [(int(at) / 1000, kind, word, token) for at, kind, word, token in rows if int(at) / 1000 >= since]


def written(table, name, look):
    """Something that is only written down. If it cannot be read, the job goes on."""
    try:
        seen = look()
    except Exception as error:
        seen = f"not read, {type(error).__name__}"
    table.note(name, seen)


def said_all(messages):
    """The outside reader's messages by name, in order, without the first, which only says that it was set up."""
    names = []
    for text in messages.texts()[1:]:
        words = text.partition(" UTC ")[2]
        names.append(next((name for name, sentence in outside.rules.SENTENCES.items() if words.startswith(sentence)), "unknown"))
    return names


def told(messages):
    """Without good or bad news of single accounts, limits or readings, which have jobs of their own."""
    return [name for name in said_all(messages) if name in OUTAGES]


def until(look, seconds, every=2):
    """The seconds it took, or nothing."""
    since = time.time()
    while time.time() < since + seconds:
        if look():
            return round(time.time() - since)
        time.sleep(every)
    return None


def requests(pool, bearer, seconds, done=lambda: False, every=8):
    """A new request to each provider again and again. Each answer with its second."""
    since, rows = time.time(), []
    while time.time() < since + seconds and not done():
        assert pool.child.poll() is None, "The pool ended"
        for provider in MODELS:
            answer = Answer(provider, bearer)
            answer.join(timeout=60)
            good = answer.complete
            rows.append((round(answer.asked - since), provider, "served" if good else f"{answer.status} {answer.code}, "
                         f"Retry-After {answer.retry_after}, after {answer.waited} s"))
        time.sleep(every)
    return rows


def counted(rows):
    return dict(Counter(f"{provider} {word.split(', after')[0]}" for _, provider, word in rows))


def identity(pool):
    """Everything that would differ after a restart or a replacement."""
    control = json.loads(first_start.CONTROL.read_bytes())
    rows = observe.processes(pool.project)
    front = rows.pop("gateway", None)
    return {"supervisor": pool.child.pid if pool.child.poll() is None else "ended", "state": control["state"],
            "run": (control["runSequence"], control["launchOrdinal"]), "generation": (pool.task / "ready").read_text().strip()
            if (pool.task / "ready").is_file() else None,
            **{name: (row["Id"][:12], row["State"]["StartedAt"], row["RestartCount"]) for name, row in sorted(rows.items())}}, \
        front and (front["Id"][:12], front["State"]["StartedAt"])


def ends(kept, since):
    return {slot: "still running" if answer.ended is None else
            f"{'complete' if answer.complete else 'cut'} at second {round(answer.ended - since)}"
            for slot, (_, answer) in kept.items()}


def old_token_refused(pool, table, bearer, messages):
    revoked = time.time()
    pool.store.behave(accepts=[SECOND])
    # The guide's own trial waits three minutes here. Has the pool noticed by then?
    rows = requests(pool, bearer, 3 * MINUTE)
    seen = pool.seen("front", 503, revoked)
    written(table, "three minutes after the old token expired, nobody asked 1Password", lambda: {
        "requests": counted(rows), "report": pool.report().get("secretStore"),
        "pool refuses": f"since second {round(seen - revoked)}" if seen else "not yet"})
    held = pool14.fill(pool, bearer, name="run") if seen is None else {}
    kept, _, _ = pool14.end_answers(pool, held, keep=RUNNING)
    asked = time.time()
    said = ask(pool)
    table.cell("the guide's look at 1Password names the token", said == (False, "auth_failed"), said)
    unready = pool.until("front", 503, revoked, 3 * MINUTE)
    lost = pool.seen("front", 503, revoked) or asked
    table.cell("the pool refuses once it has noticed", unready is not None,
               f"{unready} s after the token expired, {round(lost - asked)} s after that look")
    written(table, "readyz", pool.readyz)

    rows = requests(pool, bearer, 4 * MINUTE, done=lambda: "secret_store" in told(messages)
                    and all(answer.ended for _, answer in kept.values()))
    table.note("new requests meanwhile, first ones", rows[:4])
    table.cell("no new request is served meanwhile", rows and not any(word == "served" for _, _, word in rows), counted(rows))
    table.note("running answers, seconds from the refusal on", ends(kept, lost))
    # One that still runs would take a place in the checks after the return.
    for name, answer in kept.values():
        pool.provider.end(name)
        answer.join(timeout=30)
    table.cell("the pool waits instead of ending", pool.child.poll() is None and pool.control() == "active",
               f"up for {round(time.time() - lost)} s, control {pool.control()}")
    table.cell("the report says what it waits for", (pool.report().get("outside") or {}).get("state") == "secret_store"
               and pool.report().get("secretStore", {}).get("state") == "refused",
               (pool.report().get("outside"), pool.report().get("secretStore")))
    written(table, "host report", lambda: host_report(pool))
    table.cell("the outside reader says that the pool waits for its secret store", told(messages) == ["secret_store"],
               told(messages))
    return revoked


def new_token(pool, table, before):
    wrote = time.time()
    shell(pool.host, PREPARE.format(SECOND))
    shell(pool.host, WRITE)
    said = ask(pool)
    table.cell("the guide's look says that the new token works", said == (True, "ok"), said)
    written(table, "the file after it", lambda: (owner(pool.host), "container sees " + file_seen(pool)))
    NEW_FILE.unlink()
    ready = pool.until("front", 200, wrote, 6 * MINUTE)
    table.cell("the pool serves again by itself", ready is not None, f"{ready} s after the token was written")
    if ready is None:
        pool14.evidence(pool)
        raise AssertionError("Nothing later means anything")
    # The Gateway sees the pool's return by itself. The supervisor admits again on a look of its own, seconds later.
    admitted = pool.until("admitted", True, wrote, MINUTE)
    table.cell("the supervisor admits requests again", admitted is not None, f"{admitted} s after the token was written")
    now, front = identity(pool)
    changed = sorted(name for name in {*before[0], *now} if before[0].get(name) != now.get(name))
    table.cell("no restart, the same supervisor, writer and generation", not changed, changed or "nothing changed")
    table.note("the Gateway's container", "the same" if front == before[1] else "another one")
    time.sleep(SETTLED)
    with case(table.failures, "with the new token, two requests on each of the fourteen accounts"):
        every_account(pool, key(pool.host))
    return wrote


def renewal_saved(pool, table, wrote, messages):
    """It is due ten minutes after the one before. One that fell into the wait is made after it."""
    due = pool.provider.events("renewal", RENEWING)[0]["at"] / 1000 + SHORT_LIFE / 2 + SPREAD
    until(lambda: pool.provider.events("renewal", RENEWING, since=wrote), max(0, due - time.time()) + 5 * MINUTE)
    made = pool.provider.events("renewal", RENEWING, since=wrote)
    at = made[0]["at"] / 1000 if made else time.time()

    def saved():
        return [row for row in with_tokens(pool, at) if row[1:] == ("create", "ok", SECOND)]

    until(saved, MINUTE)
    table.cell("a renewal after it is saved with the new token", bool(made) and bool(saved()),
               f"renewals {len(made)}, {round(at - wrote)} s after the token was written, records written {len(saved())}")
    time.sleep(SETTLED)
    with case(table.failures, "after the renewal, two requests on each account"):
        every_account(pool, key(pool.host))
    table.cell("no sign-in was used twice", not pool.provider.events("reused"), len(pool.provider.events("reused")))
    clear = until(lambda: "cleared" in told(messages), 5 * MINUTE)
    table.cell("the outside reader gives the all-clear once", clear is not None
               and told(messages) == ["secret_store", "cleared"], told(messages))


def wrong_way(pool, table, messages):
    revoked = time.time()
    pool.store.behave(accepts=[THIRD])
    ask(pool)
    unready = pool.until("front", 503, revoked, 3 * MINUTE)
    table.cell("wrong way: the pool refuses again", unready is not None, f"after {unready} s")
    shell(pool.host, PREPARE.format(THIRD))
    shell(pool.host, MOVE)
    moved = time.time()
    written(table, "wrong way: the file after the move", lambda: (owner(pool.host), "container sees " + file_seen(pool)))
    time.sleep(2 * MINUTE)
    said = ask(pool)
    table.cell("wrong way: the guide's look still says no", said == (False, "auth_failed"), said)
    used = Counter(token for *_, token in with_tokens(pool, moved))
    table.cell("wrong way: 1Password never sees the new token", used[THIRD] == 0 and used[SECOND] > 0, dict(used))
    # Then the right command, too late: it writes into the new file, which the container does not have.
    shell(pool.host, PREPARE.format(THIRD))
    shell(pool.host, WRITE)
    NEW_FILE.unlink()
    time.sleep(FRESH)
    said = ask(pool)
    table.cell("wrong way: writing into the new file does not help", said == (False, "auth_failed"), said)
    table.cell("wrong way: the pool goes on waiting", pool.child.poll() is None and pool.last.get("front") == 503,
               f"front {pool.last.get('front')}, control {pool.control()}")
    written(table, "wrong way: what the operator sees", lambda: {
        "report": pool.report().get("secretStore"), "waits for": pool.report().get("outside"), "messages": told(messages)})


def way_out(host, release, tasks, table, messages):
    """The guide's last sentence: stop, write it, start. The stop is behind us, and the file holds the new token."""
    # It refuses before it makes a container, so there is nothing to read.
    with pool14.started(host, release, tasks / "as-moved") as pool:
        ended = until(lambda: pool.child.poll() is not None, 90, every=1)
        words = pool14.lines(pool)
        table.cell("way out: a start refuses the moved file, since it belongs to root",
                   ended is not None and "Managed preflight refused: engine_layout_invalid" in words, words[-3:])
    table.cell("way out: that start has blocked nothing", pool.control() == "stopped", pool.control())
    shell(host, OWN)
    written(table, "way out: the file after the owner was put right", lambda: owner(host))
    since = time.time()
    with quiet_started(host, release, tasks / "again") as pool:
        table.note("way out: seconds to ready", round(pool.ready(), 1))
        pool.front()
        with case(table.failures, "way out: two requests on each account"):
            every_account(pool, key(host))
        written(table, "way out: container sees", lambda: file_seen(pool))
        time.sleep(max(0, since + 60 - time.time()))
        # A record from before the renewal would be due at once.
        table.cell("way out: the renewed sign-in was the one in the store", not pool.provider.events("renewal", RENEWING, since=since)
                   and not pool.provider.events("reused"), f"renewals {len(pool.provider.events('renewal', RENEWING, since=since))}")
        until(lambda: told(messages).count("cleared") == 2, 5 * MINUTE)
        table.cell("way out: the outside reader gives the all-clear for the second outage too",
                   told(messages) == ["secret_store", "cleared"] * 2, told(messages))
        table.note("everything the outside reader said", said_all(messages))
        table.cell("way out: the pool serves at the end", pool.readyz() == 200, pool.readyz())


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("token", failures)
    assert not NEW_FILE.exists()
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check, \
            outside.installed(release) as messages:
        # Due at once, so that a fresh one with a short life takes its place, which is due ten minutes later.
        pool14.prepare(host, ca, lifetimes={RENEWING: 100 * MINUTE})
        pool14.Provider(host).settings(expires={RENEWING: SHORT_LIFE})
        pool14.Store(host).behave(accepts=[FIRST])
        waiting = False
        try:
            with case(failures, "a new token while the pool runs", release=release), \
                    quiet_started(host, release, tasks / "running") as pool:
                print("Ready after seconds", round(pool.ready(), 1))
                check(pool.project, candidate.images, directory_only=True)
                pool.front()
                bearer = key(host)
                until(lambda: pool.provider.events("renewal", RENEWING), 2 * MINUTE)
                time.sleep(SETTLED)
                with case(failures, "before: two requests on each account"):
                    every_account(pool, bearer)
                table.cell("before: the old token works, one renewal", len(pool.provider.events("renewal", RENEWING)) == 1
                           and {row[3] for row in with_tokens(pool, 0)} == {FIRST}, counted_tokens(pool))
                before = identity(pool)
                old_token_refused(pool, table, bearer, messages)
                wrote = new_token(pool, table, before)
                renewal_saved(pool, table, wrote, messages)
                wrong_way(pool, table, messages)
                waiting = True
            if waiting:
                table.cell("way out: a waiting pool stops in order", pool.child.returncode == 0 and pool.control() == "stopped",
                           f"exit {pool.child.returncode}, control {pool.control()}")
                with case(failures, "the way out", release=release):
                    way_out(host, release, tasks, table, messages)
            else:
                print("The way out was not reached")
        finally:
            NEW_FILE.unlink(missing_ok=True)
        clean(release)
    table.sign_ins()
    finish(failures)


def counted_tokens(pool):
    return dict(Counter(f"{token} {word}" for _, _, word, token in with_tokens(pool, 0)))
