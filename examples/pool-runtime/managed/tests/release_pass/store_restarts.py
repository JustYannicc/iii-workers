"""The database restarts under a busy pool: does the writer stay, is every answer's usage booked exactly once, and does no
request reach a provider twice?

Eight new requests a second on fourteen accounts, each answered for two to four seconds and ending spread out, so about
eight answers end each second and none of them together. 50 restarts of a fraction of a second, three crashes, one outage
of five seconds, and a restart inside the COMMIT that closes a quarter. Every request has a number and every answer reports
a number of tokens that no other answer has, so one that is sent or booked twice, not at all or wrongly shows by itself.
Only the ledger side is compared here, not what the pool books on an account.
"""
from collections import Counter
import json
import subprocess
import sys
import threading
import time

import database
import first_start
import observe
import pool14
import routes
from cases import case, clean, finish
from pool14 import Answer, key
from store_burst import KINDS, ROUTE_MS, STREAMS
from store_states import Table

RATE, RESTARTS, CRASHES, AWAY, WARM, PEOPLE = 8, 50, 3, 5, 25, 6
# One whole quarter hour passes without a strike and with little traffic, so that it can be sealed. Its close is struck.
CALM_RATE, QUARTER, KEY_LASTS = 1, 900, 540
# After the database is back, no request may be refused for longer.
LONGEST = 2
# Answers that end each second, at least.
BUSY = 5
MOST = 3
# Holds the COMMIT that closes a quarter open, as workers/gateway/tests/live-quarter-close.ts does: deferred, so that it
# waits inside the COMMIT, for as long as somebody else has the lock.
CLOSE = 87
HOLD = f"""CREATE FUNCTION public.proof_close() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock_shared({CLOSE}); RETURN NULL; END $$;
    CREATE CONSTRAINT TRIGGER proof_close AFTER UPDATE ON public.gateway_usage_progress
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.proof_close();"""
LET_GO = "DROP TRIGGER proof_close ON public.gateway_usage_progress; DROP FUNCTION public.proof_close();"
# Who has that lock, and who waits for it.
LOCKED = f"""SELECT json_build_array(count(*) FILTER (WHERE granted), count(*) FILTER (WHERE NOT granted)) FROM pg_locks
    WHERE locktype = 'advisory' AND classid = 0 AND objid = {CLOSE}
    AND database = (SELECT oid FROM pg_database WHERE datname = 'managed');"""


def spread(number):
    """Milliseconds an answer lasts, evenly between two and four seconds and never in step with the requests."""
    return 2000 + int(number * 0.6180339887 % 1 * 2000)


def refuser(answer):
    """Who sent this 503. Only the Gateway in front of the pool says `managed_unavailable`, for a pool it holds for not ready."""
    return "front" if answer.code == "managed_unavailable" else f"writer {answer.code}"


def refusing(answers, backs, until=5.5):
    """For each time the database was back: seconds until the last refusal among the requests asked in the next seconds,
    the share of 503, and for each refuser how many and until when. Pure, so that it can be tried."""
    found = []
    for name, back in backs:
        asked = [answer for answer in answers if back <= answer.asked < back + until]
        refused = [(round(answer.asked - back, 2), refuser(answer)) for answer in asked if answer.status == 503]
        by = {who: (sum(each == who for _, each in refused), max(late for late, each in refused if each == who))
              for who in sorted({who for _, who in refused})}
        found.append((name, max((late for late, _ in refused), default=0), round(len(refused) / max(1, len(asked)), 2), by))
    return found


class Keys(threading.Thread):
    """Everybody's key, renewed before its fifteen minutes end. The Gateway takes six sign-ins a minute."""

    def __init__(self, host):
        super().__init__(daemon=True)
        self.host, self.names = host, ["proof-member"] + [f"proof-person-{number}" for number in range(2, PEOPLE + 1)]
        self.held = {name: (key(host, name), time.time()) for name in self.names}
        self.stop = threading.Event()
        self.start()

    def run(self):
        while not self.stop.wait(2):
            name = min(self.names, key=lambda who: self.held[who][1])
            if time.time() - self.held[name][1] > KEY_LASTS:
                try:
                    self.held[name] = (key(self.host, name), time.time())
                except AssertionError:
                    time.sleep(10)

    def of(self, number):
        return self.held[self.names[number % len(self.names)]][0]


