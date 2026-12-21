"""Start one private managed task. Only Pools can acquire or release the lease."""
import math
from pathlib import Path
import signal
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from managed.docker_task import DockerTask, GenerationLost, GenerationUnavailable
from supervise import COMPOSE_SECONDS, SHUTDOWN_SECONDS, Shutdown

WATCH_SECONDS = 10
WRITER_MARGIN = 6
CLIENT_SECONDS = 4
PROXY_SECONDS = 119
SERVING_GRACE = 20


class Stopping(Exception):
    pass


class Failed(Exception):
    pass


def writer_seconds(drain_ms):
    seconds = math.ceil(drain_ms / 1000) + WRITER_MARGIN
    if not 0 < drain_ms or (
        WATCH_SECONDS + seconds + CLIENT_SECONDS + COMPOSE_SECONDS >= SHUTDOWN_SECONDS
    ):
        raise Failed("POOL_DRAIN_MS does not fit the task stop budget")
    return seconds


def require(ok, reason):
    if not ok:
        raise Failed(reason)


class Serving:
    """Retry only observations of an already serving generation."""

    def __init__(self, driver, stopping, token):
        self.driver = driver
        self.stopping = stopping
        self.token = token
        self.paused = False

    def pause(self):
        if not self.paused:
            self.driver.suspend_admission()
            self.paused = True

    def status(self, role):
        try:
            value = self.driver.status(role)
        except (TimeoutError, subprocess.TimeoutExpired):
            self.pause()
            return False
        if role == "ledger":
            require(value in ({"state": "ready"}, {"state": "unavailable"}), "invalid Ledger status")
            return value["state"] == "ready"
        require(isinstance(value, dict) and type(value.get("ready")) is bool, "invalid readiness")
        if role == "access":
            require(set(value) == {"ready"}, "invalid Access status")
        else:
            require(type(value.get("protocol")) is int and value["protocol"] == 1, "invalid Pools status")
            if value["ready"]:
                require(set(value) == {"protocol", "ready"}, "invalid Pools status")
            else:
                require(set(value) == {"protocol", "ready", "reason"} and
                        value["reason"] in ("starting", "access_unavailable", "ledger_unavailable"),
                        "Pools stopped or invalid status")
        return value["ready"]

    def observe(self):
        require(self.driver.live(), "a managed service exited")
        require(self.driver.serving_registered(), "lost worker registration")
        healthy = True
        for role in ("pools", "ledger", "access"):
            if not self.status(role):
                healthy = False
                self.pause()
        # Only a positive connection failure on this final check can identify
        # database unavailability. No evidence carries across attempts.
        try:
            generation = self.driver.generation()
        except GenerationLost:
            raise Failed("lost the task generation") from None
        except GenerationUnavailable as error:
            return False, error.database_unavailable
        except (TimeoutError, subprocess.TimeoutExpired):
            return False, False
        require(type(generation) is int and generation == self.token, "lost the task generation")
        return healthy, False

    def check(self):
        deadline = time.monotonic() + SERVING_GRACE
        self.driver.probe_deadline = deadline
        try:
            while not self.stopping.is_set():
                healthy, unavailable = self.observe()
                if self.stopping.is_set():
                    return
                if healthy and time.monotonic() < deadline:
                    if self.paused:
                        self.driver.admission(self.token)
                        self.paused = False
                    return
                self.pause()
                left = deadline - time.monotonic()
                if left > 0:
                    self.stopping.wait(min(1, left))
                if self.stopping.is_set():
                    return
                if time.monotonic() >= deadline:
                    if unavailable:
                        self.driver.serving_failure = "database_grace_expired"
                        raise Failed("database_grace_expired")
                    raise Failed("readiness grace expired")
        finally:
            self.driver.probe_deadline = None


