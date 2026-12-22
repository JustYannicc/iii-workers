"""Exercise autonomous replacements on the disposable installed Linux release."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import time

import database
import grace
import observe
import sampling
import trace_checks
from build import run
from managed.restart_stop import finished_ns

CONTROL = Path("/var/lib/managed-pool/control.json")


@contextmanager
def reject_renewal(cluster, generation):
    # Skip the heartbeat UPDATE. The original expiry stays intact.
    assert type(generation) is int and generation > 0
    cluster.admin(f"""
        SET lock_timeout = '5s';
        CREATE FUNCTION public.skip_heartbeat() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
        CREATE TRIGGER skip_heartbeat BEFORE UPDATE ON public.pool_leases FOR EACH ROW
          WHEN (OLD.pool = 'proof' AND OLD.generation = {generation}
                AND NEW.owner = OLD.owner AND NEW.generation = OLD.generation
                AND NEW.expires_at > OLD.expires_at)
          EXECUTE FUNCTION public.skip_heartbeat();
    """, db="managed")
    try:
        yield
    finally:
        cluster.admin("""
            DROP TRIGGER skip_heartbeat ON public.pool_leases;
            DROP FUNCTION public.skip_heartbeat();
        """, db="managed")


@contextmanager
def pause_database(cluster):
    assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"
    with grace.frozen(cluster) as start:
        yield
        time.sleep(max(0, 28 - (time.monotonic_ns() - start) / 1e9))
    assert cluster.admin("SELECT 1;").strip() == b"1"


def contender(child, release, path):
    command = list(child.args)
    command[command.index("--task") + 1] = path
    result = subprocess.run(command, cwd=release, timeout=15, capture_output=True)
    assert result.returncode and b"holds the host lock" in result.stderr and not path.exists()


def writer_exit(container, code, root, token, run_sequence, ordinal):
    assert run("docker", "wait", container, timeout=38) == str(code)
    state = json.loads(run("docker", "inspect", "-f", "{{json .State}}", container))
    assert state["Status"] == "exited" and state["ExitCode"] == code
    assert state["Pid"] == 0 and not state["OOMKilled"]
    end = finished_ns(state["FinishedAt"].encode("ascii"))
    health = root / "pools-health"
    snapshot = json.loads((health / "operator.json").read_bytes())
    assert (snapshot["runSequence"], snapshot["launchOrdinal"], snapshot["generation"]) == (
        run_sequence, ordinal, token)
    assert not snapshot["stopRequested"] and not (health / "stop.json").exists()
    if code == 81:
        assert snapshot["firstFault"]["code"] == "lease_lost"
    else:
        difference = abs(end - snapshot["freshnessDeadlineAt"] * 1_000_000)
        print("Writer exit 82, absolute deadline difference ms", difference / 1_000_000)
        assert difference <= 1_000_000_000
    return end


def held(cluster):
    return cluster.admin("""
        SELECT count(*), count(*) FILTER (WHERE phase='claimed' AND outcome='uncertain'
            AND reconciled_at IS NULL), min(id::text)
        FROM public.pool_account_audit WHERE pool='proof' AND account='a2' AND operation='refresh';
    """, db="managed").strip()


def verify_stop(root, sequence, ordinal):
    marker = json.loads((root / "pools-health/stop.json").read_bytes())
    assert marker == {"version": 1, "runSequence": sequence, "launchOrdinal": ordinal, "stopRequested": True}
    assert not root.with_name(f"{root.name}.restart-{ordinal + 1}").exists()


@contextmanager
def retained(root, sequence, cluster):
    """Keep the stopped candidate's real task files in place across rollback."""
    tasks = [root, *(root.with_name(f"{root.name}.restart-{i}") for i in (1, 2))]
    marker = root / "pools-health/stop.json"
    plans = [task / "task.json" for task in tasks]
    before = held(cluster)
    assert before.startswith(b"1|1|")
    verify_stop(root, sequence, 2)
    for task in tasks:
        assert not (task / "ready").exists() and not (task / "owner").exists()
        assert not (task / "inventory").exists() and not list(task.glob("*.dsn"))
        assert not list(task.glob("*.key"))
    original = {path: (path.stat().st_ino, path.read_bytes()) for path in [marker, *plans]}
    yield
    for path, expected in original.items():
        assert (path.stat().st_ino, path.read_bytes()) == expected
    assert held(cluster) == before
    for task in tasks:
        shutil.rmtree(task)
    print("Rollback preserved the stopped run's marker, both sibling plans and the same journal hold")


