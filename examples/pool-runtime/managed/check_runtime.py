"""Check the common Linux GNU base before building any managed release image."""

import ctypes
from pathlib import Path
import platform
import subprocess
import sys


def check_runtime():
    if sys.version_info < (3, 10) or platform.machine() != "aarch64":
        sys.exit("Use a Linux ARM64 runtime with Python 3.10 or newer.")
    for library in ("libatomic.so.1", "libgcc_s.so.1", "libstdc++.so.6"):
        try:
            ctypes.CDLL(library)
        except OSError:
            sys.exit(f"Cannot load runtime dependency {library}. Check the base image.")
    try:
        version = subprocess.check_output(["node", "--version"]).strip()
    except (OSError, subprocess.CalledProcessError):
        sys.exit("Cannot start Node in the runtime image.")
    if version != b"v26.15.0":
        sys.exit("The runtime image needs Node 26.15.0.")
    if not Path("/etc/ssl/certs/ca-certificates.crt").stat().st_size:
        sys.exit("The runtime image needs CA certificates.")


if __name__ == "__main__":
    check_runtime()
