"""Root-only storage for the supervisor. Never expose the control record."""
from contextlib import contextmanager, ExitStack
import errno
import json
import os
import secrets
import stat
import time

from managed import host_control, host_schema
from managed.signals import MAX_BYTES, _unique_object


@contextmanager
def directory(*, create=False):
    root = host_control.ROOT
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    if root.parent.resolve(strict=True) != root.parent:
        raise NotADirectoryError(errno.ENOTDIR, "Noncanonical path")
    with ExitStack() as stack:
        def opened(name, parent=None):
            fd = os.open(name, flags, dir_fd=parent)
            stack.callback(os.close, fd)
            info = os.fstat(fd)
            if info.st_uid != host_control.ADMIN or info.st_mode & 0o022:
                raise PermissionError
            if parent is not None and stat.S_IMODE(info.st_mode) != 0o700:
                raise PermissionError
            return fd

        control = opened(root.name, opened(root.parent))
        if create:
            try:
                os.mkdir("operator", 0o700, dir_fd=control)
                os.fsync(control)
            except FileExistsError:
                pass
        yield control, opened("operator", control)


def _document(operator, name):
    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
    with os.fdopen(os.open(name, flags, dir_fd=operator), "rb") as file:
        host_control.private_file(file.fileno())
        data = file.read(MAX_BYTES + 1)
        if not 0 < len(data) <= MAX_BYTES:
            raise ValueError
    return json.loads(data.decode("ascii"), object_pairs_hook=_unique_object)


def _snapshot(operator):
    return host_schema.validate(_document(operator, "host.json"))


def evidence():
    """The control record, then each operator file or None if it cannot be read."""
    def optional(read):
        try:
            return read()
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            return None

    with directory() as (control, operator):
        return (host_control.read(control), optional(lambda: _snapshot(operator)),
                optional(lambda: _document(operator, "task.json")),
                optional(lambda: _document(operator, "front.json")))


def read():
    retries = 5
    with directory() as (control, operator):
        for attempt in range(retries + 1):
            snapshot = _snapshot(operator)
            record = host_control.read(control)
            # A failed initial write must never make a previous run look current.
            if snapshot["runSequence"] != record["runSequence"]:
                raise ValueError
            lifecycle, state = snapshot["lifecycle"], record["state"]
            # Acknowledging a block preserves the historical failure.
            if lifecycle == state or (lifecycle, state) == ("blocked", "stopped"):
                return snapshot
            # The terminal snapshot and control record are replaced separately.
            # Either read can straddle shutdown. Never accept an unconfirmed stop.
            if "active" not in (lifecycle, state) or attempt == retries:
                raise ValueError
            time.sleep(0.05)


def write(snapshot):
    _replace("host", host_schema.validate(snapshot))


def announce(run_sequence, task, gateway):
    """Tell the outside reader where this run's health folders are."""
    _replace("task", {"version": 1, "runSequence": run_sequence, "task": str(task), "gateway": gateway})


def _replace(name, value):
    data = json.dumps(value, separators=(",", ":"), allow_nan=False).encode("ascii")
    if len(data) > MAX_BYTES:
        raise ValueError
    with directory(create=True) as (_, operator):
        temporary = f".{name}-" + secrets.token_hex(12)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(temporary, flags, 0o600, dir_fd=operator)
        try:
            with os.fdopen(fd, "wb") as file:
                host_control.private_file(fd)
                if file.write(data) != len(data):
                    raise OSError
                file.flush()
                os.fsync(fd)
            os.replace(temporary, name + ".json", src_dir_fd=operator, dst_dir_fd=operator)
            os.fsync(operator)
        except BaseException:
            try:
                os.unlink(temporary, dir_fd=operator)
            except FileNotFoundError:
                pass
            raise
