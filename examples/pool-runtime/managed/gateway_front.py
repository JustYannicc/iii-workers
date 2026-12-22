"""Supervise the ordinary Gateway on the task engine. The writer owns admission."""
import time

from managed.front_control import Launch
from managed.front_lifecycle import Front, Member
from managed.front_peer import require
from managed.gateway_container import GatewayContainer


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
        # Collect the result of this bounded mutation even during withdrawal.
        # A late start can otherwise follow an apparent exit.
        self.members["gateway"] = Member(ident, True)
        self.uncertain = True
        self.ops.start(self.startup)
        self.uncertain = False
        self._record("checking")

    def _serve(self):
        served = False
        while True:
            self.wake.clear()
            self.active(float("inf") if served else self.startup)
            require(not self.ops.fault.is_set())
            if self.pause_at is not None:
                with self.mutex:
                    self.pause_at = None
                self._record("deferred")
            end = time.monotonic() + 5
            if not served:
                end = min(end, self.startup)
            observed = self.work.read(self.ops.probe, end)
            self.active(end)
            require(not self.ops.fault.is_set())
            if observed:
                self.reason = "evidence_lost"
                served = True
                with self.mutex:
                    self.available = self._permitted(self.epoch)
                if self.available:
                    self._record("serving")
            elif served and self.restored:
                raise ValueError
            self.wake.wait(5 if served else 0.5)
