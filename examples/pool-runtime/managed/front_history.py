"""Private per-attempt front evidence, separate from the core supervisor's schema."""
import json
import os
import secrets
import time

from managed import host_control, host_store
from managed.front_peer import require

PHASES = frozenset({
    "reconnecting", "reconnected", "awaiting_configuration", "probe_unknown", "unavailable",
    "core_ready", "settings_create", "settings_start", "settings_read",
    "gateway_create", "gateway_start", "hello", "checking", "opening", "serving",
    "open_ack", "resume_ack", "deferred", "pausing", "paused", "resuming", "withdrawing", "fenced", "gateway_exit",
    "gateway_removed", "settings_exit", "settings_removed", "retired", "blocked",
})
ALARMS = frozenset({
    "prolonged_unavailability", "start_failed", "evidence_lost", "control_lost", "deadline", "fence_unconfirmed",
    "gateway_killed", "gateway_removal_unverified", "settings_removal_unverified",
    "attachments_unverified", "mutation_unconfirmed", "history_unavailable",
})
LIMIT = 64
FILE = "front.json"


def publish(snapshot):
    data = json.dumps(snapshot, separators=(",", ":"), allow_nan=False).encode("ascii")
    with host_store.directory(create=True) as (_, directory):
        temporary = ".front-" + secrets.token_hex(12)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(temporary, flags, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, "wb") as output:
                host_control.private_file(output.fileno())
                output.write(data)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, FILE, src_dir_fd=directory, dst_dir_fd=directory)
            os.fsync(directory)
        except BaseException:
            try:
                os.unlink(temporary, dir_fd=directory)
            except FileNotFoundError:
                pass
            raise


class History:
    """One writer. The first alarm survives later events and ring truncation."""

    def __init__(self, launch, started, write=publish):
        self.launch = launch
        self.started = started
        self.write = write
        self.first = None
        self.events = []
        self.number = 0
        self.ready_ms = None
        self.failed = False

    def record(self, phase, reason=None, *, observed=None, wall=None):
        require(phase in PHASES and (reason is None or reason in ALARMS))
        self.first = self.first or reason
        self.number += 1
        if observed is None:
            observed = time.monotonic()
        elapsed = int((observed - self.started) * 1000)
        if phase == "serving" and self.ready_ms is None:
            self.ready_ms = elapsed
        self.events = [*self.events[-(LIMIT - 1):], {
            "event": self.number, "phase": phase, "reason": reason, "elapsedMs": elapsed,
            "at": time.time_ns() // 1_000_000 if wall is None else wall,
        }]
        try:
            self.write({"version": 1, "runSequence": self.launch.run, "launchOrdinal": self.launch.ordinal,
                        "generation": self.launch.generation, "sequence": self.number,
                        "readyAfterCoreMs": self.ready_ms, "firstAlarm": self.first,
                        "available": phase == "serving" and self.first in (None, "prolonged_unavailability"), "history": self.events})
        except Exception:
            self.failed = True
            self.first = self.first or "history_unavailable"
            raise
