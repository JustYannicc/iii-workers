"""Collect the original writer's exit before a stop can be mistaken for a fault."""
from datetime import datetime, timezone
import re
import subprocess
import time

from managed import signals
from managed.restart import Death
from managed.supervision import NS_PER_MS, TOLERANCE_NS

STATE = "{{.Id}} {{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}} {{.State.Pid}} {{.State.FinishedAt}}"
EXPECTED = {"engine", "proxy", "pools", "access", "ledger", "watch"}


def finished_ns(raw):
    # Docker serializes UTC time with zero to nine fractional digits.
    match = re.fullmatch(rb"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(?:\.([0-9]{1,9}))?Z", raw)
    if not match:
        raise ValueError
    utc = datetime.fromisoformat(match[1].decode("ascii")).replace(tzinfo=timezone.utc)
    if utc.year < 1970:
        raise ValueError
    return int(utc.timestamp()) * 1_000_000_000 + int((match[2] or b"").ljust(9, b"0"))


def inspect(driver, deadline, *, watch_stopped=False):
    children = driver.started
    if set(children) != EXPECTED or len(set(children.values())) != len(EXPECTED):
        raise ValueError
    members = driver.docker("ps", "-aq", "--no-trunc", "--filter",
                            "label=com.docker.compose.project=" + driver.project,
                            timeout=min(2, deadline - time.monotonic())).decode("ascii").splitlines()
    if sorted(members) != sorted(children.values()):
        raise ValueError
    rows = driver.docker("inspect", "--format", STATE, *children.values(),
                         timeout=min(2, deadline - time.monotonic())).splitlines()
    writer = None
    for (name, original), row in zip(children.items(), rows, strict=True):
        ident, _, state = row.partition(b" ")
        state, _, finished = state.rpartition(b" ")
        if ident != original.encode("ascii"):
            raise ValueError
        if name == "watch" and watch_stopped:
            if state != b"exited 0 false 0 0":
                raise ValueError
            continue
        if re.fullmatch(rb"running 0 false 0 [1-9][0-9]*", state):
            continue
        if name != "pools" or not re.fullmatch(rb"exited [0-9]{1,3} (true|false) 0 0", state):
            raise ValueError
        writer = state.removesuffix(b" 0 0"), finished_ns(finished)
    return writer


def await_renewal(driver, stopping, stopped):
    """Admission is closed. A renewal permits another readiness check only."""
    evidence = driver.writer_evidence
    container = driver.started["pools"]
    if not evidence or stopping.requested or stopped():
        return False
    current = evidence.observed_deadline(container)
    if not current or current["firstFault"]:
        return False
    original = current["freshnessDeadlineAt"]
    start, wall = evidence.clock()
    left = original * NS_PER_MS - wall
    if evidence.clock_uncertain or not 0 < left <= 10_000_000_000:
        return False
    end = start + min(10_000_000_000, left + TOLERANCE_NS)
    while not stopping.requested and not stopped():
        now, wall = evidence.clock()
        if now >= end or wall >= original * NS_PER_MS + TOLERANCE_NS or evidence.clock_uncertain:
            return False
        if inspect(driver, end / 1e9) is not None:
            return False
        current = evidence.observed_deadline(container)
        if not current or current["firstFault"]:
            return False
        now, wall = evidence.clock()
        if now >= end or wall >= original * NS_PER_MS + TOLERANCE_NS or evidence.clock_uncertain:
            return False
        if current["freshnessDeadlineAt"] > original:
            return not stopping.requested and not stopped()
        stopping.wait(min(0.25, (end - now) / 1e9))
    return False


class ShutdownProof:
    """A positive, independent inspection is required before any automatic recovery."""

    def __init__(self, driver, stopping, generation):
        self.driver = driver
        self.stopping = stopping
        self.generation = generation
        self.confirmed_at = None
        self.exit = None
        self.grace = driver.serving_failure == "database_grace_expired"
        self.sent_term = False
        self.unverified = False
        self.task_stop = False

    def stop_requested(self):
        # A wrapper can receive TERM after the last writer publication.
        if not self.task_stop:
            try:
                self.task_stop = signals.task_stop_requested(
                    self.driver.writer_evidence.directory, self.driver.supervision)
            except (AttributeError, OSError, ValueError):
                self.unverified = True
        return self.task_stop or self.stopping.requested

    def before_drain(self, deadline):
        self.stop_requested()
        try:
            self.exit = inspect(self.driver, min(deadline, time.monotonic() + 1))
        except (OSError, ValueError, subprocess.SubprocessError):
            self.unverified = True

    def observe(self, deadline, writer):
        # Only a serving failure enters here. Leave the normal stop path alone.
        # Close readiness first and spend any waiting time inside the writer budget.
        driver = self.driver
        until = min(deadline, time.monotonic() + min(10, max(0, writer - 6)))
        try:
            while not self.stop_requested():
                result = inspect(driver, deadline, watch_stopped=True)
                if self.exit is not None and result != self.exit:
                    raise ValueError
                if result is not None:
                    self.exit = result
                    driver.report_writer_exit(result[0], driver.started["pools"])
                    self.confirmed_at = time.monotonic()
                    return
                if not self.grace:
                    current = driver.writer_evidence.observe(serving=False)
                    if not current or not current["firstFault"] or current["stopRequested"]:
                        return
                left = until - time.monotonic()
                if left <= 0:
                    return
                time.sleep(min(left, 0.25))
        except (OSError, ValueError, subprocess.SubprocessError):
            self.unverified = True

    def stopped_by_host(self, stopped):
        self.sent_term = True
        if stopped:
            self.confirmed_at = time.monotonic()

    def finish(self, clean):
        driver = self.driver
        self.stop_requested()
        return Death(self.generation, driver.writer_terminal, driver.writer_exit,
                     self.confirmed_at, clean and not self.unverified, self.sent_term, self.grace,
                     strict=not driver.pause_enabled, task_stop=self.task_stop)
