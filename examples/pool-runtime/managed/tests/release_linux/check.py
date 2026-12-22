"""End-to-end release exercise on an empty, disposable GitHub-hosted ARM64 VM."""
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from contextlib import contextmanager, nullcontext
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import binds
import build
import database
import fixtures
import front_check
import grace
import host_observer
import observe
import renewals
import replacements
import routes
import sampling
import trace_checks
import volume_refusal
from build import run


def install(work, host, approval, revision, step):
    print("Installing verified release", revision, "from", approval["commit"], "in fresh host directory", step)
    archive = host / f"copy-{step}.tar.gz"
    shutil.copyfile(work / f"release-{revision}.tar.gz", archive)
    digest = run("sha256sum", archive).split()[0]
    assert digest == approval["sha256"]
    release = host / f"unpacked-{step}"
    release.mkdir(mode=0o700)
    run("tar", "-xzf", archive, "--no-same-owner", "-C", release)
    assert run("node", "--version", cwd=release) == "v26.15.0"
    manifest = json.loads((release / "release.json").read_bytes())
    assert manifest["stage"] == approval["stage"] and manifest["runtime"] == approval["runtime"]
    images = manifest["images"]
    assert set(images) == {*observe.IDENTITIES, "gateway"}
    for role, ref in images.items():
        assert re.fullmatch(re.escape(build.PREFIX + "/" + role) + "@sha256:[0-9a-f]{64}", ref)
    run(sys.executable, "-IBS", "managed/installed.py", "pull", cwd=release)
    for name, ref in images.items():
        row, = json.loads(run("docker", "image", "inspect", ref))
        assert ref in row["RepoDigests"] and (row["Os"], row["Architecture"]) == ("linux", "arm64")
        print("Pinned", name, ref.split("@")[1])
    restart = observe.declared_feature(
        revision, "restart", manifest, "automaticWriterRestart", True, commit=approval["commit"])
    observe.declared_feature(
        revision, "managed socket status producer", manifest, "managedSocketStatusProducer", 1,
        commit=approval["commit"])
    traces_off = observe.declared_feature(
        revision, "engine trace policy", manifest, "engineTracePolicy", "off-v1", commit=approval["commit"])
    return release, images, restart, traces_off


def wait_ready(child, task, log):
    deadline = time.monotonic() + 400
    seen = set()
    project = None
    while time.monotonic() < deadline:
        lines = log.read_text().splitlines()
        assert child.poll() is None
        if lines and re.fullmatch(r"Managed task project managed-[0-9a-f]{24}", lines[0]):
            project = lines[0].split()[-1]
            for name, row in observe.processes(project).items():
                status = row["State"]["Status"]
                if name in observe.IDENTITIES and status in ("running", "exited") and (name, status) not in seen:
                    print("Supervisor service", name, status, row["State"]["ExitCode"])
                    seen.add((name, status))
            ready = task / "ready"
            if ready.is_file() and ready.stat().st_size:
                token = int(ready.read_text())
                if f"Managed pool ready at generation {token}. Gateway remains stopped." in lines:
                    assert "Private inputs, socket declarations and audit table verified." in lines
                    print("Supervisor ready at generation", token)
                    return project, token
        time.sleep(0.5)
    raise TimeoutError


@contextmanager
def supervise(host, release, task, mode, *, inputs=None, expected_result=0, diagnose=True, timing=None, previous=None):
    log = host / (task.name + ".log")
    action = "upgrade" if previous else "start"
    command = [sys.executable, "-IBSu", "managed/installed.py", action, "--engine", host / "engine",
               "--limits", host / "limits.json", "--inputs",
               inputs if inputs is not None else host / "inputs", "--task", task,
               "--pool", "proof", "--origin", "https://console.example.org", mode]
    if previous:
        command.extend(["--previous-archive", host / "copy-1.tar.gz", "--previous-sha256", previous["sha256"]])
    if timing is not None:
        command[2:3] = [HERE / "time_serving.py", timing]
    with log.open("xb") as output:
        child = subprocess.Popen(command, cwd=release, stdout=output, stderr=subprocess.STDOUT,
                                 stdin=subprocess.DEVNULL)
        try:
            yield child, log
        finally:
            if child.poll() is None:
                child.terminate()
            result = child.wait(timeout=270)
            if result and diagnose:
                for line in log.read_text().splitlines():
                    if line in ("Pools watchdog exit 81 writer_fault", "Pools watchdog exit 82 freshness_expired",
                                "Pools watchdog exit 83 shutdown_timeout"):
                        print(line)
                    if line.startswith(("Preflight failed checking ", "Managed task failed during ", "Managed task did not stop",
                                        "Task cleanup failed.", "Check the release,")):
                        print(line)
                if "Managed task failed during preflight:" in log.read_text():
                    # No service was started. Trace only the checks on a fresh task.
                    subprocess.run([sys.executable, "-IBSu", HERE / "preflight.py", host,
                                    task.with_name("diagnostic"), mode], cwd=release, check=False, timeout=60)
            assert result == expected_result and not (task / "ready").exists()


