"""Start one private managed task. Only Pools can acquire or release the lease."""
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
from threading import Thread
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from managed import host_control
from managed.restart_stop import ShutdownProof, ended
from managed.host_signals import observing
from managed.host_task import Progress, SupervisorShutdown, run_locked
from managed.serving import Failed, Serving, require
from supervise import COMPOSE_SECONDS, SHUTDOWN_SECONDS

WATCH_SECONDS = 10
# A post may outlive Watch, by the four seconds slack_alarms.py gives Slack. Stay
# above the 6.5 Watch itself keeps free. Its shutdown.test.ts compares them.
POST_SECONDS = 7
WRITER_MARGIN = 6
CLIENT_SECONDS = 4
# Gateway answers what the writer's end left open and exits, or is killed.
GATEWAY_SECONDS = 5
PROXY_SECONDS = 119


class Stopping(Exception):
    pass


def writer_seconds(drain_ms):
    seconds = math.ceil(drain_ms / 1000) + WRITER_MARGIN
    if not 0 < drain_ms or (
        WATCH_SECONDS + seconds + CLIENT_SECONDS + COMPOSE_SECONDS >= SHUTDOWN_SECONDS
    ):
        raise Failed("POOL_DRAIN_MS does not fit the task stop budget")
    return seconds


class Task:
    def __init__(self, driver, stopping, *, front_factory=None):
        self.front_factory = front_factory
        self.decisions = None
        self.driver = driver
        self.stopping = stopping
        self.started = set()
        self.token = None
        self.proof = None
        self.health = getattr(driver, "health", None)
        self.stage = "preflight"
        self.progress = Progress(driver)

    def check(self):
        if self.health and self.driver.startup_deadline is not None:
            require(time.monotonic() < self.driver.startup_deadline, "startup timeout", "startup_timeout")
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
        if self.health and self.driver.recovery:
            require(token == self.driver.supervision.previous_generation + 1, "unexpected replacement generation", "generation_changed")
        self.token = token
        self.progress.record("stage", "checking", "pools", generation=token)
        return True

    def ready(self):
        return (self.driver.status("access").get("ready") is True
                and self.driver.status("pools") == {"protocol": 1, "ready": True})

    def run(self, writer):
        if self.stopping.is_set():
            raise Stopping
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
        self.wait_for("managed worker registration", self.driver.startup_registered, pending="registration_missing")
        self.stage = "final readiness"
        self.progress.enter("readiness")
        require(self.ready(), "lost readiness", "readiness_lost")
        self.check()
        self.driver.admission(self.token)
        if self.health:
            if self.driver.recovery:
                self.driver.recovery.ready(self.token)
                self.driver.startup_deadline = None
            self.driver.run_files.serving(self.driver.task, self.driver.observer)
            self.health.verified()
        self.stage = "serving"
        self.progress.enter("serving", "task_ready", generation=self.token)
        if self.front_factory is not None and not self.stopping.is_set():
            from managed.front_dispatch import Dispatch
            self.decisions = Dispatch(self.front_factory, self.driver, self.token, self.stopping)
        serving = Serving(self.driver, self.stopping, self.token, decisions=self.decisions) if self.driver.pause_enabled else None
        while not self.stopping.is_set():
            self.stopping.wait(2)
            if self.stopping.is_set():
                break
            if serving:
                try:
                    serving.check()
                except Failed as error:
                    if not self.health or error.observer_cause != "readiness_grace_expired":
                        raise
                    print("Readiness grace expired. Admission remains closed.", file=sys.stderr, flush=True)
                    self.proof = ShutdownProof(self.driver, self.stopping, self.token)
                    if not self.proof.retry_readiness(serving, writer):
                        raise
                    serving.resumed()
                    self.proof = None
                    if self.decisions and not self.stopping.is_set():
                        self.decisions.resume(self.token)
                if self.health and not self.stopping.is_set():
                    self.health.verified()
                continue
            self.check()
            healthy = self.driver.registered() and self.ready()
            if not self.stopping.is_set():
                require(healthy, "lost readiness", "readiness_lost")
                if self.health:
                    self.health.verified()

    def ended(self, name, deadline, **options):
        try:
            return ended(self.driver, name, deadline, **options)
        except Exception:
            return False

    def withdraw(self):
        if self.decisions:
            self.decisions.withdraw()

    def shutdown(self, writer):
        try:
            return self.stop(writer)
        finally:
            # No way out may leave Gateway without its TERM.
            self.withdraw()

    def stop(self, writer):
        deadline = self.stopping.begin()
        if self.proof and self.proof.wait_started is not None:
            # The wait precedes Watch drain. Charge it to the writer only.
            start = self.proof.wait_started
            deadline = min(deadline, start + SHUTDOWN_SECONDS)
            writer = max(0, writer - (time.monotonic() - start))
        clean = True
        try:
            self.driver.close_admission()
        except Exception:
            clean = False
        if self.proof and clean:
            self.proof.before_drain(deadline)
        # Watch may already have sent a notification. Give its in-flight
        # receiver calls time to finish before asking Pools to release.
        if "watch" in self.started:
            watch_deadline = deadline - writer - CLIENT_SECONDS - COMPOSE_SECONDS
            try:
                drained = self.driver.stop("watch", WATCH_SECONDS, watch_deadline)
            except Exception:
                drained = False
            spared = drained
            if not drained:
                clean = False
                end = deadline - CLIENT_SECONDS - COMPOSE_SECONDS
                # A dead writer needs no time. Without the engine, whose network
                # it shares, it can neither answer nor save a renewal.
                spared = (self.ended("watch", end, killed=True)
                          and not self.ended("pools", end) and not self.ended("engine", end))
                if spared:
                    # A dead Watch starts no other post. Let its last one end while
                    # the writer keeps its lease, its answers and its renewals.
                    time.sleep(POST_SECONDS)
            if not spared:
                # Never ask the writer to release early while Watch may still post.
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
            if name != "pools":
                # Only now. Gateway carries the answers the writer finishes.
                self.withdraw()
            gateway = vars(self.driver).get("gateway")
            if name == "engine" and gateway and gateway.starting:
                # It uses the engine's network. Never wait on a join.
                gateway.removed.wait(max(0, min(GATEWAY_SECONDS, deadline - COMPOSE_SECONDS - time.monotonic())))
            if name in self.started:
                if name == "pools" and self.proof and clean:
                    # Never signal an already dead writer. Waiting for its
                    # own fault exit spends part of the same writer budget.
                    end = min(deadline - reserve, time.monotonic() + seconds)
                    self.proof.observe(end, seconds)
                    if self.proof.confirmed_at is not None:
                        continue
                    seconds = max(0, end - time.monotonic())
                try:
                    stopped = self.driver.stop(name, seconds, deadline - reserve)
                except Exception:
                    stopped = False
                if name == "pools" and self.proof:
                    self.proof.stopped_by_host(stopped)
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


