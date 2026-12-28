"""Ten Claude and four ChatGPT accounts in one installed pool, the ChatGPT ones with large requests within five hours.

Their dial is below the reserve while no other calculation is short, so only the dial can warn. The reserve is then set near
the dial and at last well below it, as an operator can."""
import json
import re
import subprocess
import time
from pathlib import Path

import database
import gateway
import inside_panels
import pool14
import routes
import sampling
import store_size
from cases import case, finish
from pool14 import every_account, key
from store_states import MINUTE, Table

SAYS = "Accounts are probably running short. Large requests within five hours can need more accounts than the week alone"


def ask(pool, table, name):
    """What the page is told. The words of a row, or nothing when a question had no answer."""
    line = inside_panels.command(pool.project)
    line[-1] = Path(__file__).with_name("panels14.mjs")
    result = subprocess.run(line, stdin=subprocess.DEVNULL, capture_output=True, timeout=900)
    rows = {row["name"]: row for row in (
        json.loads(row.removeprefix("FIGURES ")) for row in result.stdout.decode("utf-8", "replace").splitlines()
        if row.startswith("FIGURES "))}
    for row in rows.values():
        table.note(f"{name}: {row['name']}", f"{row['seconds']} s, busy {row['busy']} s, {row.get('answer', row.get('error'))}")
    return {what: json.dumps(row.get("answer", row.get("error"))) for what, row in rows.items()}


def rows_of(cluster, sql):
    return json.loads(cluster.admin(f"SELECT coalesce(json_agg(row_to_json(t)), '[]') FROM ({sql}) t;", db="managed"))


def incidents(cluster):
    return rows_of(cluster, """SELECT provider, kind, state, severity, details, opened_at::bigint AS opened,
        updated_at::bigint AS updated, healthy_samples AS healthy FROM pool_watch.watch_incidents
        WHERE kind IN ('reserve', 'capacity', 'budget') ORDER BY opened_at""")


def streak(cluster):
    rows = rows_of(cluster, """SELECT provider, active_streak AS streak, last_at::bigint AS last FROM pool_watch.watch_signal_state
        WHERE kind = 'reserve'""")
    return {row["provider"]: (row["streak"], row["last"]) for row in rows}


def set_reserve(pool, value):
    entry = pool.call("configuration::get", id="watch", raw=True)
    before = entry.get("value") or {}
    pool.call("configuration::set", id="watch", value={**before, "reserve": value}, flush=True)
    now = pool.call("configuration::get", id="watch", raw=True)["value"]
    assert now["reserve"] == value
    print("Reserve set from", before.get("reserve", "nothing"), "to", value, flush=True)


def watch_until(cluster, wanted, seconds, seen):
    """Look every ten seconds. The open ChatGPT warning about the reserve, once `wanted` says so."""
    end, last = time.time() + seconds, None
    while time.time() < end:
        now = streak(cluster).get("codex")
        found = [row for row in incidents(cluster) if row["kind"] == "reserve" and row["provider"] == "codex"]
        state = (now, [(row["state"], row["healthy"]) for row in found])
        if state != last:
            seen.append((round(time.time()), *state))
            print("  looks below the reserve", now, "warnings", state[1], flush=True)
            last = state
        if wanted(now, found):
            return found
        time.sleep(10)
    return None


