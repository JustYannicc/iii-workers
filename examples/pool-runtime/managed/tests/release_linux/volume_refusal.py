"""Keep a foreign socket mount across a real writer fault on the disposable host."""
from contextlib import contextmanager
import json
import time

from build import run
import host_observer
import observe
import replacements


@contextmanager
def holder(image, name):
    # No project label or worker process. The holder outlives the task.
    ident = run("docker", "run", "-d", "--pull", "never", "--network", "none",
                "--cap-drop", "ALL", "--read-only", "--security-opt", "no-new-privileges:true",
                "--mount", f"type=volume,source={name},target=/socket,readonly,volume-nocopy",
                "--entrypoint", "sleep", image, "infinity")
    try:
        row, = json.loads(run("docker", "inspect", ident))
        mount, = row["Mounts"]
        assert mount["Name"] == name and not mount["RW"]
        assert row["State"]["Running"] and not row["HostConfig"]["PortBindings"]
        yield ident
    finally:
        run("docker", "stop", "--time", "1", ident)
        run("docker", "rm", ident)


def exercise(host, release, previous, image, task, cluster, supervise, wait_ready):
    with supervise(host, release, task, "--sampling-inputs", expected_result=1, diagnose=False) as (child, log):
        project, generation = wait_ready(child, task, log)
        members = observe.processes(project)
        assert set(members) == set(observe.IDENTITIES)
        writer = members["pools"]["Id"]
        reader = host_observer.HostObserver(release)
        sequence = reader.active(generation, None, members)
        warning = "Unexpected socket volume holder."
        assert warning not in log.read_text()
        volume = project + "_managed-socket"
        with holder(image, volume) as ident:
            until = time.monotonic() + 15
            while warning not in log.read_text():
                assert time.monotonic() < until and child.poll() is None
                time.sleep(0.1)
            assert int((task / "ready").read_text()) == generation
            with replacements.reject_renewal(cluster, generation):
                replacements.writer_exit(writer, 81, task, generation, sequence, 0)
            assert child.wait(timeout=270) == 1
            assert not observe.containers(project) and not (task / "ready").exists()
            assert not task.with_name(task.name + ".restart-1").exists()
            assert (task / "owner").is_file() and (task / "writer.dsn").is_file()
            assert run("docker", "inspect", "-f", "{{.State.Running}}", ident) == "true"
            assert volume in run("docker", "volume", "ls", "-q").splitlines()
            for installed in (release, previous):
                value = host_observer.HostObserver(installed).blocked(generation)
                assert value["runSequence"] == sequence and value["launchOrdinal"] == value["launches"] == 0
                assert ident not in json.dumps(value) and ident not in log.read_text()
                events = value["history"]
                assert not any(row["state"].startswith("restart_") for row in events)
                assert [row["cause"] for row in events[-5:]] == [
                    "writer_fault", "cleaning_up", "host_not_empty", "cleanup_failed", "task_blocked"]
                assert events[-5]["exitCode"] == 81 and events[-1]["needsPerson"]
                assert events[-3]["stage"] == "cleanup"
                if installed == release:
                    assert events[-3]["volumeCause"] == "volume_attached"
                    assert "still attached" in events[-3]["explanation"]
        # The fixture owns these three volumes. Leave host control blocked.
        for suffix in ("managed-socket", "inbound", "outbound"):
            run("docker", "volume", "rm", project + "_" + suffix)
        print("Exit 81 with foreign read-only holder blocked cleanup. Both installed readers confirmed zero launches.")
