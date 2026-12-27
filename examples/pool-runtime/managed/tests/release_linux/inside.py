"""Run the installed ordinary Gateway on the actual pool engine and writer socket."""
from contextlib import nullcontext
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import time

from build import run
import database
import fixtures
import gateway
import host_observer
import observe
import routes
import sampling
import trace_checks

HISTORY = host_observer.OPERATOR / "front.json"


def snapshot(token):
    if HISTORY.is_file():
        value = json.loads(HISTORY.read_bytes())
        if value["generation"] == token:
            return value
    return None


def wait_front(child, token, *, phase="serving"):
    end = time.monotonic() + 95
    while time.monotonic() < end:
        assert child.poll() is None
        state = snapshot(token)
        if state:
            last = state["history"][-1]["phase"]
            if last == phase:
                return state
            if last in ("retired", "blocked"):
                print("Gateway stopped early", state["firstAlarm"], last)
                break
        time.sleep(0.1)
    raise AssertionError("No expected Gateway state")


def reachable(address, port):
    with socket.socket() as probe:
        probe.settimeout(1)
        return probe.connect_ex((address, port)) == 0


def private_only(project, child, token, *, console=False, provisioning=False):
    wait_front(child, token, phase="awaiting_configuration")
    members = observe.processes(project)
    assert set(members) == {*observe.IDENTITIES, "gateway"}
    engine = members["engine"]
    published = {"8317/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18317"}]}
    if console:
        published["39875/tcp"] = [{"HostIp": "127.0.0.1", "HostPort": "18375"}]
    if provisioning:
        published["39872/tcp"] = [{"HostIp": "127.0.0.1", "HostPort": "18372"}]
    assert engine["HostConfig"]["PortBindings"] == published
    assert reachable("127.0.0.1", 18375) is console
    for network in engine["NetworkSettings"]["Networks"].values():
        for address in ("127.0.0.1", network["IPAddress"]):
            for port in (39869, 39874, *(() if console else (39875,))):
                assert not reachable(address, port)
    probe = "fetch('http://127.0.0.1:8317/readyz').then(async r=>console.log(r.status,(await r.json()).ready))"
    end = time.monotonic() + 60
    while True:
        assert child.poll() is None and time.monotonic() < end
        result = subprocess.run(["docker", "exec", members["gateway"]["Id"], "node", "-e", probe],
                                capture_output=True, timeout=5)
        if result.returncode == 0 and result.stdout.strip() == b"200 true":
            break
        time.sleep(0.5)
    config = trace_checks.call(engine["Id"], "configuration::get", {"id": "gateway", "raw": True})
    assert config["id"] == "gateway" and config["value"]["listen"] == "127.0.0.1:8317"
    # Docker's userland proxy can accept a TCP connection and immediately reset it.
    connection = http.client.HTTPConnection("127.0.0.1", 18317, timeout=2)
    try:
        connection.request("GET", "/readyz")
        connection.getresponse()
    except (ConnectionError, http.client.RemoteDisconnected):
        pass
    else:
        raise AssertionError("Default listener answered outside the task")
    finally:
        connection.close()
    assert not snapshot(token)["available"]
    print("Private readiness passed. Default Gateway and both trusted managers unreachable from host.")
    value = {**config["value"], "listen": "0.0.0.0:8317"}
    trace_checks.call(engine["Id"], "configuration::set", {"id": "gateway", "value": value, "flush": True})
    assert trace_checks.call(engine["Id"], "configuration::get", {"id": "gateway", "raw": True})["value"] == value
    assert wait_front(child, token)["available"]
    print("Verified loopback publication after explicit configuration on the pool engine")


def front_loss(reader, child, task, project, token):
    initial = reader._read()
    members = observe.processes(project)
    run("docker", "kill", members["gateway"]["Id"])
    history = wait_front(child, token, phase="retired")
    assert history["firstAlarm"] == "evidence_lost" and not history["available"]
    active = observe.processes(project)
    assert set(active) == set(observe.IDENTITIES)
    assert all(row["Id"] == members[role]["Id"] and row["State"]["Running"] for role, row in active.items())
    assert int((task / "ready").read_text()) == token and child.poll() is None
    assert trace_checks.call(active["engine"]["Id"], "pools::status", {}) == {"protocol": 1, "ready": True}
    current = reader._read()
    for key in ("runSequence", "launchOrdinal", "launches", "recovered", "generation"):
        assert current[key] == initial[key]
    print("Gateway loss alarmed and detached with the same healthy writer and no launch")


def stop_phases(host, candidate, tasks, supervise):
    for phase in ("before-create", "created", "started", "checking"):
        task = tasks / phase
        with supervise(host, candidate.directory, task, "--sampling-inputs",
                       supervised_front=True, stop_phase=phase) as (child, log):
            assert child.wait(timeout=450) == 0 and "Sending TERM at " + phase in log.read_text()
            project = log.read_text().splitlines()[0].split()[-1]
            assert not observe.containers(project)
            state = json.loads(HISTORY.read_bytes())
            assert state["history"][-1]["phase"] == "retired" and not state["available"]
            assert not run("docker", "volume", "ls", "-q", "--filter", "label=com.docker.compose.project=" + project)
            print("TERM at", phase, "retired the installed project and socket volumes")


