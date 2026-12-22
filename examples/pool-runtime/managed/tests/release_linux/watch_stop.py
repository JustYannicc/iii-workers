"""Two installed releases, one fault per fresh disposable host."""
from contextlib import contextmanager
import json
import time

import database
import fixtures
import grace
import host_observer
import observe
import replacements
import routes
import sampling
from managed.host_schema import CAUSES, SERVICES
from service_events import print_stop_events


def polls(cluster):
    return int(cluster.admin("""
        SELECT coalesce(sum(calls), 0) FROM pg_stat_statements
        WHERE userid='pool_watch'::regrole AND query LIKE '%UPDATE watch_outbox SET status%'
    """))


@contextmanager
def long_pause(cluster, task, generation):
    # Delay the next renewal before it locks the lease. Watch continues
    # polling. A pause just after a normal grant leaves only five seconds
    # between the writer watchdog and Watch's ordinary silence timeout.
    cluster.admin("""
        CREATE FUNCTION public.slow_renewal() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(15); RETURN NULL; END $$;
        CREATE TRIGGER slow_renewal BEFORE UPDATE ON public.pool_leases
          FOR EACH STATEMENT EXECUTE FUNCTION public.slow_renewal();
    """, db="managed")
    start = polls(cluster)
    until = time.monotonic() + 17
    while time.monotonic() < until:
        current = json.loads((task / "pools-health/operator.json").read_bytes())
        assert current["generation"] == generation and not current["firstFault"]
        left = current["freshnessDeadlineAt"] - time.time_ns() // 1_000_000
        if 10_000 <= left <= 13_000:
            break
        time.sleep(0.1)
    else:
        raise TimeoutError("No delayed renewal")
    assert polls(cluster) > start
    print("Watch still polling, writer watchdog remaining ms", left)
    try:
        with grace.frozen(cluster) as frozen:
            yield
            time.sleep(max(0, 60 - (time.monotonic_ns() - frozen) / 1e9))
    finally:
        cluster.admin("""
            DROP TRIGGER slow_renewal ON public.pool_leases;
            DROP FUNCTION public.slow_renewal();
        """, db="managed")
    print("PostgreSQL resumed after ms", (time.monotonic_ns() - frozen) // 1_000_000)


def report(reader, sequence):
    value = reader._read(allow_terminal_history=True)
    assert value["runSequence"] == sequence
    for row in value["history"]:
        state, cause, service = row["state"], row["cause"], row["service"]
        if state in ("failure", "writer_exit") or state.startswith("restart_"):
            assert cause in CAUSES[state] and (service is None or service in SERVICES)
            print("Host event", state, cause, service, row["exitCode"])
    print("Launches", value["launches"], "recoveries", value["recovered"])
    return value


def stops(project, original, started, reader, sequence):
    deadline = time.monotonic() + 25
    while observe.containers(project) and time.monotonic() < deadline:
        time.sleep(0.25)
    rows = print_stop_events(original, started)
    report(reader, sequence)
    assert not observe.containers(project)
    by_name = {row["service"]: row for row in rows}
    for name, budget in (("ledger", 2000), ("access", 2000), ("engine", 8000)):
        peer = by_name[name]
        assert peer["exitCode"] == 0 and peer["forcedKillMs"] is None
        assert 0 <= peer["termToDieMs"] < budget
    return by_name["watch"]


def recovered(root, child, reader, sequence, generation, code, original):
    sibling = root.with_name(root.name + ".restart-1")
    ready = sibling / "ready"
    deadline = time.monotonic() + 260
    while time.monotonic() < deadline:
        if child.poll() is not None or (ready.exists() and ready.read_text().strip()):
            break
        time.sleep(0.25)
    value = report(reader, sequence)
    assert child.poll() is None and int(ready.read_text()) == generation + 1
    assert value["generation"] == generation + 1
    assert value["launchOrdinal"] == value["launches"] == value["recovered"] == 1
    events = [row for row in value["history"] if row["priorGeneration"] == generation]
    assert any(row["state"] == "restart_waiting" for row in events)
    assert [row["state"] for row in events[-2:]] == ["restart_starting", "restart_recovered"]
    assert events[-1]["trigger"] == ("own_expired" if code == 81 else "freshness_deadline_declared")
    assert events[-1]["exitCode"] == code
    active = observe.processes(json.loads(replacements.CONTROL.read_bytes())["project"])
    assert set(active) == set(original)
    assert all(row["State"]["Running"] and not row["RestartCount"]
               and row["Id"] not in original.values() for row in active.values())
    database.compete(sibling)
    print("Verified replacement after exit", code, "generation", generation + 1)


def scenario(host, release, images, revision, tasks, cluster, supervise, wait_ready, code):
    reader = host_observer.HostObserver(release)
    before = revision == 1
    bootstrap = tasks / "initial"
    with supervise(host, release, bootstrap, "--snapshot-only") as (child, log):
        project, first = wait_ready(child, bootstrap, log)
        writer = observe.verify(project, images, bootstrap, revision, host / "engine", False)
        previous = reader.active(first, None, observe.processes(project))
        sampling.bootstrap(host, release, project, bootstrap, writer)
    reader.terminal(first, previous)

    task = tasks / "sampled"
    with supervise(host, release, task, "--sampling-inputs", expected_result=int(before)) as (child, log):
        project, token = wait_ready(child, task, log)
        writer = observe.verify(project, images, task, revision, host / "engine", True)
        members = observe.processes(project)
        sequence = reader.active(token, previous, members)
        original = {name: row["Id"] for name, row in members.items()}
        assert len(set(original.values())) == len(observe.IDENTITIES) and original["pools"] == writer
        count = polls(cluster)
        sampling.verify_history(host, release, task, lambda at: database.check_routes(task, at))
        assert polls(cluster) > count
        print("Verified sampling and delivery polling, generation", token, "fault", code)
        started = time.time_ns()
        if code == 81:
            import watch_commit
            fault = watch_commit.stalled(cluster, token)
        else:
            fault = long_pause(cluster, task, token)
        with fault:
            replacements.writer_exit(writer, code, task, token, sequence, 0)
            watch = stops(project, original, started, reader, sequence)
        if before:
            assert child.wait(timeout=90) == 1
            value = reader.blocked(token)
            assert value["runSequence"] == sequence and value["launches"] == value["recovered"] == 0
            assert any(row["state"] == "restart_blocked" and row["cause"] == "shutdown_unverified"
                       for row in value["history"])
            assert any(row["state"] == "failure" and row["service"] == "watch"
                       and row["cause"] in ("stop_unverified", "service_exited") for row in value["history"])
            assert not task.with_name(task.name + ".restart-1").exists()
            print("Unverified Watch stop blocked replacement without a launch")
        else:
            assert watch["exitCode"] == 0 and watch["forcedKillMs"] is None
            assert 0 <= watch["termToDieMs"] < 9000
            recovered(task, child, reader, sequence, token, code, original)
    if not before:
        reader.terminal(token + 1, sequence)


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready, phase, code):
    ca = work / "ca"
    node_trust(host, ca)
    revision = 1 if phase == "before" else 2
    approval = json.loads((work / "approved.json").read_bytes())[revision - 1]
    installed = install(work, host, approval, revision, 1)
    assert installed.restart
    release = installed.directory
    images = installed.images
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        path = host / "inputs/watch.json"
        config = json.loads(path.read_bytes())
        config["delivery"] = {
            "functionId": "slack::chat::post-message", "channel": "CTEST", "owner": "Operations",
            "signInUrl": "https://example.org/sign-in", "runbookUrl": "https://example.org/runbook",
            "providers": ["codex"],
        }
        path.write_text(json.dumps(config) + "\n")
        scenario(host, release, images, revision, tasks, cluster, supervise, wait_ready, code)