def generation(host, release, images, task, revision, previous, check, cluster, *,
               phase, declared, baseline=None, predecessor=None, restart=False, check_stop=False,
               previous_run_sequence=None):
    replace_writer = restart and phase == "upgrade"
    held_on_start = restart and phase == "rollback"
    before = renewals.counts(cluster)
    mode = "--snapshot-only" if previous == 0 else "--sampling-inputs"
    host_reader = host_observer.HostObserver(release)
    started = time.time_ns()
    with supervise(host, release, task, mode, previous=predecessor) as (child, log):
        project, token = wait_ready(child, task, log)
        assert token > previous
        ready_ms = ((task / "ready").stat().st_mtime_ns - started) // 1_000_000
        print("Build", revision, phase, "start to ready ms", ready_ms)
        container = observe.verify(project, images, task, revision, host / "engine", previous != 0)
        first = observe.writer_snapshot(task, release, token)
        run_sequence = host_reader.active(token, previous_run_sequence, observe.processes(project))
        print("Private host heartbeat advanced for generation", token)
        if previous == 0:
            sampling.bootstrap(host, release, project, task, container)
            after = 0
        else:
            before, since = renewals.begin_pair(cluster, before)
            after = sampling.verify_history(
                host, release, task, lambda at: database.check_routes(task, at, held=held_on_start), since=since)
            renewals.confirm(cluster, before, 2)
        with observe.observe(project, task, images["watch"], after) as readers:
            observe.verify_writer(readers, task, release, token, first, after)
            if phase == "enabled":
                observe.verify_gap(readers, task, release, token, cluster)
            if replace_writer or (phase == "rollback" and not restart):
                renewals.verify_override(cluster, token, release, task, project, container, after, before)
            check(project, images)
            print("Identity and administrator routes passed over the managed socket")
            trace_checks.verify(project, cluster, host, host_reader, declared=declared, baseline=baseline,
                                legacy_upgrade=phase == "upgrade" and baseline is not None,
                                stock=not declared and phase in ("initial", "enabled"))
            database.compete(task)
            assert child.poll() is None and int((task / "ready").read_text()) == token
            print("Competing writer refused with the original generation still serving")
            active = task
            if replace_writer:
                active, project, token = replacements.exercise(
                    child, host_reader, cluster, task, project, container, token, host, baseline)
            stopping = time.monotonic_ns()
            child.terminate()
            try:
                assert child.wait(timeout=270) == 0
                assert not (active / "ready").exists() and not observe.containers(project)
            except (AssertionError, subprocess.TimeoutExpired):
                elapsed = (time.monotonic_ns() - stopping) // 1_000_000
                result = child.returncode if child.returncode is not None else "timeout"
                print(f"Stop phase={phase} rc={result} elapsed_ms={elapsed}",
                      host_reader.stop_detail(run_sequence, token), flush=True)
                raise
            print("TERM removed readiness and drained all services")
    for volume in ("managed-socket", "inbound", "outbound"):
        assert project + "_" + volume not in run("docker", "volume", "ls", "-q").splitlines()
    if phase in ("upgrade", "rollback") or declared:
        assert trace_checks.archive(host) == baseline
    if check_stop:
        replacements.verify_stop(task, run_sequence, 2 if replace_writer else 0)
    if not replace_writer:
        shutil.rmtree(task)
    terminal = host_reader.terminal(token, run_sequence)
    if held_on_start:
        assert terminal["launchOrdinal"] == terminal["launches"] == 0
        assert terminal["recovered"] == 2
        assert not any(row["state"].startswith("restart_") for row in terminal["history"])
        assert not task.with_name(task.name + ".restart-1").exists()
    print("Host observer retained writer exit and stopped run")
    return token, run_sequence


