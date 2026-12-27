"""Collect the original writer's exit before a stop can be mistaken for a fault."""
from datetime import datetime, timezone
import re
import subprocess
import time

from managed import signals
from managed.restart import Death
from managed.supervision import NS_PER_MS, TOLERANCE_NS

STATE = ('{{.Id}} {{index .Config.Labels "com.docker.compose.service"}} {{.State.Status}} '
         '{{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}} {{.State.Pid}} {{.State.FinishedAt}}')
EXPECTED = frozenset({"engine", "proxy", "pools", "access", "ledger", "watch"})
RUNNING = rb"running 0 false 0 [1-9][0-9]*"
EXITED = rb"exited [0-9]{1,3} (true|false) 0 0"
PEER_STATES = {"running": RUNNING, "created": rb"created 0 false 0 0", "exited": rb"exited 0 false 0 0"}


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
    peers = dict.fromkeys(EXPECTED - {"pools"}, "running")
    if watch_stopped:
        peers["watch"] = "exited"
    return inspect_phase(driver, deadline, peers)


def inspect_phase(driver, deadline, peers):
    """Match the writer and every peer against the original IDs and this phase's required states."""
    children = driver.started.copy()
    if ("pools" in peers or set(children) != {"pools", *peers}
            or len(set(children.values())) != len(children)
            or any(not re.fullmatch(r"[0-9a-f]{64}", ident) for ident in children.values())):
        raise ValueError
    gateway = vars(driver).get("gateway")
    detached = gateway is None or gateway.removed.is_set()
    members = driver.docker("ps", "-aq", "--no-trunc", "--filter",
                            "label=com.docker.compose.project=" + driver.project,
                            timeout=min(2, deadline - time.monotonic())).decode("ascii").splitlines()
    # Removal can race this snapshot. Only the ID returned by this attempt's
    # create may straddle it. Retirement separately proves disappearance.
    if not detached and gateway.ident:
        if gateway.ident in members:
            if gateway.ident in children.values() or not re.fullmatch(r"[0-9a-f]{64}", gateway.ident):
                raise ValueError
            members.remove(gateway.ident)
        elif not gateway.removing:
            raise ValueError
    if sorted(members) != sorted(children.values()):
        raise ValueError
    rows = driver.docker("inspect", "--format", STATE, *children.values(),
                         timeout=min(2, deadline - time.monotonic())).splitlines()
    writer = None
    for (name, original), row in zip(children.items(), rows, strict=True):
        ident, role, rest = row.split(b" ", 2)
        state, _, finished = rest.rpartition(b" ")
        if ident != original.encode("ascii") or role != name.encode("ascii"):
            raise ValueError
        if name != "pools":
            required = PEER_STATES.get(peers[name])
            if required is None or not re.fullmatch(required, state):
                raise ValueError
            continue
        if re.fullmatch(RUNNING, state):
            continue
        if not re.fullmatch(EXITED, state):
            raise ValueError
        writer = state.removesuffix(b" 0 0"), finished_ns(finished)
    return writer


def ended(driver, name, deadline, *, killed=False):
    """Whether Docker confirms that this original container is dead, whatever its exit code."""
    ident = driver.started[name]
    if killed:
        # Our two seconds for KILL can pass before the container has exited.
        driver.docker("wait", ident, timeout=min(2, deadline - time.monotonic()))
    row = driver.docker("inspect", "--format", STATE, ident, timeout=min(2, deadline - time.monotonic()))
    found, role, rest = row.split(b" ", 2)
    return ((found, role) == (ident.encode("ascii"), name.encode("ascii"))
            and re.fullmatch(EXITED, rest.rpartition(b" ")[0]) is not None)


