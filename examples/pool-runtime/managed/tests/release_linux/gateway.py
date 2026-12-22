"""Opt-in exercise on a disposable host. Leave the cleanup observation until last."""
import json
import shlex
import shutil
import time
import traceback
from contextlib import contextmanager
from pathlib import Path

import database
import fixtures
import gateway_cases
import gateway_runtime as runtime
import host_observer
import observe
import replacements
import routes
import sampling
from build import run


@contextmanager
def observe_case(failures, name):
    print("Starting", name)
    try:
        yield
    except Exception as error:
        failures.append(name)
        print("Failed", name, type(error).__name__)
        for frame, number in traceback.walk_tb(error.__traceback__):
            path = Path(frame.f_code.co_filename)
            if path.parent == runtime.HERE:
                print("Failed at", path.name, frame.f_code.co_name, number)


def declared(release, approval, revision):
    manifest = json.loads((release / "release.json").read_bytes())
    return observe.declared_feature(revision, "managed Gateway", manifest, "managedGateway", True,
                                    commit=approval["commit"])


def sample(release, task, since):
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        capture = sampling.capture(sampling.status(release, task), since=since)
        if capture and capture[0] >= since:
            print("Regular sample confirmed", capture[0])
            return capture[0]
        time.sleep(2)
    raise TimeoutError


def now():
    return time.time_ns() // 1_000_000


@contextmanager
def removal_diagnostic(host, project):
    # The installed supervisor suppresses stderr. Its trusted PATH already
    # starts with the fixture directory. Save only this one removal attempt.
    executable = shutil.which("docker")
    assert executable and Path(executable).is_absolute()
    docker = shlex.quote(executable)
    output = host / "removal.stderr"
    wrapper = host / "bin/docker"
    volume = shlex.quote(project + "_managed-socket")
    script = f"""#!/bin/sh
if [ "$#" -eq 3 ] && [ "$1" = volume ] && [ "$2" = rm ] && [ "$3" = {volume} ]; then
    exec {docker} "$@" 2>{shlex.quote(str(output))}
fi
exec {docker} "$@"
"""
    temporary = wrapper.with_suffix(".tmp")
    temporary.write_text(script)
    temporary.chmod(0o500)
    temporary.rename(wrapper)
    try:
        yield output
    finally:
        wrapper.unlink()


def confirm_removal_error(path, project, gateway):
    # A changed Docker message is never copied verbatim into CI.
    text = path.read_text().strip()
    volume = project + "_managed-socket"
    assert text == f"Error response from daemon: remove {volume}: volume is in use - [{gateway}]"
    print("Docker stderr", text.replace(volume, "<socket volume>").replace(gateway, "<Gateway container>"))


def after_removal(project, task, generation, release, gateway):
    assert gateway not in run("docker", "ps", "-aq", "--no-trunc").splitlines()
    previous = replacements.CONTROL.read_bytes()
    record = json.loads(previous)
    assert record["state"] == "blocked" and record["project"] == project
    assert record["launchOrdinal"] == record["launches"] == 0
    start = time.monotonic()
    print("Removed Gateway after terminal block at ms", now())
    while time.monotonic() - start < 45:
        assert replacements.CONTROL.read_bytes() == previous
        assert not (task / "ready").exists() and not task.with_name(task.name + ".restart-1").exists()
        time.sleep(1)
    assert replacements.CONTROL.read_bytes() == previous and not observe.containers(project)
    assert project + "_managed-socket" in run("docker", "volume", "ls", "-q").splitlines()
    terminal = host_observer.HostObserver(release).blocked(generation)
    assert terminal["runSequence"] == record["runSequence"] and terminal["launchOrdinal"] == 0
    print("No new start. Same terminal block and volume after Gateway removal, zero launches, elapsed ms",
          round((time.monotonic() - start) * 1000))


