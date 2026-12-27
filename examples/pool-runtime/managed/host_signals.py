"""One publisher for the lifetime of a locked run. No control decisions."""
from collections import deque
from contextlib import contextmanager
import errno
import sys
from threading import Event, Lock, Thread
import time

from managed import host_schema as schema, host_store

HEARTBEAT_SECONDS = 5


def now():
    return time.time_ns() // 1_000_000


class Observer:
    def __init__(self, run, stopping):
        self.run = run
        self.stopping = stopping
        self.started = now()
        self.failed = False
        self.stopped = False
        self.ordinal = None
        self.sequence = 0
        self.last_check = self.published = self.started
        self.generation = None
        self.counts = {}
        self.events = deque(maxlen=schema.MAX_HISTORY - schema.CLOSING_HISTORY)
        self.closings = deque(maxlen=schema.CLOSING_HISTORY)
        self.decisions = deque(maxlen=schema.MAX_HISTORY)
        self.lock = Lock()
        self.publication = Lock()
        self.dirty = Event()
        self.done = Event()

    def unavailable(self, error=None):
        if not self.failed:
            self.failed = True
            if isinstance(error, PermissionError):
                reason = "permission denied"
            elif isinstance(error, OSError) and error.errno in (errno.ENOSPC, errno.EDQUOT):
                reason = "disk full"
            elif isinstance(error, OSError) and error.errno in (
                errno.ENOTDIR, errno.EISDIR, errno.ENOENT, errno.ELOOP, errno.ENAMETOOLONG
            ):
                reason = "invalid path"
            elif isinstance(error, OSError) and error.errno == errno.EROFS:
                reason = "read-only filesystem"
            else:
                reason = "write failed" if isinstance(error, OSError) else "invalid evidence"
            try:
                print(f"Host observation failed ({reason}). Host record unavailable. Automatic restart is off.",
                      file=sys.stderr, flush=True)
            except (OSError, ValueError):
                pass

    def record(self, state, cause, stage, service=None, *, exitCode=None, trigger=None,
               priorGeneration=None, short=False, **details):
        """`short`: part of a closing that may be over in seconds. A pool that stumbles all day must
        not push its last replacement out of the history. Such a row waits for the next heartbeat:
        a write right after the last one would take a clock set back by a second for broken
        evidence, and that rules out every automatic replacement."""
        try:
            with self.lock:
                number = self.run.launch_ordinal
                generation = self.generation
                if self.ordinal != number:
                    generation = None
                generation = details.pop("generation", generation)
                # The host's clock may have been set back. A transition is still
                # recorded, never dated before what was already said.
                self.last_check = max(now(), self.last_check)
                row = {
                    "version": 1, "runSequence": self.run.run_sequence, "launchOrdinal": number,
                    "launches": getattr(self.run, "launches", 0), "limit": 3,
                    "recovered": self.run.recovered, "generation": generation,
                    "eventSequence": 1 + sum(item["count"] for item in self.counts.values()),
                    "at": self.last_check, "state": state, "cause": cause, "stage": stage,
                    "service": service, "exitCode": exitCode, "trigger": trigger,
                    "priorGeneration": priorGeneration,
                    "needsPerson": state in ("restart_blocked", "restart_exhausted") or cause == "task_blocked",
                }
                if row.keys() & details.keys():
                    raise ValueError
                row.update(details)
                schema.transition(row)
                self.ordinal = number
                self.generation = generation
                task = self.closings if short else self.events
                bucket = self.decisions if state in schema.RESTART else task
                bucket.append(row)
                count = self.counts.get(state, {}).get("count", 0)
                self.counts[state] = {"code": state, "count": count + 1, "lastAt": row["at"]}
                if not short:
                    self.dirty.set()
        except Exception as error:
            self.unavailable(error)

    def restart(self, state, cause, stage, *, trigger=None, **details):
        if state not in schema.RESTART:
            self.unavailable()
            return
        if state == "restart_blocked":
            details.setdefault("holdKind", None)
        if trigger is None and cause in schema.TRIGGERS:
            trigger = cause
        self.record(state, cause, stage, trigger=trigger, **details)

    def writer_exit(self, result, terminal=None):
        if result is None:
            self.record("failure", "stop_unverified", "inspect", "pools")
            return
        code, oom = result
        cause = "oom" if oom else schema.WRITER_EXITS.get(code, "unclassified_exit")
        # Only the launch verifier can supply a terminal observation. Neither
        # the exit number nor supervisor intent can fill in missing evidence.
        if oom or (terminal and terminal.generation != self.generation):
            terminal = None
        self.record("writer_exit", cause, "inspect", "pools", exitCode=code,
                    firstFault=terminal.first_fault if terminal else None,
                    writerStopRequested=terminal.stop_requested if terminal else None,
                    writerSequence=terminal.sequence if terminal else None)

    def snapshot(self, lifecycle):
        with self.lock:
            checked = now()
            if checked < self.published:
                raise ValueError
            # Never before an event it holds, should the clock have been set back since.
            # The next write is measured against this reading alone, not against such an event.
            self.published = checked
            self.last_check = checked = max(checked, self.last_check)
            self.sequence += 1
            history = sorted([*self.events, *self.closings, *self.decisions], key=lambda item: item["eventSequence"])
            last = history[-1]
            return {
                "version": 1, "source": "host", "sequence": self.sequence,
                "startedAt": self.started, "checkedAt": checked, "lifecycle": lifecycle,
                "stopRequested": self.stopping.requested, "publicationFailed": self.failed,
                **{key: last[key] for key in schema.COUNTERS | {"eventSequence", "generation"}},
                "history": history,
                "rows": [dict(row, current=state == last["state"]) for state, row in self.counts.items()],
            }

    def publish(self, lifecycle="active"):
        # A synchronous restart decision must not be overwritten by an
        # older heartbeat. Recording never takes this filesystem lock.
        with self.publication:
            try:
                host_store.write(self.snapshot(lifecycle))
            except Exception as error:
                self.unavailable(error)

    def heartbeat(self):
        while True:
            self.dirty.wait(HEARTBEAT_SECONDS)
            self.dirty.clear()
            if self.done.is_set():
                return
            self.publish()


@contextmanager
def observing(run, driver, stopping):
    """Enter under the host lock, before the first Docker check. Join before its lock can be released."""
    observer = Observer(run, stopping)
    driver.observer = observer
    observer.record("stage", "checking", "preflight")
    observer.dirty.clear()
    observer.publish()
    worker = Thread(target=observer.heartbeat, name="host-observer")
    try:
        worker.start()
    except RuntimeError as error:
        observer.unavailable(error)
        worker = None
    try:
        yield observer
    finally:
        observer.done.set()
        observer.dirty.set()
        if worker is not None:
            worker.join()
        stopped = observer.stopped
        observer.record("terminal", "task_stopped" if stopped else "task_blocked", "cleanup")
        observer.publish("stopped" if stopped else "blocked")
