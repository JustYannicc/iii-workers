"""Supervise the ordinary Gateway on the task engine. The writer owns admission."""
import http.client
import subprocess
import time

from managed.front_control import Launch
from managed.front_lifecycle import Front, Member
from managed.front_peer import require
from managed.front_work import Withdrawn
from managed.gateway_container import GatewayContainer, Reading

LOSS_SECONDS = 30
PROBE_SECONDS = 5


class Readiness:
    """A complete negative answer is evidence that Gateway can still answer."""

    def __init__(self, startup):
        self.deadline = startup
        self.served = False
        self.unready_since = None
        self.alarmed = False

    def update(self, reading, now, permitted):
        if now >= self.deadline:
            raise TimeoutError
        alarm = None
        if reading is Reading.UNCONFIGURED and not self.served:
            self.deadline = now + 90
        elif reading is Reading.READY and permitted:
            self.served = True
        if self.served and reading is not Reading.UNKNOWN:
            self.deadline = now + LOSS_SECONDS
        if not permitted or reading in (Reading.READY, Reading.UNCONFIGURED):
            self.unready_since = None
            self.alarmed = False
        elif self.served and (reading is Reading.UNREADY or self.unready_since is not None):
            if self.unready_since is None:
                self.unready_since = now
            if not self.alarmed and now - self.unready_since >= LOSS_SECONDS:
                self.alarmed = True
                alarm = "prolonged_unavailability"
        if not permitted and reading is Reading.READY:
            return "deferred", alarm
        return reading.value, alarm


def supervised(driver, generation, stopping):
    attempt = driver.supervision
    launch = Launch(attempt.run_sequence, attempt.launch_ordinal, generation)
    ops = GatewayContainer(driver)
    driver.gateway = ops
    return Gateway(launch, ops, stopping)


class Gateway(Front):
    """Use the same dispatch, evidence writer and retirement clocks as the private front."""

    def _connect(self):
        self._record("core_ready")
        self._record("gateway_create", durable=True)
        self.active(self.startup)
        try:
            ident = self.ops.create(self.startup)
        except Exception:
            self.uncertain = self.ops.uncertain
            raise
        self.members["gateway"] = Member(ident, False)
        self.active(self.startup)
        require(self.work.read(self.ops.inspect, "created", self.startup))
        self._record("gateway_start", durable=True)
        self.active(self.startup)
        # Docker may have started the process before it replies. Let withdrawal
        # send TERM immediately, then collect the start before proving exit.
        result = self.ops.start_result = self.work.begin(self.ops.start, self.startup)
        self.members["gateway"] = Member(ident, True)
        while not result.done():
            self.active(self.startup)
            self.wake.wait(0.01)
            self.wake.clear()
        result.result()
        self.active(self.startup)
        self._record("checking")

    def _serve(self):
        try:
            self._watch()
        except Withdrawn:
            self._hold()
            raise

    def _hold(self):
        """Keep Gateway while the core stops, for the answers the writer still finishes.

        The writer refuses new requests itself. Its end closes every relayed
        connection, and the core withdraws right after it. No limit here: the
        core's own deadline holds, and it withdraws on every way out.
        """
        self.available = False
        self._record("withdrawing")
        self.held = True
        while self.withdrawn is None and self.decisions is not None and self.decisions.withdrawn is None:
            self.wake.wait(0.1)
            self.wake.clear()

    def _watch(self):
        health = Readiness(self.startup)
        pending = None
        next_probe = 0
        reconnecting = False
        change = None
        while True:
            self.wake.clear()
            self.active(health.deadline)
            require(not self.ops.fault.is_set())
            with self.mutex:
                paused = self.pause_at is not None
                self.pause_at = None
            if self.ops.change is not change:
                change = self.ops.change
                if not reconnecting:
                    self.available = False
                    self._record("reconnecting")
                    reconnecting = True
                    next_probe = 0
            if paused:
                self._record("deferred")
                health.unready_since = None
                next_probe = 0
            now = time.monotonic()
            if pending is None and now >= next_probe:
                end = min(health.deadline, now + PROBE_SECONDS)
                epoch = self.epoch
                revision = change
                pending = self.work.begin(self.ops.probe, end)
            reading = candidate = None
            if pending is not None and pending.done():
                try:
                    reading, candidate = pending.result()
                except (http.client.HTTPException, OSError, subprocess.SubprocessError,
                        ValueError, KeyError, TypeError, AttributeError):
                    reading = Reading.UNKNOWN
                pending = None
                if time.monotonic() >= end:
                    reading = Reading.UNKNOWN
            elif pending is not None and now >= end and now >= next_probe:
                # Do not queue another probe behind a hung one or accept its late answer.
                reading = Reading.UNKNOWN
            if reading is not None:
                now = time.monotonic()
                self.active(health.deadline)
                require(not self.ops.fault.is_set())
                if self.ops.change is not revision:
                    # Do not publish an earlier in-flight result over a newer loss.
                    reading = Reading.UNKNOWN
                if reading is not Reading.UNKNOWN:
                    if self.ops.worker_id and self.ops.worker_id != candidate:
                        self._record("reconnected")
                    self.ops.worker_id = candidate
                    self.ops.candidate = None
                    reconnecting = False
                with self.mutex:
                    phase, alarm = health.update(reading, now, self._permitted(epoch))
                    self.available = phase == "serving"
                if health.served:
                    self.reason = "evidence_lost"
                self._record(phase, alarm)
                next_probe = now + (5 if phase in ("serving", "awaiting_configuration") else 1)
            delay = 0.05 if pending is not None else max(0, next_probe - time.monotonic())
            if self.wake.wait(min(delay, 0.1, max(0, health.deadline - time.monotonic()))):
                next_probe = 0
