"""Does the database stall by itself, and what does the pool do then? Once a second a commit and a plain read are timed beside the
supervisor's looks. Then every fault of D289 is made on purpose. Nothing here is judged: two runs, before and after the change, are compared."""
import secrets
import statistics
import subprocess
import threading
import time

import inside_calls
import lab
import locked
import looks
from cases import finish
from pool import reader

HELD = "ALTER SYSTEM SET synchronous_standby_names = 'nobody'"
FREE = "ALTER SYSTEM RESET synchronous_standby_names"


class Beat(threading.Thread):
    """One statement a second over one connection that stays open, so that only the database's own time counts."""

    def __init__(self, name, statement, command):
        super().__init__(daemon=True)
        self.title, self.statement, self.command = name, statement, command
        self.over, self.took, self.begun = threading.Event(), [], None

    def run(self):
        with subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1) as psql:
            while not self.over.is_set():
                self.begun = time.time()
                psql.stdin.write(self.statement + ";\n\\echo done\n")
                psql.stdin.flush()
                while (line := psql.stdout.readline()).strip() != "done":
                    if not line:
                        print("  THE CLOCK STOPPED", self.title, flush=True)
                        return
                self.took.append((self.begun, time.time() - self.begun))
                self.begun = None
                self.over.wait(1)
            psql.stdin.close()

    def told(self, since):
        took = sorted(took for at, took in self.took if at >= since)
        if not took:
            print("  DATABASE", self.title, "no answers")
            return
        print("  DATABASE", self.title, len(took), "median ms", round(statistics.median(took) * 1000, 1),
              "99 of 100 below ms", round(took[int(len(took) * 0.99) - 1] * 1000, 1), "slowest ms", round(took[-1] * 1000),
              "over 0.25 s", sum(one > 0.25 for one in took), "over 0.75 s", sum(one > 0.75 for one in took),
              "over 1.5 s", sum(one > 1.5 for one in took), flush=True)
        for at, one in self.took:
            if at >= since and one > 0.25:
                print("     SLOW", self.title, "at", round(at - since, 1), "took", round(one, 2))


def beats(connect):
    subprocess.run([*connect, "-c", "CREATE TABLE IF NOT EXISTS clock (n bigint)", "-c", "INSERT INTO clock VALUES (0)"], check=True, capture_output=True, timeout=20)
    return [Beat("commit", "UPDATE clock SET n = n + 1", connect), Beat("read", "SELECT count(*) FROM clock", connect)]


def phase(pool, clocks, title, body, **options):
    # A member's key lives for 15 minutes, so every phase signs in anew.
    key, began = inside_calls.signed_in_key(pool.host), time.time()
    with looks.watched(pool, key, title, **options):
        body()
    for clock in clocks:
        clock.told(began)


def settle(cluster, *statements):
    for statement in (*statements, "SELECT pg_reload_conf()"):
        cluster.admin(statement + ";")


def hold(cluster):
    """Commits wait for a copy that is not there, as they would for a disk. Reads go on."""
    for seconds in (0.6, 1, 1.5, 2, 3, 4, 6):
        for turn in range(2):
            settle(cluster, HELD)
            began = time.time()
            try:
                time.sleep(seconds)
            finally:
                settle(cluster, FREE)
            print("  commits held for", seconds, "turn", turn, "really", round(time.time() - began, 2), flush=True)
            time.sleep(14 + turn * 1.3)


def names():
    for turn in range(10):
        lab.run("kill", (lab.LAB / "names.pid").read_text().strip())
        print("  name server gone", turn, flush=True)
        time.sleep(1.5)
        lab.answer_names()
        time.sleep(15 + turn * 0.7)


def gone(wall, pool):
    """Really away: does the pool close, and how soon? With 10 s it has to serve again by itself afterwards."""
    ready = pool.live() / "ready"
    for seconds in (3, 8, 10):
        for turn in range(2):
            closed, began = None, time.time()
            with wall.without("database"):
                while time.time() - began < seconds:
                    if closed is None and not ready.exists():
                        closed = round(time.time() - began, 1)
                    time.sleep(0.1)
            back = time.time()
            lab.wait(ready.exists, 60, "The pool did not open again")
            print("  database away for", seconds, "turn", turn, "closed after", closed, "open again after", round(time.time() - back, 1), flush=True)
            time.sleep(20 + turn * 1.3)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    failures = []
    wall = lab.Firewall()
    wall.close()
    traffic = lab.Traffic()
    with locked.site(work, install, node_trust, host, wall, traffic) as (pool, candidate, cluster):
        connect = ["runuser", "-u", "postgres", "--", str(locked.database.PG_BIN / "psql"), "-XAtq", "-h", str(cluster.sockets),
                   "-p", str(cluster.port), "-d", "postgres"]
        reader(pool, "private-" + secrets.token_hex(12))
        locked.first(pool)
        pool.stop()
        looks.watch_calls(host)
        clocks = beats(connect)
        for clock in clocks:
            clock.start()
        with pool.step(failures, "the database's own times beside every look"):
            pool.start()
            locked.turn_again(pool, cluster, 120)
            phase(pool, clocks, "nothing happens, twelve minutes", lambda: time.sleep(720))
            phase(pool, clocks, "ten members with a short pause, four minutes", lambda: time.sleep(240), members=10, pause=0.5)
            phase(pool, clocks, "commits held", lambda: hold(cluster))
            phase(pool, clocks, "name server gone for 1.5 s, ten times", names)
            phase(pool, clocks, "database away", lambda: gone(wall, pool))
        with pool.step(failures, "a database that takes no writes"):
            pool.recover()
            # The writer ends itself on this one, so it comes last.
            settle(cluster, "ALTER SYSTEM SET default_transaction_read_only = on")
            began = time.time()
            try:
                lab.wait(lambda: not (pool.live() / "ready").exists(), 60, "The pool stayed open on a database that takes no writes")
                print("  closed after", round(time.time() - began, 1))
                lab.wait(lambda: pool.child.poll() is not None, 200, "The pool did not end")
                print("  ended after", round(time.time() - began, 1))
                pool.ended()
            finally:
                settle(cluster, "ALTER SYSTEM RESET default_transaction_read_only")
            pool.settle()
        for clock in clocks:
            clock.over.set()
    finish(failures)
