"""Retain the original observer mounts, never reuse a writer's private inputs."""
from copy import deepcopy
import errno
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import stat

from managed.task_files import INPUTS, UID, WORKERS, input_values, private

HEALTH = ("pools-health", "watch-health")
DIAGNOSTICS = ("task.json", "observers.json")
PRIVATE = {
    "writer.dsn", "pools.dsn", "watch.dsn", "access.dsn", "access.json", "owner",
    "watch-alias.key", "sampler.dsn", "supervision.json", "pools-admin.key", "engine-admin.key",
    "pools-proxy.key", "proxy-proxy.key", *(role + "-owner" for role in WORKERS),
    *(role + "-" + name for role, group in INPUTS.items() for name in group.values()),
}


class Changed(ValueError):
    pass


def storage_failure(error):
    return ("task_storage_full" if isinstance(error, OSError) and error.errno in (errno.ENOSPC, errno.EDQUOT)
            else "task_storage_failed")


def identity(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700:
        raise Changed
    return info.st_dev, info.st_ino, info.st_uid


def digest(data):
    return sha256(data).digest()


def declaration(task):
    directory = task / "inventory"
    if identity(directory)[2] != UID["pools"]:
        raise Changed
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(directory / "expected.json", flags), "rb") as source:
        info = os.fstat(source.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != UID["pools"]
                or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > 1_048_576):
            raise Changed
        return digest(source.read(1_048_577))


def plan_digest(plan, project, task):
    # Compare the effective Compose settings, including engine binds, image
    # pins and resource limits. Only the task and project names may change.
    fixed = deepcopy(plan)
    if fixed.pop("name") != project:
        raise Changed
    for group in ("networks", "volumes"):
        for key, entry in fixed.get(group, {}).items():
            if entry.get("name") == project + "_" + key:
                del entry["name"]
    for role, service in fixed["services"].items():
        for mount in service.get("volumes", []):
            if mount["type"] != "bind":
                continue
            path = Path(mount["source"])
            if path.is_relative_to(task) and mount["target"] != "/run/pool/state":
                mount["source"] = str(path.relative_to(task))
            elif role == "engine":
                info = path.stat()
                mount["identity"] = (info.st_dev, info.st_ino)
    return digest(json.dumps(fixed, sort_keys=True, separators=(",", ":")).encode())


class RunFiles:
    def __init__(self, driver):
        self.root = driver.task
        self.inputs = driver.inputs
        self.base = driver.base
        self.sampling = driver.sampling
        self.stable = None
        self.active_inventory = None
        self.plan = None
        self.pinned = {}
        self.serving_task = None
        self.retired = None
        self.owned = {}

    def sibling(self, ordinal):
        return self.root.with_name(f"{self.root.name}.restart-{ordinal}")

    def created(self, task):
        self.owned[task] = identity(task)

    def fingerprints(self, values):
        stable = {name: digest(data) for name, data in values.items()}
        stable["base"] = digest(self.base.read_bytes())
        stable["overlay"] = digest(Path(__file__).with_name("compose.yaml").read_bytes())
        return stable

    def pin(self, values):
        # Compare the exact bytes being staged, even if the source changes
        # and changes back between the two preflight checks.
        staged = self.fingerprints(values)
        if self.stable is None:
            self.stable = staged
        elif staged != self.stable:
            raise Changed

    def verify(self):
        if any(identity(path) != expected for path, expected in self.pinned.items()):
            raise Changed
        if self.fingerprints(input_values(self.inputs, self.sampling)) != self.stable:
            raise Changed
        if self.sampling and self.active_inventory is not None:
            if digest(private(self.inputs / "expected-inventory.json")) != self.active_inventory:
                raise Changed

    def prepared(self, driver, plan):
        self.verify()
        for name in HEALTH:
            path = self.root / name
            info = identity(path)
            if info[2] != UID[name.removesuffix("-health")]:
                raise Changed
            self.pinned[path] = info
        if self.sampling:
            # Only a serving writer and the reviewed input can establish a
            # new inventory at retirement. Staging cannot change that choice.
            staged = declaration(driver.task)
            if self.active_inventory is not None and staged != self.active_inventory:
                raise Changed
            self.active_inventory = staged
            self.verify()
        current = plan_digest(plan, driver.project, driver.task)
        if self.plan is not None and self.plan != current:
            raise Changed
        self.plan = current
        driver.owner = private(driver.task / "owner").decode("ascii")

    def before_replacement(self):
        self.verify()
        # After confirmed death clear only the old health readings. Readers
        # remain mounted on the original directories, including during gaps.
        for directory, leaves in (("pools-health", ("audit.json", "usage.json", "operator.json")),
                                  ("watch-health", ("watch.json",))):
            for leaf in leaves:
                (self.root / directory / leaf).unlink(missing_ok=True)

    def _owned(self, task):
        if task not in self.owned or identity(task) != self.owned[task]:
            raise Changed

    def discard(self, task):
        # A failed mkdir may mean an operator already owns this path.
        if task in self.owned:
            self._owned(task)
            shutil.rmtree(task)
            del self.owned[task]

    def strip(self, driver):
        """Call only after verifying the project is gone, even on a failed start."""
        task = driver.task
        self._owned(task)
        try:
            if self.sampling and driver.owner:
                self.active_inventory = declaration(task)
                self.verify()
        finally:
            # Operator-supplied reader files can live next to the overlay.
            # Remove only the private copies this launcher created.
            failed = False
            for name in PRIVATE:
                try:
                    (task / name).unlink(missing_ok=True)
                except OSError:
                    failed = True
            if self.sampling:
                (task / "inventory/expected.json").unlink(missing_ok=True)
                (task / "inventory").rmdir()
            if failed:
                raise OSError("Cannot retire private task files")

    def serving(self, task, observer):
        older = self.retired
        self.retired, self.serving_task = self.serving_task, task
        if older and older != self.root:
            try:
                self._owned(older)
                for name in DIAGNOSTICS:
                    (older / name).unlink(missing_ok=True)
                older.rmdir()
                del self.owned[older]
            except (OSError, Changed):
                observer.record("failure", "retired_directory_remaining", "cleanup")
