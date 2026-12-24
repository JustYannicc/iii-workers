"""Keep the installed engine's execution traces off without disabling its log subscriber."""
from dataclasses import dataclass
from collections.abc import Callable
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess

from managed import host_control
from managed.host_schema import MIGRATION_DONE, MIGRATION_INTENT
from managed.task_files import UID, require
from supervise import unique_fields

HERE = Path(__file__).resolve().parent
POLICY = "off-v1"
ENTRY = "iii-observability"
FILE = ENTRY + ".yaml"
MAX_FILE = 1 << 20
# Written by the installer beside the engine's mounts, where no service can reach it.
USED = "engine-used"
TEMPORARY = re.compile(r"\.observability-[0-9a-f]{24}")
STOCK_VERSION = "${SERVICE_VERSION:__III_ENGINE_VERSION__}"
# libyaml rejects raw controls and surrogate escapes. NEL and Unicode
# separators also have different line folding rules across the two readers.
UNSAFE_RAW = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\ufffe\uffff]")
SURROGATE = re.compile(r"\\(?:u|U0000)[dD][89a-fA-F][0-9a-fA-F]{2}")

KEEP = {
    "enabled": True, "exporter": "memory",
    "logs_enabled": True, "logs_exporter": "memory", "logs_sampling_ratio": 1.0,
    "metrics_enabled": True, "metrics_exporter": "memory",
}
DEFAULTS = {
    **KEEP, "service_name": "iii", "service_version": "0.28.0",
    "logs_console_output": True, "logs_max_count": 1000, "logs_retention_seconds": 3600,
    "metrics_max_count": 10000, "metrics_retention_seconds": 3600,
    "memory_max_spans": 1000000, "sampling_ratio": 0.0, "live_spans": False,
    "trace_storage": {"enabled": False},
}


class SettingsMissing(ValueError):
    pass


def ratio(value, expected):
    return type(value) in (int, float) and value == expected


def literal(value):
    if type(value) is dict:
        return all(literal(k) and literal(v) for k, v in value.items())
    if type(value) is list:
        return all(map(literal, value))
    return type(value) is not str or "${" not in value


def valid_settings(value):
    # A type error anywhere in this entry can send iii back to its boot defaults.
    require(type(value) is dict and "sampling" not in value)
    require(value.keys() <= DEFAULTS.keys() | {"service_namespace", "endpoint", "logs_batch_size",
                                               "logs_flush_interval_ms", "alerts", "level", "format", "collapse_spans"})
    require(literal(value))
    for key in ("service_namespace", "service_name", "service_version", "endpoint", "level", "format"):
        if key in value:
            require(type(value[key]) is str)
    for key in ("logs_max_count", "metrics_max_count", "logs_retention_seconds", "metrics_retention_seconds",
                "memory_max_spans", "logs_batch_size", "logs_flush_interval_ms"):
        if key in value:
            require(type(value[key]) is int and value[key] > 0)
    require(value.get("logs_batch_size", 1) <= 10_000)
    require(100 <= value.get("logs_flush_interval_ms", 100) <= 3_600_000)
    for key in ("live_spans", "logs_console_output"):
        if key in value:
            require(type(value[key]) is bool)
    if "sampling_ratio" in value:
        require(type(value["sampling_ratio"]) in (int, float) and 0 <= value["sampling_ratio"] <= 1)
    storage = value.get("trace_storage", {})
    require(type(storage) is dict)
    for key, item in storage.items():
        if key == "directory":
            require(item == "./data/observability/traces")
        elif key == "enabled":
            require(type(item) is bool)
        elif key == "memory_low_watermark_ratio":
            require(type(item) in (int, float) and 0.5 <= item <= 0.95)
        else:
            require(key in ("memory_max_bytes", "max_disk_bytes", "pending_max_age_seconds",
                            "retention_seconds", "max_attribute_bytes") and type(item) is int and item >= 0)
    # Smaller limits would silently revert to defaults in the pinned engine.
    require(storage.get("max_disk_bytes", 64 << 20) >= 64 << 20)
    require(storage.get("memory_max_bytes", 16 << 20) >= 16 << 20)
    for key in ("alerts", "collapse_spans"):
        require(type(value.get(key, [])) is list)
    for rule in value.get("collapse_spans", []):
        require(type(rule) is dict and rule.keys() <= {"name", "service"}
                and type(rule.get("name")) is str and type(rule.get("service", "")) is str)
    for rule in value.get("alerts", []):
        require(type(rule) is dict and rule.keys() <= {"name", "metric", "threshold", "operator",
                                                        "window_seconds", "action", "enabled", "cooldown_seconds"})
        require(type(rule.get("name")) is str and type(rule.get("metric")) is str
                and type(rule.get("threshold")) in (int, float) and type(rule.get("enabled", True)) is bool)
        require(rule.get("operator", "greaterthan") in ("greaterthan", "greaterthanorequal", "lessthan",
                                                       "lessthanorequal", "equal", "notequal"))
        for duration in ("window_seconds", "cooldown_seconds"):
            require(type(rule.get(duration, 1)) is int and rule.get(duration, 1) >= 1)
        action = rule.get("action", {"type": "log"})
        require(type(action) is dict and (action == {"type": "log"}
                or (action.get("type") == "webhook" and action.keys() == {"type", "url"}
                    and type(action["url"]) is str)
                or (action.get("type") == "function" and action.keys() == {"type", "path"}
                    and type(action["path"]) is str)))


