"""Twenty minutes of what five people with several agents do: 2.5 new requests a second, each answered for 18 to 58 seconds.

About a hundred answers run at the same time, of the 112 places the guide's eight for each account give. What the real
providers allow for one account stays a site test.

Twenty, because a pool once took its accounts for used up after seven and a half minutes: with answers that overlap it
never cleared what it had booked for each of them, whatever the provider said.
"""
from collections import Counter
import json
import time

import database
import gateway
import pool14
import routes
from cases import case, finish
from pool14 import Answer, burst, key
from store_size import Load, declare
from store_states import MINUTE, Table

RATE, STREAMS = 2.5, 8
KINDS = ("claude", "claude", "claude", "codex")


def percent(values, share):
    return values[min(len(values) - 1, int(len(values) * share))] if values else None


def sustained(pool, table, minutes):
    """New requests at a steady pace, whatever the pool does. Nothing is sent again."""
    answers, bearer, taken = [], key(pool.host), time.time()
    began, most = time.time(), 0
    while time.time() < began + minutes * MINUTE:
        number = len(answers)
        if time.time() - taken > 10 * MINUTE:
            bearer, taken = key(pool.host), time.time()
        answers.append(Answer(KINDS[number % len(KINDS)], bearer, last=18 + number * 7 % 41))
        if number % 75 == 0:
            live = sum(answer.ended is None for answer in answers)
            most = max(most, live)
            print("  minute", round((time.time() - began) / MINUTE, 1), "asked", len(answers), "running", live,
                  "ready", pool.last.get("front"), flush=True)
        time.sleep(max(0, began + (number + 1) / RATE - time.time()))
    for answer in answers:
        answer.join(timeout=120)
    first = sorted(answer.waited for answer in answers if answer.status == 200)
    refused = Counter(f"{answer.status} {answer.code}" for answer in answers if answer.status != 200)
    when = sorted(round(answer.asked - began) for answer in answers if answer.status != 200)
    if when:
        table.note("refused: first and last at second, in the middle", (when[0], when[-1], when[len(when) // 2]))
    cut = sum(answer.status == 200 and not answer.complete for answer in answers)
    lost = [round(at - began) for at, name, value in pool.changes if name == "front" and value != 200 and at > began]
    table.note("asked, most at the same time", (len(answers), most))
    table.note("seconds to the first byte: median, 95 %, slowest", (percent(first, .5), percent(first, .95), first[-1:]))
    table.cell("no request refused", not refused, dict(refused))
    table.cell("no answer cut off", cut == 0, cut)
    table.cell("ready all the time", not lost and pool.last.get("front") == 200, f"not ready at seconds {lost[:10]}")


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table, limits = Table("load", failures), json.loads((host / "limits.json").read_bytes())
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        with case(failures, "first start and declaration", release=release), \
                pool14.started(host, release, tasks / "first") as pool:
            pool.ready()
            check(pool.project, candidate.images, directory_only=True)
            pool.front()
            declare(host, pool, table)
        with case(failures, "sustained load", release=release), \
                pool14.started(host, release, tasks / "load", "--sampling-inputs") as pool:
            print("Ready after seconds", round(pool.ready(), 1))
            pool.front()
            gateway.sample(release, pool.task, int((pool.task / "ready").stat().st_mtime * 1000))
            table.note("56 in the same moment, before", lambda: burst(pool, key(host), 56))
            load = Load(pool.project, limits)
            shares = pool14.Booked(cluster, "load")
            with case(failures, "twenty minutes"):
                sustained(pool, table, 20)
            shares.finish(table)
            time.sleep(60)
            load.finish(table)
            load.growth(table)
            table.note("56 in the same moment, after", lambda: burst(pool, key(host), 56))
    table.sign_ins()
    finish(failures)
