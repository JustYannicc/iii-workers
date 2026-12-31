"""Exercise repeated TERM on the pinned candidate in the disposable ARM64 harness."""
from concurrent.futures import ThreadPoolExecutor
import json
import shutil
import time

import database
import fixtures
import host_observer
import observe
import replacements
import routes
import sampling


def capture(release, task, cluster, token):
    earliest = (task / "ready").stat().st_mtime_ns // 1_000_000
    end = time.monotonic() + 145
    while time.monotonic() < end:
        snapshot = observe.writer_snapshot(task, release, token)
        if any(r["code"] == "recorded" and r["current"] and r["observedAt"] >= earliest
               for r in snapshot["rows"]):
            observe.check_capture(snapshot, earliest, True)
            assert observe.expected_capture(cluster, token) >= earliest
            return
        time.sleep(1)
    raise TimeoutError("No post-ready regular capture")


def overlap(child, check, cluster, state, project, images, task):
    # Hold the synthetic model reply. Observe the real sampler in its next
    # regular insert at second one, while its transaction still has the lease.
    cluster.admin("""
        CREATE FUNCTION hold_capture() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_sleep(0.65); RETURN NEW; END $$;
        CREATE TRIGGER hold_capture BEFORE INSERT ON public.watch_readings
          FOR EACH ROW WHEN (current_user = 'pool_sampler') EXECUTE FUNCTION hold_capture();
    """, db="managed")
    (state / "serve-turns").touch(exist_ok=True)
    gate = state / "hold-reply"
    turns = state / "turns"
    before = turns.stat().st_size if turns.exists() else 0
    due = (int(time.time() + 15) // 60 + 1) * 60 + 1
    with ThreadPoolExecutor(max_workers=1) as worker:
        gate.touch(exist_ok=False)
        try:
            instant = state.parents[1] / "route-probe/turn-at"
            instant.write_text(str((due - 2) * 1000))
            instant.chmod(0o444)
            client = worker.submit(check, project, images)
            while time.time() < due - 0.25:
                assert child.poll() is None and not client.done()
                time.sleep(0.05)
            while time.time() < due + 3:
                if cluster.admin("""
                    SELECT count(*) FROM pg_stat_activity
                    WHERE usename='pool_sampler' AND state='active'
                    AND wait_event='PgSleep' AND query ILIKE '%INSERT INTO watch_readings%';
                """, db="managed").strip() == b"1":
                    assert turns.stat().st_size == before + 1 and not client.done()
                    assert child.poll() is None and (task / "ready").exists()
                    child.terminate()
                    print("TERM during sampler INSERT and one pending synthetic model turn")
                    break
                time.sleep(0.02)
            else:
                raise AssertionError("No overlapping capture")
            end = time.monotonic() + 2
            while (task / "ready").exists() and time.monotonic() < end:
                time.sleep(0.01)
            assert not (task / "ready").exists() and not client.done()
        finally:
            gate.unlink()
        client.result(timeout=15)
    assert turns.stat().st_size == before + 1
    cluster.admin("DROP TRIGGER hold_capture ON public.watch_readings; DROP FUNCTION hold_capture();", db="managed")


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    ca = work / "ca"
    node_trust(host, ca)
    _, approved = json.loads((work / "approved.json").read_bytes())
    build = install(work, host, approved, 2, 1)
    release, images = build.directory, build.images
    reader = host_observer.HostObserver(release)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        task = tasks / "bootstrap"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, token = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 2, host / "engine", False)
            sampling.bootstrap(host, release, project, task, writer)
            check(project, images, directory_only=True)
        previous = None
        for number in range(1, 21):
            task = tasks / f"sampling-{number}"
            with supervise(host, release, task, "--sampling-inputs") as (child, log):
                project, current = wait_ready(child, task, log)
                assert current == token + 1
                token = current
                run = reader.active(token, previous, observe.processes(project))
                previous = run
                capture(release, task, cluster, token)
                database.compete(task)
                assert child.poll() is None and int((task / "ready").read_text()) == token
                try:
                    if number <= 4:
                        overlap(child, check, cluster, host / "engine/state", project, images, task)
                    else:
                        child.terminate()
                    status = child.wait(timeout=270)
                finally:
                    detail = host_observer.writer_stop_detail(task / "pools-health", run, 0, token)
                    print("Sampling stop", number, "generation", token, reader.stop_detail(run, token), detail, flush=True)
                assert status == 0 and detail == "marker_recorded=yes child_exit=0 firstFault=none"
                assert not (task / "ready").exists() and not observe.containers(project)
                replacements.verify_stop(task, run, 0)
                terminal = reader.terminal(token, run)
                assert terminal["launchOrdinal"] == terminal["launches"] == 0
                assert cluster.admin("SELECT expires_at <= clock_timestamp() FROM pool_leases WHERE pool='proof';",
                                     db="managed").strip() == b"t"
            shutil.rmtree(task)
        print("20 clean sampling stops, 4 with both a pending request and a capture in progress")
