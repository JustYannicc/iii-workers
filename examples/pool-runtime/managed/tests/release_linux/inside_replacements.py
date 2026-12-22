"""Rehearse real supervised Gateway handovers on the disposable Linux host."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import time

import database
import observe
import replacements
from build import run
from managed.restart_stop import finished_ns

CONTROL = replacements.CONTROL
FRONT_HISTORY = Path("/var/lib/managed-pool/operator/front.json")
VOLUMES = ("managed-socket", "inbound", "outbound")
GATEWAY_SERVICES = {*observe.IDENTITIES, "gateway"}
IDENTIFIER = re.compile(r"[0-9a-f]{64}")


def container(ident):
    assert isinstance(ident, str) and IDENTIFIER.fullmatch(ident)
    rows = json.loads(run("docker", "inspect", "--type", "container", ident))
    assert len(rows) == 1 and rows[0]["Id"] == ident
    return rows[0]


def present(ident):
    ids = run("docker", "ps", "-aq", "--no-trunc", "--filter", "id=" + ident).splitlines()
    assert len(ids) <= 1 and all(value == ident for value in ids)
    return bool(ids)


def volume_present(name):
    names = run("docker", "volume", "ls", "-q", "--filter", "name=^" + name + "$").splitlines()
    assert names in ([], [name])
    return bool(names)


def published(reader, token, ordinal):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        value = reader._read()
        if (value["lifecycle"] == "active" and value["launchOrdinal"] == ordinal
                and value.get("generation") == token):
            return value
        time.sleep(0.1)
    raise TimeoutError("Host reader did not publish the ready writer")


def active_generation(reader, task, project, token, ordinal, serve):
    ready = task / "ready"
    assert ready.is_file() and int(ready.read_text().strip()) == token
    ready_at = ready.stat().st_mtime_ns
    published(reader, token, ordinal)
    first_served_at = serve(task, project, token)
    assert type(first_served_at) is int and first_served_at >= ready_at

    members = observe.processes(project)
    assert set(members) == GATEWAY_SERVICES and len(observe.containers(project)) == 7
    assert all(row["State"]["Running"] and not row["RestartCount"] for row in members.values())
    gateway = members["gateway"]
    gateway_id = gateway["Id"]
    assert IDENTIFIER.fullmatch(gateway_id)
    assert gateway["Config"]["Labels"]["com.docker.compose.project"] == project
    assert gateway["Config"]["Labels"]["com.docker.compose.service"] == "gateway"
    assert gateway["HostConfig"]["NetworkMode"] == "container:" + members["engine"]["Id"]
    socket_mounts = [mount for mount in gateway["Mounts"]
                     if mount["Type"] == "volume" and mount["Destination"] == "/run/managed"]
    assert len(socket_mounts) == 1
    assert socket_mounts[0]["Name"] == project + "_managed-socket" and not socket_mounts[0]["RW"]
    print("Writer ready to first Gateway turn ms", token, (first_served_at - ready_at) // 1_000_000)
    return members, ready_at, first_served_at


def old_project_gone(project, ids):
    ids_gone = all(not present(ident) for ident in ids)
    volumes_gone = all(not volume_present(project + "_" + name) for name in VOLUMES)
    return ids_gone, volumes_gone


def replacement(child, reader, cluster, root, task, project, token, ordinal, code, serve):
    old = published(reader, token, ordinal)
    sequence = old["runSequence"]
    assert old["lifecycle"] == "active" and old["generation"] == token
    assert old["launchOrdinal"] == ordinal
    assert not root.with_name(f"{root.name}.restart-{ordinal + 1}").exists()
    before = replacements.held(cluster)

    members = observe.processes(project)
    assert set(members) == GATEWAY_SERVICES
    old_ids = {row["Id"] for row in members.values()}
    assert len(old_ids) == 7
    old_volumes = [project + "_" + name for name in VOLUMES]
    assert all(volume_present(name) for name in old_volumes)
    writer_id = members["pools"]["Id"]
    sibling = root.with_name(f"{root.name}.restart-{ordinal + 1}")
    fault = replacements.reject_renewal(cluster, token) if code == 81 else replacements.pause_database(cluster)

    with reader.continuous(code):
        with fault:
            exit_at = replacements.writer_exit(writer_id, code, root, token, sequence, ordinal)
        assert child.poll() is None
        replacements.contender(child, reader.release, root.with_name(f"{root.name}.contender-{ordinal}"))

        deadline = time.monotonic() + 260
        ready = sibling / "ready"
        successor = None
        ids_gone_at = None
        volumes_gone_at = None
        while time.monotonic() < deadline:
            assert child.poll() is None
            ids_gone, volumes_gone = old_project_gone(project, old_ids)
            if ids_gone and ids_gone_at is None:
                ids_gone_at = time.time_ns()
            if volumes_gone and volumes_gone_at is None:
                volumes_gone_at = time.time_ns()

            control = json.loads(CONTROL.read_bytes())
            assert control["runSequence"] == sequence and control["state"] == "active"
            if control["project"] != project:
                assert control["launchOrdinal"] == ordinal + 1
                assert ids_gone_at is not None and volumes_gone_at is not None
                assert not observe.containers(project)
                assert time.time_ns() >= exit_at + 30_000_000_000
                assert not (task / "ready").exists() and not (task / "owner").exists()
                assert not (task / "inventory").exists()
                assert not list(task.glob("*.dsn")) and not list(task.glob("*.key"))
                successor = control["project"]
                if observe.containers(successor):
                    assert ids_gone and volumes_gone
                if ready.is_file() and ready.read_text().strip():
                    assert int(ready.read_text()) == token + 1
                    break
            else:
                assert control["launchOrdinal"] == ordinal
            time.sleep(0.25)
        else:
            raise TimeoutError("No ready supervised Gateway replacement")

        ready_at = ready.stat().st_mtime_ns
        next_members, _, first_served_at = active_generation(reader, sibling, successor, token + 1,
                                                               ordinal + 1, serve)
        assert next_members["gateway"]["Id"] not in old_ids
        assert all(not present(ident) for ident in old_ids)
        assert all(not volume_present(name) for name in old_volumes)
        created = min(finished_ns(row["Created"].encode("ascii")) for row in next_members.values())
        assert created >= max(ids_gone_at, volumes_gone_at, exit_at + 30_000_000_000)
        current = reader._read()
        assert current["runSequence"] == sequence and current["launchOrdinal"] == ordinal + 1
        assert current["generation"] == token + 1 and current["lifecycle"] == "active"
        assert current["recovered"] == old["recovered"] + 1 and current["launches"] == ordinal + 1
        events = [row for row in current["history"] if row["priorGeneration"] == token]
        assert any(row["state"] == "restart_waiting" for row in events)
        assert [row["state"] for row in events[-2:]] == ["restart_starting", "restart_recovered"]
        assert events[-1]["trigger"] == ("own_expired" if code == 81 else "freshness_deadline_declared")
        assert events[-1]["exitCode"] == code
        assert replacements.held(cluster) == before
        database.compete(sibling)
        print("Writer exit", code, "to ready ms", (ready_at - exit_at) // 1_000_000,
              "ready to first served ms", (first_served_at - ready_at) // 1_000_000,
              "old IDs and socket volumes gone before reuse")

    return sibling, successor, token + 1


def exercise(child, reader, cluster, task, project, token, serve):
    """Run both real writer exits and serve each of the three generations."""
    initial = published(reader, token, 0)
    assert initial["lifecycle"] == "active" and initial["launchOrdinal"] == 0
    assert initial["generation"] == token
    active_generation(reader, task, project, token, 0, serve)
    root = task
    for ordinal, code in enumerate((81, 82)):
        task, project, token = replacement(
            child, reader, cluster, root, task, project, token, ordinal, code, serve)
    return task, project, token


@contextmanager
def refuse(host):
    """Refuse one exact Gateway rm; execute all other Docker commands normally."""
    directory = Path(host) / "inside-replacements-refusal"
    directory.mkdir(mode=0o700)
    docker = shutil.which("docker")
    assert docker and Path(docker).is_absolute()
    docker = str(Path(docker).resolve())
    target = directory / "gateway-id"
    wrapper = directory / "bin"
    wrapper.mkdir(mode=0o700)
    script = wrapper / "docker"
    script.write_text(
        "#!/usr/bin/env python3\n"
        "import os, sys\n"
        f"REAL = {json.dumps(docker)}\n"
        f"TARGET = {json.dumps(str(target))}\n"
        "try:\n"
        "    ident = open(TARGET, encoding='ascii').read().strip()\n"
        "except OSError:\n"
        "    ident = ''\n"
        "if ident and sys.argv[1:] == ['rm', ident]:\n"
        "    with open(TARGET + '.seen', 'w', encoding='ascii') as marker:\n"
        "        marker.write(ident + '\\n')\n"
        "    sys.stderr.write('Gateway removal refused by rehearsal seam\\n')\n"
        "    raise SystemExit(1)\n"
        "os.execv(REAL, [REAL, *sys.argv[1:]])\n",
        encoding="ascii",
    )
    script.chmod(0o700)
    previous_path = os.environ.get("PATH")
    previous_target = os.environ.get("INSIDE_REPLACEMENTS_REFUSE_FILE")
    os.environ["PATH"] = str(wrapper) + os.pathsep + (previous_path or "")
    os.environ["INSIDE_REPLACEMENTS_REFUSE_FILE"] = str(target)
    try:
        yield
    finally:
        if previous_path is None:
            os.environ.pop("PATH", None)
        else:
            os.environ["PATH"] = previous_path
        if previous_target is None:
            os.environ.pop("INSIDE_REPLACEMENTS_REFUSE_FILE", None)
        else:
            os.environ["INSIDE_REPLACEMENTS_REFUSE_FILE"] = previous_target
        shutil.rmtree(directory, ignore_errors=True)


def blocked(child, reader, cluster, task, project, token, serve):
    """Refuse Gateway removal after exit 81 and prove its socket hold blocks reuse."""
    initial = published(reader, token, 0)
    assert initial["lifecycle"] == "active" and initial["launchOrdinal"] == 0
    assert initial["generation"] == token
    sequence = initial["runSequence"]
    before = replacements.held(cluster)
    initial_recovered = initial["recovered"]
    members, _, _ = active_generation(reader, task, project, token, 0, serve)
    gateway_id = members["gateway"]["Id"]
    refusal_file = Path(os.environ["INSIDE_REPLACEMENTS_REFUSE_FILE"])
    assert not refusal_file.exists()
    refusal_file.write_text(gateway_id + "\n", encoding="ascii")

    with replacements.reject_renewal(cluster, token):
        replacements.writer_exit(members["pools"]["Id"], 81, task, token, sequence, 0)
    assert child.wait(timeout=260) == 1
    assert refusal_file.with_name(refusal_file.name + ".seen").read_text().strip() == gateway_id
    assert not (task / "ready").exists()
    assert not task.with_name(task.name + ".restart-1").exists()
    control = json.loads(CONTROL.read_bytes())
    assert (control["runSequence"], control["state"], control["project"]) == (sequence, "blocked", project)
    assert control["launchOrdinal"] == control["launches"] == 0
    assert control["recovered"] == initial_recovered
    host = reader.blocked(token)
    assert host["runSequence"] == sequence and host["launchOrdinal"] == 0
    assert host["recovered"] == initial_recovered

    gateway = container(gateway_id)
    assert gateway["State"]["Status"] == "exited" and gateway["State"]["Running"] is False
    assert gateway["State"]["Pid"] == 0
    volume = project + "_managed-socket"
    mounts = [mount for mount in gateway["Mounts"]
              if mount["Type"] == "volume" and mount["Name"] == volume]
    assert len(mounts) == 1 and mounts[0]["Destination"] == "/run/managed" and not mounts[0]["RW"]
    assert volume_present(volume)
    remaining = observe.processes(project)
    assert set(remaining) == GATEWAY_SERVICES
    assert remaining.get("gateway", {}).get("Id") == gateway_id
    assert all(not row["State"]["Running"] for row in remaining.values())
    assert remaining["pools"]["State"]["ExitCode"] == 81 and remaining["pools"]["State"]["Pid"] == 0

    history = json.loads(FRONT_HISTORY.read_bytes())
    assert (history["runSequence"], history["launchOrdinal"], history["generation"]) == (sequence, 0, token)
    assert history["available"] is False
    assert history["history"][-1]["phase"] == "blocked"
    assert history["history"][-1]["reason"] == "gateway_removal_unverified"
    assert replacements.held(cluster) == before
    print("Exit 81 Gateway removal refused; old Gateway and socket volume retained, no successor")
    return project
