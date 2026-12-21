"""Collect the original writer's exit before a stop can be mistaken for a fault."""
import re
import subprocess
import time

from managed.restart import Death

STATE = "{{.Id}} {{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}} {{.State.Pid}}"
EXPECTED = {"engine", "proxy", "pools", "access", "ledger", "watch"}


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
        writer = state.removesuffix(b" 0 0")
    return writer


class ShutdownProof:
    """A positive, independent inspection is required before any automatic recovery."""

    def __init__(self, driver, stopping, generation):
        self.driver = driver
        self.stopping = stopping
        self.generation = generation
        self.confirmed_at = None
        self.grace = driver.serving_failure == "database_grace_expired"
        self.sent_term = False
        self.unverified = False

    def before_drain(self, deadline):
        try:
            inspect(self.driver, min(deadline, time.monotonic() + 1))
        except (OSError, ValueError, subprocess.SubprocessError):
            self.unverified = True

    def observe(self, deadline, writer):
        # Only a serving failure enters here. Leave the normal stop path alone.
        # Close readiness first and spend any waiting time inside the writer budget.
        driver = self.driver
        until = min(deadline, time.monotonic() + min(10, max(0, writer - 6)))
        try:
            while not self.stopping.requested:
                result = inspect(driver, deadline, watch_stopped=True)
                if result is not None:
                    driver.report_writer_exit(result, driver.started["pools"])
                    self.confirmed_at = time.monotonic()
                    return
                if not self.grace:
                    driver.writer_evidence.observe()
                    current = driver.writer_evidence.last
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
        return Death(self.generation, driver.writer_terminal, driver.writer_exit,
                     self.confirmed_at, clean and not self.unverified, self.sent_term, self.grace,
                     strict=not driver.pause_enabled)
