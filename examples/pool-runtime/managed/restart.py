"""Permit a replacement only after confirmed shutdown and a matching expired lease."""
from dataclasses import dataclass
import time

from managed.signals import FAULT_CODES, MAX_SAFE_INTEGER
from managed.supervision import Terminal

LEASE_SECONDS = 30
CHECK_SECONDS = 900
START_SECONDS = 180
REFILL_SECONDS = 6 * 60 * 60
TRANSIENT = {"database_unavailable", "lock_busy", "lease_wait"}


class Health:
    """One attempt's consecutive, regularly verified serving interval."""

    def __init__(self, run):
        self.run = run
        self.interrupted()

    def interrupted(self):
        self.since = self.last = None

    def verified(self):
        now = time.monotonic()
        if self.since is None or self.last is None or now - self.last > LEASE_SECONDS:
            self.since = now
        self.last = now
        if self.run.launches and now - self.since >= REFILL_SECONDS:
            self.run.refill()


@dataclass(frozen=True)
class Death:
    generation: int
    terminal: Terminal | None
    exited: tuple[int, bool] | None
    confirmed_at: float | None
    drained: bool
    sent_term: bool
    grace_expired: bool
    strict: bool = False
    task_stop: bool = False
    declaration: Terminal | None = None

    def veto(self):
        if self.exited is None or self.confirmed_at is None:
            return "shutdown_unverified"
        code, oom = self.exited
        if oom:
            return "oom"
        if code == 83:
            return "shutdown_timeout"
        if self.task_stop or code in (84, 130):
            return "forced_stop"
        if not self.drained:
            return "shutdown_unverified"
        if self.sent_term:
            return "supervisor_stopped_writer" if self.grace_expired else "forced_stop"
        if code not in (81, 82):
            return "unclassified_exit"
        if self.terminal and self.terminal.stop_requested:
            return "forced_stop"
        # A latched fault alone cannot explain exit 82. Require a fresh
        # observation verified against this container's actual finish time.
        record = self.declaration if code == 82 else self.terminal
        if not record or record.generation != self.generation:
            return "evidence_missing"
        if record.stop_requested:
            return "forced_stop"
        if code == 82:
            if self.terminal is not None and self.terminal != record:
                return "evidence_missing"
            if record.first_fault not in (None, "freshness_expired"):
                return "unclassified_exit"
        elif (record.first_fault not in FAULT_CODES or record.first_fault == "writer_defect"
              or (record.first_fault == "renewal_unconfirmed" and not self.strict)):
            return "unclassified_exit"
        if self.generation >= MAX_SAFE_INTEGER:
            return "lease_inconsistent"
        return None


class Recovery:
    """One decision, from verified teardown through the next startup."""

    def __init__(self, run, observer, stopping, death):
        self.run, self.observer, self.stopping = run, observer, stopping
        self.death = death
        self.trigger = "database_grace_expired" if death.grace_expired else None
        self.started = time.monotonic()
        self.deadline = None
        self.startup_timed_out = False
        self.proven = False

    def cancelled(self):
        return self.stopping.requested or self.observer.failed

    def event(self, state, cause, stage, **fields):
        self.observer.restart(state, cause, stage, trigger=self.trigger,
                              priorGeneration=self.death.generation,
                              exitCode=self.death.exited[0] if self.death.exited else None, **fields)

    def block(self, cause, stage):
        self.event("restart_blocked", cause, stage)
        return False

    def elapsed(self):
        return int((time.monotonic() - self.started) * 1000)

    def exhausted(self, cause, stage, last=None):
        self.event("restart_exhausted", cause, stage, elapsedMs=self.elapsed(), lastProbeCause=last)
        return False

    def wait(self, probe):
        if self.cancelled():
            return False
        reason = self.death.veto()
        if reason:
            return self.block(reason, "drain" if self.death.sent_term else "inspect")
        declared = self.death.exited == (82, False)
        fault = self.death.terminal.first_fault if self.death.terminal else None
        if declared or fault == "lease_lost":
            self.trigger = None
        elif fault != "freshness_expired" or not self.death.grace_expired:
            self.trigger = fault
        if self.run.launches >= 3:
            return self.exhausted("attempt_limit", "wait")
        deadline = self.started + CHECK_SECONDS
        earliest = self.death.confirmed_at + LEASE_SECONDS
        count, backoff = 0, 2
        cause = self.trigger or "lease_wait"
        delay = max(0, earliest - time.monotonic())
        while not self.cancelled():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            delay = min(delay, remaining)
            self.event("restart_waiting", cause, "wait", probeCount=count, delayMs=int(delay * 1000),
                       remainingMs=int(remaining * 1000))
            if self.cancelled():
                return False
            self.stopping.wait(min(delay, max(0, deadline - time.monotonic())))
            if self.cancelled():
                return False
            now = time.monotonic()
            if now >= deadline:
                break
            if now < earliest:
                delay = earliest - now
                continue
            count += 1
            result = probe(self.death.generation, min(7, deadline - now))
            if self.cancelled():
                return False
            if result == "expired":
                if time.monotonic() >= deadline:
                    break
                if declared:
                    self.trigger = "freshness_deadline_declared"
                elif fault == "lease_lost":
                    self.trigger = "own_expired"
                self.proven = True
                return True
            if result not in TRANSIENT:
                return self.block("competitor" if result == "competitor" else "lease_inconsistent", "database")
            cause = result
            delay, backoff = backoff, min(30, 2 * backoff)
        if self.cancelled():
            return False
        return self.exhausted("database_timeout" if cause == "database_unavailable" else "lease_timeout",
                              "database", cause if cause in TRANSIENT else None)

    def start(self, project, owner):
        if not self.proven or self.cancelled():
            return False
        self.proven = False
        self.deadline = time.monotonic() + START_SECONDS
        self.run.replace(project, owner, self.death.generation)
        self.event("restart_starting", self.trigger, "preflight", expectedGeneration=self.death.generation + 1,
                   remainingMs=max(0, int((self.deadline - time.monotonic()) * 1000)))
        self.observer.publish()
        if self.cancelled():
            return False
        if time.monotonic() >= self.deadline:
            return self.exhausted("startup_timeout", "preflight")
        return True

    def closing(self):
        # Draining has its own allowance. A refusal just before the startup
        # deadline must remain a refusal even if teardown takes a minute.
        if self.deadline is not None:
            self.startup_timed_out = time.monotonic() >= self.deadline

    def ready(self, generation):
        if (self.deadline is None or self.cancelled() or time.monotonic() >= self.deadline
                or generation != self.death.generation + 1):
            raise ValueError("Cannot confirm replacement")
        self.deadline = None
        self.run.recovered_once()
        self.event("restart_recovered", self.trigger, "serving", generation=generation, elapsedMs=self.elapsed())
        self.observer.publish()
