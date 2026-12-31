"""What stalls a pool that gets ten new requests a second, and does the quarter hour do it?

One release on one machine. Its pool starts as long before a quarter hour as in the run that was red, and gets the same requests before
it. Then ten a second from two minutes before until three minutes after the quarter hour, and the same five minutes in the middle of
the next quarter, twice. The first quarter hour ends the quarter in which the writer started, which it never seals. The second one ends
a quarter that it had from its beginning.

Every second is written down: requests, refusals, the processor of each part and of the whole machine, what the Gateway and the
supervisor's questions said, and what PostgreSQL was busy with. Nothing here judges the pool. Red means only that it wasn't measured.
"""
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
import threading
import time

import database
import observe
import pool14
import routes
from cases import case, clean, finish
from pool14 import Answer, every_account, key
from store_burst import KINDS, PEOPLE, ROUTE_MS, STREAMS
from store_restarts import seals
from store_slow import looks
from store_states import Table

QUARTER, RATE = 900, 10
# Seconds from the first quarter hour, as in the run of 31 December: the start, the smaller paces before, then ten a second.
START, SMALLER = -540, ((-352, 3, 60), (-277, 5, 60), (-202, 7, 60))
PHASES = (("quarter hour 1", -126, 180), ("middle 1", 330, 630), ("quarter hour 2", QUARTER - 126, QUARTER + 180),
          ("middle 2", QUARTER + 330, QUARTER + 630))
# In a middle phase the same window is shown around the same moment of the phase.
BEFORE, AFTER, INTO = 60, 90, 126
# A key lasts 15 minutes. One that is nearly over is left out.
KEY_LASTS = 880
SLOW_MS = 250
# Only the kind of a statement and its first table, never a value.
KIND = r"""CASE WHEN query ILIKE '%advisory%' THEN 'advisory lock' ELSE lower(coalesce(substring(query from '^\s*([A-Za-z]+)'), '-')) || ' ' ||
    lower(coalesce(substring(query from '(?i)\m(?:from|into|update|table)\s+([a-z_."]+)'), '-')) END"""
SAMPLE = f"""WITH a AS MATERIALIZED (
  SELECT pid, state, wait_event_type AS wt, wait_event AS we, extract(epoch FROM clock_timestamp() - query_start) * 1000 AS ms,
    extract(epoch FROM clock_timestamp() - xact_start) * 1000 AS xms, {KIND} AS kind
  FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND datname = current_database())
SELECT json_build_object('at', round(extract(epoch FROM clock_timestamp())::numeric, 2),
  'active', (SELECT count(*) FROM a WHERE state = 'active'), 'open', (SELECT count(*) FROM a),
  'lock', (SELECT count(*) FROM a WHERE wt = 'Lock'), 'disk', (SELECT count(*) FROM a WHERE wt = 'IO' OR we IN ('WALSync', 'WalSync', 'WALWrite')),
  'slow', (SELECT json_agg(json_build_array(kind, round(ms), coalesce(wt || ':' || we, 'runs'),
     CASE WHEN wt = 'Lock' THEN (SELECT string_agg(DISTINCT b.kind || ' (' || b.state || ')', ' + ') FROM a AS b WHERE b.pid = ANY (pg_blocking_pids(a.pid))) END))
     FROM a WHERE state = 'active' AND ms > {SLOW_MS}),
  'held', (SELECT json_agg(json_build_array(kind, round(xms))) FROM a WHERE state LIKE 'idle in transaction%' AND xms > {SLOW_MS}),
  'vacuum', (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'autovacuum worker'),
  'checkpoint', (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'checkpointer' AND wait_event IS DISTINCT FROM 'CheckpointerMain'),
  'sealed', (SELECT max(bucket) FROM public.ledger_intervals), 'cursor', (SELECT next_bucket FROM public.gateway_usage_progress),
  'wal', round((pg_current_wal_lsn() - '0/0'::pg_lsn) / 1048576, 1))
"""
# PostgreSQL writes these down itself. No value that came beside a statement, and what is printed here has none either (`plain`).
LOGS = ("log_checkpoints = on", "log_lock_waits = on", "log_autovacuum_min_duration = 0", f"log_min_duration_statement = {SLOW_MS}",
        "log_parameter_max_length = 0", "log_parameter_max_length_on_error = 0")
SHORT = {"access": "acc", "engine": "eng", "gateway": "gw", "ledger": "led", "pools": "wr", "proxy": "prx", "watch": "wat"}