def writer_identity_refusal(host, release, tasks, previous_run_sequence):
    source = host / "inputs"
    inputs = host / "inputs-invalid-routing"
    task = tasks / "invalid-routing"
    marker = "private_routing_key_diagnostic_must_not_be_published"
    shutil.copytree(source, inputs, copy_function=shutil.copy2)
    inputs.chmod(0o700)
    routing = inputs / "routing.key"
    routing.write_text(marker, encoding="ascii")
    routing.chmod(0o600)
    try:
        with supervise(host, release, task, "--snapshot-only", inputs=inputs,
                       expected_result=1, diagnose=False) as (child, log):
            assert child.wait(timeout=270) == 1
        log_text = log.read_text()
        host_observer.require(marker not in log_text,
                              "Supervisor output exposed the synthetic routing key")
        project_lines = [line for line in log_text.splitlines()
                         if re.fullmatch(r"Managed task project managed-[0-9a-f]{24}", line)]
        assert project_lines
        project = project_lines[0].split()[-1]
        assert not observe.containers(project)
        assert not run("docker", "volume", "ls", "-q", "--filter",
                       "label=com.docker.compose.project=" + project)
        task_plan = json.loads((task / "task.json").read_bytes())
        for service in task_plan["services"].values():
            for mount in service["volumes"]:
                source_path = Path(mount["source"])
                assert not host_observer.overlaps_operator(source_path)
                assert not host_observer.overlaps_operator(source_path.resolve())
                assert not host_observer.overlaps_operator(mount["target"])
        observer = host_observer.HostObserver(release)
        observer.writer_refusal(72, "writer_identity_refused", previous_run_sequence, marker)
        print("Malformed synthetic routing key produced only writer identity refusal 72")
        return project
    finally:
        shutil.rmtree(inputs, ignore_errors=True)
        shutil.rmtree(task, ignore_errors=True)


def node_trust(host, ca):
    # Setup deliberately forwards only PATH. Keep TLS verification on for the
    # synthetic database and issuer even in that minimal environment.
    binary = host / "bin"
    binary.mkdir()
    shutil.copy("node_modules/.bin/node", binary / "node-real")
    node = binary / "node"
    node.write_text(f'#!/bin/sh\nexport NODE_EXTRA_CA_CERTS={ca}/ca.crt\nexec {binary}/node-real "$@"\n')
    node.chmod(0o500)
    os.environ["NODE_EXTRA_CA_CERTS"] = str(ca / "ca.crt")
    os.environ["PATH"] = str(binary) + os.pathsep + os.environ["PATH"]


def check_private_ca(host, release, tasks):
    # The inherited shell CA works for direct calls but is dropped in
    # DockerTask.setup. Run preflight only, so a surprise pass starts nothing.
    plain = host / "plain"
    plain.mkdir(mode=0o700)
    os.link(host / "bin/node-real", plain / "node")
    environment = {**os.environ, "PATH": str(plain) + os.pathsep + os.environ["PATH"]}
    inputs = host / "inputs"
    direct = run("node", "commands/outbox.mjs", cwd=release, env={
        **environment, "POOL_DATABASE_URL_FILE": str(inputs / "writer.dsn"),
        "ACCESS_CONFIG_FILE": str(inputs / "access.json")})
    assert direct == "Both logins reach public.events_admin_outbox."
    for variant, env in (("shell", environment), ("launcher", os.environ)):
        task = tasks / ("trust-" + variant)
        result = subprocess.run([sys.executable, "-IBSu", HERE / "preflight.py", host, task, "--snapshot-only"],
                                cwd=release, env=env, capture_output=True, timeout=60)
        if variant == "shell":
            assert result.returncode == 1
            assert b"Preflight failed checking shared audit outbox for writer and Access." in result.stderr
        else:
            assert result.returncode == 0 and b"Separate diagnostic preflight passed" in result.stdout
        shutil.rmtree(task)
    print("Private CA verified directly. Supervisor setup refused shell-only trust and passed with the PATH launcher.")