def quarter_after(now):
    return (int(now) // QUARTER + 1) * QUARTER


def seals(cluster, bucket):
    """What the database says of one quarter: (records still open, certificates, whether the cursor has passed it)."""
    ms = bucket * 1000
    return tuple(json.loads(cluster.admin(f"""SELECT json_build_array(
        (SELECT count(*) FROM public.gateway_outbox WHERE bucket = {ms} AND turn->>'kind' IS DISTINCT FROM 'tool_week'),
        (SELECT count(*) FROM public.ledger_intervals WHERE bucket = {ms}),
        (SELECT next_bucket > {ms} FROM public.gateway_usage_progress));""", db="managed")))


def locked(cluster):
    return json.loads(cluster.admin(LOCKED, db="managed"))


class Held:
    """A session of its own that has the lock until the database ends it, or `over` does."""

    def __init__(self, cluster, seconds):
        line = ["runuser", "-u", "postgres", "--", str(database.PG_BIN / "psql"), "-XAtq", "-v", "ON_ERROR_STOP=1", "-h",
                str(cluster.sockets), "-p", str(cluster.port), "-d", "managed"]
        self.child = subprocess.Popen(line, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.child.stdin.write(f"SELECT pg_advisory_lock({CLOSE}); SELECT pg_sleep({round(seconds)});".encode())
        self.child.stdin.close()
        end = time.time() + 10
        while locked(cluster) != [1, 0]:
            assert time.time() < end, "The lock was never taken"
            time.sleep(0.1)

    def over(self):
        self.child.kill()
        self.child.wait(timeout=10)


def strike_close(table, cluster, traffic, state, bucket):
    """Lets one quarter pass in peace, holds the COMMIT that closes it open and restarts the database right then."""
    end = bucket + QUARTER
    traffic.rate = CALM_RATE
    print("  Calm until the quarter's end, seconds", round(end - time.time()), flush=True)
    assert state.stays("the calm quarter", True, max(0, end - 30 - time.time())), "The writer ended in a calm quarter"
    traffic.rate = RATE
    # The quarter's record has one update, the one that closes it. Nobody else touches this table meanwhile.
    cluster.admin(HOLD, db="managed")
    held = Held(cluster, max(0, end - time.time()) + 120)
    try:
        time.sleep(max(0, end - time.time()))
        closing = False
        while not closing and time.time() < end + 60:
            time.sleep(0.05)
            closing = locked(cluster)[1] > 0
        met = time.time()
        # A statement of the writer ends after 15 seconds and a wait for a lock after 12, so be quick.
        seen = seals(cluster, bucket)
        began = time.time()
        server(cluster, "restart")
        lasted = round(time.time() - began, 2)
    finally:
        held.over()
    cluster.admin(LET_GO, db="managed")
    state.met["quarter's end"] += closing
    state.backs.append(("restart at a quarter's end", began + lasted))
    table.note("the close of the quarter: met, seconds after the quarter's end, held for", (
        closing, round(met - end, 2), round(began - met, 2)))
    kept = state.stays("a restart at a quarter's end", True, 15)
    after = seals(cluster, bucket)
    # Before: no certificate and the cursor not past it, or the restart came too late again. After: one certificate, past it.
    table.cell("a quarter that was closed while the database restarted is sealed once", closing and kept
               and seen[1:] == (0, False) and after == (0, 1, True), ("before", seen, "after", after))


class Traffic(threading.Thread):
    """New requests at a steady pace, whatever the pool does. Nothing is sent again."""

    def __init__(self, bearers):
        super().__init__(daemon=True)
        self.bearers, self.answers, self.stop = bearers, [], threading.Event()
        self.rate, self.next = RATE, time.time()
        self.start()

    def run(self):
        while not self.stop.is_set():
            number = len(self.answers)
            lasts = spread(number)
            answer = Answer(KINDS[number % 4], self.bearers.of(number), last=lasts, request=number)
            answer.lasts = lasts / 1000
            self.answers.append(answer)
            self.next = max(self.next + 1 / self.rate, time.time() - 1)
            self.stop.wait(max(0, self.next - time.time()))

    def finish(self):
        self.stop.set()
        self.join(timeout=30)
        for answer in list(self.answers):
            answer.join(timeout=175)

    def ended(self, since, until):
        """Whole answers that ended in this time."""
        return sum(answer.complete and since <= answer.ended < until for answer in list(self.answers) if answer.ended)

    def due(self, since, until):
        """Answers whose end fell into this time, whenever they really ended."""
        return sum(since <= answer.first + answer.lasts < until for answer in list(self.answers) if answer.first and answer.status == 200)

    def running(self):
        return sum(answer.status == 200 and answer.ended is None for answer in list(self.answers))


def server(cluster, command, mode="fast"):
    database._run(["runuser", "-u", "postgres", "--", str(database.PG_BIN / "pg_ctl"), "-D", str(cluster.data),
                   "-l", str(cluster.directory / "postgres.log"), "-m", mode, "-w", "-t", "30", command], timeout=40)


def away(cluster, seconds):
    server(cluster, "stop")
    try:
        time.sleep(seconds)
    finally:
        server(cluster, "start")


def control():
    return json.loads(first_start.CONTROL.read_bytes())


def writer(project):
    """The running writer, or None while there is none."""
    try:
        row = observe.processes(project).get("pools")
    except (subprocess.SubprocessError, ValueError):
        return None
    return (row["Id"], row["State"]["StartedAt"]) if row and row["State"]["Running"] else None


def history(pool):
    """The supervisor's own record: fixed words and numbers only."""
    try:
        result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state",
                                 "/var/lib/managed-pool/operator"], cwd=pool.release, capture_output=True, timeout=15)
        return json.loads(result.stdout).get("history") or []
    except (subprocess.SubprocessError, ValueError):
        return []


