"""Exercise the private host status reader from an installed release."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
from pathlib import Path
import stat
import subprocess
from threading import Event
import time

from managed import signals
from managed.host_schema import CAUSES, CLOSINGS, SERVICES

OPERATOR = Path("/var/lib/managed-pool/operator")
MAX_AGE_MS = 30_000


def require(condition, reason):
    if not condition:
        raise AssertionError(reason)


def _private(path, *, directory, mode=None):
    try:
        meta = path.lstat()
    except OSError:
        raise AssertionError("Host observer metadata is unavailable") from None
    correct_type = stat.S_ISDIR(meta.st_mode) if directory else stat.S_ISREG(meta.st_mode)
    permissions = stat.S_IMODE(meta.st_mode)
    expected_mode = permissions == mode if mode is not None else not permissions & 0o022
    require(correct_type and meta.st_uid == 0 and expected_mode,
            "Host observer ownership, type or mode is invalid")
    if not directory:
        require(meta.st_nlink == 1 and 1 <= meta.st_size <= 131_072,
                "Host observer file bounds are invalid")


def overlaps_operator(path):
    path = Path(path)
    return path == OPERATOR or path in OPERATOR.parents or OPERATOR in path.parents


def _snapshot(release):
    try:
        result = subprocess.run(
            ["python3", "-IBS", "managed/signals.py", "--operator-state", str(OPERATOR)],
            cwd=release, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=10, check=False,
        )
    except (OSError, subprocess.SubprocessError):
        raise AssertionError("The packaged host observer could not be read") from None
    require(result.returncode == 0, "The packaged host observer reported an alarm")
    try:
        value = json.loads(result.stdout)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise AssertionError("The packaged host observer did not return JSON") from None
    require(isinstance(value, dict) and value.get("publicationFailed") is False,
            "Host observer reported a publication failure")
    require(value.get("status") in {"fresh_snapshot", "terminal_history"},
            "Host observer status is invalid")
    require(value.get("lifecycle") in {"active", "stopped", "blocked"},
            "Host observer lifecycle is invalid")
    require(type(value.get("runSequence")) is int and value["runSequence"] > 0,
            "Host observer run sequence is invalid")
    require(type(value.get("launchOrdinal")) is int and value["launchOrdinal"] >= 0,
            "Host observer launch ordinal is invalid")
    require(type(value.get("checkedAt")) is int and value["checkedAt"] > 0,
            "Host observer timestamp is invalid")
    require(type(value.get("sequence")) is int and value["sequence"] >= 0,
            "Host observer event sequence is invalid")
    history = value.get("history")
    require(isinstance(history, list) and len(history) <= 128,
            "Host observer history is invalid")
    for entry in history:
        require(isinstance(entry, dict), "Host observer history entry is invalid")
        require(isinstance(entry.get("state"), str), "Host observer history state is invalid")
        require(isinstance(entry.get("cause"), str), "Host observer history cause is invalid")
        require(isinstance(entry.get("stage"), str), "Host observer history stage is invalid")
        require(entry.get("service") is None or entry.get("service") in {
            "engine", "proxy", "pools", "access", "ledger", "watch"
        }, "Host observer history service is invalid")
        require(entry.get("exitCode") is None or (
            type(entry.get("exitCode")) is int and 0 <= entry["exitCode"] <= 255
        ), "Host observer history exit is invalid")
    return value


def writer_stop_detail(health, sequence, ordinal, generation, *, expected_uid=signals.WRITER_UID):
    """Read independent evidence, even when the marker or the last flush failed."""
    marker = child = fault = "unknown"
    try:
        result = signals.read_stop_result(health, expected_uid=expected_uid)
        if (result["runSequence"], result["launchOrdinal"]) == (sequence, ordinal):
            marker = "yes" if result["markerRecorded"] else "no"
            if result["childExit"] is not None:
                child = result["childExit"]
    except (OSError, ValueError, RecursionError):
        pass
    try:
        snapshot = signals.decode_snapshot(signals.read_private_snapshot(health, expected_uid=expected_uid))
        if (snapshot["runSequence"], snapshot["launchOrdinal"], snapshot["generation"]) == (sequence, ordinal, generation):
            first = snapshot["firstFault"]
            fault = first["code"] if first else "none"
    except (OSError, ValueError, RecursionError):
        pass
    return f"marker_recorded={marker} child_exit={child} firstFault={fault}"


class HostObserver:
    """Check the host-owned file independently of the managed service mounts."""

    def __init__(self, release):
        self.release = release

    def _metadata(self):
        _private(OPERATOR.parent.parent, directory=True)
        _private(OPERATOR.parent, directory=True, mode=0o700)
        _private(OPERATOR, directory=True, mode=0o700)
        _private(OPERATOR / "host.json", directory=False, mode=0o600)

    def _read(self, *, allow_terminal_history=False):
        self._metadata()
        value = _snapshot(self.release)
        now = time.time_ns() // 1_000_000
        age = now - value["checkedAt"]
        require(age >= 0, "Host observer timestamp is in the future")
        if not (allow_terminal_history and value["status"] == "terminal_history"):
            require(age <= MAX_AGE_MS, "Host observer heartbeat is stale")
        return value

    def stop_detail(self, run_sequence, generation):
        """Report only known codes for the launch that received TERM."""
        unknown = "service=unknown cause=unknown writer_exit=unknown"
        try:
            value = self._read(allow_terminal_history=True)
            if (value["runSequence"] != run_sequence or value["generation"] != generation
                    or value["publicationFailed"]):
                return unknown
            rows = [row for row in value["history"] if row["launchOrdinal"] == value["launchOrdinal"]]
            failures = [row for row in rows if row["state"] == "failure"
                        and tuple(row.get(part) for part in ("state", "cause", "stage", "service")) not in CLOSINGS]
            writer = next((row for row in reversed(rows) if row["state"] == "writer_exit"), {})
            # A verified writer failure can be the only evidence of a failed drain.
            fallback = writer if writer and writer.get("cause") != "writer_clean" else next(iter(failures), {})
            first = next((row for row in failures if row["stage"] == "drain"), fallback)
            service = first.get("service")
            cause = first.get("cause")
            code = writer.get("exitCode")
            return (f"service={service if service in SERVICES else 'unknown'} "
                    f"cause={cause if cause in CAUSES.get(first.get('state'), ()) else 'unknown'} "
                    f"writer_exit={code if type(code) is int and 0 <= code <= 255 else 'unknown'}")
        except (AssertionError, OSError, KeyError, TypeError, ValueError, RecursionError):
            return unknown

    @contextmanager
    def continuous(self, code):
        """Sample the installed checker across the fault, teardown and successor."""
        first = self._read()
        assert first["lifecycle"] == "active" and first["status"] == "fresh_snapshot"
        done = Event()

        def poll():
            last = first
            age = time.time_ns() // 1_000_000 - first["checkedAt"]
            gap = 0
            count = 1
            while True:
                final = done.wait(5)
                current = self._read()
                assert current["lifecycle"] == "active" and current["status"] == "fresh_snapshot"
                assert current["runSequence"] == first["runSequence"]
                assert current["sequence"] >= last["sequence"]
                assert current["checkedAt"] >= last["checkedAt"]
                gap = max(gap, current["checkedAt"] - last["checkedAt"])
                age = max(age, time.time_ns() // 1_000_000 - current["checkedAt"])
                count += 1
                if gap > MAX_AGE_MS or age > MAX_AGE_MS or final:
                    print("Host checker across exit", code, "samples", count,
                          "maximum age ms", age, "maximum observed heartbeat gap ms", gap)
                    assert gap <= MAX_AGE_MS and age <= MAX_AGE_MS
                    assert current["launchOrdinal"] == first["launchOrdinal"] + 1
                    assert current["sequence"] > first["sequence"] and count >= 3
                    return
                last = current

        with ThreadPoolExecutor(max_workers=1) as pool:
            monitor = pool.submit(poll)
            try:
                yield
            finally:
                done.set()
            monitor.result()

    def active(self, generation, previous_run_sequence, containers):
        deadline = time.monotonic() + 15
        value = None
        while time.monotonic() < deadline:
            candidate = self._read()
            require(candidate["status"] == "fresh_snapshot" and candidate["lifecycle"] == "active",
                    "Host observer did not report an active run")
            if previous_run_sequence is None:
                require(candidate["runSequence"] > 0, "Host observer run sequence did not advance")
            else:
                require(candidate["runSequence"] > previous_run_sequence,
                        "Host observer run sequence did not increase")
            ready = [row for row in candidate["history"] if row["cause"] == "task_ready"]
            if ready and ready[-1]["state"] == "stage" and ready[-1]["stage"] == "serving":
                require(candidate.get("generation") == generation,
                        "Host observer generation does not match the ready writer")
                value = candidate
                break
            time.sleep(0.1)
        if value is None:
            raise AssertionError("Host observer omitted the task ready transition")
        for container in containers.values():
            for mount in container["Mounts"]:
                if mount["Type"] == "tmpfs":
                    continue
                source = Path(mount["Source"])
                require(not overlaps_operator(source) and not overlaps_operator(source.resolve()),
                        "A service mount exposes the host observer directory")
                require(not overlaps_operator(mount["Destination"]),
                        "A service mount targets the host observer directory")

        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            time.sleep(0.5)
            current = self._read()
            require(current["runSequence"] == value["runSequence"]
                    and current["lifecycle"] == "active",
                    "Host observer run changed while serving")
            if (current["checkedAt"] > value["checkedAt"]
                    and current["sequence"] > value["sequence"]):
                return current["runSequence"]
        raise AssertionError("The host heartbeat did not advance during serving")

    def terminal(self, generation, run_sequence):
        value = self._read(allow_terminal_history=True)
        require(value["status"] == "terminal_history" and value["lifecycle"] == "stopped",
                "Host observer did not retain terminal history")
        require(value["stopRequested"] is True and value["runSequence"] == run_sequence
                and value.get("generation") == generation,
                "Host observer terminal history belongs to another run")
        history = value["history"]
        writers = [i for i, row in enumerate(history)
                   if row["state"] == "writer_exit" and row["cause"] == "writer_clean"
                   and row["service"] == "pools" and row["exitCode"] == 0]
        stopped = [i for i, row in enumerate(history) if row["cause"] == "task_stopped"]
        require(bool(writers) and bool(stopped) and writers[-1] < stopped[-1]
                and history[-1]["state"] == "terminal",
                "Host observer did not retain writer exit before task stop")
        return value

    def blocked(self, generation):
        value = self._read(allow_terminal_history=True)
        require(value["status"] == "terminal_history" and value["lifecycle"] == "blocked"
                and value["generation"] == generation and not value["stopRequested"]
                and value["history"][-1]["cause"] == "task_blocked",
                "Grace expiry did not leave a verified block for the serving generation")
        return value

    def writer_refusal(self, exit_code, cause, run_sequence, marker):
        value = self._read(allow_terminal_history=True)
        require(value["status"] == "terminal_history" and value["lifecycle"] == "blocked",
                "Host observer did not retain the blocked startup")
        require(value["stopRequested"] is False and value["runSequence"] > run_sequence,
                "Host observer run sequence did not advance on refusal")
        history = value["history"]
        exits = [row for row in history if row["state"] == "writer_exit"]
        require(bool(exits), "Host observer omitted the writer exit")
        writer = exits[-1]
        require(writer["service"] == "pools" and writer["exitCode"] == exit_code
                and writer["cause"] == cause,
                "Host observer writer refusal did not match the verified exit")
        require(history[-1]["state"] == "terminal" and history[-1]["cause"] == "task_blocked",
                "Host observer omitted the blocked terminal state")
        require(marker not in json.dumps(value, sort_keys=True),
                "Host observer exposed a private routing key")
        require(marker.encode("ascii") not in (OPERATOR / "host.json").read_bytes(),
                "Host observer file exposed a private routing key")