class Task:
    def __init__(self, driver, stopping):
        self.driver = driver
        self.stopping = stopping
        self.started = set()
        self.token = None
        self.stage = "preflight"

    def check(self):
        if self.stopping.is_set():
            raise Stopping
        require(self.driver.live(), "a managed service exited")
        if self.token is not None:
            require(self.driver.generation() == self.token, "lost the task generation")
        if self.stopping.is_set():
            raise Stopping

    def start(self, name):
        self.stage = "starting " + name
        self.check()
        # Even a timed-out start can have created a running child.
        self.started.add(name)
        self.driver.start(name)

    def wait_for(self, stage, probe, seconds=180):
        self.stage = stage
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            self.check()
            if probe():
                require(time.monotonic() < deadline, "startup timeout")
                self.check()
                return
            self.stopping.wait(0.5)
        raise Failed("startup timeout")

    def recovered(self):
        status = self.driver.status("pools")
        if status.get("ready") is True:
            raise Failed("unexpected Access before this task started it")
        if status != {"protocol": 1, "ready": False, "reason": "access_unavailable"}:
            return False
        if not self.driver.sockets_ready():
            return False
        token = self.driver.generation()
        require(type(token) is int and token > 0, "cannot confirm writer generation")
        self.token = token
        return True

    def ready(self):
        return (self.driver.status("access").get("ready") is True
                and self.driver.status("pools") == {"protocol": 1, "ready": True})

    def run(self):
        self.driver.preflight()
        self.start("engine")
        self.wait_for("engine dependencies", self.driver.dependencies)
        self.start("proxy")
        self.wait_for("proxy socket and liveness", self.driver.proxy_ready)
        self.start("pools")
        self.wait_for("Pools recovery and socket checks", self.recovered)
        self.start("access")
        self.wait_for("Access and Pools readiness", self.ready)
        for action in ("grant-enrollment", "link-enrollment", "grant-sampling"):
            self.stage = action
            self.check()
            self.driver.grant(action)
        self.start("ledger")
        self.start("watch")
        self.wait_for("managed worker registration", self.driver.registered)
        self.stage = "final readiness"
        require(self.ready(), "lost readiness")
        self.check()
        self.driver.admission(self.token)
        self.stage = "serving"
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
                require(healthy, "lost readiness")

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
    except Exception as error:
        if task.stage == "serving" and stopping.is_set() and isinstance(error, (TimeoutError, subprocess.TimeoutExpired)):
            success = True
        else:
            reason = str(error) if isinstance(error, Failed) else "check failed"
            print(f"Managed task failed during {task.stage}: {reason}", file=sys.stderr)
    finally:
        clean = task.shutdown(writer)
        if not clean:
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

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True, type=Path)
    parser.add_argument("--inputs", required=True, type=Path)
    parser.add_argument("--task", required=True, type=Path)
    parser.add_argument("--pool", required=True)
    parser.add_argument("--drain-ms", type=int, default=90_000)
    sampling_options(parser)
    options = parser.parse_args(argv)
    stopping = Shutdown()
    signal.signal(signal.SIGINT, stopping.begin)
    signal.signal(signal.SIGTERM, stopping.begin)
    os.umask(0o077)
    try:
        writer_seconds(options.drain_ms)
        driver = DockerTask(options.base.resolve(strict=True), options.inputs, options.task,
                            options.pool, options.drain_ms, options.sampling_inputs, options.snapshot_only)
    except (Failed, KeyError, ValueError, OSError):
        sys.exit("Check the base file, POOLS_IMAGE and drain budget.")
    driver.probe_stop = stopping
    try:
        if not all(host_control.outside_control(path) for path in
                   (HERE.parent, options.base, options.task, options.inputs)):
            sys.exit("Keep the release, base, task and inputs separate from managed host control.")
        with host_control.running(driver.project) as run:
            driver.supervision = run.attempt
            print("Managed task project", driver.project, flush=True)
            try:
                result = supervise(driver, stopping, options.drain_ms)
            finally:
                try:
                    driver.cleanup()
                except Exception:
                    sys.exit("Task cleanup failed. Check project containers and private volumes.")
            if result == 0:
                run.stopped()
            else:
                print("Managed host blocked. Verify shutdown and reconcile before starting again.",
                      file=sys.stderr)
            return result
    except host_control.Refused as error:
        sys.exit(str(error))
    except (OSError, ValueError, RecursionError):
        sys.exit("Cannot verify or persist managed host control state.")


if __name__ == "__main__":
    sys.exit(main())
