"""Dispatch and retire one front per admitted writer."""
from dataclasses import dataclass
import re
from threading import Event, Lock, Thread
import sys
import time

from managed.front_control import handshake_end
from managed.front_history import History
from managed.front_peer import require
from managed.front_serial import Serial
from managed.front_retire import FINAL_END, retire
from managed.front_work import Operations, Withdrawn


@dataclass(frozen=True)
class Member:
    ident: str
    started: bool


class Front:
    """The core only publishes decisions. Join after writer proof, before any cleanup.

    Operations must honor absolute monotonic deadlines and never retry a
    mutation. Read-only startup operations observe ops.cancelled. Creation
    and start always return the original identity or raise on uncertainty.
    The worker owns the original IDs and control channel. Only the
    kill watchdog may signal the Gateway independently of that worker.
    """

    def __init__(self, launch, ops, stopping, *, history=None):
        self.decisions = None
        self.stopping = stopping
        self.launch = launch
        self.ops = ops
        self.cancelled = ops.cancelled
        require(isinstance(self.cancelled, Event) and not self.cancelled.is_set())
        self.began = time.monotonic()
        self.startup = self.began + 90
        self.history = history or History(launch, self.began)
        self.members = {}
        self.channel = None
        self.uncertain = False
        self.released = False
        self.available = False
        self.mutex = Lock()
        self.wake = Event()
        self.withdrawn = None
        self.held = False
        self.pause_at = None
        self.restored = True
        self.epoch = 0
        self.worker = Thread(target=self._run, name="managed-front", daemon=True)
        self.reason = "start_failed"

    def start(self):
        self.worker.start()

    def pause(self, decided=None):
        with self.mutex:
            if self.withdrawn is None:
                self.available = False
                self.epoch += 1
                self.restored = False
                if self.pause_at is None:
                    self.pause_at = time.monotonic() if decided is None else decided
        self.wake.set()

    def resume(self, generation):
        if type(generation) is not int or generation != self.launch.generation:
            self.withdraw()
            return
        with self.mutex:
            self.restored = True
        self.wake.set()

    def withdraw(self):
        self._cancel()

    def _cancel(self):
        with self.mutex:
            if self.withdrawn is None:
                decided = self.decisions.withdrawn if self.decisions else None
                self.withdrawn = time.monotonic() if decided is None else decided
            self.available = False
        self.cancelled.set()
        self.wake.set()

    def join(self):
        require(self.withdrawn is not None)
        self.worker.join(max(0, self.withdrawn + FINAL_END - time.monotonic()))
        require(not self.worker.is_alive() and self.released)

    def active(self, deadline):
        if self.decisions:
            if self.decisions.failed or self.decisions.expired():
                raise ValueError
            if self.decisions.withdrawn is not None:
                raise Withdrawn
        if self.withdrawn is not None or self.stopping.is_set():
            raise Withdrawn
        if time.monotonic() >= deadline:
            raise TimeoutError
        require(not self.history.failed)

    def _record(self, phase, reason=None, *, durable=False, observed=None):
        now = time.monotonic()
        if observed is None:
            observed = now
        wall = time.time_ns() // 1_000_000 - int((now - observed) * 1000)
        epoch = self.epoch

        def publish():
            if phase == "serving" and (not self.available or not self._permitted(epoch)):
                return
            self.history.record(phase, reason, observed=observed, wall=wall)
        future = self.publications.submit(publish)
        if durable:
            future.result(timeout=max(0, self.startup - time.monotonic()))

    def _create(self, role):
        self.active(self.startup)
        self._record(role + "_create", durable=True)
        self.active(self.startup)
        self.uncertain = True
        ident = self.ops.create(role, self.launch, min(time.monotonic() + 5, self.startup))
        require(re.fullmatch("[0-9a-f]{64}", ident)
                and ident not in {item.ident for item in self.members.values()})
        created = Member(ident, False)
        require(self.ops.inspect({**self.members, role: created}, min(time.monotonic() + 2, self.startup)) is True)
        self.members[role] = created
        self.uncertain = False
        self.active(self.startup)
        self._record(role + "_start", durable=True)
        self.active(self.startup)
        started = time.monotonic()
        end = handshake_end(started, self.startup) if role == "gateway" else min(started + 60, self.startup)
        self.uncertain = True
        self.members[role] = Member(ident, True)
        self.work.read(self.ops.start, role, ident, end, starting=True)
        self.uncertain = False
        self.active(end)
        require(self.work.read(self.ops.inspect, self.members.copy(), end) is True)
        return end

    def _connect(self):
        self.active(self.startup)
        self._record("core_ready")
        require(self.work.read(self.ops.inspect, {}, self.startup) is True)
        end = self._create("settings")
        self._record("settings_read")
        self.active(end)
        require(self.work.read(self.ops.settings, self.members["settings"].ident, end) is True)
        self.active(end)
        end = self._create("gateway")
        self.active(end)
        self._record("hello")
        self.channel = self.work.read(self.ops.connect, self.members["gateway"].ident, self.launch, end,
                                      connecting=True)
        self.reason = "control_lost"
        while self.channel.poll() != "ready":
            self.active(end)
            self.wake.wait(0.01)
            self.wake.clear()
        self.active(end)
        self._record("checking")

    def _permitted(self, epoch):
        return (self.withdrawn is None and not self.stopping.is_set() and self.epoch == epoch and self.restored
                and self.pause_at is None and not self.history.failed
                and (self.decisions is None or self.decisions.permitted()))

    def _grant(self, epoch, deadline):
        # Under the short decision lock. current() reads only the local
        # stop/generation latch. All external checks run on the probe worker.
        if not self._permitted(epoch):
            return False
        require(self.ops.current(self.launch) is True and time.monotonic() < deadline)
        return self._permitted(epoch)

    def _veto(self):
        channel = self.channel
        with self.mutex:
            paused = self.pause_at
            if paused is None or channel.phase == "pausing":
                return
            self.pause_at = None
        if channel.phase not in ("ready", "paused"):
            channel.send("PAUSE", paused)
            self._record("pausing")
        else:
            self._record("deferred")

    def _serve(self):
        channel = self.channel
        pending = None
        next_check = self.began
        first = True
        acknowledged = 0
        while True:
            self.wake.clear()
            self.active(self.startup if first else float("inf"))
            self.reason = "control_lost"
            self._veto()
            phase = channel.poll()
            if channel.received_at is not None and channel.sequence > acknowledged:
                acknowledged = channel.sequence
                event = "paused" if phase == "paused" else ("open_ack" if acknowledged == 1 else "resume_ack")
                self._record(event, observed=channel.received_at)
                next_check = 0
            self.reason = "evidence_lost"
            if pending is not None:
                future, epoch, checked_phase, deadline = pending
                self.active(deadline)
                if future.done():
                    pending = None
                    if self.epoch == epoch and phase == checked_phase:
                        require(future.result() is True)
                        require(self.ops.current(self.launch) is True)
                        self.active(deadline)
                        if phase == "permitted":
                            with self.mutex:
                                if self._permitted(epoch):
                                    self.available = True
                                    first = False
                            if self.available:
                                self._record("serving")
                        elif self._permitted(epoch):
                            self.reason = "control_lost"
                            verb = "OPEN" if phase == "ready" else "RESUME"
                            if channel.send(verb, time.monotonic(), permitted=lambda: self._grant(epoch, deadline),
                                            guard=self.mutex, inspect=self.work.inspect):
                                self._record("opening" if verb == "OPEN" else "resuming")
                        next_check = time.monotonic() + 5
                    else:
                        next_check = 0
            if (pending is None and channel.phase in ("ready", "paused", "permitted")
                    and time.monotonic() >= next_check):
                with self.mutex:
                    epoch = self.epoch
                    if self._permitted(epoch):
                        deadline = time.monotonic() + 2
                        if first:
                            deadline = min(deadline, self.startup)
                        future = self.work.begin(self.ops.probe, self.members.copy(), self.launch,
                                                 channel.phase == "permitted", deadline)
                        pending = future, epoch, channel.phase, deadline
            self.wake.wait(0.01)

    def _run(self):
        try:
            self._drive()
        except Exception:
            # A worker thread may fail to start before the first publication.
            self.released = False
            if not self.history.number:
                try:
                    self.history.record("blocked", "start_failed")
                except Exception:
                    pass
            print("Gateway front unavailable. Check front startup.", file=sys.stderr, flush=True)

    def _drive(self):
        with Serial() as self.publications, Operations(self) as self.work:
            failure = None
            try:
                self._connect()
                self._serve()
            except Withdrawn:
                pass
            except TimeoutError:
                failure = "deadline"
            except Exception:
                failure = self.reason
            finally:
                self._cancel()
                if not self.held:
                    self._record("withdrawing", failure)
                self.released = retire(self.ops, self.members, self.channel, self.withdrawn,
                                       self._record, uncertain=self.uncertain, quiesce=self.work.quiesce)
        if self.history.failed:
            self.released = False
            print("Front history unavailable. Verify shutdown before reuse.", file=sys.stderr, flush=True)