def plain(line):
    """A statement without anything that could be a value, at most 80 characters. Pure."""
    line = re.sub(r"'(?:[^']|'')*'?", "?", re.sub(r"\$[A-Za-z_]*\$.*", "?", line, flags=re.S))
    return re.sub(r"\s+", " ", re.sub(r"(?<![$\w])\d[\d.]*", "#", line)).strip()[:80]


def own_log(lines):
    """What PostgreSQL wrote about checkpoints, autovacuum, locks and slow statements: (time of day, words). Pure."""
    found = []
    for line in lines:
        if not (head := re.match(r"\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d)\.\d+ \w+ \[\d+\] LOG:  (.*)", line)):
            continue
        at, words = head.groups()
        if slow := re.match(r"duration: ([\d.]+) ms  (?:statement|execute [^:]*|parse [^:]*|bind [^:]*): (.*)", words):
            found.append((at, f"slow {round(float(slow[1]))} ms {plain(slow[2])}"))
        elif re.match(r"checkpoint (starting|complete)", words):
            found.append((at, words[:200]))
        elif vacuum := re.match(r"automatic (vacuum|analyze) of table \"([\w.]+)\"", words):
            found.append((at, f"automatic {vacuum[1]} of {vacuum[2]}"))
        elif lock := re.match(r"process \d+ (still waiting for|acquired|avoided deadlock for) (\w+) on ([a-z ]+?)[ \d].* after ([\d.]+) ms", words):
            found.append((at, f"{lock[1]} {lock[2]} on {lock[3]} after {lock[4]} ms"))
    return found


def ticks(pid):
    """(name, processor seconds of its own, of its children that ended) of one process."""
    text = Path(f"/proc/{pid}/stat").read_text()
    words = text.rsplit(")", 1)[1].split()
    return text.split("(", 1)[1].rsplit(")", 1)[0], (int(words[11]) + int(words[12])) / 100, (int(words[13]) + int(words[14])) / 100


def inside(folder):
    """A container's processes right now: how many, how many of them python3, and node's own and its ended children's processor seconds."""
    names, own, ended = [], 0.0, 0.0
    for pid in (folder / "cgroup.procs").read_text().split():
        try:
            name, mine, theirs = ticks(pid)
        except (OSError, ValueError, IndexError):
            continue
        names.append(name)
        if name.startswith(("node", "MainThread")):
            own, ended = own + mine, ended + theirs
    return len(names), sum(name.startswith("python") for name in names), own, ended


def forks():
    return int(re.search(r"^processes (\d+)", Path("/proc/stat").read_text(), re.M)[1])


def machine():
    """The whole machine's busy, waiting and stolen seconds so far, and the time in which something waited for a processor or the disk."""
    row = [int(word) / 100 for word in Path("/proc/stat").read_text().split("\n", 1)[0].split()[1:9]]
    waited = [int(re.search(r"some .* total=(\d+)", Path(f"/proc/pressure/{name}").read_text())[1]) / 1e6 for name in ("cpu", "io")]
    return [row[0] + row[1] + row[2] + row[5] + row[6], row[4], row[7], *waited]


class Seconds(threading.Thread):
    """Every second what each part and the machine used. A row that comes late shows that the machine itself stood still."""

    def __init__(self, project, postgres):
        super().__init__(daemon=True)
        self.files = {role: Path(f"/sys/fs/cgroup/system.slice/docker-{row['Id']}.scope/cpu.stat") for role, row in observe.processes(project).items()}
        self.postgres = postgres
        self.stop, self.rows = threading.Event(), []
        self.start()

    def look(self):
        parts = {}
        for role, file in self.files.items():
            try:
                seen = dict(line.split() for line in file.read_text().splitlines())
                parts[role] = (int(seen["usage_usec"]) / 1e6, int(seen.get("nr_throttled", 0)), int(seen.get("throttled_usec", 0)) / 1e6,
                               inside(file.parent) if role in ("gateway", "pools") else None)
            except (OSError, ValueError, KeyError):
                pass
        return time.time(), parts, machine() + [self.database(), forks()]

    def database(self):
        """Processor seconds of PostgreSQL's processes, those that have ended included."""
        try:
            total = sum(ticks(self.postgres)[1:])
            for child in Path(f"/proc/{self.postgres}/task/{self.postgres}/children").read_text().split():
                try:
                    total += ticks(child)[1]
                except (OSError, ValueError, IndexError):
                    pass
            return total
        except (OSError, ValueError, IndexError):
            return 0.0

    def run(self):
        while not self.stop.wait(1 - time.time() % 1):
            self.rows.append(self.look())


