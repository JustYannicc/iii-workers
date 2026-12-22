"""Keep blocking inspections and startup calls off the control and core threads."""
from concurrent.futures import ThreadPoolExecutor, wait
import time

from managed.front_peer import require


class Withdrawn(Exception):
    pass


class Operations(ThreadPoolExecutor):
    """One outstanding operation. No queued retry or concurrent create."""

    def __init__(self, front):
        super().__init__(max_workers=1)
        self.front = front
        self.pending = None
        self.connecting = False

    def begin(self, action, *args):
        require(self.pending is None or self.pending.done())
        self.pending = self.submit(action, *args)
        return self.pending

    def read(self, action, *args, connecting=False, starting=False):
        deadline = args[-1]
        self.front.active(deadline)
        self.connecting = connecting
        future = self.begin(action, *args)
        while not future.done():
            try:
                self.front.active(deadline)
            except Withdrawn:
                # Collect the result of a start that just completed. Never
                # wait here for a Docker timeout or a control acknowledgement.
                if starting and not wait([future], timeout=0.05).not_done:
                    break
                raise
            self.front.wake.wait(0.01)
            self.front.wake.clear()
        result = future.result()
        self.connecting = False
        return result

    def inspect(self, action, *args):
        try:
            return self.read(action, *args)
        except Withdrawn:
            return None

    def quiesce(self, deadline):
        if self.pending is None:
            return True
        _, active = wait([self.pending], timeout=max(0, deadline - time.monotonic()))
        if active:
            return False
        if self.connecting and self.pending.exception() is None:
            # A cancelled handshake may return a connection for disposal
            # only. No HELLO may be acted on after withdrawal.
            self.pending.result().disconnect()
        return True
