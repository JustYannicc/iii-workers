"""Bind private writer evidence to one launch. No snapshot authorizes a restart."""
from dataclasses import dataclass
import json
import time
import uuid

from managed import signals

TARGET = "/identity/supervision.json"


def now_ms():
    return time.time_ns() // 1_000_000


def positive(value):
    return type(value) is int and 0 < value <= signals.MAX_SAFE_INTEGER


@dataclass(frozen=True)
class Attempt:
    run_sequence: int
    launch_ordinal: int
    previous_owner: str | None = None
    previous_generation: int | None = None

    def __post_init__(self):
        if (not positive(self.run_sequence) or type(self.launch_ordinal) is not int
                or not 0 <= self.launch_ordinal <= signals.MAX_SAFE_INTEGER):
            raise ValueError("Invalid supervision counters")
        if self.launch_ordinal == 0:
            if self.previous_owner is not None or self.previous_generation is not None:
                raise ValueError("Unexpected predecessor on initial launch")
        elif (not positive(self.previous_generation) or self.previous_generation == signals.MAX_SAFE_INTEGER
              or not isinstance(self.previous_owner, str)
              or str(uuid.UUID(self.previous_owner, version=4)) != self.previous_owner):
            raise ValueError("Invalid launch predecessor")

    def encode(self):
        previous = None if not self.launch_ordinal else {
            "owner": self.previous_owner, "generation": self.previous_generation,
        }
        return json.dumps({"version": 1, "runSequence": self.run_sequence,
                           "launchOrdinal": self.launch_ordinal, "previous": previous}).encode("ascii")


@dataclass(frozen=True)
class Terminal:
    generation: int
    first_fault: str | None
    stop_requested: bool
    sequence: int


class WriterEvidence:
    def __init__(self, attempt, directory, container, launched_at):
        self.attempt = attempt
        self.directory = directory
        self.container = container
        self.launched_at = launched_at
        self.generation = None
        self.ready_at = None
        self.last = None
        self.invalid = False
        self.baseline = False

    def admitted(self, generation):
        if self.generation is None:
            self.ready_at = now_ms()
            self.generation = generation
        previous = self.attempt.previous_generation
        if (not positive(generation) or generation != self.generation
                or (previous is not None and generation != previous + 1)):
            self.invalid = True
        self.observe()

    def _matches(self, current, now):
        if (current["runSequence"] != self.attempt.run_sequence
                or current["launchOrdinal"] != self.attempt.launch_ordinal
                or current["generation"] != self.generation
                or not self.launched_at <= current["startedAt"] <= self.ready_at <= now
                or not 0 <= now - current["checkedAt"] <= signals.SNAPSHOT_MAX_AGE_MS):
            return False
        fault = current["firstFault"]
        if fault and fault["at"] < self.ready_at:
            return False
        last = self.last
        if last is None:
            return True
        if fault and last["firstFault"] is None and fault["at"] < last["checkedAt"]:
            return False
        if current["sequence"] == last["sequence"]:
            return current == last
        return (current["sequence"] > last["sequence"]
                and current["startedAt"] == last["startedAt"]
                and current["checkedAt"] >= last["checkedAt"]
                and (not last["stopRequested"] or current["stopRequested"])
                and (last["firstFault"] is None or last["firstFault"] == fault))

    def observe(self):
        if self.invalid or self.ready_at is None:
            return
        try:
            current = signals.decode_snapshot(signals.read_private_snapshot(self.directory))
        except (OSError, ValueError):
            # A publisher may still be replacing the file. Never use a cached
            # sample in place of a missing or malformed terminal observation.
            return
        # Startup may have published before the writer acquired its lease.
        if self.last is None and current["generation"] is None:
            return
        if not self._matches(current, now_ms()):
            self.invalid = True
            return
        self.last = current
        if current["firstFault"] is None and not current["stopRequested"]:
            self.baseline = True
        return current

    def terminal(self, container):
        # Call only after Docker confirms exit for the original container.
        if self.container != container or not self.baseline:
            return None
        current = self.observe()
        if current is None:
            return None
        fault = current["firstFault"]
        if fault is None and not current["stopRequested"]:
            return None
        return Terminal(self.generation, fault["code"] if fault else None,
                        current["stopRequested"], current["sequence"])
