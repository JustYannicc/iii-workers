"""Opt-in managed Gateway exercise on a disposable host."""
import json
import time
import traceback
from contextlib import contextmanager
from pathlib import Path

import database
import fixtures
import gateway_cases
import gateway_runtime as runtime
import observe
import routes
import sampling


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


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    failures = []
    ca = work / "ca"
    node_trust(host, ca)
    one, two = json.loads((work / "approved.json").read_bytes())
    original = install(work, host, one, 1, 1)
    first = original.images
    earlier = declared(original.directory, one, 1)
    candidate = install(work, host, two, 2, 2)
    images = candidate.images
    assert declared(candidate.directory, two, 2)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in first}))
    with database.provision(host, original.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        with runtime.manager(host, images) as (engine, target, reads):
            empty = host / "empty"
            empty.mkdir()
            with runtime.door(images["gateway"], directory=empty):
                runtime.wait_ready(False)
                runtime.unavailable()
                print("Gateway started first, live with no writer and no handover")
            initial = tasks / "initial"
            with supervise(host, original.directory, initial, "--snapshot-only") as (child, log):
                project, previous = wait_ready(child, initial, log)
                writer = observe.verify(project, first, initial, 1, host / "engine", False)
                sampling.bootstrap(host, original.directory, project, initial, writer)
                check(project, first, directory_only=True)
                if earlier:
                    target.write_text(runtime.engine_id(project))
                    with runtime.bridge(target), runtime.door(first["gateway"], project):
                        runtime.wait_ready(True)
                        assert runtime.request("/access/v1/device/start", b"{}", gateway_cases.headers())[0] == 200
            upgrade = tasks / "upgrade"
            with supervise(host, candidate.directory, upgrade, "--sampling-inputs", previous=one) as (child, log):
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
                sample(candidate.directory, upgrade, now())
                with observe_case(failures, "writer exchanges"), gateway_cases.instrumented(images, project) as wire:
                    gateway_cases.controls(host, wire, cluster, lambda name: observe_case(failures, name))
                with observe_case(failures, "CLI failures"), gateway_cases.instrumented(images, project) as wire:
                    gateway_cases.failures(host, wire)
                sample(candidate.directory, upgrade, now())
                with observe_case(failures, "status and panels"):
                    runtime.direct(images, project, engine, target)
                check(project, images)
                database.compete(upgrade)
                assert child.poll() is None and int((upgrade / "ready").read_text()) == token
                print("Gateway stopped, same generation still serves direct identity and administrator peers")
            rollback = install(work, host, one, 1, 3)
            assert rollback.images == first and declared(rollback.directory, one, 1) == earlier
            task = tasks / "rollback"
            with supervise(host, rollback.directory, task, "--sampling-inputs") as (child, log):
                project, rolled = wait_ready(child, task, log)
                assert rolled > token
                observe.verify(project, first, task, 1, host / "engine", True)
                check(project, first)
                sample(rollback.directory, task, now())
                print("Earlier archive served socket peers and sampled after rollback")
    if failures:
        print("Incomplete Gateway exercises", ", ".join(failures))
        raise AssertionError