def matches(value):
    return (type(value) is dict and "sampling" not in value
            and ratio(value.get("sampling_ratio"), 0)
            and value.get("live_spans") is False
            and type(value.get("trace_storage")) is dict
            and value["trace_storage"].get("enabled") is False
            and ratio(value.get("logs_sampling_ratio"), 1)
            and all(value.get(k) is True if v is True else value.get(k) == v for k, v in KEEP.items()))


def read_entries(directory, names):
    # The engine indexes all YAML files by the id inside each one. A second
    # file with the same id must not be able to shadow the boot entry.
    documents = []
    original = None
    remaining = 8 * MAX_FILE
    for name in names:
        if not name.endswith(".yaml") or name.endswith((".bak.yaml", ".bkup.yaml")):
            continue
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
        with os.fdopen(os.open(name, flags, dir_fd=directory), "rb") as source:
            meta = os.fstat(source.fileno())
            require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_size <= MAX_FILE)
            if name == FILE:
                require(meta.st_uid == UID["engine"] and stat.S_IMODE(meta.st_mode) in (0o600, 0o640, 0o644))
                original = meta
            raw = source.read(MAX_FILE + 1)
            require(len(raw) == meta.st_size)
            remaining -= len(raw)
            require(remaining >= 0)
            text = raw.decode("utf-8")
            if name == FILE:
                require(not UNSAFE_RAW.search(text))
                require(not SURROGATE.search(text.replace("\\\\", "")))
            documents.append((name, text))
    if original is None:
        raise SettingsMissing
    command = HERE.parent / "commands/trace-config.mjs"
    if not command.exists() and (HERE / "trace-config.mjs").is_file():
        command = HERE / "trace-config.mjs"
    result = subprocess.run(["node", command], input=json.dumps(documents).encode(), capture_output=True,
                            env={"PATH": os.environ["PATH"]}, check=True, timeout=5)
    entry, = json.loads(result.stdout, object_pairs_hook=unique_fields)
    require(type(entry) is dict and entry.keys() == {"id", "name", "description", "value"})
    require(entry["id"] == ENTRY and type(entry["name"]) is str and type(entry["description"]) is str)
    require(literal(entry["name"]) and literal(entry["description"]))
    return entry, original


def publish(directory, entry, original=None):
    # Keep non-BMP characters as UTF-8, never JSON surrogate pairs.
    text = json.dumps(entry, sort_keys=True, allow_nan=False, ensure_ascii=False) + "\n"
    data = UNSAFE_RAW.sub(lambda match: f"\\u{ord(match[0]):04x}", text).encode()
    require(len(data) <= MAX_FILE)
    temp = ".observability-" + secrets.token_hex(12)
    fd = os.open(temp, os.O_WRONLY | os.O_EXCL | os.O_CREAT | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, "wb") as out:
            os.fchown(fd, UID["engine"], original.st_gid if original else os.fstat(directory).st_gid)
            os.fchmod(fd, stat.S_IMODE(original.st_mode) if original else 0o600)
            out.write(data)
            out.flush()
            os.fsync(fd)
        if original is None:
            os.link(temp, FILE, src_dir_fd=directory, dst_dir_fd=directory)
        else:
            current = os.stat(FILE, dir_fd=directory, follow_symlinks=False)
            require(os.path.samestat(original, current) and original.st_ctime_ns == current.st_ctime_ns)
            os.replace(temp, FILE, src_dir_fd=directory, dst_dir_fd=directory)
    finally:
        try:
            os.unlink(temp, dir_fd=directory)
        except FileNotFoundError:
            pass
    os.fsync(directory)
    return entry["value"]


