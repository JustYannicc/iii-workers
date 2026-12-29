"""An installed pool whose usage records can't be kept for a while: does it wait, say what to repair, and serve again?

One pool and one writer. In this order: three restarts of the database under load, the outbox locked for 45 seconds while
nobody asks anything, a refusal of PostgreSQL that is repaired after a minute and a half, and a damaged record that stays for five minutes.
At the end the same lock under load, only to know: there an answer that can't be booked ends the writer.
"""
import json
import re
import subprocess
import time

import database
import outside
import pool14
import routes
from cases import case, clean, finish
from managed import reader_rules as rules
from pool14 import Answer
from store_burst import KINDS, ROUTE_MS, STREAMS
from store_restarts import (PEOPLE, WARM, Keys, Traffic, Writer, compare, control, faults, history, once_each, server, settled,
                            spread, told, warm, writer)
from store_states import Table

RATE, LOCKED, REPAIRED_AFTER, STAYS = 3, 45, 90, 300
# After a repair the writer looks again within five seconds and the supervisor within five more.
BACK = 20
# What the steps judge. Anything else Watch has to say about a made-up pool is only listed at the end.
JUDGED = {"blocked", "exhausted", "silent", "recovered", "waiting", "unreadable", "rebooted", "unknown", "cleared", "office_route",
          "address_check", "secret_store", "usage_record", "usage_quarter", "usage_database"}
REFUSE = """CREATE FUNCTION public.proof_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE insufficient_privilege; END $$;
    CREATE TRIGGER proof_refuse BEFORE DELETE ON public.gateway_outbox FOR EACH STATEMENT EXECUTE FUNCTION public.proof_refuse();"""
ALLOW = "DROP TRIGGER proof_refuse ON public.gateway_outbox; DROP FUNCTION public.proof_refuse();"
DAMAGE = """INSERT INTO public.gateway_outbox(delivery, bucket, turn, ready) VALUES (gen_random_uuid(),
    (floor(extract(epoch FROM clock_timestamp()) / 900) * 900000)::bigint, '{"kind":"made up"}', true);"""
MEND = "DELETE FROM public.gateway_outbox WHERE turn->>'kind' = 'made up';"


class Paced(Traffic):
    """The same traffic, which can hold still."""
    still = False

    def run(self):
        self.rate = RATE
        while not self.stop.is_set():
            if self.still:
                self.next = time.time()
                self.stop.wait(0.1)
                continue
            self.ask()

    def ask(self):
        number = len(self.answers)
        lasts = spread(number)
        answer = Answer(KINDS[number % 4], self.bearers.of(number), last=lasts)
        answer.lasts = lasts / 1000
        self.answers.append(answer)
        self.next = max(self.next + 1 / self.rate, time.time() - 1)
        self.stop.wait(max(0, self.next - time.time()))

    def rest(self):
        """Hold still until no answer runs."""
        self.still = True
        for answer in list(self.answers):
            answer.join(timeout=60)
        time.sleep(3)


def names(texts):
    """Which sentence each message was. The time in front and the time a wait adds are the only other words."""
    found = []
    for text in texts:
        body = re.sub(r"^[0-9-]{10} [0-9:]{5} UTC ", "", text)
        body = re.sub(r" (Waiting since [0-9-]{10} [0-9:]{5} UTC|First fault: [a-z]+)\.$", "", body)
        found.append(next((name for name, sentence in rules.SENTENCES.items() if sentence == body), "unknown"))
    return found


class Told:
    def __init__(self, messages):
        self.messages, self.at = messages, len(messages.texts())

    def new(self):
        texts = self.messages.texts()[self.at:]
        self.at += len(texts)
        return [name for name in names(texts) if name in JUDGED]


