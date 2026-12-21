"""Exercise autonomous replacements on the disposable installed Linux release."""
from contextlib import contextmanager, ExitStack
import json
import os
from pathlib import Path
import signal
import subprocess
import time

import database
import observe
import sampling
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


def resume(fd):
    try:
        signal.pidfd_send_signal(fd, signal.SIGCONT)
    except ProcessLookupError:
        pass


@contextmanager
def pause_database(cluster):
    # Stop only this fixture's postmaster and its own children. Keep the
    # process descriptors until resumed, even on an assertion failure.
    assert cluster.started and os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"
    parent = int((cluster.data / "postmaster.pid").read_text().splitlines()[0])
    with ExitStack() as cleanup:
        def suspend(pid):
            fd = os.pidfd_open(pid)
            cleanup.callback(os.close, fd)
            proc = Path("/proc") / str(pid)
            assert (proc / "exe").resolve(strict=True) == database.PG_BIN / "postgres"
            assert (proc / "cwd").resolve(strict=True) == cluster.data
            cleanup.callback(resume, fd)
            signal.pidfd_send_signal(fd, signal.SIGSTOP)
            deadline = time.monotonic() + 2
            while (proc / "stat").read_text().rsplit(")", 1)[1].split()[0] != "T":
                assert time.monotonic() < deadline
                time.sleep(0.01)

        suspend(parent)
        children = Path(f"/proc/{parent}/task/{parent}/children").read_text().split()
        assert children
        for child in children:
            try:
                suspend(int(child))
            except (FileNotFoundError, ProcessLookupError):
                continue
        until = time.monotonic() + 28
        yield
        time.sleep(max(0, until - time.monotonic()))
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


def exercise(child, reader, cluster, root, project, container, token):
    """Keep the original independent readers running during both replacements."""
    readers = observe.processes(project + "-observers")
    assert set(readers) == {"pools-observer", "watch-observer"}
    task = root
    for ordinal, code in enumerate((81, 82)):
        previous = task
        task, project, container, token = replacement(
            child, reader, cluster, root, previous, project, container, token, ordinal, code)
        # Wait for a scheduled inventory probe and a later regular minute.
        # The held account must still be absent from the healthy set.
        since = time.time_ns() // 1_000_000
        sweep = (since - 35_000) // 60_000 * 60_000 + 95_000
        deadline = time.monotonic() + 150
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
            value = json.loads(run("docker", "exec", ident, "cat", "/health/" + leaf + ".json"))
            assert since <= value["checkedAt"] <= time.time_ns() // 1_000_000
    print("Both original readers saw the replacements. Journal hold retained. Two launches, zero failed starts.")
    return task, project, token
