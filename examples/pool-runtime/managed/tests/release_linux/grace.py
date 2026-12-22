"""Freeze only the disposable PostgreSQL cluster and observe the installed launcher."""
from contextlib import contextmanager, ExitStack
import os
from pathlib import Path
import select
import signal
import time

import database
import observe
from build import run

REASONS = ("readiness grace expired", "database_grace_expired")


def process_state(pid):
    return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]


@contextmanager
def frozen(cluster):
    # Stop the postmaster first so no new backend can be forked. Keep the
    # descriptors until resume, even if the check or a later stop fails.
    master = int((cluster.data / "postmaster.pid").read_text().splitlines()[0])
    assert master > 1 and cluster.started
    with ExitStack() as stack:
        def resume(fd):
            try:
                signal.pidfd_send_signal(fd, signal.SIGCONT)
            except ProcessLookupError:
                pass

        def pause(pid):
            fd = os.pidfd_open(pid)
            stack.callback(os.close, fd)
            proc = Path(f"/proc/{pid}")
            assert (proc / "exe").samefile(database.PG_BIN / "postgres")
            if pid == master:
                assert (proc / "cwd").samefile(cluster.data)
            else:
                assert f"PPid:\t{master}" in (proc / "status").read_text().splitlines()
            signal.pidfd_send_signal(fd, signal.SIGSTOP)
            stack.callback(resume, fd)
            until = time.monotonic() + 1
            while (state := process_state(pid)) != "T":
                if state == "Z":
                    raise ProcessLookupError
                assert time.monotonic() < until
                time.sleep(0.002)

        pause(master)
        children = Path(f"/proc/{master}/task/{master}/children")
        count = 0
        for pid in map(int, children.read_text().split()):
            try:
                if process_state(pid) != "Z":
                    pause(pid)
                    count += 1
            except (FileNotFoundError, ProcessLookupError):
                # The admin connection used for timing can already be gone.
                continue
        assert count > 0
        yield time.monotonic_ns()


def fresh_grant(cluster, generation):
    # The deployed configuration has a 30 s lifetime. Align both pauses
    # just after a new grant. The watchdog can otherwise win before grace.
    until = time.monotonic() + 12
    while time.monotonic() < until:
        age = int(cluster.admin("""
            SELECT floor(30000 - 1000 * extract(epoch FROM expires_at - clock_timestamp()))::int
            FROM public.pool_leases WHERE pool='proof' AND generation=%d;
        """ % generation, db="managed"))
        if 0 <= age <= 300:
            print("Lease grant age before pause (ms)", age)
            return
        time.sleep(0.05)
    raise TimeoutError("No new grant")


def entries(path):
    return [(row[0], int(row[1])) for line in path.read_text().splitlines(keepends=True)
            if line.endswith("\n") and (row := line.split())]


def same_writer(project, writer):
    current = observe.processes(project)["pools"]
    assert current["Id"] == writer and current["State"]["Running"] and current["RestartCount"] == 0


@contextmanager
def writer_process(writer):
    # Docker's comm is a thread name. Pin the worker itself before either
    # freeze, independently of the socket wrapper and container init.
    rows = run("docker", "top", writer, "-eo", "pid,comm").splitlines()
    assert rows[0].split()[0] == "PID"
    with ExitStack() as stack:
        matches = []
        for row in rows[1:]:
            pid, comm = row.split(maxsplit=1)
            pid = int(pid)
            proc = Path(f"/proc/{pid}")
            try:
                fd = os.pidfd_open(pid)
                stack.callback(os.close, fd)
                if (proc / "exe").readlink().name != "node":
                    continue
                if (proc / "cmdline").read_bytes().split(b"\0")[1:] == [b"/opt/pool/worker/dist/index.js", b""]:
                    matches.append((fd, comm == "node"))
            except (FileNotFoundError, ProcessLookupError):
                # A transient Docker exec probe may already have exited.
                continue
        print("Matching Pools worker processes before pause:", len(matches))
        (worker, named_node), = matches
        poller = select.poll()
        poller.register(worker, select.POLLIN)
        print("Pinned the Pools worker before both pauses. Worker comm is node:", named_node)
        yield lambda: bool(poller.poll(0))


def pause(cluster, project, writer, child, log, timing, task, token, *, exited, expire):
    ready = task / "ready"
    assert int(ready.read_text()) == token
    same_writer(project, writer)
    assert not exited()
    fresh_grant(cluster, token)
    withdrawn = None
    failure = None
    with frozen(cluster) as start:
        while True:
            assert child.poll() is None
            if not ready.exists():
                if withdrawn is None:
                    withdrawn = time.monotonic_ns()
            elif withdrawn:
                raise AssertionError("Readmitted while the database was still frozen")
            lines = log.read_text().splitlines()
            failure = next((reason for reason in REASONS
                            if f"Managed task failed during serving: {reason}" in lines), None)
            if "Readiness grace expired. Admission remains closed." in lines:
                failure = "readiness grace expired"
            elapsed = (time.monotonic_ns() - start) / 1e9
            if failure:
                assert expire and withdrawn is not None
                # The launcher made this decision while the writer was still
                # alive. An earlier writer watchdog exit proves a different case.
                print("Launcher reported", failure, "after", round(elapsed, 3), "seconds frozen")
                assert not exited()
                same_writer(project, writer)
                # Request a task stop before resuming PostgreSQL. The host
                # must never treat this exit as a reason to replace the task.
                marker = task / "pools-health/stop.json"
                assert not marker.exists()
                run("docker", "kill", "--signal", "TERM", writer, timeout=2)
                until = time.monotonic() + 2
                while not marker.exists():
                    assert time.monotonic() < until
                    time.sleep(0.01)
                break
            if not expire and elapsed >= 10:
                break
            assert elapsed < 26
            time.sleep(0.025)
        assert withdrawn
    print("PostgreSQL resumed after", round(elapsed, 3), "seconds")
    if not expire:
        until = time.monotonic() + 10
        while not (ready.is_file() and ready.stat().st_size and entries(timing)[-1][0] == "return"):
            assert child.poll() is None and time.monotonic() < until
            time.sleep(0.025)
        assert int(ready.read_text()) == token
        same_writer(project, writer)
        assert not exited()
    events = entries(timing)
    first = max(at for event, at in events if event == "call" and at <= withdrawn)
    last = next(at for event, at in events if event == "return" and at >= withdrawn)
    assert first <= withdrawn <= last and last >= start
    duration = (last - first) / 1e9
    print("Serving check duration (seconds)", round(duration, 3))
    if expire:
        assert 20 <= duration < 24 and failure in REASONS
        print("Launcher stopped serving before writer exit:", failure)
    else:
        assert duration < 20 and elapsed >= 10
        print("Readiness restored on the same writer and generation", token)
    return failure
