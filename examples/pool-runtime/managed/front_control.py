"""One nonblocking supervisor control stream. The lifecycle owner drives every deadline."""
from dataclasses import dataclass
import socket
import time

from managed.front_peer import Unverified, require
from managed.signals import MAX_SAFE_INTEGER
from managed.supervision import positive

BUDGET = {"OPEN": 1, "PAUSE": 1, "RESUME": 3, "CLOSE": 1}


@dataclass(frozen=True)
class Launch:
    run: int
    ordinal: int
    generation: int

    def __post_init__(self):
        require(positive(self.run) and positive(self.generation)
                and type(self.ordinal) is int and 0 <= self.ordinal <= MAX_SAFE_INTEGER)

    def hello(self):
        return f"HELLO 1 {self.run} {self.ordinal} {self.generation}\n".encode("ascii")


def handshake_end(started, startup_deadline):
    return min(started + 10, startup_deadline)


class Control:
    """Only consume HELLO after Listener.accept has returned a verified peer.

    The lifecycle owner serializes calls on its own lane. It must check for
    stop, evidence loss and a host pause before publishing any permission.
    An exception withdraws permission and requires immediate retirement.
    """

    def __init__(self, peer, launch, hello_deadline):
        self.peer = peer
        self.stream = peer.stream
        self.phase = "starting"
        self.sequence = 0
        self.deadline = hello_deadline
        self.expected = [launch.hello()]
        self.buffer = b""
        self.received_at = None

    def disconnect(self):
        if self.phase != "closed":
            self.phase = "failed"
        self.peer.close()

    def _current(self):
        require(self.phase != "failed")
        if self.deadline is not None:
            require(time.monotonic() < self.deadline)

    def _send(self, verb, decided, permitted):
        self._current()
        require(verb in BUDGET)
        require(decided <= time.monotonic() < decided + BUDGET[verb])
        if verb == "CLOSE":
            require(self.phase not in ("starting", "closing", "closed"))
        elif verb == "PAUSE":
            if self.phase in ("starting", "ready"):
                # The lifecycle owner keeps OPEN deferred until the host
                # restores readiness. No traffic permission exists yet.
                return False
            require(self.phase in ("opening", "permitted", "resuming"))
        else:
            require(self.phase == ("ready" if verb == "OPEN" else "paused"))
            require(not self.expected and not self.buffer)
            self.peer.verify(decided + BUDGET[verb])
            require(callable(permitted))
            if not permitted():
                return False
            # Do not accept an ACK buffered before the command was issued.
            try:
                self.stream.recv(1, socket.MSG_PEEK)
            except BlockingIOError:
                pass
            else:
                raise Unverified("Unexpected Gateway input")
        if verb in ("PAUSE", "CLOSE"):
            self._before_veto()
        self.deadline = decided + BUDGET[verb]
        self.sequence += 1
        require(self.sequence <= MAX_SAFE_INTEGER)
        command = f"{verb} {self.sequence}\n".encode("ascii")
        self.phase = {"OPEN": "opening", "RESUME": "resuming", "PAUSE": "pausing", "CLOSE": "closing"}[verb]
        self.received_at = None
        self._current()
        # No retry on partial or ambiguous writes. Closing the control
        # stream is itself a permanent veto, even if no ACK can be proved.
        require(self.stream.send(command) == len(command))
        self.expected.append(b"ACK " + command)
        self._current()
        return True

    def _before_veto(self):
        # An ACK already queued for an unsent veto cannot prove a fence.
        try:
            data = self.stream.recv(384, socket.MSG_PEEK)
        except BlockingIOError:
            return
        require(data)
        pending = self.buffer + data
        possible = [b""]
        for item in self.expected:
            possible += [prefix + item for prefix in possible]
        require(any(candidate.startswith(pending) for candidate in possible))

    def send(self, verb, decided, *, permitted=None):
        """Use the monotonic time of the decision, before any scheduling or I/O."""
        try:
            return self._send(verb, decided, permitted)
        except BaseException:
            self.disconnect()
            raise

    def _consume(self, line):
        self._current()
        require(line in self.expected)
        # A veto may cross zero or more exact, still outstanding ACKs.
        # Skipped transitions can never be acknowledged later.
        del self.expected[:self.expected.index(line) + 1]
        if self.expected:
            return
        self.phase = {"starting": "ready", "opening": "permitted", "pausing": "paused",
                      "resuming": "permitted", "closing": "closed"}[self.phase]
        self.received_at = time.monotonic()
        require(self.received_at < self.deadline)
        self.deadline = None

    def _poll(self):
        self._current()
        if self.phase not in ("closing", "closed"):
            self.peer.check()
        while True:
            self._current()
            try:
                data = self.stream.recv(128 - len(self.buffer))
            except BlockingIOError:
                break
            if not data:
                require(self.phase == "closed")
                break
            self.buffer += data
            while b"\n" in self.buffer:
                line, _, self.buffer = self.buffer.partition(b"\n")
                self._consume(line + b"\n")
            require(not self.buffer or (len(self.buffer) < 128
                                        and any(item.startswith(self.buffer) for item in self.expected)))
        self._current()
        return self.phase

    def poll(self):
        """Never wait for bytes. Poll again on readability and at the absolute deadline."""
        try:
            return self._poll()
        except BaseException:
            self.phase = "failed"
            self.disconnect()
            raise