def await_renewal(driver, stopping, stopped, *, cutoff=None, on_exit=None):
    """Return the original cutoff for one positive readiness pass after renewal."""
    evidence = driver.writer_evidence
    if not evidence or stopping.requested or stopped():
        return None
    container = driver.started["pools"]
    current = evidence.observed_deadline(container)
    if not current or current["firstFault"]:
        return None
    original = current["freshnessDeadlineAt"]
    start, wall = evidence.clock()
    left = original * NS_PER_MS - wall
    if evidence.clock_uncertain or not 0 < left <= 10_000_000_000:
        return None
    end = start + min(10_000_000_000, left + TOLERANCE_NS)
    if cutoff is not None:
        end = min(end, int(cutoff * 1e9))
    while not stopping.requested and not stopped():
        now, wall = evidence.clock()
        if now >= end or wall >= original * NS_PER_MS + TOLERANCE_NS or evidence.clock_uncertain:
            return None
        result = inspect(driver, end / 1e9)
        if result is not None:
            if on_exit:
                on_exit(result)
            return None
        current = evidence.observed_deadline(container)
        if not current or current["firstFault"]:
            return None
        now, wall = evidence.clock()
        if now >= end or wall >= original * NS_PER_MS + TOLERANCE_NS or evidence.clock_uncertain:
            return None
        if current["freshnessDeadlineAt"] > original:
            return None if stopping.requested or stopped() else end / 1e9
        stopping.wait(min(0.25, (end - now) / 1e9))
    return None


class ShutdownProof:
    """A positive, independent inspection is required before any automatic recovery."""

    def __init__(self, driver, stopping, generation):
        self.driver = driver
        self.stopping = stopping
        self.generation = generation
        self.confirmed_at = None
        self.exit = None
        self.declaration = None
        self.grace = driver.serving_failure == "database_grace_expired"
        self.sent_term = False
        self.unverified = False
        self.task_stop = False
        self.wait_started = None

    def retry_readiness(self, serving, writer):
        """One last observation, never another serving grace period."""
        serving.pause()
        self.wait_started = time.monotonic()
        cutoff = self.wait_started + min(10, max(0, writer - 6))

        def veto():
            return self.stop_requested() or self.unverified

        def exited(result):
            self.exit = result

        try:
            cutoff = await_renewal(self.driver, self.stopping, veto, cutoff=cutoff, on_exit=exited)
            if cutoff is None or veto() or time.monotonic() >= cutoff:
                return False
            self.driver.probe_deadline = cutoff
            began, healthy = time.monotonic(), False
            try:
                healthy, _ = serving.observe()
            finally:
                if not healthy and not self.stopping.is_set():
                    serving.tell(time.monotonic() - began)
                # Nothing later in this look can repair what it failed to verify.
                self.unverified = self.unverified or serving.unverified
            if not healthy or veto() or not self.driver.live():
                return False
            current = self.driver.writer_evidence.observed_deadline(self.driver.started["pools"])
            if not current or current["firstFault"] or veto() or time.monotonic() >= cutoff:
                return False
            self.driver.admission(self.generation)
            serving.paused = False
            return True
        except (OSError, ValueError, subprocess.SubprocessError):
            self.unverified = True
            return False
        finally:
            self.driver.probe_deadline = None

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
            result = inspect(self.driver, min(deadline, time.monotonic() + 1))
            if self.exit is not None and result != self.exit:
                raise ValueError
            self.exit = result
        except (OSError, ValueError, subprocess.SubprocessError):
            self.unverified = True

    def observe(self, deadline, writer):
        # Only a serving failure enters here. Leave the normal stop path alone.
        # Close readiness first and spend any waiting time inside the writer budget.
        driver = self.driver
        until = min(deadline, time.monotonic() + min(10, max(0, writer - 6)))
        try:
            while True:
                stopped = self.stop_requested()
                result = inspect(driver, deadline, watch_stopped=True)
                if self.exit is not None and result != self.exit:
                    raise ValueError
                if result is not None:
                    self.exit = result
                    container = driver.started["pools"]
                    driver.report_writer_exit(result[0], container)
                    self.confirmed_at = time.monotonic()
                    if result[0] == b"exited 82 false" and not stopped and not self.unverified:
                        self.declaration = driver.writer_evidence.deadline_exit(container, result[1])
                    return
                if stopped or self.wait_started is not None:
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
        if stopped or self.driver.writer_exit is not None:
            # Docker can prove death with a nonzero wrapper exit. Such an
            # exit still fails the clean drain and never permits a launch.
            self.confirmed_at = time.monotonic()

    def finish(self, clean):
        driver = self.driver
        # Our own TERM also creates a marker. It must veto recovery without
        # obscuring the operator message for a confirmed supervisor stop.
        if not self.sent_term:
            self.stop_requested()
        return Death(self.generation, driver.writer_terminal, driver.writer_exit,
                     self.confirmed_at, clean and not self.unverified, self.sent_term, self.grace,
                     strict=not driver.pause_enabled, task_stop=self.task_stop,
                     declaration=self.declaration)