def stalled(project, child, token):
    assert wait_front(child, token)["available"]
    gateway = observe.processes(project)["gateway"]
    init = gateway["State"]["Pid"]
    worker, = map(int, Path(f"/proc/{init}/task/{init}/children").read_text().split())
    fd = os.pidfd_open(worker)
    try:
        assert (Path(f"/proc/{worker}/exe").readlink().name == "node"
                and gateway["HostConfig"]["Init"] is True)
        signal.pidfd_send_signal(fd, signal.SIGSTOP)
        start = time.monotonic()
        child.terminate()
        assert child.wait(timeout=270) == 0
        assert time.monotonic() - start >= 5
        state = snapshot(token)
        assert any(entry["reason"] == "gateway_killed" for entry in state["history"])
        assert state["history"][-1]["phase"] == "retired" and not observe.containers(project)
        print("Gateway unable to handle TERM was killed and removed")
    finally:
        try:
            signal.pidfd_send_signal(fd, signal.SIGCONT)
        except ProcessLookupError:
            pass
        os.close(fd)


def scenarios(host, tasks, candidate, previous, cluster, supervise, wait_ready, rollback, check):
    import inside_calls
    import inside_panels
    import inside_replacements
    import inside_recovery

    release, images = candidate.directory, candidate.images
    reader = host_observer.HostObserver(release)
    failures = []

    def start(task, **options):
        return supervise(host, release, task, "--sampling-inputs", supervised_front=True, **options)

    def serve(task, project, token):
        assert wait_front(child, token)["available"]
        return inside_calls.exercise(host, cluster)

    task = tasks / "unprovisioned"
    with start(task, previous=previous) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        private_only(project, child, token)
        front_loss(reader, child, task, project, token)
    for pending in (False, True):
        case = "with tools read" if pending else "without panel reads"
        task = tasks / ("silent-tools" if pending else "silent")
        with gateway.observe_case(failures, "silent HTTP and upgrade on TERM " + case):
            with start(task) as (child, log):
                project, token = wait_ready(child, task, log, supervised_front=True)
                assert wait_front(child, token)["available"]
                with inside_panels.pending(project, cluster) if pending else nullcontext() as waiting:
                    clean = inside_calls.silent(host, cluster, project, child, waiting)
            events = snapshot(token)["history"]
            killed = any(entry["reason"] == "gateway_killed" for entry in events)
            print("Shutdown", case, "gateway_killed", killed)
            assert events[-1]["phase"] == "retired" and not killed and clean

    task = tasks / "recovery"
    with start(task) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        assert wait_front(child, token)["available"]
        with gateway.observe_case(failures, "Watch enrollment, policy and regular captures"):
            inside_panels.history(host, release, task, cluster)
        with gateway.observe_case(failures, "dashboard panel reads"):
            inside_panels.reads(project, cluster)
        with gateway.observe_case(failures, "database pause"):
            inside_recovery.pause(host, cluster, child, task, project, token, snapshot)
        with gateway.observe_case(failures, "Gateway reconnect"):
            inside_recovery.reconnect(host, child, task, project, token, snapshot)

    for code in (81, 82):
        task = tasks / f"replacement-{code}"
        with gateway.observe_case(failures, f"writer exit {code}"), start(task) as (child, log):
            project, token = wait_ready(child, task, log, supervised_front=True)
            inside_replacements.active_generation(reader, task, project, token, 0, serve)
            active, project, token = inside_replacements.replacement(
                child, reader, cluster, task, project, token, 0, code, serve)
            assert int((active / "ready").read_text()) == token
    with gateway.observe_case(failures, "startup stop phases"):
        stop_phases(host, candidate, tasks, supervise)
    task = tasks / "stalled"
    with gateway.observe_case(failures, "Gateway escalation"), start(task) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        stalled(project, child, token)
    original = rollback()
    task = tasks / "rollback"
    with supervise(host, original.directory, task, "--sampling-inputs") as (child, log):
        project, rolled = wait_ready(child, task, log)
        assert rolled > token
        observe.verify(project, original.images, task, 1, host / "engine", True)
        check(project, original.images, directory_only=True)
        print("Earlier six-service archive served after rollback")
    task = tasks / "blocked"
    with inside_replacements.refuse(host), start(task, expected_result=1, diagnose=False) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        inside_replacements.blocked(child, reader, cluster, task, project, token, serve)
    # Only this disposable runner owns these stopped containers. Leave host control blocked.
    members = observe.processes(project)
    assert set(members) == {*observe.IDENTITIES, "gateway"}
    assert all(row["State"]["Status"] == "exited" for row in members.values())
    run("docker", "rm", *(row["Id"] for row in members.values()))
    for suffix in ("managed-socket", "inbound", "outbound"):
        run("docker", "volume", "rm", project + "_" + suffix)
    if failures:
        print("Failed supervised scenarios", ", ".join(failures))
        raise AssertionError


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready, *, seeded=False, console=False,
             provisioning=False):
    ca = work / "ca"
    node_trust(host, ca)
    one, two = json.loads((work / "approved.json").read_bytes())
    original = install(work, host, one, 1, 1)
    candidate = install(work, host, two, 2, 2)
    assert gateway.declared(candidate.directory, two, 2)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in original.images}))

    def rollback():
        old = install(work, host, one, 1, 3)
        assert old.images == original.images
        return old

    with database.provision(host, original.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        if seeded:
            import seeded_weeks
            cutoff = seeded_weeks.configure(host)
        task = tasks / "initial"
        with supervise(host, original.directory, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, original.images, task, 1, host / "engine", False)
            sampling.bootstrap(host, original.directory, project, task, writer)
            check(project, original.images, directory_only=True, seeded=seeded)
        if seeded:
            seeded_weeks.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, cutoff)
            return
        if console:
            import inside_console
            inside_console.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, rollback)
            return
        if provisioning:
            import inside_provisioning
            inside_provisioning.exercise(host, tasks, candidate, one, cluster, supervise, wait_ready, rollback, check)
            return
        import provoke
        provoke.members(host, tasks, candidate, one, supervise, wait_ready)