class Writer:
    """Whether the writer that was there is still there, and how the pool comes back when it isn't."""

    def __init__(self, pool, traffic):
        self.pool, self.traffic, self.replaced, self.met, self.idle = pool, traffic, [], Counter(), []
        self.answers, self.rows, self.provided, self.faults, self.backs = [], [], [], [], []
        self.now, self.launches = writer(control()["project"]), control()["launches"]
        assert self.now, "No writer runs"

    def stays(self, name, met, seconds):
        """Looks for so long. False once it is gone, after the pool is back by itself."""
        end, missed = time.time() + seconds, 0
        while time.time() < end or missed:
            # One look can fail or fall between two containers.
            missed = 0 if writer(control()["project"]) == self.now else missed + 1
            if missed == 3:
                self.back(name, met)
                return False
            time.sleep(0.4)
        return True

    def back(self, name, met):
        gone = time.time()
        print("  THE WRITER ENDED at", name, flush=True)
        while time.time() < gone + 240:
            assert self.pool.child.poll() is None, "The supervisor ended"
            there = writer(control()["project"])
            if control()["launches"] > self.launches and there and self.traffic.ended(time.time() - 3, time.time()):
                break
            time.sleep(0.5)
        else:
            raise AssertionError("The pool did not come back by itself")
        self.now, self.launches = there, control()["launches"]
        self.replaced.append((name, met, round(time.time() - gone)))
        print("  Replaced by itself, seconds until answers ended again", self.replaced[-1][2], flush=True)


def records(cluster):
    """Everything about a model request, Ledger's own rows first: (where, status, input, output)."""
    return json.loads(cluster.admin("""SELECT coalesce(json_agg(entry), '[]'::json) FROM (
        SELECT json_build_array('ledger', turn->>'status', turn->'input', turn->'output') AS entry FROM public.ledger_attempts
        UNION ALL
        SELECT json_build_array('waiting', turn->>'status', turn->'input', turn->'output') FROM public.gateway_outbox
        WHERE turn->>'kind' IS DISTINCT FROM 'tool_week') found;""", db="managed"))


def settled(cluster, seconds=60):
    """Wait until nothing is open any more and Ledger has every record."""
    end = time.time() + seconds
    while True:
        rows = records(cluster)
        running = sum(live for _, live in pool14.booked(cluster).values())
        if not running and all(where == "ledger" for where, *_ in rows) or time.time() > end:
            return rows, running
        time.sleep(1)


def compare(rows, provided, received):
    """What Ledger says against what the provider reported and what the callers saw. Pure, so that it can be tried."""
    booked = Counter(row[2] for row in rows if row[1] == "ok")
    provider, callers = Counter(provided), Counter(received)
    return {
        "answers the provider reported": sum(provider.values()), "whole answers callers saw": sum(callers.values()),
        "booked as answered": sum(booked.values()),
        "tokens: provider, callers, Ledger": (
            sum(provider.elements()), sum(callers.elements()), sum(value for value in booked.elements() if value is not None)),
        "booked twice": sum(count - 1 for count in booked.values() if count > 1),
        "seen by a caller and not booked": sum((callers - booked).values()),
        "reported by the provider and not booked": sum((provider - booked).values()),
        "booked without an answer": sum((booked - provider).values()),
        "wrong output": sum(row[1] == "ok" and row[3] != 2 for row in rows),
        # A request that was refused or never sent costs nothing and says so. An interrupted one is a guess.
        "other records": dict(Counter(f"{status}, input {'unknown' if value is None else 'none' if value == 0 else 'counted'}"
                                      for _, status, value, _ in rows if status != "ok")),
    }