def archive_present(root):
    folder = root / "data/observability/traces"
    try:
        for path in (folder.parent, folder):
            if not stat.S_ISDIR(path.lstat().st_mode):
                return True
        return any(name.startswith("traces.sqlite3") for name in os.listdir(folder))
    except FileNotFoundError:
        return False


def looks_new(root, names):
    """Necessary, never sufficient: a used pool whose storage is not mounted looks new too.
    engine_start.py creates worker-state before iii runs, Events its own directory."""
    return (not names and not archive_present(root)
            and not any(os.path.lexists(root / path) for path in (USED, "state/worker-state", "state/events")))


def mark_used(root):
    """Durable before any engine starts here, and never removed by the installer."""
    directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            os.close(os.open(USED, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory))
        except FileExistsError:
            pass
        os.fsync(directory)
    finally:
        os.close(directory)


@dataclass(frozen=True)
class InstalledPolicy:
    root: Path
    previous: Callable[[], bool] | None = None
    # An administrator's word for a second engine directory on a used host.
    new_engine: bool = False

    def prepare(self, attempt, observer):
        """Called only under the host lock, with the previous project stopped."""
        settings = self.settings(attempt, observer)
        # Settings first. A kill between the two leaves valid settings to check.
        mark_used(self.root)
        return settings

    def settings(self, attempt, observer):
        legacy = False
        if self.previous and attempt.launch_ordinal == 0:
            require(attempt.run_sequence > 1)
            legacy = self.previous()
        if archive_present(self.root):
            observer.record("stage", "checking", "preflight", "engine")
        directory = os.open(self.root / "config", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            meta = os.fstat(directory)
            require(meta.st_uid == UID["engine"] and stat.S_IMODE(meta.st_mode) == 0o700)
            names = os.listdir(directory)
            if not os.path.lexists(self.root / USED):
                # A kill while creating the settings can leave the temporary
                # name behind, alone or as a second link to the finished file.
                for name in filter(TEMPORARY.fullmatch, names):
                    os.unlink(name, dir_fd=directory)
                names = [name for name in names if not TEMPORARY.fullmatch(name)]
            if (self.previous is None and attempt.launch_ordinal == 0 and looks_new(self.root, names)
                    and (self.new_engine or host_control.engine_unused(attempt.run_sequence))):
                settings = publish(directory, {"id": ENTRY, "name": "Observability",
                                               "description": "Managed engine observability", "value": DEFAULTS})
                print("New engine directory. Created its trace settings.", flush=True)
                return settings
            entry, original = read_entries(directory, names)
            value = entry["value"]
            # Only an undeclared predecessor can carry iii's built-in placeholder.
            # Pin its expansion here. The engine always receives literal data.
            version_seed = legacy and type(value) is dict and value.get("service_version") == STOCK_VERSION
            if version_seed:
                value["service_version"] = DEFAULTS["service_version"]
            valid_settings(value)
            migrating = version_seed or not matches(value)
            require(not migrating or legacy)
            require(ratio(value.get("logs_sampling_ratio"), 1))
            storage = value.get("trace_storage", {})
            value.update(sampling_ratio=0.0, logs_sampling_ratio=1.0, live_spans=False,
                         trace_storage={**storage, "enabled": False})
            require(matches(value))
            if FILE + ".tmp" in names:
                # iii renames this file into place. A kill in between leaves it
                # beside the complete entry verified above. Never read it.
                left = os.stat(FILE + ".tmp", dir_fd=directory, follow_symlinks=False)
                require(stat.S_ISREG(left.st_mode) and left.st_nlink == 1 and left.st_uid == UID["engine"])
                os.unlink(FILE + ".tmp", dir_fd=directory)
            # Never boot from the input YAML. iii rewrites the entry at
            # registration, so every launch must emit fresh canonical bytes.
            if not migrating:
                return publish(directory, entry, original)
            # History and configuration use separate files. Leave
            # durable intent if the replacement or confirmation is interrupted.
            require(not observer.failed)
            observer.record(*MIGRATION_INTENT)
            observer.publish()
            require(not observer.failed)
            expected = publish(directory, entry, original)
            observer.record(*MIGRATION_DONE)
            observer.publish()
            require(not observer.failed)
            return expected
        finally:
            os.close(directory)
