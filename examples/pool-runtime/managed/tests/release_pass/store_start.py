"""A start while the secret store is slow, over its limit or refuses the pool, and a renewed store token."""
from contextlib import nullcontext
import json
import subprocess
import time

import database
import first_start
import observe
import outside
import pool14
import routes
from cases import answers_ready, case, clean, finish
from pool14 import command, every_account, key, plain
from store_states import MINUTE, Table, host_report


def watch_start(pool, table, name, seconds):
    """What an administrator sees who follows the guide while a start waits."""
    seen, ready = [], None
    end = time.time() + seconds
    while time.time() < end and pool.child.poll() is None:
        try:
            project = json.loads(first_start.CONTROL.read_bytes())["project"]
            engine = observe.processes(project).get("engine")
            words = "no engine yet"
            if engine:
                pool.project = project
                words = pool.call("onepassword::status").get("reason", "no answer")
                if answers_ready(engine["Id"]):
                    words, ready = words + ", pool ready", round(time.time() - pool.began)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            words = "no answer"
        if not seen or seen[-1][1] != words:
            seen.append((round(time.time() - pool.began), words))
        if ready is not None:
            break
        time.sleep(2)
    table.note(f"{name}: onepassword::status by second", seen)
    table.note(f"{name}: terminal A", pool14.lines(pool)[-8:])
    return ready


def refused_start(host, release, tasks, table, name, seconds=8 * MINUTE):
    """The start has to end by itself, with words that lead to the cause. Then the guide's manual steps."""
    with pool14.started(host, release, tasks / name) as pool:
        ready = watch_start(pool, table, name, seconds)
        table.cell(f"{name}: the pool does not get ready", ready is None, ready)
        ended = pool.child.poll()
        table.cell(f"{name}: the start gives up by itself", ended is not None,
                   f"exit {ended} after {round(time.time() - pool.began)} s")
        table.note(f"{name}: control record and host report", (pool.control(), host_report(pool)))
        table.note(f"{name}: requests at the store", dict(pool.store.count(pool.began)))
        project = json.loads(first_start.CONTROL.read_bytes())["project"]
    if pool.control() != "stopped":
        outside.restart_by_hand(release, project)


def all_serve(pool, table, name, bearer):
    """Right after a start an account can still lack its reading. The pool then says 503 and "again in 5 seconds"."""
    since, tries = time.time(), 1
    while True:
        try:
            every_account(pool, bearer)
            break
        except AssertionError:
            if time.time() > since + 3 * MINUTE:
                raise
            tries += 1
            time.sleep(5)
    table.note(f"{name}: every account serves", f"try {tries}, {round(time.time() - since)} s after the first")


def in_time(table, name, host, *args):
    """A command that meets the closing after a change is told to start again later. A person does, for a minute."""
    began, tries = time.time(), 1
    while True:
        since = time.time()
        ended, words, _ = command(host, *args)
        if not plain(words).startswith("Service unavailable (HTTP 503)") or since > began + MINUTE:
            break
        tries += 1
        time.sleep(5)
    if tries > 1:
        table.note(f"KNOWN (D288), NOT JUDGED: {name}, told to come back later",
                   f"worked or gave up on try {tries}, {round(since - began)} s after the first")
    return ended, words, round(time.time() - since)