def exercise(work, host, tasks, *, with_restarts):
    ca = work / "ca"
    node_trust(host, ca)
    approved = json.loads((work / "approved.json").read_bytes())
    release, first, original_restart, first_off = install(work, host, approved[0], 1, 1)
    front_check.boot((work / "front-image").read_text())
    binds.check_missing_source(host, release, first)
    fixtures.reject_newline(host, first["proxy"])
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in first}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        print("Packaged database init passed with restricted PostgreSQL 18 logins")
        fixtures.prepare(host, ca)
        check_private_ca(host, release, tasks)
        inputs = host / "inputs"
        result = run("node", "commands/outbox.mjs", cwd=release, env={
            "PATH": os.environ["PATH"], "POOL_DATABASE_URL_FILE": str(inputs / "writer.dsn"),
            "ACCESS_CONFIG_FILE": str(inputs / "access.json")})
        assert "Both logins reach public.events_admin_outbox." in result
        print("Packaged two-login outbox check passed")
        token, run_sequence = generation(
            host, release, first, tasks / "initial", 1, 0, check, cluster,
            phase="initial", declared=first_off, check_stop=with_restarts and original_restart,
        )
        print("Enabling sampling from the same unpacked release with a fresh task")
        token, run_sequence = generation(
            host, release, first, tasks / "enabled", 1, token, check, cluster,
            phase="enabled", declared=first_off, check_stop=with_restarts and original_restart, previous_run_sequence=run_sequence,
        )
        baseline = trace_checks.archive(host)
        assert (baseline is None) == first_off
        replacement, second, _, second_off = install(work, host, approved[1], 2, 2)
        assert all(second[role] != ref for role, ref in first.items())
        front_check.exercise(host, tasks, replacement, (work / "front-image").read_text(), second["gateway"])
        upgraded = tasks / "replacement"
        token, run_sequence = generation(
            host, replacement, second, upgraded, 2, token, check, cluster,
            phase="upgrade", declared=second_off, baseline=baseline, predecessor=approved[0],
            restart=with_restarts, check_stop=with_restarts, previous_run_sequence=run_sequence,
        )
        with replacements.retained(upgraded, run_sequence, cluster) if with_restarts else nullcontext():
            rollback, previous, restart, rollback_off = install(work, host, approved[0], 1, 3)
            assert previous == first and restart == original_restart and rollback_off == first_off
            token, run_sequence = generation(
                host, rollback, previous, tasks / "rollback", 1, token, check, cluster,
                phase="rollback", declared=rollback_off, baseline=baseline,
                restart=with_restarts, check_stop=with_restarts and restart,
                previous_run_sequence=run_sequence,
            )
        refused = writer_identity_refusal(host, replacement, tasks, run_sequence)
        # The synthetic startup refusal was verified above with no surviving task.
        run(sys.executable, "-IBS", "managed/host_control.py", "--acknowledge-stopped", refused, cwd=replacement)
        volume_refusal.exercise(host, replacement, rollback, second["watch"], tasks / "held-volume",
                                cluster, supervise, wait_ready)


def exercise_grace(work, host, tasks):
    # This process is in its own private mount namespace. The first host's
    # block must still be present outside it after this exercise returns.
    control = Path("/var/lib/managed-pool")
    assert (control / "control.json").is_file()
    assert not Path("/proc/self/ns/mnt").samefile(f"/proc/{os.getppid()}/ns/mnt")
    isolated = Path(sys.argv[3])
    assert isolated.is_dir() and not list(isolated.iterdir())
    run("mount", "--bind", isolated, control)
    assert control.samefile(isolated) and not list(control.iterdir())
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    release, images, _, declared = install(work, host, approval, 2, 1)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    task = tasks / "grace"
    timing = host / "checks"
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        with supervise(host, release, task, "--snapshot-only", expected_result=1, diagnose=False,
                       timing=timing) as (child, log):
            project, token = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 2, host / "engine", False)
            with grace.writer_process(writer) as exited:
                grace.pause(cluster, project, writer, child, log, timing, task, token, exited=exited, expire=False)
                check(project, images)
                trace_checks.verify(project, cluster, host, host_observer.HostObserver(release), declared=declared)
                database.compete(task)
                reason = grace.pause(cluster, project, writer, child, log, timing, task, token, exited=exited, expire=True)
                assert child.wait(timeout=270) == 1
                assert exited()
        assert not observe.containers(project) and trace_checks.archive(host) is None
        value = host_observer.HostObserver(release).blocked(token)
        failures = [row["cause"] for row in value["history"]
                    if row["stage"] == "serving" and row["state"] == "failure"]
        assert failures == ["database_grace_expired" if reason == "database_grace_expired"
                            else "readiness_grace_expired"]
        marker = json.loads((task / "pools-health/stop.json").read_bytes())
        assert marker == {"version": 1, "runSequence": value["runSequence"], "launchOrdinal": 0, "stopRequested": True}
        assert value["launchOrdinal"] == value["launches"] == value["recovered"] == 0
        decisions = [row for row in value["history"] if row["state"].startswith("restart_")]
        assert len(decisions) == 1 and decisions[0]["state"] == "restart_blocked"
        assert decisions[0]["cause"] == "forced_stop" and decisions[0]["needsPerson"]
        assert not task.with_name(task.name + ".restart-1").exists()
        print("Grace expiry blocked the independent host and removed readiness")
        print("The wrapper stop vetoed replacement without spending a launch")