def stopping_notice(drain_ms):
    """Say how long the stop may take. A closed or stuck terminal can neither hold nor fail it."""
    # The writer cuts here, five reserved units before its drain ends (pool-runtime.ts).
    cut = drain_ms - 5 * min(1000, drain_ms // 25) if drain_ms >= 5000 else drain_ms
    text = (f"Stopping. Answers that still run get up to {math.ceil(cut / 1000)} seconds. To end them now, "
            "see End a stop in a hurry in supervisor.md.\n")

    def say():
        try:
            # Past Python's own buffer, which would fail once more at exit.
            os.write(sys.stdout.fileno(), text.encode("ascii"))
        except (AttributeError, OSError, ValueError):
            # Python has no stdout at all if it was closed at the start.
            pass
    try:
        Thread(target=say, name="stop-notice", daemon=True).start()
    except RuntimeError:
        pass


def supervise(driver, stopping, drain_ms=90_000, *, front_factory=None):
    task = Task(driver, stopping, front_factory=front_factory)
    writer = writer_seconds(drain_ms)
    success = False
    try:
        task.run(writer)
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
            reason = str(error) if isinstance(error, Failed) else "check failed"
            print(f"Managed task failed during {task.stage}: {reason}", file=sys.stderr)
    finally:
        task.progress.enter("drain", "draining")
        writer_started = "pools" in task.started
        if task.health and not task.proof and not success and task.stage == "serving" and not stopping.requested:
            task.proof = ShutdownProof(driver, stopping, task.token)
        try:
            if task.decisions:
                stopping_notice(drain_ms)
            clean = task.shutdown(writer)
            if task.proof:
                driver.death = task.proof.finish(clean)
        finally:
            if task.decisions and not task.decisions.finished():
                driver.release_blocked = True
                success = False
                print("Gateway front cleanup unverified. Preserve task volumes.", file=sys.stderr)
        writer_exit = getattr(driver, "writer_exit", None)
        if writer_started and task.progress.observer:
            task.progress.observer.writer_exit(writer_exit, getattr(driver, "writer_terminal", None))
        if not clean:
            # A verified nonzero writer exit already has its own row.
            if getattr(driver, "failure_cause", None) or not writer_started or writer_exit == (0, False):
                task.progress.record("failure", *task.progress.failed_probe("stop_unverified"))
            print("Managed task did not stop cleanly. Verify every service is down.", file=sys.stderr)
    return 0 if success and clean else 1


def announce(run, driver):
    from managed import host_store

    try:
        host_store.announce(run.run_sequence, driver.task, driver.supervised_front)
    except (OSError, ValueError):
        # Never keep a pool down for its observer. The reader reports what it cannot see.
        try:
            print("The outside reader cannot find this task's health folders.", file=sys.stderr, flush=True)
        except (OSError, ValueError):
            pass


def sampling_options(parser):
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--snapshot-only", action="store_true",
                      help="publish proxy snapshots for drafting without starting the sampler")
    mode.add_argument("--sampling-inputs", action="store_true",
                      help="start sampling on a replacement with a reviewed declaration")


def main(argv=None, *, backend=None, trace_policy=None, supervised_front=False, console=False,
         provisioning=False):
    import argparse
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
                            options.pool, options.drain_ms, options.sampling_inputs, options.snapshot_only,
                            release_backend=backend, trace_policy=trace_policy)
    except Failed:
        sys.exit("Managed preflight refused: drain_budget_invalid")
    except (KeyError, ValueError, OSError):
        sys.exit("Check the base file and POOLS_IMAGE.")
    driver.supervised_front = supervised_front
    driver.console = console
    driver.provisioning = provisioning
    driver.probe_stop = stopping
    try:
        if not all(host_control.outside_control(path) for path in
                   (HERE.parent, options.base, options.task, options.inputs)):
            sys.exit("Keep the release, base, task and inputs separate from managed host control.")
        with host_control.running(driver.project, observe=lambda run: observing(run, driver, stopping)) as run:
            driver.supervision = run.attempt
            announce(run, driver)
            print("Managed task project", driver.project, flush=True)
            runner = supervise
            if supervised_front:
                from functools import partial
                from managed.gateway_front import supervised
                runner = partial(supervise, front_factory=supervised)
            return run_locked(run, driver, stopping, options.drain_ms, runner)
    except host_control.Refused as error:
        sys.exit(str(error))
    except (OSError, ValueError, RecursionError):
        sys.exit("Cannot verify or persist managed host control state.")


if __name__ == "__main__":
    sys.exit(main())