FAULTS = ("booked twice", "seen by a caller and not booked", "reported by the provider and not booked",
          "booked without an answer", "wrong output")


def twice(turns):
    """Requests the provider got more than once, and how many it got without a number. Pure."""
    numbers = Counter(row.get("request") for row in turns)
    return sorted(number for number, count in numbers.items() if number is not None and count > 1), numbers[None]


def moved(cluster):
    """First attempts that ended before anything was sent and were followed by a second one."""
    return int(cluster.admin("""SELECT count(*) FROM public.ledger_attempts
        WHERE turn->>'status' = 'failed' AND turn->>'final' = 'false' AND (turn->>'input')::numeric = 0;""", db="managed"))


def once_each(seen):
    provider, callers, ledger = seen["tokens: provider, callers, Ledger"]
    return provider == ledger and callers <= ledger and provider > 0 and not any(seen[name] for name in FAULTS)


def told(answers):
    """What callers got, by status. A refusal may say "not now", never "sign in again"."""
    return Counter("whole answer" if answer.complete else "cut off" if answer.status == 200 else
                   "no answer" if answer.status is None else f"{answer.status} {answer.code}" for answer in answers)


def warm(traffic, seconds):
    time.sleep(seconds)
    now = time.time()
    return round(traffic.ended(now - 15, now) / 15, 1)


def busy(traffic, number, seconds=30):
    """Wait until answers end again. After an outage the pool takes nothing new for some seconds, so a strike right then
    would meet nobody. Then a little more, so that strikes move through the lease's renewals and the supervisor's looks."""
    end = time.time() + seconds
    while time.time() < end:
        if traffic.ended(time.time() - 1, time.time()) >= BUSY:
            time.sleep(number * 0.37 % 2)
            if traffic.ended(time.time() - 1, time.time()) >= BUSY:
                return True
        time.sleep(0.2)
    return False


def strikes(table, cluster, traffic, state):
    """Every restart, crash and outage, until the pool has used up its replacements. Only one that met answers counts."""
    plan = [("restart", number, lambda: server(cluster, "restart")) for number in range(1, RESTARTS + 1)]
    plan += [("crash", number, lambda: server(cluster, "restart", "immediate")) for number in range(1, CRASHES + 1)]
    plan += [("five seconds away", 1, lambda: away(cluster, AWAY))]
    took = {}
    # The writer seals only quarters that began under it, so the first whole one is the next.
    calm = quarter_after(time.time())
    for kind, number, act in plan:
        name = f"{kind} {number}"
        if calm and time.time() > calm - 40:
            strike_close(table, cluster, traffic, state, calm)
            calm = None
        if len(state.replaced) >= MOST:
            print("  The pool used up its replacements. Nothing more is tried.")
            break
        met = busy(traffic, number)
        if not met and not state.stays(f"{name}, before it", False, 1):
            met = busy(traffic, number)
        running, began = traffic.running(), time.time()
        act()
        lasted = round(time.time() - began, 2)
        state.backs.append((name, began + lasted))
        took.setdefault(kind, []).append(lasted)
        if met:
            state.met[kind] += 1
        else:
            state.idle.append(name)
        # After an outage the writer may still wait for its 15 seconds.
        # A writer that gave up at once may still need five seconds to end.
        kept = state.stays(name, met, 6 if kind == "restart" else 20)
        print(f"  {name}: seconds {lasted}, met a busy pool {met}, answers running {running}, due to end while it was away",
              traffic.due(began, began + lasted), "| the writer", "stayed" if kept else "ended", flush=True)
    if calm:
        strike_close(table, cluster, traffic, state, calm)
    table.note("seconds each was away", took)


