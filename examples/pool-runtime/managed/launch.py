"""Start one private managed task. Only Pools can acquire or release the lease."""
import math
from pathlib import Path
import signal
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from managed.host_signals import observing
from managed.host_task import Progress, SupervisorShutdown, run_locked
from managed.serving import Failed as ServingFailed, Serving
from supervise import COMPOSE_SECONDS, SHUTDOWN_SECONDS

WATCH_SECONDS = 10
WRITER_MARGIN = 6
CLIENT_SECONDS = 4
PROXY_SECONDS = 119


class Stopping(Exception):
    pass


class Failed(ServingFailed):
    def __init__(self, reason, code=None):
        super().__init__(reason)
        self.observer_cause = code


def writer_seconds(drain_ms):
    seconds = math.ceil(drain_ms / 1000) + WRITER_MARGIN
    if not 0 < drain_ms or (
        WATCH_SECONDS + seconds + CLIENT_SECONDS + COMPOSE_SECONDS >= SHUTDOWN_SECONDS
    ):
        raise Failed("POOL_DRAIN_MS does not fit the task stop budget")
    return seconds


def require(ok, reason, code=None):
    if not ok:
        raise Failed(reason, code)


class Task:
    def __init__(self, driver, stopping):
        self.driver = driver
        self.stopping = stopping
        self.started = set()
        self.token = None
        self.stage = "preflight"
        self.progress = Progress(driver)

    def check(self):
        if self.stopping.is_set():
            raise Stopping
        require(self.driver.live(), "a managed service exited", "service_state_unverified")
        if self.token is not None:
            require(self.driver.generation() == self.token, "lost the task generation", "generation_changed")
        if self.stopping.is_set():
            raise Stopping

    def start(self, name):
        self.stage = "starting " + name
        self.progress.enter(name, "starting", name)
        self.check()
        # Even a timed-out start can have created a running child.
        self.started.add(name)
        self.driver.start(name)

    def wait_for(self, stage, probe, seconds=180, *, step="readiness", pending="readiness_lost"):
        self.stage = stage
        self.progress.enter(step)
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            self.progress.reset()
            self.check()
            if probe():
                self.progress.pending = None
                require(time.monotonic() < deadline, "startup timeout", "startup_timeout")
                self.check()
                return
            self.progress.pending = self.progress.failed_probe(pending)
            self.stopping.wait(0.5)
        raise Failed("startup timeout", "startup_timeout")

    def recovered(self):
        status = self.driver.status("pools")
        if status.get("ready") is True:
            raise Failed("unexpected Access before this task started it", "unexpected_access")
        if status != {"protocol": 1, "ready": False, "reason": "access_unavailable"}:
            return False
        if not self.driver.sockets_ready():
            return False
        token = self.driver.generation()
        require(type(token) is int and token > 0, "cannot confirm writer generation", "generation_unverified")
        self.token = token
        self.progress.record("stage", "checking", "pools", generation=token)
        return True

    def ready(self):
        return (self.driver.status("access").get("ready") is True
                and self.driver.status("pools") == {"protocol": 1, "ready": True})

    def run(self):
        self.driver.preflight()
        self.start("engine")
        self.wait_for("engine dependencies", self.driver.dependencies, step="engine", pending="dependency_missing")
        self.start("proxy")
        self.wait_for("proxy socket and liveness", self.driver.proxy_ready, step="proxy", pending="proxy_liveness_failed")
        self.start("pools")
        self.wait_for("Pools recovery and socket checks", self.recovered, step="pools", pending="readiness_failed")
        self.start("access")
        self.wait_for("Access and Pools readiness", self.ready)
        for action in ("grant-enrollment", "link-enrollment", "grant-sampling"):
            self.stage = action
            self.progress.enter("grants")
            self.check()
            self.driver.grant(action)
        self.start("ledger")
        self.start("watch")
        self.wait_for("managed worker registration", self.driver.registered, pending="registration_missing")
        self.stage = "final readiness"
        self.progress.enter("readiness")
        require(self.ready(), "lost readiness", "readiness_lost")
        self.check()
        self.driver.admission(self.token)
        self.stage = "serving"
        self.progress.enter("serving", "task_ready", generation=self.token)
        serving = Serving(self.driver, self.stopping, self.token) if self.driver.pause_enabled else None
        while not self.stopping.is_set():
            self.stopping.wait(2)
            if self.stopping.is_set():
                break
            if serving:
                serving.check()
                continue
            self.check()
            healthy = self.driver.registered() and self.ready()
            if not self.stopping.is_set():
                require(healthy, "lost readiness", "readiness_lost")

    def shutdown(self, writer):
        deadline = self.stopping.begin()
        clean = True
        try:
            self.driver.close_admission()
        except Exception:
            clean = False
        # Watch may already have sent a notification. Give its in-flight
        # receiver calls time to finish before asking Pools to release.
        if "watch" in self.started:
            watch_deadline = deadline - writer - CLIENT_SECONDS - COMPOSE_SECONDS
            try:
                drained = self.driver.stop("watch", WATCH_SECONDS, watch_deadline)
            except Exception:
                drained = False
            if not drained:
                clean = False
                # A delayed notification may still be in flight. Never ask
                # the writer to release early when the drain was not confirmed.
                try:
                    self.driver.kill_writer()
                except Exception:
                    return False
                self.started.remove("pools")
        for name, seconds, reserve in (
            ("pools", writer, CLIENT_SECONDS + COMPOSE_SECONDS),
            ("ledger", CLIENT_SECONDS / 2, CLIENT_SECONDS / 2 + COMPOSE_SECONDS),
            ("access", CLIENT_SECONDS / 2, COMPOSE_SECONDS),
            ("engine", COMPOSE_SECONDS, 0),
        ):
            if name in self.started:
                try:
                    stopped = self.driver.stop(name, seconds, deadline - reserve)
                except Exception:
                    stopped = False
                if not stopped:
                    clean = False
                    if name == "pools":
                        try:
                            self.driver.kill_writer()
                        except Exception:
                            return False
        if time.monotonic() >= deadline:
            clean = False
        # Like the original task, the dependent stops before the proxy's
        # separate container stop window starts.
        if "proxy" in self.started:
            try:
                if not self.driver.stop("proxy", PROXY_SECONDS, time.monotonic() + PROXY_SECONDS):
                    clean = False
            except Exception:
                clean = False
        return clean


