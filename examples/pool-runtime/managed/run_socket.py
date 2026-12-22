"""Start one managed socket service and publish its private listener."""
import importlib.util
import json
import os
from pathlib import Path
import signal
import stat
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


class ServiceShutdown(Shutdown):
    """Allow the listener process its stop budget plus six seconds to exit."""

    def __init__(self, budget):
        super().__init__()
        self.budget = budget

    def begin(self, *_):
        if self.deadline is None:
            self.deadline = time.monotonic() + self.budget
        return self.deadline


def write_stop_record(env, *, result=None):
    """Keep the durable restart veto separate from the diagnostic after reaping."""
    handoff = Path(env["POOL_SUPERVISION_FILE"])
    health = Path(env["POOLS_OPERATOR_HEALTH"])
    if (not handoff.is_absolute() or not health.is_absolute() or health.name != "operator.json"
            or health.parent.resolve(strict=True) != health.parent
            or handoff.parent.resolve(strict=True) != handoff.parent):
        raise ValueError
    fd = os.open(handoff, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o400
                or info.st_nlink != 1 or info.st_uid != os.geteuid() or not 0 < info.st_size <= 4096):
            raise ValueError
        data = source.read(4097)
    if len(data) != info.st_size:
        raise ValueError
    launch = json.loads(data, object_pairs_hook=supervisor.unique_fields)
    if (not isinstance(launch, dict) or launch.keys() != {"version", "runSequence", "launchOrdinal", "previous"}
            or type(launch["version"]) is not int or launch["version"] != 1):
        raise ValueError
    run, ordinal = launch["runSequence"], launch["launchOrdinal"]
    if type(run) is not int or not 1 <= run < 2**53 or type(ordinal) is not int or not 0 <= ordinal < 2**53:
        raise ValueError
    name = "stop.json" if result is None else "stop-result.json"
    fields = {"stopRequested": True} if result is None else result
    data = json.dumps({"version": 1, "runSequence": run, "launchOrdinal": ordinal, **fields}).encode("ascii")
    directory = os.open(health.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(directory)
        if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError
        temporary = ".stop-" + os.urandom(12).hex()
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, "wb") as output:
                os.fchmod(fd, 0o600)
                output.write(data)
                if result is None:
                    output.flush()
                    os.fsync(fd)
            os.replace(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)
            if result is None:
                os.fsync(directory)
        except Exception:
            try:
                os.unlink(temporary, dir_fd=directory)
            except FileNotFoundError:
                pass
            raise
    finally:
        os.close(directory)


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
    # Internal cleanup also starts the drain clock. Only an actual signal
    # to the wrapper is evidence that the task was told to stop.
    requested = False
    recorded = False

    def request_stop(*_):
        nonlocal requested, recorded
        if requested:
            return
        requested = True
        stopping.begin()
        try:
            write_stop_record(environment)
            recorded = True
        except Exception:
            # Keep forwarding even if the marker failed. Exit 84 is the veto.
            pass

    events = (signal.SIGINT, signal.SIGTERM)
    for event in events:
        register(event, request_stop if role == "pools" else stopping.begin)

    old_mask = os.umask(0o077) if role == "pools" else None
    process = None
    published = False
    failed = False
    try:
        initial = socket_access.prepare(role)
        if role == "pools":
            # Do not start the writer until the read-only proxy mount has its
            # peer-specific ACLs. The outer supervisor also checks proxy HTTP.
            socket_access.check_side("pools", "proxy")
        child_env = dict(environment)
        if role == "proxy":
            child_env["POOL_PROXY_MANAGED_EXITS"] = "1"
        process = spawn(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=child_env,
        )
        socket_access.publish(
            role,
            alive=lambda: process.poll() is None and not stopping.is_set(),
            initial=initial,
        )
        published = True
        if role == "proxy":
            proxy_live()
        else:
            socket_access.check_side("pools", "pools")
        while not stopping.is_set():
            status = process.poll()
            if status is not None:
                failed = not (requested and status == 0)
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
        if old_mask is not None:
            os.umask(old_mask)
    # A refused startup exits before the listener can be published.
    # Never interpret a later proxy exit or a failed health check as one.
    if role == "proxy" and process is not None and not published:
        code = process.poll()
        if code is not None and 90 <= code <= 95:
            return code
    if role == "pools":
        code = process.poll() if process is not None else None
        if __name__ == "__main__":
            # Commit the process exit after the last poll, without another
            # handler racing the decision during interpreter shutdown.
            signal.pthread_sigmask(signal.SIG_BLOCK, events)
            if signal.sigpending().intersection(events):
                request_stop()
        if requested:
            try:
                write_stop_record(environment, result={"markerRecorded": recorded, "childExit": code})
            except Exception:
                # Observation never changes the exit or grants a restart.
                pass
        if requested and (not recorded or code in (81, 82)):
            return 84
        if code is not None and (70 <= code <= 78 or code in (81, 82, 83, 130)):
            return code
        if requested and code != 0:
            return 1
    return 1 if failed else 0


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1 or args[0] not in ("proxy", "pools"):
        return 2
    return launch(args[0])


if __name__ == "__main__":
    sys.exit(main())
