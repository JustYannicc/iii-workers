"""Whether this Docker keeps other machines away from the ports a pool publishes on 127.0.0.1."""
import os
import re
import subprocess

ALLOWED = "28.0, 28.1, or 28.3.3 and newer"


def found():
    """The daemon's version as numbers, or None when it cannot be read."""
    try:
        # The same Docker as the launcher asks later, which gets no other variables either.
        text = subprocess.check_output(["docker", "version", "--format", "{{.Server.Version}}"],
                                       env={name: os.environ[name] for name in ("PATH", "HOME")},
                                       timeout=10, stderr=subprocess.DEVNULL).decode("ascii")
    except (OSError, KeyError, ValueError, subprocess.SubprocessError):
        return None
    match = re.match(r"([0-9]{1,4})\.([0-9]{1,4})\.([0-9]{1,4})(?![0-9])", text)
    return match and tuple(map(int, match.groups()))


def refusal():
    """One sentence for a Docker that is not known to protect these ports, or None.

    Before 28.0.0 machines on the same network segment could reach them (moby/moby#49325). 28.2.0 to 28.3.2
    open them after a firewalld reload (CVE-2025-54388).
    """
    version = found()
    if version is None:
        return ("the version of Docker Engine cannot be read, and a pool that publishes a port on 127.0.0.1 "
                f"needs {ALLOWED}")
    if version >= (28, 0, 0) and not (28, 2, 0) <= version < (28, 3, 3):
        return None
    return (f"Docker Engine {'.'.join(map(str, version))} can let other machines on the network reach a port "
            f"published on 127.0.0.1, and a pool that publishes one needs {ALLOWED}")