def exercise(work, host, tasks, installer, node_trust):
    ca, candidate, release, failures = store_size.setting(work, host, installer, node_trust)
    table, cutoff = Table("dial", failures), store_size.cutoff_now()
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, week_starts_on=(time.gmtime(cutoff // 1000).tm_wday + 1) % 7)
        with case(failures, "first start and declaration", release=release), \
                pool14.started(host, release, tasks / "first") as pool:
            table.note("first start: seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=True)
            pool.front()
            store_size.declare(host, pool, table)
        store_size.seed(host, cutoff)
        with case(failures, "a pool with large ChatGPT requests", release=release), \
                pool14.started(host, release, tasks / "dial", "--sampling-inputs") as pool:
            table.note("start with readings: seconds to ready", round(pool.ready(), 1))
            pool.front()
            at = gateway.sample(release, pool.task, int((pool.task / "ready").stat().st_mtime * 1000))
            inside_panels.wait_for_tick(pool.task, at)
            with case(failures, "the page's words"):
                figures(ask(pool, table, "first"), table)
            with case(failures, "the warning"):
                warning(pool, cluster, table)
            with case(failures, "a request on each account"):
                every_account(pool, key(host))
            table.cell("readings go on", sampling.status(release, pool.task).startswith("Sampling recorded"),
                       "last reading recorded")
    finish(failures)


def figures(answers, table):
    dial, now, more = (answers.get(name, "") for name in ("dial", "forecast", "forecast +20"))
    codex = re.search(r"codex ready (\d+) ABOUT", dial)
    table.cell("the ChatGPT dial says about, and is below the reserve", bool(codex) and int(codex[1]) < 20, dial)
    table.cell("the Claude dial is exact", bool(re.search(r'claude ready \d+"', dial)), dial)
    # Three people use 156 % of a week in five requests a day. With 20 % kept back that needs two accounts.
    # 23 people need 15.
    for name, words, claude, least in (("today", now, [10], [2]), ("20 more people", more, [10, 56], [2, 15])):
        table.cell(f"{name}: Claude's exact number beside it", [int(n) for n in re.findall(r"claude ready (\d+)", words)] == claude, words)
        table.cell(f"{name}: ChatGPT at least, with its reason, and no exact number",
                   [int(n) for n in re.findall(r"codex review null AT LEAST (\d+) REASON [^\"]*five", words)] == least, words)


def warning(pool, cluster, table):
    seen = []
    opened = watch_until(cluster, lambda _, rows: any(row["state"] == "open" for row in rows), 25 * MINUTE, seen)
    streaks = [now for _, now, rows in seen if now and not rows]
    table.cell("the warning opens", bool(opened), seen[-3:])
    if not opened:
        return
    [row] = opened
    # The streak counts looks a minute apart. Its first one is so many minutes before the last.
    first = min(last - (count - 1) * 60_000 for count, last in streaks) if streaks else None
    waited = first and (row["opened"] - first) / 60_000
    table.cell("only after 15 looks in a row, one a minute", waited is not None and 13.5 <= waited <= 16
               and max(count for count, _ in streaks) in (13, 14), (waited, streaks[-1:]))
    table.cell("it speaks of large requests", row["details"].startswith(SAYS) and row["severity"] == "warning", row["details"])
    others = [r for r in incidents(cluster) if (r["provider"], r["kind"]) != ("codex", "reserve")]
    table.cell("no other warning about accounts, none for Claude", not others, others)

    set_reserve(pool, 0.08)
    since = time.time()
    time.sleep(8 * MINUTE)
    [row] = [r for r in incidents(cluster) if r["kind"] == "reserve" and r["provider"] == "codex"]
    count = streak(cluster).get("codex")
    # No look counts below the reserve any more, and the warning stays all the same.
    table.cell("the dial is just above the reserve: the warning stays open", row["state"] == "open" and count is not None
               and count[0] == 0 and count[1] > (time.time() - 3 * MINUTE) * 1000, (row["state"], row["healthy"], count, round(time.time() - since)))
    answers = ask(pool, table, "reserve 8 %")
    table.note("the dial then", answers.get("dial"))

    set_reserve(pool, 0.03)
    since = time.time()
    closed = watch_until(cluster, lambda _, rows: rows[-1]["state"] == "closed", 10 * MINUTE, seen)
    table.cell("the dial is clearly above the reserve: the warning closes", bool(closed), round(time.time() - since))
    time.sleep(3 * MINUTE)
    rows = [r for r in incidents(cluster) if r["kind"] == "reserve"]
    table.cell("one warning in all, and it stays closed", [r["state"] for r in rows] == ["closed"], rows)
