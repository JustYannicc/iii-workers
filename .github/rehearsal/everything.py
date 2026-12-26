"""One pool with the supervised Gateway, console, provisioning port and Slack, on both releases of a pair."""
import hashlib
import json
import os
import subprocess
import sys
import time

import console_browser
import database
import fixtures
import host_observer
import inside
import inside_calls
import inside_panels
import inside_provisioning
import inside_replacements
import observe
import routes
import sampling
import slack_delivery
from build import run
from cases import case, finish, open_front, wait_ready

OPTIONS = ("--console", "--provisioning", "--slack")
PORTS = {"8317/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18317"}],
         "39875/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18375"}], **inside_provisioning.PUBLISHED}


APPS = ("access", "ledger", "watch", "pools", "gateway")
SOURCES = tuple(f"workers/{name}/src" for name in APPS)


def packed(work, number):
    """The one file each worker image takes over unchanged from the stage."""
    return {name: hashlib.sha256((work / f"stage-{number}" / name / "dist/index.js").read_bytes()).hexdigest()
            for name in APPS}


def inventory(stage):
    return {str(path.relative_to(stage)): path.stat().st_size
            for path in sorted(stage.rglob("*")) if path.is_file() and not path.is_symlink()}


def different(work, one, two):
    """Both ends must differ in source. A new bundler or runtime revision alone changes every file and image."""
    assert one["stage"] != two["stage"]
    changed = [name for name in run("git", "diff", "--name-only", one["commit"], two["commit"], "--",
                                    *SOURCES).splitlines()]
    print("Worker source files that differ between the releases", len(changed), "in",
          sorted({name.split("/")[1] for name in changed}))
    assert changed, "The two releases hold the same worker source"
    old, new = packed(work, 1), packed(work, 2)
    print("Packed workers that differ", [name for name in APPS if old[name] != new[name]])
    assert any(old[name] != new[name] for name in {path.split("/")[1] for path in changed})


def stage_files(work):
    """Names and sizes only, for a person to compare."""
    old, new = inventory(work / "stage-1"), inventory(work / "stage-2")
    print("Stage files", len(old), "and", len(new), "bytes", sum(old.values()), "and", sum(new.values()))
    for name in sorted(old.keys() | new.keys()):
        before, after = old.get(name), new.get(name)
        if before is None or after is None:
            print("STAGE", "added" if before is None else "gone", name, after if before is None else before)
        elif before != after:
            print("STAGE size", name, before, after)


def options_known(release):
    result = subprocess.run([sys.executable, "-IBS", "managed/installed.py", "start", "--help"], cwd=release,
                            capture_output=True, text=True, timeout=30, check=True)
    assert all(option in result.stdout for option in OPTIONS), "A release does not know every option"


def running(work, project, images, revision):
    """What really runs. An upgrade that did nothing would show the earlier images and revision."""
    members = observe.processes(project)
    assert set(members) == {*observe.IDENTITIES, "gateway"}
    for role, row in members.items():
        assert row["Config"]["Image"] == images[role] and row["State"]["Running"] and not row["RestartCount"]
        assert row["Image"] == run("docker", "image", "inspect", "-f", "{{.Id}}", images[role])
    assert run("docker", "exec", members["engine"]["Id"], "cat", "/etc/runtime-revision") == str(revision)
    # The image digest follows the runtime revision too. The worker's own file says which code runs.
    wanted = packed(work, revision)
    for role in APPS:
        found = run("docker", "exec", members[role]["Id"], "sha256sum", "/opt/pool/worker/dist/index.js").split()[0]
        assert found == wanted[role], "A container holds another release's worker"
    print("All seven services run the images of release", revision, "and all five workers its packed code")


def prepare_slack(host):
    path = host / "inputs/watch.json"
    config = json.loads(path.read_bytes())
    config["delivery"] = {
        "functionId": "slack::chat::post-message", "channel": slack_delivery.CHANNEL, "owner": "Operations",
        "signInUrl": "https://example.org/sign-in", "runbookUrl": "https://example.org/runbook",
        "providers": ["codex"],
    }
    path.write_text(json.dumps(config) + "\n")
    slack = slack_delivery.Slack(host)
    slack.folder.mkdir(mode=0o700)
    os.chown(slack.folder, 10001, -1)
    slack.token(slack_delivery.TOKEN)
    return slack


def odd_readings(host, cluster, child, task, token):
    """One account answers with a late reset, then with an impossible one. The pool serves through both."""
    switch = host / "engine/state/odd-a2"
    key = inside_calls.signed_in_key(host)
    try:
        for kind in ("late", "impossible"):
            switch.write_text(kind)
            switch.chmod(0o444)
            served = host / "engine/state/odd-sent"
            served.unlink(missing_ok=True)
            end = time.monotonic() + 200
            while not (served.is_file() and served.read_text() == kind):
                assert child.poll() is None and time.monotonic() < end, "The proxy never read the odd answer"
                time.sleep(1)
            # Leave Gateway time to read the proxy's next inventory.
            time.sleep(10)
            for _ in range(3):
                inside_calls.model_turn(host, cluster, key)
            assert child.poll() is None and int((task / "ready").read_text()) == token
            print("Three turns served while one account reported", kind, "reset")
    finally:
        switch.unlink(missing_ok=True)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    try:
        rehearse(work, host, tasks, install, node_trust, supervise)
    finally:
        console_browser.remove()


