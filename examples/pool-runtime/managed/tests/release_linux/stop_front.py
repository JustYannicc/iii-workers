"""Signal the installed supervisor at a precise boundary of the real Docker operations."""
import os
from pathlib import Path
import runpy
import signal
import sys
import threading
import time


if __name__ == "__main__":
    phase = sys.argv.pop(1)
    installed = Path.cwd() / "managed" / "installed.py"
    operations = str(installed.with_name("gateway_container.py"))

    def observe(frame, event, _):
        if frame.f_code.co_filename != operations:
            return
        name = frame.f_code.co_name
        if (name, event) == {
            "before-create": ("create", "call"),
            "created": ("create", "return"),
            "started": ("start", "return"),
            "checking": ("probe", "call"),
        }[phase]:
            sys.setprofile(None)
            print("Sending TERM at", phase, flush=True)
            os.kill(os.getpid(), signal.SIGTERM)
            # Hold this exact boundary until the main thread receives TERM.
            deadline = time.monotonic() + 2
            while not frame.f_locals["self"].cancelled.is_set() and time.monotonic() < deadline:
                time.sleep(0.005)

    threading.setprofile(observe)
    runpy.run_path(str(installed), run_name="__main__")