def one_pool(table, failures, host, release, cluster, task, prepared):
    """The started pool from its first request to its last. Returns its state, or None if it never got that far."""
    state, ended = None, False
    with case(failures, f"a busy pool, {task.name}", release=release), pool14.started(host, release, task) as pool:
        table.note("seconds to ready", round(pool.ready(), 1))
        prepared(pool)
        pool.front()
        bearers = Keys(host)
        traffic = Traffic(bearers)
        try:
            rate = warm(traffic, WARM)
            table.cell("busy enough: five answers or more end each second", rate >= BUSY, rate)
            state, began = Writer(pool, traffic), time.time()
            # Whatever happens to the pool, what was booked is still compared.
            with case(failures, "the strikes"):
                strikes(table, cluster, traffic, state)
            over = time.time()
            last = warm(traffic, 16) if pool.child.poll() is None else 0
        finally:
            traffic.finish()
            bearers.stop.set()
        state.answers = traffic.answers
        table.note("answers that ended each second while it was struck", round(traffic.ended(began, over) / (over - began), 1))
        table.note("each replacement: what caused it, whether it met answers, seconds until answers ended again", state.replaced)
        answers = told(traffic.answers)
        table.note("what callers got", dict(answers))
        struck = [answer for answer in traffic.answers if began <= answer.asked < over]
        refused = sum(answer.status == 503 for answer in struck)
        table.note("RESULT, 503 while it was struck", f"{refused} of {len(struck)}, share {refused / max(1, len(struck)):.3f}")
        table.note("503 while it was struck, by who refused", dict(Counter(refuser(answer) for answer in struck if answer.status == 503)))
        back = refusing(traffic.answers, state.backs)
        table.note("each time the database was back: seconds until the last refusal, share of 503 in 5.5 s", back)
        table.cell(f"no strike cost more than {LONGEST} s after the database was back", all(row[1] <= LONGEST for row in back), [
            row for row in back if row[1] > LONGEST])
        table.cell("nobody was told to sign in again", not any(name.startswith(("401", "403")) for name in answers), {
            name: count for name, count in answers.items() if name.startswith(("401", "403"))})
        table.cell("answers end again at the old pace", last >= BUSY, last)
        state.rows, running = settled(cluster)
        turns = pool.provider.events("turn")
        state.provided = [row["tokens"] for row in turns]
        stayed = not state.replaced and state.stays("the last look", False, 1) and control()["launches"] == 0
        table.cell("the writer stayed through everything", stayed, state.replaced)
        table.cell(f"{RESTARTS} restarts, {CRASHES} crashes and the outage each met a busy pool, and one the close of a quarter", dict(
            state.met) == {"quarter's end": 1, "restart": RESTARTS, "crash": CRASHES, "five seconds away": 1}, (
                dict(state.met), "met nobody", state.idle))
        table.cell("nothing is left open", not running, running)
        table.cell("no answer was cut off", not answers["cut off"] and not answers["no answer"], dict(answers))
        # How many met the moment right before they left is luck: 2 in 25 restarts once. None is no fault of the pool.
        table.note("requests that never left and went on to a second account", moved(cluster))
        table.cell("no request reached a provider twice", twice(turns) == ([], 0), twice(turns))
        failed = {name: count for name, count in answers.items() if name.startswith("502")}
        table.cell("nobody was told that a request may have run", not failed, failed)
        guesses = [row for row in state.rows if row[1] != "ok" and row[2] is None]
        table.cell("nothing is booked as a guess", not guesses, len(guesses))
        state.faults = faults(pool)
        table.note("the supervisor's record of it", state.faults)
        ended = pool.child.poll() is not None
    if state and ended:
        # The next pool needs an ordinary host.
        clean(release)
    return state


def faults(pool):
    rows = [row for row in history(pool) if row.get("state") in ("writer_exit", "restart_recovered", "restart_blocked")]
    return [{name: row[name] for name in ("state", "trigger", "firstFault", "exitCode") if row.get(name) is not None} for row in rows]


def exercise(place, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(place, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("busy-restarts", failures)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        state = one_pool(table, failures, host, release, cluster, tasks / "restarts",
                         lambda pool: check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1))
    if state is not None:
        whole = [answer for answer in state.answers if answer.complete]
        received = [answer.tokens for answer in whole if answer.tokens is not None]
        table.cell("every whole answer showed its own number", len(received) == len(set(received)) == len(whole), (
            len(whole), len(received)))
        seen = compare(state.rows, state.provided, received)
        table.cell("every answer's usage is booked exactly once", once_each(seen), seen)
    table.sign_ins()
    finish(failures)
