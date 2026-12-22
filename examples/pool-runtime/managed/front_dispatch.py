"""The core publishes decisions. Only a daemon thread calls the optional front."""
from dataclasses import dataclass
from queue import SimpleQueue
import sys
from threading import Thread
import time

from managed.front_control import BUDGET, Launch
from managed.front_history import History
from managed.front_retire import FINAL_END


@dataclass(frozen=True)
class Pause:
    decided: float


@dataclass(frozen=True)
class Resume:
    pause: Pause
    generation: int


class Dispatch:
    """One producer, one consumer. No callbacks or front locks on the core path."""

    def __init__(self, factory, driver, generation, stopping):
        self.began = time.monotonic()
        self.pending = SimpleQueue()
        self.withdrawn = None
        self.failed = False
        self.released_at = None
        self.latest = self.delivered = self.restored = None
        self.worker = Thread(target=self._run, args=(factory, driver, generation, stopping),
                             name="front-decisions", daemon=True)
        try:
            self.worker.start()
        except RuntimeError:
            # No dispatcher exists to write the alarm. No front was constructed.
            self._startup_failure(driver, generation)

    def _startup_failure(self, driver, generation):
        self.failed = True
        try:
            attempt = driver.supervision
            launch = Launch(attempt.run_sequence, attempt.launch_ordinal, generation)
            History(launch, self.began).record("blocked", "start_failed")
        except Exception:
            print("Front history unavailable. Verify shutdown before reuse.", file=sys.stderr, flush=True)
        print("Gateway front unavailable. Check front startup.", file=sys.stderr, flush=True)

    def pause(self):
        # A second pause before the first was delivered cannot erase its clock.
        if self.failed or self.latest is not self.delivered:
            self.failed = True
            return
        self.latest = Pause(time.monotonic())
        self.pending.put(self.latest)

    def resume(self, generation):
        if not self.failed and self.latest is not None:
            self.pending.put(Resume(self.latest, generation))

    def withdraw(self):
        if self.withdrawn is None:
            self.withdrawn = time.monotonic()
            self.pending.put(None)

    def permitted(self):
        return self.withdrawn is None and not self.failed and self.restored is self.latest

    def expired(self):
        pause = self.latest
        return (pause is not self.delivered and pause is not None
                and time.monotonic() >= pause.decided + BUDGET["PAUSE"])

    def _run(self, factory, driver, generation, stopping):
        try:
            front = factory(driver, generation, stopping)
            front.decisions = self
            front.start()
        except Exception:
            self._startup_failure(driver, generation)
            return
        try:
            while (decision := self.pending.get()) is not None:
                if self.withdrawn is not None or self.failed:
                    break
                if isinstance(decision, Pause):
                    front.pause(decision.decided)
                    self.delivered = decision
                elif decision.pause is self.latest and decision.generation == generation:
                    front.resume(generation)
                    # A failed or stuck resume never releases the veto.
                    self.restored = decision.pause
        except Exception:
            self.failed = True
        try:
            front.withdraw()
            front.join()
            self.released_at = time.monotonic()
        except Exception:
            self.failed = True

    def finished(self):
        # The 25 seconds start at withdrawal, not at completion of core shutdown.
        if self.worker.ident is None or self.withdrawn is None:
            return False
        deadline = self.withdrawn + FINAL_END
        self.worker.join(max(0, deadline - time.monotonic()))
        return (not self.worker.is_alive() and not self.failed
                and self.released_at is not None and self.released_at < deadline)