def exercise(work, host, tasks, installer, node_trust, only_slow=()):
    """`only_slow`: only starts and normal service while the store takes so many ms for each answer."""
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("slow" if only_slow else "start", failures)
    opened_with = None
    store = pool14.Store(host)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, lifetimes={"codex-d": 100 * MINUTE})
        # Everything below needs this one: it fills the directory and gives Gateway its listener.
        with pool14.started(host, release, tasks / "first") as pool:
            table.note("store well: seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True)
            pool.front()
            opened_with = key(host)
            with case(failures, "store well: a request on each account"):
                every_account(pool, opened_with)
            if not only_slow:
                with case(failures, "store well: requests in the same moment"):
                    for number in (1, 5, 14, 28, 56):
                        table.note("requests in the same moment",
                                   lambda number=number: pool14.burst(pool, key(host), number))
                        time.sleep(3)
                table.note("store well: requests of one start", dict(store.count(pool.began, pool.began + MINUTE)))

        for ms in only_slow or (2000, 5000):
            with case(failures, f"store answers after {ms} ms", release=release):
                store.behave(ms=ms)
                since = time.time()
                with pool14.started(host, release, tasks / f"slow-{ms}") as pool:
                    ready = watch_start(pool, table, f"slow {ms} ms", 8 * MINUTE)
                    if ms == 5000:
                        # A record has to be read within 3.5 to 5 seconds, so such a start is meant to give up.
                        ended = pool.child.poll()
                        table.cell(f"slow {ms} ms: the start gives up by itself after three minutes",
                                   ready is None and ended is not None and 170 <= time.time() - pool.began <= 240,
                                   f"exit {ended} after {round(time.time() - pool.began)} s")
                    else:
                        table.cell(f"slow {ms} ms: the pool gets ready", ready is not None, f"{ready} s")
                    if ready is not None:
                        opening = pool14.Opening(pool, opened_with)
                        pool.ready()
                        pool.front()
                        with case(failures, f"slow {ms} ms: the first seconds"):
                            opening.finish(table, f"{ms} ms for each answer")
                        with case(failures, f"slow {ms} ms: a request on each account"):
                            all_serve(pool, table, f"slow {ms} ms", key(host))
                        with case(failures, f"slow {ms} ms: normal service") if only_slow else nullcontext():
                            if only_slow:
                                pool14.normal_service(pool, table, f"{ms} ms for each answer", key(host), (1, 1.5, 1))
                        for args in (("admin", "disconnect", "codex-b"), ("sign-in", "codex-b")) if ms >= 2000 else ():
                            ended, words, took = in_time(table, " ".join(args), host, *args)
                            # A change makes the pool read the record anew. That takes longer than its status may, so it
                            # closes for some seconds (D288), and the administrator's own logout at the end can meet that.
                            left = "The command completed. Administrator logout" in words
                            table.cell(f"slow {ms} ms: {' '.join(args[:-1])}", ended == "ok" or left,
                                       f"{took} s, {ended}: {plain(words)}")
                            if left:
                                table.note(f"KNOWN (D288), NOT JUDGED: {args[-2]}, the administrator's logout failed", ended)
                            status = plain(in_time(table, "status after it", host, "admin", "status", "codex-b")[1])
                            wanted = "Account connected." if args[0] == "sign-in" else "Account disconnected"
                            table.cell(f"slow {ms} ms: the status after it", status.startswith(wanted), status)
                        table.note(f"slow {ms} ms: report", pool.report().get("secretStore"))
                    table.note(f"slow {ms} ms: requests at the store", dict(store.count(since)))
                store.behave()
                # A start that gave up leaves the host for a person. The next step is not about that.
                if pool.control() != "stopped":
                    clean(release)

        if not only_slow:
            with case(failures, "start while the store is over its limit", release=release):
                store.behave(read="limited", write="limited", token="ok", retry="59 minutes")
                refused_start(host, release, tasks, table, "limited")
                store.behave()

            with case(failures, "the limit ends while a start waits", release=release):
                store.behave(read="limited", write="limited", token="ok", retry="1 minute")
                with pool14.started(host, release, tasks / "limit-ends") as pool:
                    pool14.threading.Timer(45, store.behave).start()
                    ready = watch_start(pool, table, "limit ends", 8 * MINUTE)
                    table.note("limit ends after 45 s: seconds to ready", ready)
                    table.cell("limit ends after 45 s: the pool gets ready", ready is not None, ready)
                    if ready is not None:
                        pool.ready()
                        pool.front()
                        every_account(pool, key(host))
                store.behave()
                if pool.control() != "stopped":
                    clean(release)

            with case(failures, "start with a revoked token, then a new one", release=release):
                store.behave(read="refused", write="refused", token="refused")
                refused_start(host, release, tasks, table, "revoked")
                store.behave()
                token = host / "engine/bootstrap"
                token.write_text("made-up-token-2\n")
                with pool14.started(host, release, tasks / "new-token") as pool:
                    table.note("new token: seconds to ready", round(pool.ready(), 1))
                    pool.front()
                    every_account(pool, key(host))
    table.sign_ins()
    finish(failures)
