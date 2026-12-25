"""Keep all replacement attempts under one host lock and one operator history."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from managed import host_control
from managed.docker_task import DockerTask, SocketCleanupError
from managed.host_schema import VOLUME_CLEANUP
from managed.restart import Health, Recovery
from managed.restart_files import Changed, RunFiles, storage_failure
from managed.supervision import Attempt
from managed.task_files import write


def probe(driver, stopping, generation, timeout):
    try:
        driver.run_files.verify()
        driver.probe_stop = stopping
        with tempfile.TemporaryDirectory(dir=driver.task.parent) as folder:
            owner = Path(folder) / "owner"
            write(owner, driver.owner.encode("ascii"), os.geteuid())
            raw = driver.setup("generation.ts", "predecessor", str(generation), timeout=timeout,
                               predecessor_file=owner)
            return raw.decode("ascii")
    except subprocess.CalledProcessError as error:
        return "database_unavailable" if error.returncode in (75, 76) else "lease_inconsistent"
    except (TimeoutError, subprocess.TimeoutExpired):
        return "lease_inconsistent"


def successor(driver, run, stopping, recovery):
    files = driver.run_files
    ordinal = run.launch_ordinal + 1
    task = files.sibling(ordinal)
    child = DockerTask(driver.base, driver.inputs, task, driver.pool, driver.drain_ms,
                       driver.sampling, driver.snapshot_only, release_backend=driver.release_backend,
                       trace_policy=driver.trace_policy)
    child.supervised_front = driver.supervised_front
    child.console = driver.console
    child.provisioning = driver.provisioning
    child.run_files = files
    child.observer = driver.observer
    child.probe_stop = stopping
    child.recovery = recovery
    child.supervision = Attempt(run.run_sequence, ordinal, driver.owner, recovery.death.generation)
    try:
        files.before_replacement()
        child.stage()
        files.verify()
        if recovery.start(child.project, driver.owner):
            child.startup_deadline = recovery.deadline
            print("Managed task project", child.project, flush=True)
            return child
    except host_control.Refused:
        recovery.block("shutdown_unverified", "inspect")
    except ValueError:
        recovery.block("inputs_changed", "preflight")
    except OSError as error:
        recovery.block(storage_failure(error), "preflight")
    try:
        files.discard(task)
    except (OSError, Changed):
        recovery.block("cleanup_failed", "cleanup")
    return None


def cleanup(driver):
    observer = driver.observer
    observer.record("stage", "cleaning_up", "cleanup")
    try:
        driver.cleanup()
    except Exception as error:
        if isinstance(error, SocketCleanupError):
            observer.record("failure", error.cause, "cleanup")
            print(VOLUME_CLEANUP[error.cause][1], file=sys.stderr)
        observer.record("failure", "cleanup_failed", "cleanup")
        sys.exit("Task cleanup failed. Check project containers and private volumes.")
    try:
        host_control.require_empty_host()
    except host_control.Refused:
        observer.record("failure", "stop_unverified", "cleanup")
        raise
    files = driver.run_files
    if driver.task not in files.owned:
        return True
    try:
        if driver.created:
            files.strip(driver)
        else:
            files.discard(driver.task)
    except Changed:
        observer.restart("restart_blocked", "inputs_changed", "cleanup")
        return False
    except OSError:
        observer.restart("restart_blocked", "cleanup_failed", "cleanup")
        return False
    return True


def startup_failure(driver):
    recovery = driver.recovery
    code = driver.writer_exit[0] if driver.writer_exit else None
    if recovery.startup_timed_out:
        recovery.exhausted("startup_timeout", "readiness")
        return
    causes = {70: "config_refused", 71: "config_refused", 72: "config_refused",
              75: "schema_refused", 76: "recovery_refused", 78: "config_refused"}
    cause = causes.get(code, "startup_refused") if code is not None else "startup_refused"
    driver.observer.restart("restart_blocked", cause, "preflight", trigger=recovery.trigger,
                            priorGeneration=recovery.death.generation, exitCode=code)


def execute(run, driver, stopping, drain_ms, supervise):
    """Run inside observing(). A failure before first readiness never loops."""
    driver.run_files = RunFiles(driver)
    while True:
        driver.health = Health(run)
        try:
            result = supervise(driver, stopping, drain_ms)
        finally:
            cleaned = cleanup(driver)
        if not cleaned:
            return 1
        if result == 0:
            return 0
        if stopping.requested or driver.observer.failed:
            return 1
        if driver.death is None:
            if driver.recovery:
                startup_failure(driver)
            return 1
        # Shutdown.begin() starts the drain clock even on failure. Only
        # discard that clock after verified teardown. Never clear requested.
        stopping.deadline = None
        retry = Recovery(run, driver.observer, stopping, driver.death)
        try:
            if not retry.wait(lambda generation, timeout: probe(driver, stopping, generation, timeout)):
                return 1
        except OSError as error:
            retry.block(storage_failure(error), "preflight")
            return 1
        except ValueError:
            retry.block("inputs_changed", "database")
            return 1
        driver = successor(driver, run, stopping, retry)
        if driver is None:
            return 1
