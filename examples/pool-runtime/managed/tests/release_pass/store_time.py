"""How much processor time does the writer need for one request, in the earlier release and in the candidate?

Both are installed on this one machine and take turns on the same database, with a fresh start for each round: earlier,
candidate, candidate, earlier, and all of that once more, so that neither gains from the order. Each round sends what the job
`steady` sends at its highest judged pace, ten new short requests a second, three in four to Claude. The kernel's own count
for the writer's container is read before the first request and after the last answer.

It judges only that the candidate served everything. The figures are for reading: the difference means nothing while it is smaller
than what lies between two rounds of the same release.
"""
import json
from pathlib import Path
import time

import database
import observe
import pool14
import routes
from cases import case, finish
from pool14 import Answer, every_account, key
from store_burst import KINDS, ROUTE_MS, STREAMS
from store_states import Table

ORDER = ("earlier", "candidate", "candidate", "earlier") * 2
RATE, WARM, QUIET, SECONDS, PEOPLE = 10, 20, 30, 120, 3


def used(project):
    """Processor time of each container so far, in seconds."""
    seen = {}
    for role, row in observe.processes(project).items():
        lines = (Path(f"/sys/fs/cgroup/system.slice/docker-{row['Id']}.scope") / "cpu.stat").read_text().splitlines()
        seen[role] = int(dict(line.split() for line in lines)["usage_usec"]) / 1e6
    return seen


def during(project, work):
    """What each container used while this ran, and how long that took."""
    before, began = used(project), time.time()
    result = work()
    after, took = used(project), time.time() - began
    return {role: after[role] - before[role] for role in before if role in after}, took, result


def requests(bearers, seconds):
    """New short requests at a steady pace. Ends with the last answer."""
    answers, began = [], time.time()
    while (number := len(answers)) < RATE * seconds:
        answers.append(Answer(KINDS[number % 4], bearers[number % len(bearers)]))
        time.sleep(max(0, began + (number + 1) / RATE - time.time()))
    for answer in answers:
        answer.join(timeout=60)
    bad = [(round(answer.asked - began, 1), f"{answer.status} {answer.code}, Retry-After {answer.retry_after}") for answer in answers if not answer.complete]
    return sum(answer.complete for answer in answers), len(answers), bad


def one_round(table, pool, host, name, number):
    bearers = [key(host)] + [key(host, f"proof-person-{person}") for person in range(2, PEOPLE + 1)]
    every_account(pool, bearers[0])
    warmed = requests(bearers, WARM)
    # What the pool does anyway, a little after the last answer.
    time.sleep(5)
    quiet, rest, _ = during(pool.project, lambda: time.sleep(QUIET))
    began = time.time()
    busy, took, (served, asked, bad) = during(pool.project, lambda: requests(bearers, SECONDS))
    # The earlier release is only the measure here, so what it refuses is printed and judged nowhere.
    whole = served == asked and warmed[0] == warmed[1]
    if name == "candidate" or whole:
        table.cell(f"round {number}, {name}: every request served", whole, (served, asked, warmed[:2]))
    else:
        table.note(f"NOT SERVED BY THE EARLIER RELEASE, not judged, round {number}", (served, asked, warmed[:2]))
    if bad or warmed[2]:
        # Which second, which answer, and what the pool said of itself at that time.
        table.note(f"round {number}, {name}: not served, (second, answer)", {"while it warms up": warmed[2], "while it is measured": bad})
        table.note(f"round {number}, {name}: what changed meanwhile, (second, part, value)", [
            (round(at - began, 1), part, value) for at, part, value in pool.changes if at >= began - WARM - 5])
        pool14.evidence(pool)
    alone = {role: quiet[role] / rest for role in quiet}
    row = {"ms for a request": round(1000 * busy["pools"] / asked, 2),
           "without what it does anyway": round(1000 * (busy["pools"] - alone["pools"] * took) / asked, 2),
           "a second when quiet, ms": round(1000 * alone["pools"], 1)}
    table.note(f"FIGURES, round {number}, {name}: the writer", row)
    table.note(f"round {number}, {name}: every container, ms for a request", {
        role: round(1000 * seconds / asked, 2) for role, seconds in sorted(busy.items())})
    return row


def middle(values):
    values = sorted(values)
    half = len(values) // 2
    return values[half] if len(values) % 2 else (values[half - 1] + values[half]) / 2


def compared(rows):
    """For each figure: the middle and both ends of each release, and the difference of the middles. Pure, so it can be tried."""
    found = {}
    for figure in rows[0][1]:
        sides = {name: [row[figure] for who, row in rows if who == name] for name in ("earlier", "candidate")}
        if not all(sides.values()):
            continue
        old, new = middle(sides["earlier"]), middle(sides["candidate"])
        # The widest gap between two rounds of the same release, as a share of the earlier one's middle.
        spread = max(max(values) - min(values) for values in sides.values())
        found[figure] = {**{name: {"middle": round(middle(values), 2), "from, to": [min(values), max(values)], "rounds": len(values)}
                            for name, values in sides.items()},
                         "difference %": round(100 * (new - old) / old, 1), "rounds of one release differ by up to %": round(100 * spread / old, 1)}
    return found


def exercise(work, host, tasks, installer, node_trust):
    ca = work / "ca"
    node_trust(host, ca)
    pool14.watch_docker(host)
    one, two = json.loads((work / "approved.json").read_bytes())
    releases = {"earlier": installer(work, host, one, 1, 1), "candidate": installer(work, host, two, 2, 2)}
    first, failures = releases["earlier"], []
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in first.images}))
    table, rows = Table("writer-time", failures), []
    with database.provision(host, first.directory, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        for number, name in enumerate(ORDER, 1):
            release = releases[name]
            with case(failures, f"round {number}, {name}", release=release.directory), \
                    pool14.started(host, release.directory, tasks / f"round-{number}") as pool:
                pool.ready()
                if number == 1:
                    check(pool.project, release.images, directory_only=True, seeded=PEOPLE - 1)
                pool.front()
                rows.append((name, one_round(table, pool, host, name, number)))
    if rows:
        for figure, seen in compared(rows).items():
            table.note(f"RESULT, {figure}", seen)
    both = {name: sum(who == name for who, _ in rows) for name in releases}
    table.cell("four rounds of each release", both == {"earlier": 4, "candidate": 4}, both)
    table.sign_ins()
    finish(failures)
