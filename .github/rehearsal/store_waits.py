"""Accounts that wait after a refusal, in one installed pool of ten Claude and four ChatGPT accounts.

The four weeks hold waits of hours, with room in every limit and after five hours that ran empty. Then the made-up
providers refuse one request each, for two hours. The page has to show the same figures and words before that, while
both accounts wait, and after the writer was replaced."""
import base64
import json
import re
import time
import zlib
from pathlib import Path

import database
import gateway
import inside_panels
import pool14
import routes
import sampling
import store_size
from cases import case, finish
from pool14 import key
from store_dial import ask, rows_of
from store_states import MINUTE, Table

# What the planner says of the same weeks. The check runs as root without the workflow's variables.
WANTED = json.loads(Path(__file__).with_name("wanted.json").read_text())
HOURS = 2 * 3600


def newest(cluster):
    """The newest stored minute: when, and each account that is connected and read but takes no request."""
    [row] = rows_of(cluster, "SELECT at_ms::bigint AS at, payload FROM pool_watch.watch_readings ORDER BY at_ms DESC LIMIT 1")
    payload = row["payload"] if isinstance(row["payload"], dict) else json.loads(row["payload"])
    packed = payload["layout"]
    slots = json.loads(zlib.decompress(base64.urlsafe_b64decode(packed + "=" * (-len(packed) % 4)), -15))["slots"]
    waiting = {(slot["provider"], slot["account"]) for slot in slots
               if slot["connected"] and not slot["healthy"] and slot["windows"] and not slot.get("unavailable")}
    return row["at"], sorted(provider for provider, _ in waiting)


def wait_for_minute(cluster, since, waiting):
    """Up to four minutes for a minute stored after `since` in which these providers have a waiting account."""
    end = time.time() + 4 * MINUTE
    while time.time() < end:
        at, found = newest(cluster)
        if at > since * 1000 and found == waiting:
            break
        time.sleep(5)
    return round((at / 1000 - since), 1), found


def figures(answers, table, name):
    dial, now, more = (answers.get(word, "") for word in ("dial", "forecast", "forecast +20"))
    seen = {
        "dial": [int(n) for n in re.findall(r"(?:claude|codex) (?:ready|limited) (\d+)", dial)],
        "forecast": [int(n) for n in re.findall(r"claude ready (\d+)", now)],
        "least": [int(n) for n in re.findall(r"codex review null AT LEAST (\d+)", now)],
        "more": [int(n) for n in re.findall(r"claude ready (\d+)", more)],
        "more least": [int(n) for n in re.findall(r"codex review null AT LEAST (\d+)", more)]}
    table.cell(f"{name}: the figures", seen == WANTED, {"seen": seen, "wanted": WANTED})
    table.cell(f"{name}: no reason but the one for large ChatGPT requests",
               not re.findall(r"REASON (?!This is what the week alone needs)", dial + now + more), (dial, now, more))
    return [re.sub(r'"(?:seconds|tries|busy)": [\d.]+,? ?', "", words) for words in (dial, now, more)]


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate, release, failures = store_size.setting(work, host, installer, node_trust)
    table, cutoff = Table("waits", failures), store_size.cutoff_now()
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, week_starts_on=(time.gmtime(cutoff // 1000).tm_wday + 1) % 7)
        with case(failures, "first start and declaration", release=release), \
                pool14.started(host, release, tasks / "first") as pool:
            table.note("first start: seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=True)
            pool.front()
            store_size.declare(host, pool, table)
        store_size.seed(host, cutoff)
        before = []
        with case(failures, "weeks with waits, and a refusal now", release=release), \
                pool14.started(host, release, tasks / "waits", "--sampling-inputs") as pool:
            start(pool, table, "start with readings")
            with case(failures, "the weeks hold waits"):
                before = figures(ask(pool, table, "before"), table, "waits only in the closed weeks")
            with case(failures, "a real refusal of each provider"):
                refusals(pool, cluster, table, host)
            with case(failures, "one account of each waits now"):
                during = figures(ask(pool, table, "waiting"), table, "an account of each waits now")
                table.cell("every word is as before the refusal", during == before, (before, during))
            pool.provider.settings()
        with case(failures, "after a replacement", release=release), \
                pool14.started(host, release, tasks / "again", "--sampling-inputs") as pool:
            start(pool, table, "replacement")
            at, found = wait_for_minute(cluster, pool.began, ["claude", "codex"])
            table.cell("the two accounts still wait after the replacement", found == ["claude", "codex"], (at, found))
            after = figures(ask(pool, table, "after"), table, "after the replacement")
            table.cell("every word is as before the replacement", after == before, (before, after))
            table.cell("readings go on", sampling.status(release, pool.task).startswith("Sampling recorded"),
                       "last reading recorded")
    finish(failures)


def start(pool, table, name):
    table.note(f"{name}: seconds to ready", round(pool.ready(), 1))
    pool.front()
    at = gateway.sample(pool.release, pool.task, int((pool.task / "ready").stat().st_mtime * 1000))
    inside_panels.wait_for_tick(pool.task, at)


def refusals(pool, cluster, table, host):
    at, found = newest(cluster)
    table.cell("nobody waits before", found == [], (at, found))
    pool.provider.settings(refuse={"claude": HOURS, "codex": HOURS})
    since, bearer = time.time(), key(host)
    answers = {provider: pool14.once(provider, bearer) for provider in ("claude", "codex")}
    refused, served = (pool.provider.events(what, since=since) for what in ("refused", "turn"))
    table.cell("each provider refused one request with a time", sorted(row["slot"].split("-")[0] for row in refused)
               == ["claude", "codex"] and all(row["seconds"] == HOURS for row in refused), refused)
    table.cell("another account answered the person", answers == {"claude": 200, "codex": 200}
               and not {row["slot"] for row in served} & {row["slot"] for row in refused}, (answers, [row["slot"] for row in served]))
    late, found = wait_for_minute(cluster, time.time(), ["claude", "codex"])
    table.cell("the next stored minute has both accounts connected, read and waiting", found == ["claude", "codex"], (late, found))
    at = gateway.sample(pool.release, pool.task, int(time.time() * 1000) - 90_000)
    inside_panels.wait_for_tick(pool.task, at)