def rehearse(work, host, tasks, install, node_trust, supervise):
    slack_delivery.check_clock()
    ca = work / "ca"
    node_trust(host, ca)
    one, two = json.loads((work / "approved.json").read_bytes())
    different(work, one, two)
    stage_files(work)
    original = install(work, host, one, 1, 1)
    candidate = install(work, host, two, 2, 2)
    for release in (original, candidate):
        options_known(release.directory)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in original.images}))
    with database.provision(host, original.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, original.directory, task, "--snapshot-only") as (child, log):
            project, token = wait_ready(child, task, log)
            writer = observe.verify(project, original.images, task, 1, host / "engine", False)
            sampling.bootstrap(host, original.directory, project, task, writer)
            check(project, original.images, directory_only=True)
        slack = prepare_slack(host)
        connector = inside_provisioning.Connector(host)
        state = {"token": token}
        failures = []

        def answers(name, release, revision, task, root, project):
            """What every pool with everything on has to do. No answer waits for another."""
            def step(what):
                return case(failures, f"{name}: {what}")

            with step("images and revision"):
                running(work, project, release.images, revision)
            with step("published ports"):
                inside_provisioning.ports(project, PORTS)
            with step("provisioning port and leaver"):
                connector.boundaries()
                inside_provisioning.leaver(host, cluster, connector)
            with step("Slack beside the engine"):
                shape = slack_delivery.engine_shape(project)
                assert shape["slack"] and "slack" in shape["processes"]
            with step("captures and panels through the console port"):
                inside_panels.history(host, release.directory, task, cluster, root)
                inside_panels.reads(project, cluster, console=True)

        def digest(name, child):
            with case(failures, f"{name}: one weekly digest"):
                slack.wait(lambda rows: any(row["kind"] == "digest" for row in rows), 330, child)
                assert [row["kind"] for row in slack.posts()].count("digest") == 1

        def phase(name, release, revision, *, previous=None, full=False):
            root = task = tasks / name.replace(" ", "-")
            with case(failures, name, release=release.directory), \
                    supervise(host, release.directory, task, "--sampling-inputs", supervised_front=True, console=True,
                              provisioning=True, slack=True, previous=previous) as (child, log):
                project, token = wait_ready(child, task, log)
                assert token > state["token"]
                state["token"] = token
                open_front(project, child, token, console=True, provisioning=True)
                answers(name, release, revision, task, root, project)
                digest(name, child)
                if full:
                    task, project, token = replaced(name, release, child, task, project, token)
                    state["token"] = token
                    answers(name + ", replaced", release, revision, task, root, project)
                    with case(failures, name + ": odd reading and late reset"):
                        odd_readings(host, cluster, child, task, token)
                    with case(failures, name + ": a new incident reaches Slack"):
                        incident(child)
                    with case(failures, name + ": no token anywhere"):
                        slack_delivery.confidential(host, tasks, project)
                    digest(name + ", replaced", child)

        def replaced(name, release, child, task, project, token):
            """A forced replacement. What follows needs it, the browser tab beside it does not."""
            reader = host_observer.HostObserver(release.directory)

            def serve(task, project, token):
                assert inside.wait_front(child, token)["available"]
                return inside_calls.exercise(host, cluster)

            tab = page = None
            with case(failures, name + ": console page"):
                console_browser.start(release.directory)
                tab = console_browser.tab(host)
                page = tab.__enter__()
                page.ask("panels")
                page.ask("mark")
            inside_replacements.active_generation(reader, task, project, token, 0, serve)
            following = inside_replacements.replacement(
                child, reader, cluster, task, project, token, 0, 81, serve)
            print("Forced replacement serves generation", following[2])
            with case(failures, name + ": the same tab after the replacement"):
                assert page is not None, "The page never opened"
                page.ask("fresh")
                page.ask("panels")
                tab.__exit__(None, None, None)
            console_browser.remove()
            return following

        def incident(child):
            # The replacement's own gap can open incidents. Let them close first.
            slack.wait(lambda rows: not slack_delivery.open_incidents(cluster) and all(
                told[-1] == "recovered" for told in slack_delivery.actions(rows).values()), 420, child)
            before = set(slack_delivery.actions(slack.posts()))
            with slack_delivery.without_readings(cluster):
                slack.wait(lambda rows: set(slack_delivery.actions(rows)) - before, 300, child)

        phase("first start", original, 1)
        phase("started again", original, 1)
        phase("upgraded", candidate, 2, previous=one, full=True)
        rolled = install(work, host, one, 1, 3)
        assert rolled.images == original.images
        phase("rolled back", rolled, 1)
    finish(failures)
