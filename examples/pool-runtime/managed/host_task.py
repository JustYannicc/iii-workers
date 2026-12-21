"""Translate checks on a managed task into host events at their point of observation."""
import subprocess
import sys

from managed.host_schema import FAILURE_CAUSES
from managed.host_signals import observing
from supervise import Shutdown


class SupervisorShutdown(Shutdown):
    # Shutdown.begin() also starts the cleanup clock after a failure.
    requested = False

    def request(self, *_):
        self.requested = True
        self.begin()


class Progress:
    def __init__(self, driver):
        self.driver = driver
        self.observer = getattr(driver, "observer", None)
        self.stage = "preflight"
        self.pending = None

    def record(self, state, cause, service=None, **data):
        if self.observer:
            self.observer.record(state, cause, self.stage, service, **data)

    def enter(self, stage, cause="checking", service=None, **data):
        self.stage = stage
        self.pending = None
        self.reset()
        self.record("stage", cause, service, **data)

    def reset(self):
        if hasattr(self.driver, "clear_failure"):
            self.driver.clear_failure()

    def failed_probe(self, fallback, service=None):
        cause = getattr(self.driver, "failure_cause", None)
        if cause in FAILURE_CAUSES:
            return cause, self.driver.failure_service
        return fallback, service

    def failure(self, error):
        if self.stage == "serving" and getattr(self.driver, "serving_failure", None) == "database_grace_expired":
            self.record("failure", "database_grace_expired")
            return
        fallback = getattr(error, "observer_cause", None)
        if fallback not in FAILURE_CAUSES:
            fallback = "command_timeout" if isinstance(error, (TimeoutError, subprocess.TimeoutExpired)) else "command_failed"
        if fallback == "startup_timeout":
            if self.pending:
                self.record("failure", *self.pending)
            self.record("failure", fallback)
        else:
            self.record("failure", *self.failed_probe(fallback))


def run_locked(run, driver, stopping, drain_ms, supervise):
    with observing(run, driver, stopping) as observer:
        try:
            result = supervise(driver, stopping, drain_ms)
        finally:
            observer.record("stage", "cleaning_up", "cleanup")
            try:
                driver.cleanup()
            except Exception:
                observer.record("failure", "cleanup_failed", "cleanup")
                sys.exit("Task cleanup failed. Check project containers and private volumes.")
        if result == 0:
            try:
                run.stopped()
            except Exception:
                observer.record("failure", "stop_unverified", "cleanup")
                raise
            observer.stopped = True
        else:
            print("Managed host blocked. Verify shutdown and reconcile before starting again.",
                  file=sys.stderr)
        return result