def attached(child, project, task, generation, release, cluster, gateway):
    volume = project + "_managed-socket"
    assert runtime.request("/readyz")[0] == 200
    since = time.monotonic()
    print("Injecting renewal failure at ms", now())
    with replacements.reject_renewal(cluster, generation):
        deadline = since + 95
        first = None
        while time.monotonic() < deadline:
            status = runtime.request("/readyz")[0]
            if status == 503 and first is None:
                first = time.monotonic()
                runtime.unavailable()
                print("Attached Gateway withdrew readiness after ms", round((first - since) * 1000))
            if child.poll() is not None:
                break
            time.sleep(1)
    assert child.poll() == 1
    value = host_observer.HostObserver(release).blocked(generation)
    assert not observe.containers(project)
    remaining = run("docker", "volume", "ls", "-q", "--filter", "label=com.docker.compose.project=" + project)
    assert volume in remaining.splitlines()
    assert value["launchOrdinal"] == 0 and value["launches"] == 0
    history = value["history"]
    assert all(row["launchOrdinal"] == row["launches"] == 0 for row in history)
    writer, = [row for row in history if row["state"] == "writer_exit"]
    assert writer["service"] == "pools" and writer["exitCode"] == 81 and writer["cause"] == "writer_fault"
    cleanup, = [row for row in history if row["state"] == "failure" and row["cause"] == "cleanup_failed"]
    terminal = history[-1]
    assert terminal["state"] == "terminal" and terminal["cause"] == "task_blocked" and terminal["needsPerson"]
    assert writer["eventSequence"] < cleanup["eventSequence"] < terminal["eventSequence"]
    print("Attached volume retained, host blocked, ordinal", value["launchOrdinal"],
          "task remains", task.exists(), "private files remain", (task / "owner").exists() or any(task.glob("*.dsn")))
    for row in value["history"]:
        print("Supervisor event", row["state"], row["cause"], "at ms", row["at"], "ordinal", row["launchOrdinal"])
    probe = ("import os; print(int(os.path.ismount('/run/managed')), "
             "int(os.path.exists('/run/managed/worker.sock')))")
    state = run("docker", "exec", gateway, "python3", "-IBS", "-c", probe)
    assert state in ("1 0", "1 1")
    print("Old mount present, socket path exists", state == "1 1")
    runtime.wait_ready(False)
    first = first or time.monotonic()
    for _ in range(12):
        assert runtime.request("/readyz")[0] == 503
        time.sleep(1)
    runtime.unavailable()
    print("Gateway stayed live, local text 503 Retry-After 5, unavailable for at least ms",
          round((time.monotonic() - first) * 1000))


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    failures = []
    ca = work / "ca"
    node_trust(host, ca)
    one, two = json.loads((work / "approved.json").read_bytes())
    original, first, _ = install(work, host, one, 1, 1)
    earlier = declared(original, one, 1)
    candidate, images, _ = install(work, host, two, 2, 2)
    assert declared(candidate, two, 2)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in first}))
    with database.provision(host, original, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        with runtime.manager(host, images) as (engine, target, reads):
            empty = host / "empty"
            empty.mkdir()
            with runtime.door(images["gateway"], directory=empty):
                runtime.wait_ready(False)
                runtime.unavailable()
                print("Gateway started first, live with no writer and no handover")
            initial = tasks / "initial"
            with supervise(host, original, initial, "--snapshot-only") as (child, log):
                project, previous = wait_ready(child, initial, log)
                writer = observe.verify(project, first, initial, 1, host / "engine", False)
                sampling.bootstrap(host, original, project, initial, writer)
                check(project, first, directory_only=True)
                if earlier:
                    target.write_text(runtime.engine_id(project))
                    with runtime.bridge(target), runtime.door(first["gateway"], project):
                        runtime.wait_ready(True)
                        assert runtime.request("/access/v1/device/start", b"{}", gateway_cases.headers())[0] == 200
            upgrade = tasks / "upgrade"
            with supervise(host, candidate, upgrade, "--sampling-inputs") as (child, log):
                project, token = wait_ready(child, upgrade, log)
                assert token > previous
                writer = observe.verify(project, images, upgrade, 2, host / "engine", True)
                with runtime.door(images["gateway"], project):
                    runtime.without_status(engine, project)
                    target.write_text(runtime.engine_id(project))
                    reads.enter_context(runtime.bridge(target))
                    runtime.wait_ready(True)
                    print("Same packaged Gateway ready only after the harness supplied fresh status")
                    with observe_case(failures, "direct CLI"):
                        sampling.observations(writer, "complete")
                        gateway_cases.direct_login(host, cluster)
                sample(candidate, upgrade, now())
                with observe_case(failures, "writer exchanges"), gateway_cases.instrumented(images, project) as wire:
                    gateway_cases.controls(host, wire, cluster, lambda name: observe_case(failures, name))
                with observe_case(failures, "CLI failures"), gateway_cases.instrumented(images, project) as wire:
                    gateway_cases.failures(host, wire)
                sample(candidate, upgrade, now())
                with observe_case(failures, "status and panels"):
                    runtime.direct(images, project, engine, target)
                check(project, images)
                database.compete(upgrade)
                assert child.poll() is None and int((upgrade / "ready").read_text()) == token
                print("Gateway stopped, same generation still serves direct identity and administrator peers")
            rollback, previous_images, _ = install(work, host, one, 1, 3)
            assert previous_images == first and declared(rollback, one, 1) == earlier
            task = tasks / "rollback"
            with supervise(host, rollback, task, "--sampling-inputs") as (child, log):
                project, rolled = wait_ready(child, task, log)
                assert rolled > token
                observe.verify(project, first, task, 1, host / "engine", True)
                check(project, first)
                sample(rollback, task, now())
                print("Earlier archive served socket peers and sampled after rollback")
            task = tasks / "attached"
            with supervise(host, candidate, task, "--sampling-inputs", expected_result=1) as (child, log):
                project, final = wait_ready(child, task, log)
                assert final > rolled
                observe.verify(project, images, task, 2, host / "engine", True)
                target.write_text(runtime.engine_id(project))
                with runtime.door(images["gateway"], project) as gateway:
                    runtime.wait_ready(True)
                    assert runtime.request("/access/v1/device/start", b"{}", gateway_cases.headers())[0] == 200
                    with removal_diagnostic(host, project) as diagnostic:
                        attached(child, project, task, final, candidate, cluster, gateway)
                after_removal(project, task, final, candidate, gateway)
                confirm_removal_error(diagnostic, project, gateway)
            # Never acknowledge the blocked host. Only disposable socket volumes remain.
            for suffix in ("managed-socket", "inbound", "outbound"):
                name = project + "_" + suffix
                if name in run("docker", "volume", "ls", "-q", "--filter",
                               "label=com.docker.compose.project=" + project).splitlines():
                    run("docker", "volume", "rm", name)
    if failures:
        print("Incomplete Gateway exercises", ", ".join(failures))
        raise AssertionError
