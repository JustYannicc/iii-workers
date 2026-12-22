"""Exclude competing managed launches on one dedicated Linux Docker host."""
import sys

if sys.version_info < (3, 10):
    sys.exit("The managed pool host requires Python 3.10 or newer.")

import argparse
from contextlib import contextmanager, ExitStack, nullcontext
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from supervise import unique_fields

ADMIN = 0
ROOT = Path("/var/lib/managed-pool")
PROJECT = re.compile(r"managed-[0-9a-f]{24}")
CONTROL = "control.json"
MAX_COUNT = 2**53 - 1


class Refused(Exception):
    pass


class HostNotEmpty(Refused):
    pass


def outside_control(path):
    location = path.resolve()
    return location != ROOT and ROOT not in location.parents and location not in ROOT.parents


def require_empty_host():
    # Include stopped containers and projects left by earlier launchers.
    # Independent observers use a distinct project with an -observers suffix.
    from managed.docker_task import command

    try:
        projects = command("docker", "ps", "--all", "--no-trunc", "--filter",
                           "label=com.docker.compose.project", "--format",
                           '{{.ID}} {{.Label "com.docker.compose.project"}}',
                           env={"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]})
        for row in projects.decode("ascii").splitlines():
            ident, _, name = row.partition(" ")
            if not re.fullmatch("[0-9a-f]{64}", ident) or not re.fullmatch("[a-z0-9][a-z0-9_-]*", name):
                raise Refused("Cannot verify managed project cleanup with Docker.")
            if PROJECT.fullmatch(name):
                raise HostNotEmpty("Managed project containers remain. Verify shutdown and cleanup.")
    except (OSError, KeyError, UnicodeError, subprocess.SubprocessError):
        raise Refused("Cannot verify managed project cleanup with Docker.") from None


def validate(record):
    if not isinstance(record, dict) or record.keys() != {
            "version", "runSequence", "launchOrdinal", "recovered", "launches", "state", "project"}:
        raise ValueError
    for name in ("version", "runSequence", "launchOrdinal", "recovered", "launches"):
        if type(record[name]) is not int or not 0 <= record[name] <= MAX_COUNT:
            raise ValueError
    if (record["version"] != 1 or record["runSequence"] == 0
            or record["state"] not in ("active", "blocked", "stopped")
            or not isinstance(record["project"], str) or not PROJECT.fullmatch(record["project"])
            or record["launches"] > min(3, record["launchOrdinal"])):
        raise ValueError


def private_file(fd):
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != ADMIN or info.st_nlink != 1
            or stat.S_IMODE(info.st_mode) != 0o600):
        raise ValueError


def read(directory):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(CONTROL, flags, dir_fd=directory), "rb") as source:
        private_file(source.fileno())
        data = source.read(4097)
    if len(data) > 4096:
        raise ValueError
    record = json.loads(data, object_pairs_hook=unique_fields)
    validate(record)
    return record


def write(directory, record):
    validate(record)
    temporary = ".control-" + secrets.token_hex(12)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as out:
            private_file(fd)
            json.dump(record, out, separators=(",", ":"))
            out.flush()
            os.fsync(fd)
        os.replace(temporary, CONTROL, src_dir_fd=directory, dst_dir_fd=directory)
        os.fsync(directory)
    except BaseException:
        try:
            os.unlink(temporary, dir_fd=directory)
        except FileNotFoundError:
            pass
        raise


@contextmanager
def locked(*, initialize=False):
    if os.geteuid() != ADMIN or ROOT.parent.resolve(strict=True) != ROOT.parent:
        raise Refused("Run on the dedicated host as root with a physical control directory.")
    with ExitStack() as stack:
        def descriptor(name, flags, parent=None):
            fd = os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=parent)
            stack.callback(os.close, fd)
            return fd

        parent = descriptor(ROOT.parent, os.O_RDONLY | os.O_DIRECTORY)
        info = os.fstat(parent)
        if info.st_uid != ADMIN or info.st_mode & 0o022:
            raise ValueError
        if initialize:
            try:
                os.mkdir(ROOT.name, mode=0o700, dir_fd=parent)
            except FileExistsError:
                pass
        directory = descriptor(ROOT.name, os.O_RDONLY | os.O_DIRECTORY, parent)
        info = os.fstat(directory)
        if info.st_uid != ADMIN or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError
        try:
            lock = descriptor("host.lock", os.O_RDWR, directory)
            first = False
        except FileNotFoundError:
            if not initialize or CONTROL in os.listdir(directory):
                raise
            lock = descriptor("host.lock", os.O_RDWR | os.O_CREAT | os.O_EXCL, directory)
            first = True
        private_file(lock)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Refused("Another managed supervisor holds the host lock.") from None
        os.fsync(parent)
        os.fsync(directory)
        try:
            record = read(directory)
        except FileNotFoundError:
            if not first:
                raise ValueError from None
            record = None
        yield directory, record


