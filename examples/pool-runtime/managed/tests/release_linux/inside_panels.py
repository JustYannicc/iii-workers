"""Exercise dashboard reads on a supervised pool and hold one during shutdown."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import select
import subprocess
import time

import database
from gateway_runtime import panel_names
import observe
import sampling


def console_client(name, *args):
    """A client on the host itself, which has only the published port."""
    return ["node", Path(__file__).with_name(name), *args]


def command(project):
    engine = observe.processes(project)["engine"]
    pid = engine["State"]["Pid"]
    assert isinstance(pid, int) and pid > 1 and engine["State"]["Running"]
    return ["nsenter", "--target", str(pid), "--net", "node", Path(__file__).with_suffix(".mjs")]


def wait_for_tick(task, after):
    # Quota sampling starts at second zero. Planning status only exists
    # after this generation of Watch publishes its own heartbeat.
    heartbeat = task / "watch-health/watch.json"
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        if heartbeat.is_file():
            sample = json.loads(heartbeat.read_bytes())
            if sample["checkedAt"] >= after and "mode" not in sample:
                break
        time.sleep(0.5)
    else:
        raise TimeoutError("No Watch tick after the verified captures")


def history(host, release, task, cluster, run_root=None):
    policy = json.loads((task / "watch-watch.json").read_bytes())["policy"]
    assert policy["prices"] == [] and policy["zone"] == "UTC"
    after = sampling.verify_history(host, release, task, lambda at: database.check_routes(task, at),
                                    since=(task / "ready").stat().st_mtime_ns // 1_000_000)
    # After a replacement the health mounts stay with the run's first task.
    wait_for_tick(run_root or task, after)
    assert cluster.admin("""
        SELECT (SELECT verified FROM pool_watch.access_enrollment_status)
          AND EXISTS (SELECT FROM pool_watch.access_enrollment WHERE enrolled > 0)
          AND EXISTS (SELECT FROM pool_watch.watch_policy WHERE id=1);
    """, db="managed").strip() == b"t"
    print("Watch policy present, verified enrollment and no synthetic prices")
    print("Watch published after the second regular capture")


def closing_capture(cluster):
    """Tell whether Watch has the one usable capture of the last closed quarter."""
    return cluster.admin("""
        WITH quarter AS (SELECT floor(extract(epoch FROM clock_timestamp()) / 900)::bigint * 900000 AS close)
        SELECT count(*) = 1 AND bool_and(payload::jsonb->>'unavailable' IS DISTINCT FROM 'true')
        FROM public.watch_readings, quarter
        WHERE at_ms > close - 60000 AND at_ms <= close AND payload::jsonb->>'regular' = 'true';
    """, db="managed").strip() == b"t"


def reads(project, cluster, mode="young", *, console=False):
    assert mode in ("young", "complete", "damaged")
    names = panel_names()
    client = console_client("inside_panels.mjs", mode, "--console-port") if console else [*command(project), mode]
    captured = closing_capture(cluster)
    result = subprocess.run(client, stdin=subprocess.DEVNULL, capture_output=True, timeout=15 + 25 * len(names))
    # The reads may cross into a new quarter. Either close can explain a wait.
    captured = closing_capture(cluster) and captured
    records = []
    for line in result.stdout.decode("utf-8", "replace").splitlines():
        match = re.fullmatch(r"PANEL ([a-z-]+) (ok|learning|waiting|(?:ready|about|bound|minimum) [0-9]{1,3}(?: [0-9]{1,3})?|failed [A-Za-z_]{1,40} [A-Za-z_]{1,40})", line)
        if match and match[1] in names:
            print(line)
            records.append(match.groups())
    if b"[iii] Worker registered with ID:" in result.stdout:
        print("SDK WorkerRegistered debug")
    figures = {
        "young": {"gauges": "learning", "forecast": "learning"},
        "complete": {"gauges": "about 42", "forecast": "minimum 2 3"},
        # At most 42% spare and at least so many accounts. inside_panels.mjs has the arithmetic.
        "damaged": {"gauges": "bound 42", "forecast": "minimum 2 3"},
    }[mode]
    # Balances may wait only until this pool has captured a quarter-hour close.
    if not captured and ("live-limits", "waiting") in records:
        figures["live-limits"] = "waiting"
    expected = [(name, figures.get(name, "ok")) for name in names]
    print("Panel client exit", result.returncode, "reports", len(records))
    assert result.returncode == 0 and records == expected


@contextmanager
def pending(project, cluster):
    """Hold only the weekly tools table in this disposable PostgreSQL cluster."""
    assert cluster.started
    sql = ["runuser", "-u", "postgres", "--", database.PG_BIN / "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
           "-h", cluster.sockets, "-p", str(cluster.port), "-d", "managed"]
    with subprocess.Popen(sql, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as lock:
        try:
            lock.stdin.write(b"BEGIN; SET LOCAL lock_timeout='3s'; SET LOCAL transaction_timeout='30s'; "
                             b"LOCK TABLE public.ledger_tool_weeks IN ACCESS EXCLUSIVE MODE; SELECT pg_backend_pid();\n")
            lock.stdin.flush()
            assert select.select([lock.stdout], [], [], 5)[0]
            owner = int(lock.stdout.readline())
            with subprocess.Popen([*command(project), "--hold-tools"], stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as panel:
                def waiting():
                    assert panel.poll() is None and lock.poll() is None
                    return cluster.admin(f"""
                        SELECT count(*) FROM pg_stat_activity
                        WHERE datname='managed' AND usename='pool_tools' AND state='active'
                          AND {owner} = ANY(pg_blocking_pids(pid))
                          AND query ILIKE '%FROM ledger_tool_weeks%';
                    """, db="managed").strip() == b"1"

                try:
                    end = time.monotonic() + 8
                    while not waiting():
                        if time.monotonic() >= end:
                            raise TimeoutError("No pending tools query from the Gateway panel")
                        time.sleep(0.05)
                    yield waiting
                finally:
                    if panel.poll() is None:
                        panel.terminate()
        finally:
            # Closing stdin rolls back the private transaction on every path.
            lock.stdin.close()