class Lock:
    def __init__(self, cluster, seconds):
        line = ["runuser", "-u", "postgres", "--", str(database.PG_BIN / "psql"), "-XAtq", "-v", "ON_ERROR_STOP=1", "-h",
                str(cluster.sockets), "-p", str(cluster.port), "-d", "managed"]
        self.child = subprocess.Popen(line, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.child.stdin.write(f"BEGIN; LOCK TABLE public.gateway_outbox IN ACCESS EXCLUSIVE MODE; "
                               f"SELECT pg_sleep({seconds}); COMMIT;".encode())
        self.child.stdin.close()

    def over(self):
        assert self.child.wait(timeout=120) == 0, "The lock was never taken"


def waits(pool):
    """What the supervisor wrote down of a wait for the usage records."""
    stages = {"serving": "usage_record", "detection": "usage_quarter", "database": "usage_database"}
    return [stages[row["stage"]] for row in history(pool)
            if (row["state"], row["cause"], row.get("service")) == ("stage", "checking", "ledger") and row["stage"] in stages]


def closed(pool, since, seconds):
    return pool.until("admitted", False, since, seconds)


def word(pool, seconds=30):
    """What the operator's report names, once it names something."""
    end = time.time() + seconds
    while time.time() < end:
        state = (pool.report().get("outside") or {}).get("state")
        if state not in (None, "unknown"):
            return state
        time.sleep(0.5)
    return None


def same(state, pool):
    return pool.child.poll() is None and writer(control()["project"]) == state.now and control()["launches"] == 0


def restarts(table, cluster, pool, state, said):
    for _ in range(3):
        server(cluster, "restart")
        state.stays("a restart", True, 12)
    table.cell("three restarts of the database: the same writer, no wait, no message", same(state, pool) and not waits(pool)
               and not (heard := said.new()), (waits(pool), heard))


def quiet_lock(table, cluster, pool, state, traffic, said):
    traffic.rest()
    since, lock = time.time(), Lock(cluster, LOCKED)
    shut, named = closed(pool, since, 30), word(pool)
    lock.over()
    over = time.time()
    back = pool.until("admitted", True, over, BACK)
    traffic.still = False
    time.sleep(100)
    heard = said.new()
    table.note("the lock: closed after s, named, open again after s", (shut, named, back))
    table.cell(f"a table locked for {LOCKED} s while nobody asks: closed, then the same writer serves, no message",
               shut is not None and named == "usage_database" and back is not None and same(state, pool) and not heard, (
                   waits(pool), heard))


def repaired(table, cluster, pool, state, traffic, said):
    before = len(waits(pool))
    cluster.admin(REFUSE, db="managed")
    since = time.time()
    try:
        shut, named = closed(pool, since, 30), word(pool)
        time.sleep(max(0, since + REPAIRED_AFTER - time.time()))
        held, heard = same(state, pool) and not pool.last["admitted"], said.new()
        refused = told([answer for answer in traffic.answers if since + 30 <= answer.asked < since + REPAIRED_AFTER])
    finally:
        cluster.admin(ALLOW, db="managed")
    over = time.time()
    back = pool.until("admitted", True, over, BACK)
    time.sleep(240)
    after = said.new()
    table.note("the refusal: closed after s, named, serves again s after the repair", (shut, named, back))
    table.cell("PostgreSQL refuses for a minute and a half: the pool waits and says once what to repair", held and named == "usage_database"
               and heard == ["usage_database"] and waits(pool)[before:] == ["usage_database"] and refused and all(
                   name.startswith("503") for name in refused), (heard, waits(pool), dict(refused)))
    table.cell("after the repair the same writer serves again by itself, and the all-clear comes", back is not None and same(state, pool)
               and after == ["cleared"], (back, after))


def damaged(table, cluster, pool, state, said):
    before = len(waits(pool))
    cluster.admin(DAMAGE, db="managed")
    since = time.time()
    try:
        shut, named = closed(pool, since, 30), word(pool)
        time.sleep(max(0, since + STAYS - time.time()))
        held, heard = same(state, pool) and not pool.last["admitted"], said.new()
    finally:
        cluster.admin(MEND, db="managed")
    back = pool.until("admitted", True, time.time(), BACK)
    table.note("the damaged record: closed after s, named, serves again s after it is gone", (shut, named, back))
    table.cell(f"a damaged record stays for {STAYS} s: the pool waits, says it once and replaces nothing", held and named == "usage_record"
               and heard == ["usage_record"] and waits(pool)[before:] == ["usage_record"] and back is not None and same(state, pool), (
                   heard, waits(pool)))


def busy_lock(table, cluster, pool, state, said):
    """Only to know. A request that starts or ends under the lock can't be booked."""
    lock = Lock(cluster, LOCKED)
    kept = state.stays("a lock under load", True, LOCKED + 40)
    lock.over()
    time.sleep(60)
    table.note("RESULT, the same lock under load: the writer", ("stayed" if kept else "was replaced", state.replaced, said.new()))
    # Which fault it was, in the supervisor's own words.
    table.note("the supervisor's record of it", lambda: faults(pool))


def exercise(place, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(place, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("records", failures)
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check, \
            outside.installed(release) as messages:
        pool14.prepare(host, ca, streams=STREAMS)
        pool14.route_takes(host, ROUTE_MS)
        ended = False
        with case(failures, "a pool and its usage records", release=release), pool14.started(host, release, tasks / "records") as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=PEOPLE - 1)
            pool.front()
            bearers = Keys(host)
            traffic = Paced(bearers)
            try:
                table.note("answers that end each second", warm(traffic, WARM))
                state, said = Writer(pool, traffic), Told(messages)
                restarts(table, cluster, pool, state, said)
                quiet_lock(table, cluster, pool, state, traffic, said)
                repaired(table, cluster, pool, state, traffic, said)
                damaged(table, cluster, pool, state, said)
                traffic.rest()
                rows, running = settled(cluster)
                whole = [answer.tokens for answer in traffic.answers if answer.complete]
                seen = compare(rows, [row["tokens"] for row in pool.provider.events("turn")], whole)
                table.cell("every answer's usage is booked exactly once, and nothing is left open", once_each(seen) and not running, seen)
                table.note("what callers got", dict(told(traffic.answers)))
                traffic.still = False
                warm(traffic, 10)
                busy_lock(table, cluster, pool, state, said)
            finally:
                traffic.finish()
                bearers.stop.set()
                table.note("messages in all", names(messages.texts()[1:]))
            ended = pool.child.poll() is not None
        if ended:
            clean(release)
    table.sign_ins()
    finish(failures)
