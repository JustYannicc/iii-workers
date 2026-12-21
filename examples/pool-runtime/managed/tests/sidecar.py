"""Run once per side inside the isolated Linux peer fixture."""
from contextlib import ExitStack
import os
import runpy
import socket
import subprocess
import sys
import time

helper = "/proof/socket_access.py"
layout = runpy.run_path(helper)
directories = layout["DIRECTORIES"]
listeners = layout["LISTENERS"]
role, = sys.argv[1:]
assert __debug__


def denied():
    # Even with the volume mounted, the Gateway UID and group cannot traverse it.
    for server, directory in directories.items():
        try:
            os.stat(directory / listeners[server][0])
        except PermissionError:
            continue
        raise AssertionError("unrelated UID reached a private socket")


def exercise():
    if role == "proxy":
        assert not os.path.lexists("/run/managed") and not os.path.lexists("/private/pools.dsn")
    other = layout["peer"](role)
    command = [sys.executable, "-IBS", helper, "publish", role]
    with ExitStack() as scope:
        server = {}
        os.umask(0o077 if role == "pools" else 0o177)
        with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as publish:
            try:
                assert publish.stdout is not None
                assert publish.stdout.readline().strip() == f"{role} waiting for listeners"
                for name in listeners[role]:
                    stream = scope.enter_context(socket.socket(socket.AF_UNIX))
                    stream.settimeout(12)
                    stream.bind(str(directories[role] / name))
                    stream.listen()
                    server[name] = stream
                if role == "pools":
                    for name in listeners[role]:
                        time.sleep(0.15)
                        assert publish.poll() is None
                        os.chmod(directories[role] / name, 0o600)
                assert publish.wait(timeout=10) == 0
            finally:
                if publish.poll() is None:
                    publish.kill()
        end = time.monotonic() + 12
        while not os.access(directories[other], os.X_OK):
            if time.monotonic() >= end:
                raise TimeoutError("peer directory not shared")
            time.sleep(0.05)
        layout["check"](role)
        for name in listeners[other]:
            with socket.socket(socket.AF_UNIX) as client:
                client.settimeout(5)
                client.connect(str(directories[other] / name))
                client.sendall(name.encode())
        for name, stream in server.items():
            conn, _ = stream.accept()
            with conn:
                conn.settimeout(5)
                assert conn.makefile("rb").read() == name.encode()
        again = subprocess.run(command, capture_output=True, text=True, timeout=5)
        assert again.returncode == 1 and not again.stdout
        # Changing the mode must make the post-bind check fail.
        os.chmod(directories[role] / listeners[role][0], 0o600)
        try:
            layout["check_side"](role, role)
        except layout["LayoutError"]:
            return
        raise AssertionError("accepted changed listener")


if role == "denied":
    denied()
else:
    exercise()
print(role, "private socket checks passed")
