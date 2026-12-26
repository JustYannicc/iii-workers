"""One real first start: a machine, a database and images nobody used before, one renewal due at once.

"slow" keeps the processors busy. "held" puts a container that is not the pool's on the pool's private volume while the
Gateway starts, for two seconds and for good: that is what this job's own helper once did by accident.
"""
from contextlib import contextmanager
import json
import os
import subprocess
import threading
import time

import database
import inside
import pool14
import routes
from cases import case, clean, finish
from pool14 import key, once
from store_states import RENEWING, SHORT_LIFE, MINUTE, Table

WATCHED = 90
LABEL = "com.docker.compose."


def docker(*args):
    return subprocess.run(["docker", *args], check=True, capture_output=True, timeout=30).stdout.decode().strip()


def front_history(table, name):
    """What the supervisor itself recorded about its Gateway."""
    try:
        rows = json.loads(inside.HISTORY.read_bytes())["history"]
    except (OSError, ValueError, KeyError):
        rows = []
    table.note(f"{name}: the Gateway's record", [" ".join(str(row[what]) for what in ("phase", "reason") if row.get(what))
                                                 for row in rows][-14:])
    return rows


@contextmanager
def busy(slow):
    loops = [subprocess.Popen(["sh", "-c", "while :; do :; done"]) for _ in range(os.cpu_count() if slow else 0)]
    try:
        yield
    finally:
        for loop in loops:
            loop.kill()
            loop.wait()


def healthy(host, release, tasks, table, check, images, slow):
    with busy(slow), pool14.started(host, release, tasks / "first") as pool:
        try:
            table.note("ready after s", round(pool.ready(), 1))
            check(pool.project, images, directory_only=True)
            pool.front()
            bearer = key(host)
            table.note("first sign-in at second", (round(time.time() - pool.began, 1), pool14.SIGN_INS_REFUSED or "ok"))
            while time.time() < pool.began + WATCHED:
                assert pool.child.poll() is None, "The supervisor gave up on a fresh pool"
                time.sleep(1)
            lost = [row for row in pool.changes if row[1] in ("front", "admitted") and row[2] not in (200, True)
                    and row[0] > pool.began + 20]
            table.cell("stays ready, and serves", not lost and once("claude", bearer) == 200,
                       [(round(at - pool.began), name, value) for at, name, value in lost])
        finally:
            front_history(table, "start")
            table.note("renewals at second", [round(event["at"] / 1000 - pool.began, 1)
                                              for event in pool.provider.events("renewal", RENEWING)])
            table.note("failed calls", [row.partition(" ")[2][:300] for row in pool14.failed_calls(host, pool.began)][:12])


def held(host, release, tasks, table, image, name, seconds):
    """A stranger joins the volume at the moment the Gateway's container appears."""
    stranger = []

    def join(pool):
        while pool.child.poll() is None and not stranger:
            found = docker("ps", "-aq", "--filter", f"label={LABEL}service=gateway")
            if found:
                volume = docker("volume", "ls", "-q", "--filter", "name=_managed-socket").split()
                stranger.append(docker("create", "--pull", "never", "--network", "none", "--mount",
                                       f"type=volume,source={volume[0]},target=/run/managed,readonly", image))
            time.sleep(0.02)

    with pool14.started(host, release, tasks / name) as pool:
        watcher = threading.Thread(target=join, args=(pool,), daemon=True)
        watcher.start()
        try:
            table.note(f"{name}: ready after s", round(pool.ready(), 1))
            watcher.join(timeout=30)
            table.note(f"{name}: stranger on the volume at second", round(time.time() - pool.began, 1))
            if seconds:
                time.sleep(seconds)
                docker("rm", stranger[0])
            time.sleep(60)
            rows = front_history(table, name)
            table.cell(f"{name}: the Gateway is closed for it", bool(rows) and rows[-1]["phase"] in ("retired", "blocked"),
                       rows[-1]["phase"] if rows else "no record")
            table.note(f"{name}: a minute later", {"supervisor runs": pool.child.poll() is None, "front": pool.last.get(
                "front"), "ready file": pool.last.get("admitted"), "control": pool.control()})
            table.note(f"{name}: terminal A", pool14.lines(pool)[-6:])
        finally:
            watcher.join(timeout=30)
            if stranger and not seconds:
                threading.Timer(15, docker, args=("rm", stranger[0])).start()
    table.note(f"{name}: after the stop", (pool.child.returncode, pool.control()))
    time.sleep(16)
    clean(release)


def exercise(work, host, tasks, installer, node_trust, mode):
    ca, candidate = pool14.install(work, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table(mode, failures)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, lifetimes={RENEWING: 100 * MINUTE})
        pool14.Provider(host).settings(expires={RENEWING: SHORT_LIFE})
        if mode == "held":
            for name, seconds in (("two-seconds", 2), ("stays", 0)):
                with case(failures, name, release=release):
                    held(host, release, tasks, table, candidate.images["gateway"], name, seconds)
        else:
            with case(failures, "a first start", release=release):
                healthy(host, release, tasks, table, check, candidate.images, mode == "slow")
    table.sign_ins()
    finish(failures)