def used(rows, since, until):
    """{second: (parts' processors, {part: (times and seconds slowed down)}, the machine's figures, how long the row covers, {part: (processes, of
    them python3, node's own processor, its ended children's)})}. Pure."""
    found = {}
    for (at, parts, whole), (then, more, all_) in zip(rows, rows[1:]):
        took = then - at
        if since <= at <= until and took > 0:
            found[int(at + .5 - since)] = (
                {role: round((more[role][0] - parts[role][0]) / took, 2) for role in parts if role in more},
                {role: (more[role][1] - parts[role][1], round(more[role][2] - parts[role][2], 2)) for role in parts if role in more and more[role][1] > parts[role][1]},
                [round((b - a) / took, 2) for a, b in zip(whole, all_)], round(took, 1),
                {role: (*more[role][3][:2], *(round((b - a) / took, 2) for a, b in zip(parts[role][3][2:], more[role][3][2:])))
                 for role in parts if role in more and more[role][3] and parts[role][3]})
    return found


def by_second(answers, since, until, now):
    """{second: [sent, served, waiting at its end, running at its end, {refusal: how often}, slowest first byte of those that began]}. Pure."""
    rows = {}
    for second in range(int(until - since)):
        end = since + second + 1
        rows[second] = [0, 0, sum(a.asked < end and (a.first or a.ended or now) >= end for a in answers),
                        sum((a.first or now) < end <= (a.ended or now) for a in answers), Counter(), 0]
    for a in answers:
        if since <= a.asked < until and (row := rows.get(int(a.asked - since))):
            row[0] += 1
            row[5] = max(row[5], round((a.first or a.ended or now) - a.asked, 1))
        if a.ended and since <= a.ended < until and (row := rows.get(int(a.ended - since))):
            if a.complete:
                row[1] += 1
            else:
                row[4][f"{a.status} {a.code}"] += 1
    return rows


def database_seconds(rows, since, until):
    """{second: what PostgreSQL was seen with}: most active, waiting for a lock and for the disk, and each slow kind with its longest ms. Pure."""
    found = {}
    for row in rows:
        if not since <= row["at"] < until:
            continue
        own = found.setdefault(int(row["at"] - since), {"active": 0, "lock": 0, "disk": 0, "slow": {}, "also": set()})
        for name in ("active", "lock", "disk"):
            own[name] = max(own[name], row[name])
        for kind, ms, why, by in row["slow"] or []:
            name = f"{kind} [{why}{' by ' + by if by else ''}]"
            own["slow"][name] = max(own["slow"].get(name, 0), round(ms))
        for kind, ms in row["held"] or []:
            name = f"{kind} [transaction left open]"
            own["slow"][name] = max(own["slow"].get(name, 0), round(ms))
        own["also"] |= {word for word in ("vacuum", "checkpoint") if row[word]}
    return found