class Run:
    """Available only to the supervisor holding the host lock."""

    def __init__(self, record, *, directory=None, previous_owner=None, previous_generation=None):
        from managed.supervision import Attempt

        # Keep the predecessor private to this launch, outside the control record.
        self.attempt = Attempt(record["runSequence"], record["launchOrdinal"],
                               previous_owner, previous_generation)
        self._record = record
        self._directory = directory
        self._clean = False

    @property
    def run_sequence(self):
        return self.attempt.run_sequence

    @property
    def launch_ordinal(self):
        return self.attempt.launch_ordinal

    @property
    def launches(self):
        return self._record.get("launches", 0)

    @property
    def recovered(self):
        return self._record["recovered"]

    def _persist(self, **changes):
        if self._clean or self._directory is None:
            raise Refused("No active managed run.")
        write(self._directory, {**self._record, **changes})
        self._record.update(changes)

    def replace(self, project, owner, generation):
        from managed.supervision import Attempt

        if self.launches >= 3 or project == self._record["project"]:
            raise Refused("Cannot start another managed task.")
        attempt = Attempt(self.run_sequence, self.launch_ordinal + 1, owner, generation)
        require_empty_host()
        self._persist(project=project, launchOrdinal=attempt.launch_ordinal, launches=self.launches + 1)
        self.attempt = attempt

    def recovered_once(self):
        self._persist(recovered=self.recovered + 1)

    def refill(self):
        self._persist(launches=0)

    def stopped(self):
        """Confirm cleanup after a successful shutdown, before final publication."""
        require_empty_host()
        self._clean = True


@contextmanager
def running(project, *, observe=None):
    # An advisory lock disappears on process death. The active record must
    # survive it, even when a delayed Docker command has not created a task yet.
    with locked(initialize=True) as (directory, previous):
        if previous and previous["state"] != "stopped":
            raise Refused(f"Managed project {previous['project']} requires shutdown verification "
                          "and reconciliation. See the supervisor guide.")
        record = {"version": 1, "state": "active", "project": project,
                  "runSequence": previous["runSequence"] + 1 if previous else 1,
                  "launchOrdinal": 0, "launches": 0,
                  "recovered": previous["recovered"] if previous else 0}
        write(directory, record)
        run = Run(record, directory=directory)
        state = "blocked"
        try:
            with (observe(run) if observe else nullcontext()) as observer:
                try:
                    require_empty_host()
                except Refused as error:
                    if observer is not None:
                        cause = "host_not_empty" if isinstance(error, HostNotEmpty) else "host_state_unverified"
                        observer.record("failure", cause, "preflight")
                    raise
                yield run
                if run._clean:
                    state = "stopped"
        finally:
            write(directory, {**record, "state": state})


def acknowledge(project):
    with locked() as (directory, record):
        if not record or record["state"] == "stopped" or record["project"] != project:
            raise Refused("No matching managed project awaiting reconciliation.")
        require_empty_host()
        write(directory, {**record, "state": "stopped"})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Acknowledge completed manual shutdown and reconciliation.")
    parser.add_argument("--acknowledge-stopped", required=True, metavar="PROJECT")
    args = parser.parse_args()
    try:
        acknowledge(args.acknowledge_stopped)
    except Refused as error:
        sys.exit(str(error))
    except (OSError, ValueError, RecursionError):
        sys.exit("Cannot verify or persist managed host control state.")
    print("Manual reconciliation acknowledged. No task was started.")
