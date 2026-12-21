"""Start one managed socket service and publish its private listener."""
import importlib.util
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

def load_source(name, source):
    spec = importlib.util.spec_from_file_location(name, source)
    if spec is None or spec.loader is None:
        raise RuntimeError("Managed socket helpers are unavailable")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


socket_access = load_source(
    "managed_pool_socket_access", Path(__file__).resolve().with_name("socket_access.py")
)
here = Path(__file__).resolve().parent
supervisor_path = here.parent / "supervise.py"
if not supervisor_path.is_file():
    raise RuntimeError("Managed supervisor helpers are unavailable")
supervisor = load_source("managed_pool_supervise", supervisor_path)


Shutdown, stop = supervisor.Shutdown, supervisor.stop
WRITER_EXITS = {
    81: "writer_fault",
    82: "freshness_expired",
    83: "shutdown_timeout",
}


class ServiceShutdown(Shutdown):
    """Allow the listener process its stop budget plus six seconds to exit."""

    def __init__(self, budget):
        super().__init__()
        self.budget = budget

    def begin(self, *_):
        if self.deadline is None:
            self.deadline = time.monotonic() + self.budget
        return self.deadline


def drain_seconds(env):
    raw = env.get("POOL_DRAIN_MS", "90000")
    if not raw.isdecimal():
        raise ValueError("Invalid Pools drain interval")
    milliseconds = int(raw)
    if not 1 <= milliseconds <= 119_999:
        raise ValueError("Invalid Pools drain interval")
    return milliseconds / 1000


def command(role):
    if role == "proxy":
        return ["/bin/restrict", "/bin/pool-proxy"]
    if role == "pools":
        return ["node", "/opt/pool/worker/dist/index.js"]
    raise ValueError("Use proxy or pools")


def proxy_live(process_runner=subprocess.run):
    process_runner(
        ["/bin/restrict", "/bin/pool-proxy", "check"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=5,
        check=True,
    )


def launch(role, env=None, spawn=None, sleeper=time.sleep, register=signal.signal):
    environment = os.environ if env is None else env
    try:
        argv = command(role)
    except ValueError:
        return 2
    if role == "proxy":
        stop_seconds = 110
    else:
        try:
            stop_seconds = drain_seconds(environment) + 5.5
        except ValueError:
            return 2
    if spawn is None:
        spawn = subprocess.Popen
    stopping = ServiceShutdown(stop_seconds + 6)
    for event in (signal.SIGINT, signal.SIGTERM):
        register(event, stopping.begin)

    old_mask = os.umask(0o077) if role == "pools" else None
    process = None
    failed = False
    try:
        initial = socket_access.prepare(role)
        if role == "pools":
            # Do not start the writer until the read-only proxy mount has its
            # peer-specific ACLs. The outer supervisor also checks proxy HTTP.
            socket_access.check_side("pools", "proxy")
        process = spawn(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=dict(environment),
        )
        socket_access.publish(
            role,
            alive=lambda: process.poll() is None and not stopping.is_set(),
            initial=initial,
        )
        if role == "proxy":
            proxy_live()
        else:
            socket_access.check_side("pools", "pools")
        while not stopping.is_set():
            if process.poll() is not None:
                failed = True
                break
            sleeper(0.1)
    except (OSError, RuntimeError, ValueError, socket_access.LayoutError, subprocess.SubprocessError):
        failed = not stopping.is_set()
    finally:
        if process is not None:
            status = process.poll()
            if status is None:
                if not stop(process, stop_seconds, stopping.begin()):
                    failed = True
            elif status != 0:
                failed = True
            if role == "pools":
                code = process.poll()
                reason = WRITER_EXITS.get(code) if code is not None else None
                if reason:
                    print(f"Pools watchdog exit {code} {reason}", file=sys.stderr, flush=True)
                    failed = True
        if old_mask is not None:
            os.umask(old_mask)
    return 1 if failed else 0


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1 or args[0] not in ("proxy", "pools"):
        return 2
    return launch(args[0])


if __name__ == "__main__":
    sys.exit(main())