def replacement(child, reader, cluster, root, task, project, container, token, ordinal, code):
    old = reader._read()
    sequence = old["runSequence"]
    assert old["generation"] == token and old["launchOrdinal"] == ordinal
    before = held(cluster)
    assert before.startswith(b"1|1|")
    sibling = root.with_name(f"{root.name}.restart-{ordinal + 1}")
    assert not sibling.exists()
    fault = reject_renewal(cluster, token) if code == 81 else pause_database(cluster)
    with fault:
        end = writer_exit(container, code, root, token, sequence, ordinal)
    assert child.poll() is None
    contender(child, reader.release, root.with_name("contender"))
    deadline = time.monotonic() + 260
    ready = sibling / "ready"
    removed = None
    while time.monotonic() < deadline:
        assert child.poll() is None
        if removed is None and not observe.containers(project):
            removed = time.time_ns()
        control = json.loads(CONTROL.read_bytes())
        assert control["runSequence"] == sequence and control["state"] == "active"
        if control["launchOrdinal"] == ordinal + 1:
            assert removed is not None and time.time_ns() >= end + 30_000_000_000
            assert not (task / "ready").exists() and not (task / "owner").exists()
            assert not (task / "inventory").exists() and not list(task.glob("*.dsn"))
            assert not list(task.glob("*.key"))
            if ready.exists() and ready.read_text().strip():
                assert int(ready.read_text()) == token + 1
                break
        else:
            assert control["launchOrdinal"] == ordinal and control["project"] == project
        time.sleep(0.25)
    else:
        raise TimeoutError("No ready automatic replacement")
    ready_at = ready.stat().st_mtime_ns
    successor = control["project"]
    assert successor != project and not observe.containers(project)
    active = observe.processes(successor)
    assert set(active) == set(observe.IDENTITIES)
    assert min(finished_ns(item["Created"].encode("ascii")) for item in active.values()) >= end + 30_000_000_000
    assert all(item["State"]["Running"] and not item["RestartCount"] for item in active.values())
    assert active["pools"]["Id"] != container
    overlay = json.loads((sibling / "task.json").read_bytes())["services"]
    observe.verify_failure_formats(2, overlay, active)
    print("Automatic replacement after exit", code, "generation", token + 1,
          "cleanup ms", (removed - end) // 1_000_000, "ready ms", (ready_at - end) // 1_000_000)
    database.compete(sibling)
    for volume in ("managed-socket", "inbound", "outbound"):
        assert project + "_" + volume not in run("docker", "volume", "ls", "-q").splitlines()
    current = reader._read()
    assert current["runSequence"] == sequence and current["generation"] == token + 1
    assert current["recovered"] == old["recovered"] + 1 and current["launches"] == ordinal + 1
    events = [event for event in current["history"] if event["priorGeneration"] == token]
    assert any(event["state"] == "restart_waiting" for event in events)
    assert [event["state"] for event in events[-2:]] == ["restart_starting", "restart_recovered"]
    assert events[-1]["trigger"] == ("own_expired" if code == 81 else "freshness_deadline_declared")
    assert events[-1]["exitCode"] == code
    assert held(cluster) == before
    return sibling, successor, active["pools"]["Id"], token + 1


def first_watch(root, task, ident):
    # A new Watch can start just after the minute's :15 tick. The old
    # file was cleared before launch. Wait only for the first publication.
    ready = (task / "ready").stat().st_mtime_ns
    remaining = 75 - (time.time_ns() - ready) / 1e9
    deadline = time.monotonic() + remaining
    source = root / "watch-health/watch.json"
    while not source.exists():
        if time.monotonic() >= deadline:
            raise TimeoutError("Missing first replacement Watch reading")
        time.sleep(0.25)
    elapsed = (source.stat().st_mtime_ns - ready) // 1_000_000
    print("First replacement Watch publication ms relative to readiness", elapsed)
    assert elapsed <= 75_000
    # Require the original reader to see it. Never retry a failed mount
    # or a malformed reading. Capacity is checked after the regular sample.
    value = json.loads(run("docker", "exec", ident, "cat", "/health/watch.json", timeout=10))
    assert type(value["checkedAt"]) is int and value["checkedAt"] <= time.time_ns() // 1_000_000


def exercise(child, reader, cluster, root, project, container, token, host, baseline):
    """Keep the original independent readers running during both replacements."""
    readers = observe.processes(project + "-observers")
    assert set(readers) == {"pools-observer", "watch-observer"}
    task = root
    for ordinal, code in enumerate((81, 82)):
        previous = task
        before_hold = held(cluster)
        with reader.continuous(code):
            task, project, container, token = replacement(
                child, reader, cluster, root, previous, project, container, token, ordinal, code)
        # Wait for a scheduled inventory probe and a later regular minute.
        # The held account must still be absent from the healthy set.
        since = time.time_ns() // 1_000_000
        sweep = (since - 35_000) // 60_000 * 60_000 + 95_000
        deadline = time.monotonic() + 150
        first_watch(root, task, readers["watch-observer"]["Id"])
        while time.monotonic() < deadline:
            capture = sampling.capture(sampling.status(reader.release, task), since=sweep + 21_000)
            if capture is not None and capture[0] >= sweep + 21_000:
                database.check_routes(task, capture[0], held=True)
                break
            time.sleep(3)
        else:
            raise TimeoutError("No regular capture after automatic replacement")
        for name, leaf in (("pools", "audit"), ("pools", "usage"), ("watch", "watch")):
            ident = readers[name + "-observer"]["Id"]
            print("Checking replacement reader", leaf, "generation", token)
            # Watch evaluates separately from the sampler. Give it a full
            # tick to observe the new capture, then require a healthy report.
            until = time.monotonic() + 105
            while True:
                value = json.loads(run("docker", "exec", ident, "cat", "/health/" + leaf + ".json", timeout=10))
                assert type(value["checkedAt"]) is int
                if name != "watch" or value["checkedAt"] >= capture[0]:
                    break
                assert time.monotonic() < until
                time.sleep(2)
            now = time.time_ns() // 1_000_000
            assert since <= value["checkedAt"] <= now
            if leaf == "usage":
                assert now - value["checkedAt"] <= 90_000 and value["expiredPending"] is False
            else:
                assert observe.alarm(value, name == "watch", now) == "ok"
                if name == "watch":
                    assert "sampling" not in value and "mode" not in value
        assert held(cluster) == before_hold
        trace_checks.verify(project, cluster, host, reader, declared=True, baseline=baseline, ordinal=ordinal + 1)
    print("Both original readers saw the replacements. Journal hold retained. Two launches, zero failed starts.")
    return task, project, token
