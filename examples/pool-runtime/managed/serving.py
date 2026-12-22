"""Bound transient readiness failures after the managed task has started."""
import subprocess
import time

from managed.docker_task import GenerationLost, GenerationUnavailable

SERVING_GRACE = 20


class Failed(Exception):
    def __init__(self, reason, code=None):
        super().__init__(reason)
        self.observer_cause = code


def require(ok, reason, code=None):
    if not ok:
        raise Failed(reason, code)


class Serving:
    """Retry only observations of an already serving generation."""

    def __init__(self, driver, stopping, token, *, decisions=None):
        self.decisions = decisions
        self.driver = driver
        self.stopping = stopping
        self.token = token
        self.paused = False

    def pause(self):
        if not self.paused:
            if getattr(self.driver, "health", None):
                self.driver.health.interrupted()
            self.driver.suspend_admission()
            self.paused = True
            if self.decisions:
                self.decisions.pause()

    def status(self, role):
        try:
            value = self.driver.status(role)
        except (TimeoutError, subprocess.TimeoutExpired):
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
        require(self.driver.live(), "a managed service exited", "service_state_unverified")
        try:
            registered = self.driver.serving_registered()
        except (TimeoutError, subprocess.TimeoutExpired):
            return False, False
        require(registered, "lost worker registration", "registration_missing")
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
            raise Failed("lost the task generation", "generation_changed") from None
        except GenerationUnavailable as error:
            return False, error.database_unavailable
        except (TimeoutError, subprocess.TimeoutExpired):
            return False, False
        require(type(generation) is int and generation == self.token, "lost the task generation", "generation_changed")
        return healthy, False

    def check(self):
        deadline = time.monotonic() + SERVING_GRACE
        self.driver.probe_deadline = deadline
        try:
            while not self.stopping.is_set():
                healthy, unavailable = self.observe()
                if self.stopping.is_set():
                    return
                if not healthy:
                    self.pause()
                # A slow final lease read can outlive the process that
                # answered the health probes. Recheck before readmission
                # or attributing an outage to the database.
                if ((healthy and self.paused) or unavailable) and time.monotonic() < deadline:
                    require(self.driver.live(), "a managed service exited", "service_state_unverified")
                    if self.stopping.is_set():
                        return
                left = deadline - time.monotonic()
                if left <= 0:
                    raise Failed("readiness grace expired", "readiness_grace_expired")
                if healthy:
                    if self.paused:
                        self.driver.admission(self.token)
                        self.paused = False
                        if self.decisions and not self.stopping.is_set():
                            self.decisions.resume(self.token)
                    return
                self.stopping.wait(min(1, left))
                if self.stopping.is_set():
                    return
                if time.monotonic() >= deadline:
                    if unavailable:
                        self.driver.serving_failure = "database_grace_expired"
                        raise Failed("database_grace_expired")
                    raise Failed("readiness grace expired", "readiness_grace_expired")
        finally:
            self.driver.probe_deadline = None