def supervise(driver, stopping, drain_ms=90_000):
    task = Task(driver, stopping)
    writer = writer_seconds(drain_ms)
    success = False
    try:
        task.run()
        success = True
    except Stopping:
        success = task.stage == "serving"
        if not success:
            task.progress.record("failure", "startup_interrupted")
    except Exception as error:
        if task.stage == "serving" and stopping.is_set() and isinstance(error, (TimeoutError, subprocess.TimeoutExpired)):
            success = True
        else:
            task.progress.failure(error)
            reason = str(error) if isinstance(error, ServingFailed) else "check failed"
            print(f"Managed task failed during {task.stage}: {reason}", file=sys.stderr)
    finally:
        task.progress.enter("drain", "draining")
        writer_started = "pools" in task.started
        clean = task.shutdown(writer)
        writer_exit = getattr(driver, "writer_exit", None)
        if writer_started and task.progress.observer:
            task.progress.observer.writer_exit(writer_exit, getattr(driver, "writer_terminal", None))
        if not clean:
            # A verified nonzero writer exit already has its own row.
            if getattr(driver, "failure_cause", None) or not writer_started or writer_exit == (0, False):
                task.progress.record("failure", *task.progress.failed_probe("stop_unverified"))
            print("Managed task did not stop cleanly. Verify every service is down.", file=sys.stderr)
    return 0 if success and clean else 1


def sampling_options(parser):
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--snapshot-only", action="store_true",
                      help="publish proxy snapshots for drafting without starting the sampler")
    mode.add_argument("--sampling-inputs", action="store_true",
                      help="start sampling on a replacement with a reviewed declaration")


def main(argv=None):
    import argparse
    import os
    from managed import host_control
    from managed.docker_task import DockerTask

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True, type=Path)
    parser.add_argument("--inputs", required=True, type=Path)
    parser.add_argument("--task", required=True, type=Path)
    parser.add_argument("--pool", required=True)
    parser.add_argument("--drain-ms", type=int, default=90_000)
    sampling_options(parser)
    options = parser.parse_args(argv)
    stopping = SupervisorShutdown()
    signal.signal(signal.SIGINT, stopping.request)
    signal.signal(signal.SIGTERM, stopping.request)
    os.umask(0o077)
    try:
        writer_seconds(options.drain_ms)
        driver = DockerTask(options.base.resolve(strict=True), options.inputs, options.task,
                            options.pool, options.drain_ms, options.sampling_inputs, options.snapshot_only)
    except Failed:
        sys.exit("Managed preflight refused: drain_budget_invalid")
    except (KeyError, ValueError, OSError):
        sys.exit("Check the base file and POOLS_IMAGE.")
    driver.probe_stop = stopping
    try:
        if not all(host_control.outside_control(path) for path in
                   (HERE.parent, options.base, options.task, options.inputs)):
            sys.exit("Keep the release, base, task and inputs separate from managed host control.")
        with host_control.running(driver.project, observe=lambda run: observing(run, driver, stopping)) as run:
            driver.supervision = run.attempt
            print("Managed task project", driver.project, flush=True)
            return run_locked(run, driver, stopping, options.drain_ms, supervise)
    except host_control.Refused as error:
        sys.exit(str(error))
    except (OSError, ValueError, RecursionError):
        sys.exit("Cannot verify or persist managed host control state.")


if __name__ == "__main__":
    sys.exit(main())