def main():
    if not (__debug__ and sys.platform == "linux" and platform.machine() == "aarch64"
            and os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"):
        sys.exit("Requires a disposable GitHub-hosted Linux ARM64 runner")
    os.umask(0o077)
    modes = ("--build", "--build-with-grace", "--build-with-restarts", "--build-with-gateway")
    watch_modes = {f"--build-watch-{phase}-{code}": f"--host-watch-{phase}-{code}"
                   for phase in ("before", "after") for code in (81, 82)}
    if len(sys.argv) == 4 and sys.argv[1] in (*modes, *watch_modes) and os.geteuid() != 0:
        started = time.monotonic()
        host_mode = "--host-restarts" if sys.argv[1] == "--build-with-restarts" else "--host"
        if sys.argv[1] == "--build-with-gateway":
            host_mode = "--host-gateway"
        host_mode = watch_modes.get(sys.argv[1], host_mode)
        pins = build.revisions(*sys.argv[2:])
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder).resolve()
            ca = work / "ca"
            ca.mkdir()
            run("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
                "-subj", "/CN=DisposableCA", "-keyout", ca / "ca.key", "-out", ca / "ca.crt")
            print("Native Linux ARM64", run("docker", "compose", "version", "--short"))
            with build.local_images(work, pins, offline_backend=host_mode == "--host-restarts"):
                subprocess.run(["sudo", "-n", "--preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT",
                                sys.executable, "-IBSu", HERE / "check.py", host_mode, work], check=True)
                if sys.argv[1] in ("--build-with-grace", "--build-with-restarts"):
                    subprocess.run(["sudo", "-n", "--preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT",
                                    sys.executable, "-IBSu", HERE / "check.py", "--both", work], check=True)
            assert not run("docker", "ps", "-aq")
            print("No remaining containers. All image exports stayed on loopback.")
            print("Elapsed seconds", sys.argv[1], round(time.monotonic() - started, 1))
    elif len(sys.argv) == 3 and sys.argv[1] == "--both" and os.geteuid() == 0:
        control = Path("/var/lib/managed-pool/control.json")
        original = control.read_bytes()
        assert json.loads(original)["state"] == "blocked"
        with tempfile.TemporaryDirectory() as isolated:
            subprocess.run(["unshare", "--mount", "--propagation", "private", sys.executable,
                            "-IBSu", HERE / "check.py", "--grace", sys.argv[2], isolated], check=True)
            assert json.loads((Path(isolated) / "control.json").read_bytes())["state"] == "blocked"
            assert control.read_bytes() == original
            print("Both independent hosts remain blocked")
    elif os.geteuid() == 0 and ((len(sys.argv) == 3 and sys.argv[1] in ("--host", "--host-restarts", "--host-gateway", *watch_modes.values()))
                                or (len(sys.argv) == 4 and sys.argv[1] == "--grace")):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory(dir="/dev/shm") as tmp:
            assert run("stat", "-f", "-c", "%T", tmp) == "tmpfs"
            if sys.argv[1] == "--grace":
                exercise_grace(Path(sys.argv[2]), Path(root), Path(tmp))
            elif sys.argv[1] in watch_modes.values():
                import watch_stop
                phase, code = sys.argv[1].split("-")[-2:]
                watch_stop.exercise(Path(sys.argv[2]), Path(root), Path(tmp), install, node_trust,
                                    supervise, wait_ready, phase, int(code))
            elif sys.argv[1] == "--host-gateway":
                import gateway
                gateway.exercise(Path(sys.argv[2]), Path(root), Path(tmp), install, node_trust, supervise, wait_ready)
            else:
                exercise(Path(sys.argv[2]), Path(root), Path(tmp), with_restarts=sys.argv[1] == "--host-restarts")
    else:
        sys.exit("Run as the unprivileged builder with --build EARLIER_SHA LATER_SHA")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Exception text, commands, raw logs and service output are private.
        while error is not None:
            print(type(error).__name__)
            for frame, number in traceback.walk_tb(error.__traceback__):
                path = Path(frame.f_code.co_filename)
                if path.parent == HERE or path.name in {"front_engine.py", "front_settings.py", "front_store.py"}:
                    print("Failed at", path.name, frame.f_code.co_name, number)
            error = error.__cause__ or error.__context__
        sys.exit(1)