class Database:
    """Twice a second what PostgreSQL does, through one open session of its administrator."""

    def __init__(self, cluster):
        self.rows, self.odd = [], []
        self.child = subprocess.Popen(["runuser", "-u", "postgres", "--", str(database.PG_BIN / "psql"), "-XAtq", "-h", str(cluster.sockets), "-p",
                                       str(cluster.port), "-d", "managed"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.child.stdin.write(SAMPLE + "\\watch 0.5\n")
        self.child.stdin.flush()
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.child.stdout:
            try:
                self.rows.append(json.loads(line))
            except ValueError:
                if line.strip() and len(self.odd) < 3:
                    self.odd.append(line.strip()[:160])

    def finish(self):
        self.child.kill()
        self.child.wait(timeout=20)


def costs(cluster):
    """What each statement has cost so far. PostgreSQL itself has put a `$1` in place of every value."""
    return {row[0]: row[1:] for row in json.loads(cluster.admin(r"""SELECT coalesce(json_agg(json_build_array(queryid::text, calls, total_exec_time,
        left(regexp_replace(query, '\s+', ' ', 'g'), 110))), '[]') FROM pg_stat_statements WHERE toplevel AND dbid = (SELECT oid FROM pg_database WHERE datname = 'managed');"""))}


def dearest(before, after, number=7):
    """The statements that took the most time between two looks: (ms in all, calls, ms for one, text). Pure."""
    rows = []
    for name, (calls, ms, text) in after.items():
        had = before.get(name, (0, 0, ""))
        if calls > had[0]:
            rows.append((round(ms - had[1]), calls - had[0], round((ms - had[1]) / (calls - had[0]), 1), text))
    return sorted(rows, reverse=True)[:number]


def own_events(rows, since, until):
    """Functions of the pool in the engine's log: {worker function: [how often, slowest ms, at which seconds if at most four]}. Only names that
    can be one, never a line. Pure."""
    found = {}
    for row in rows:
        at, words = int(row["timestamp_unix_nano"]) / 1e9, row.get("attributes") or {}
        name = f"{words.get('iii.worker')} {words.get('iii.function')}"
        if since <= at <= until and re.fullmatch(r"[a-z0-9_-]{1,40} [A-Za-z0-9_:.-]{1,60}", name):
            took = re.search(r'"duration(?:Ms)?":\s*"?([\d.]+)(ms|s)?', str(row.get("body")))
            own = found.setdefault(name, [0, 0, []])
            own[0] += 1
            own[1] = max(own[1], round(float(took[1]) * (1000 if took[2] == "s" else 1)) if took else 0)
            own[2].append(round(at - since))
    return {name: [often, ms, seconds if often <= 4 else "more"] for name, (often, ms, seconds) in sorted(found.items())}


class People:
    """Fourteen people, and when each got the key."""

    def __init__(self, host):
        self.host, self.rows = host, []

    def fresh(self):
        rows = []
        for number in range(1, PEOPLE + 1):
            rows.append((time.time(), key(self.host) if number == 1 else key(self.host, f"proof-person-{number}")))
        self.rows = rows

    def one(self, number):
        # If none is left, the youngest one is still tried: a refused sign-in then shows in the figures.
        good = [bearer for at, bearer in self.rows if time.time() - at < KEY_LASTS] or [self.rows[-1][1]]
        return good[number % len(good)]

    def ages(self):
        """Seconds since the youngest and the oldest key."""
        return round(time.time() - self.rows[-1][0]), round(time.time() - self.rows[0][0])


def send(people, rate, until, answers):
    """New short requests at a steady pace until then, each put into `answers` at once. Nothing is sent again. An error costs the rest and is told."""
    began = time.time()
    try:
        while (at := began + len(answers) / rate) < until:
            time.sleep(max(0, at - time.time()))
            answers.append(Answer(KINDS[len(answers) % 4], people.one(len(answers))))
    except Exception as error:  # noqa: BLE001 - what was sent before still counts
        print("SENDING STOPPED EARLY", type(error).__name__, "after", len(answers), "requests", flush=True)
    return answers


def wait_until(at, what):
    late = time.time() - at
    if late > 0:
        print("LATE", what, "seconds", round(late, 1), flush=True)
    time.sleep(max(0, -late))


def text(row, own, data, heard, front, second):
    """One second in one line. Pure."""
    parts, slowed, whole, took, within = own or ({}, {}, [], None, {})
    words = [f"{second:+4}", f"sent {row[0]:2} served {row[1]:2} waiting {row[2]:3} running {row[3]:2} slowest first byte {row[5]:4}",
             "cpu " + " ".join(f"{SHORT.get(role, role)} {value}{f'!{slowed[role][0]}/{slowed[role][1]}s' if role in slowed else ''}" for role, value in sorted(parts.items(), key=lambda one: -one[1]) if value >= .05)]
    words += [f"{SHORT[role]} processes {many} python3 {python} node {own_} children {theirs}" for role, (many, python, own_, theirs) in within.items()]
    if whole:
        words.append(f"machine {whole[0]} disk {whole[1]} stolen {whole[2]} waits cpu {whole[3]} io {whole[4]} postgres {whole[5]} new processes {round(whole[6])}" + (f" ROW COVERS {took} s" if took > 1.5 else ""))
    if data:
        words.append(f"db {data['active']} lock {data['lock']} disk {data['disk']} {' '.join(sorted(data['also']))}".rstrip())
        words += [f"{name} {ms} ms" for name, ms in sorted(data["slow"].items(), key=lambda one: -one[1])[:4]]
    else:
        words.append("db NOT SEEN")
    if row[4]:
        words.append("REFUSED " + ", ".join(f"{name} x{often}" for name, often in row[4].items()))
    words += [f"asked {who} {'no end' if ms is None else f'{ms} ms'} {word}" for who, ms, word in heard]
    if front:
        words.append(f"FRONT {front}")
    return " | ".join(words)


def tell(table, pool, name, answers, since, moment, until, seconds, base):
    """The phase in figures, then its window second by second, and each other second in which something was refused or waited long."""
    now = time.time()
    rows, own, data = by_second(answers, since, until, now), used(seconds.rows, since, until), database_seconds(base.rows, since, until)
    path = pool.host / "calls-failed.all"
    noted = path.read_text().splitlines() if path.exists() else []
    asked = looks(noted, since, until)
    # Which of them said that the writer isn't only busy.
    ids = {row.split(" ", 2)[1] for row in noted if '"notOnlyBusy":true' in row.replace(" ", "")}
    busy = {round(float(row.split(" ", 1)[0]) - since, 1) for row in noted if row.split(" ", 3)[2] == "begins" and row.split(" ", 2)[1] in ids}
    changes = [(at - since, value) for at, what, value in pool.changes if what == "front" and since <= at < until]
    first = sorted(a.waited for a in answers if a.complete)
    refused = Counter(f"{a.status} {a.code}, Retry-After {a.retry_after}" for a in answers if not a.complete)
    most = {role: max((parts.get(role, 0) for parts, *_ in own.values()), default=0) for role in SHORT}
    table.note(f"RESULT, {name}", {
        "asked": len(answers), "served": sum(a.complete for a in answers), "refused": dict(refused),
        "first byte s, median, 95 %, slowest": [first[len(first) // 2], first[int(len(first) * .95)], first[-1]] if first else [],
        "front not ready (second from the moment, for seconds)": [
            (round(at - (moment - since)), round((changes[i + 1][0] if i + 1 < len(changes) else until - since) - at, 1)) for i, (at, value) in enumerate(changes) if value != 200],
        "most waiting": max((row[2] for row in rows.values()), default=0), "processor of each part in its busiest second": most,
        "stolen from the machine, most in a second": max((row[2][2] for row in own.values()), default=0),
        "longest row of the readings, s": max((row[3] for row in own.values()), default=0),
        "most python3 at once in gateway and writer": {role: max((row[4][role][1] for row in own.values() if role in row[4]), default=0) for role in ("gateway", "pools")},
        "longest statement seen, ms": max((ms for row in data.values() for ms in row["slow"].values()), default=0),
        "seconds in which PostgreSQL was looked at": f"{len(data)} of {round(until - since)}"})
    shift, shown = round(moment - since), []
    for second, row in rows.items():
        inside = -BEFORE <= second - shift < AFTER
        trouble = any(near in rows and (rows[near][4] or rows[near][2] >= 25) for near in range(second - 5, second + 6))
        if inside or trouble:
            shown.append(second)
            print("   ", text(row, own.get(second), data.get(second), [
                (who, ms, word) for at, who, ms, word in asked if int(at) == second and (ms is None or ms >= 500 or word not in ("ready", "ok", "active"))],
                next((value for at, value in changes if int(at) == second), None), second - shift), flush=True)
    bad = [a for a in answers if not a.complete or a.waited > 2]
    print("    Not served, or over 2 s to the first byte (sent and ended, seconds from the moment | status, code | first byte s):", len(bad), flush=True)
    for a in sorted(bad, key=lambda one: one.asked)[:400]:
        print("      ", round(a.asked - moment, 2), round((a.ended or now) - moment, 2), "|", a.status, a.code, "|", a.waited, flush=True)
    print("    Every question of the supervisor for the writer's status (began, ms, word, notOnlyBusy):", " ".join(
        f"{round(at - shift, 1)}:{ms}:{word}{':notOnlyBusy' if (round(at, 1)) in busy else ''}" for at, who, ms, word in asked if who == "pools" and -BEFORE <= at - shift < AFTER), flush=True)
    sealed = [(round(two["at"] - moment, 1), time.strftime("%H:%M", time.gmtime((two["sealed"] or 0) / 1000))) for one, two in zip(base.rows, base.rows[1:])
              if two["sealed"] != one["sealed"] and since <= two["at"] < until]
    moved = [round(two["at"] - moment, 1) for one, two in zip(base.rows, base.rows[1:]) if two["cursor"] != one["cursor"] and since <= two["at"] < until]
    table.note(f"{name}: a quarter was closed (second from the moment, which quarter) and the cursor moved at", (sealed, moved))
    return len(data) >= .8 * (until - since) and len(own) >= .8 * (until - since)


def exercise(work, host, tasks, installer, node_trust, which):
    ca = work / "ca"
    if which == "candidate":
        ca, installed = pool14.install(work, host, installer, node_trust)
    else:
        node_trust(host, ca)
        pool14.watch_docker(host)
        installed = installer(work, host, json.loads((work / "approved.json").read_bytes())[0], 1, 1)
        (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in installed.images}))
    release, failures = installed.directory, []
    table, people = Table(f"quarter, {which}", failures), People(host)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        hour = (int(time.time() - START + 5) // QUARTER + 1) * QUARTER
        table.note("the first quarter hour", time.strftime("%H:%M:%S UTC", time.gmtime(hour)))
        wait_until(hour + START, "start")
        with case(failures, "the quarter hour", release=release), pool14.started(host, release, tasks / "quarter") as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, installed.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            people.fresh()
            every_account(pool, people.one(0))
            cluster.admin("".join(f"ALTER SYSTEM SET {line};\n" for line in LOGS) + "SELECT pg_reload_conf();")
            postgres = int((cluster.data / "postmaster.pid").read_text().split("\n", 1)[0])
            everything, base, seconds, prices, snapshots = [], Database(cluster), Seconds(pool.project, postgres), [], threading.Event()

            def follow():
                while not snapshots.wait(30 - time.time() % 30):
                    try:
                        prices.append((time.time(), costs(cluster)))
                    except Exception as error:  # noqa: BLE001 - told, never judged
                        print("Statement costs not read:", type(error).__name__, flush=True)

            threading.Thread(target=follow, daemon=True).start()
            try:
                for at, rate, long in SMALLER:
                    wait_until(hour + at, f"{rate} a second")
                    everything += send(people, rate, hour + at + long, [])
                for name, begin, end in PHASES:
                    moment = hour + (begin + INTO)
                    wait_until(hour + begin, name)
                    since, engine_log = time.time(), []
                    answers = []
                    sender = threading.Thread(target=send, args=(people, RATE, hour + end, answers), daemon=True)
                    sender.start()
                    # The engine keeps its newest 1,000 entries. Reading them costs it something, so only after the window.
                    time.sleep(max(0, moment + AFTER + 5 - time.time()))
                    try:
                        engine_log = pool.call("engine::logs::list", limit=1000)["logs"]
                    except Exception as error:  # noqa: BLE001 - told, never judged
                        print("The engine's log was not read:", type(error).__name__, flush=True)
                    sender.join()
                    table.note(f"{name}: age of the youngest and the oldest key at its end, s", people.ages())
                    if name != PHASES[-1][0]:
                        # The next keys, while the last answers end.
                        people.fresh()
                    for answer in answers:
                        answer.join(timeout=60)
                    everything += answers
                    table.note(f"{name}: requests sent in the quarter before the moment that is looked at",
                               sum(int(moment - 1) // QUARTER * QUARTER <= a.asked < moment for a in everything))
                    table.cell(f"{name}: could be measured", tell(table, pool, name, answers, since, moment, hour + end, seconds, base), base.odd)
                    for (one, had), (two, has) in zip(prices, prices[1:]):
                        if moment - 31 <= one and two <= moment + AFTER + 1:
                            table.note(f"{name}: dearest statements, seconds {round(one - moment)} to {round(two - moment)} (ms in all, calls, ms for one)", dearest(had, has))
                    oldest = min((int(row["timestamp_unix_nano"]) / 1e9 for row in engine_log), default=moment + AFTER)
                    table.note(f"{name}: functions in the engine's log from second {round(oldest - moment)} on (how often, slowest ms, seconds after that)",
                               lambda: own_events(engine_log, oldest, time.time()))
                    if "hour" in name:
                        table.note(f"{name}: the quarter before it (records open, certificates, cursor behind it)", lambda: seals(cluster, moment - QUARTER))
                    if gone := pool14.ended_for_good(pool, since):
                        table.note(f"{name}: THE POOL ENDED FOR GOOD", gone)
                        pool14.evidence(pool)
                        break
            finally:
                snapshots.set()
                seconds.stop.set()
                base.finish()
            told = own_log((cluster.directory / "postgres.log").read_text("utf-8", "replace").splitlines())
            table.note("lines of PostgreSQL's own log about checkpoints, autovacuum, locks and slow statements", len(told))
            for at, words in told[:300]:
                print("   PostgreSQL:", at, words, flush=True)
        # A pool that waits for a person gets the guide's steps.
        clean(release)
    table.sign_ins()
    finish(failures)
