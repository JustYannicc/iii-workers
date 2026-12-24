"""Seed the disposable Compose cache and run the frozen project in the foreground."""

from __future__ import annotations

import contextlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys

PROJECT = Path("/opt/pool/project")
IMAGE_PACKAGES = Path("/opt/pool/image-home/.iii/compose/packages")
RUNTIME_HOME = Path("/run/pool/home")
RUNTIME_PACKAGES = RUNTIME_HOME / ".iii/compose/packages"
III = "/usr/local/bin/iii"
SLACK_SETTINGS = PROJECT / "config/default-slack.yaml"
PROJECTS = {None: "worker-compose.yaml", "1": "worker-compose.slack.yaml"}


def _directory(path: Path, *, writable: bool = False) -> None:
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or path.resolve(strict=True) != path:
        raise ValueError("Expected a physical managed runtime directory")
    if writable and not os.access(path, os.W_OK):
        raise ValueError("Managed runtime directory is not writable")


def _validate_cache(root: Path) -> None:
    _directory(root)
    names = set()
    for path in root.iterdir():
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or path.is_symlink():
            raise ValueError("Invalid offline worker package cache")
        names.add(path.name.split("-", 1)[0])
        leaves = {leaf.name for leaf in path.iterdir()}
        if leaves != {path.name.split("-", 1)[0], ".iii-compose-integrity.json"}:
            raise ValueError("Invalid offline worker package cache")
        for leaf in path.iterdir():
            meta = leaf.lstat()
            if not stat.S_ISREG(meta.st_mode) or leaf.is_symlink() or meta.st_nlink != 1:
                raise ValueError("Invalid offline worker package cache")
    if names != {"cron", "secrets", "state"}:
        raise ValueError("Incomplete offline worker package cache")


def prepare_home() -> None:
    """Copy staged stock packages into the runtime's writable HOME tmpfs."""
    _directory(RUNTIME_HOME, writable=True)
    _validate_cache(IMAGE_PACKAGES)
    if RUNTIME_PACKAGES.exists() or RUNTIME_PACKAGES.is_symlink():
        raise FileExistsError("Runtime worker package cache must start empty")
    RUNTIME_PACKAGES.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if RUNTIME_PACKAGES.parent.resolve(strict=True) != RUNTIME_PACKAGES.parent:
        raise ValueError("Expected a physical runtime package directory")
    shutil.copytree(IMAGE_PACKAGES, RUNTIME_PACKAGES, copy_function=shutil.copy2)
    RUNTIME_PACKAGES.chmod(0o700)
    _validate_cache(RUNTIME_PACKAGES)


def command(project: str) -> list[str]:
    return [
        III,
        "--no-update-check",
        "compose",
        "--up",
        "--frozen",
        "--file",
        str(PROJECT / project),
    ]


def main() -> None:
    if os.geteuid() != 10001:
        raise SystemExit("The managed engine must run as UID 10001")
    try:
        prepare_home()
    except (OSError, ValueError):
        raise SystemExit("The frozen managed engine package cache is unavailable") from None

    if sys.argv[1:] == ["build"]:
        for project in PROJECTS.values():
            subprocess.run([III, "--no-update-check", "compose", "build", "--frozen", "--file", project], check=True)
        return
    if sys.argv[1:]:
        raise SystemExit("Unexpected managed engine arguments")
    project = PROJECTS.get(os.environ.get("POOL_SLACK"))
    if project is None:
        raise SystemExit("Unexpected managed engine project")
    if project == PROJECTS["1"]:
        # Compose merges the project's settings into stored ones. A leftover could add a token
        # or keep Slack from starting, so Slack begins without any. Failing here stops nothing.
        with contextlib.suppress(OSError):
            SLACK_SETTINGS.unlink()
    state = Path("/run/pool/state/worker-state")
    state.mkdir(mode=0o700, exist_ok=True)
    _directory(state, writable=True)
    environment = os.environ.copy()
    environment["HOME"] = str(RUNTIME_HOME)
    environment["III_TELEMETRY_ENABLED"] = "false"
    # The configuration worker rewrites its entry on each registration.
    os.umask(0o077)
    os.execve(III, command(project), environment)


if __name__ == "__main__":
    main()
