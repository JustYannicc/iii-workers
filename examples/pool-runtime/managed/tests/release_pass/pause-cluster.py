"""Suspend just the disposable Linux cluster created by the pause test."""

import os
import signal
import sys
import time
from pathlib import Path


def require(condition):
    if not condition:
        raise RuntimeError("expected the test's own temporary PostgreSQL cluster")


def interrupt(*_):
    raise InterruptedError()


def exercise(directory, port, seconds):
    require(os.environ.get("GITHUB_ACTIONS") == "true" and seconds in (5, 10, 28))
    require(directory.parent == Path(os.environ["RUNNER_TEMP"]).resolve())
    require(directory.name.startswith("managed-pause-") and directory.stat().st_uid == os.getuid())
    data = directory / "pg"
    require(data.is_dir() and not data.is_symlink())
    pid, root, _, listen = (data / "postmaster.pid").read_text().splitlines()[:4]
    require(root == str(data) and listen == port and int(pid) > 1)
    master = Path("/proc") / pid
    binary = (Path(os.environ["PG_BIN"]) / "postgres").resolve()
    targets = []
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, interrupt)

    def suspend(process):
        fd = os.pidfd_open(int(process.name))
        require(process.stat().st_uid == os.getuid())
        require((process / "exe").resolve() == binary)
        if process == master:
            require((process / "cwd").resolve() == data)
        else:
            require(f"PPid:\t{pid}" in (process / "status").read_text().splitlines())
        targets.append(fd)
        signal.pidfd_send_signal(fd, signal.SIGSTOP)
        for _ in range(100):
            if "State:\tT" in (process / "status").read_text():
                return
            time.sleep(0.005)
        raise RuntimeError("pause did not take effect")

    try:
        suspend(master)
        children = (master / "task" / pid / "children").read_text().split()
        require(len(children) >= 4)
        for child in children:
            try:
                suspend(Path("/proc") / child)
            except (FileNotFoundError, ProcessLookupError):
                continue
        start = time.monotonic()
        (directory / f"paused-{seconds}").touch(exist_ok=False)
        time.sleep(seconds)
    finally:
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.SIG_IGN)
        for fd in reversed(targets):
            try:
                signal.pidfd_send_signal(fd, signal.SIGCONT)
            except ProcessLookupError:
                pass
            finally:
                os.close(fd)
    print(round((time.monotonic() - start) * 1000), time.time_ns() // 1_000_000)


if __name__ == "__main__":
    exercise(Path(sys.argv[1]).resolve(), sys.argv[2], int(sys.argv[3]))
