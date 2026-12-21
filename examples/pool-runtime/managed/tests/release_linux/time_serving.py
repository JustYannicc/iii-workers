"""Time the installed launcher's real serving checks on the disposable host."""
from pathlib import Path
import runpy
import sys
import time


if __name__ == "__main__":
    timing = Path(sys.argv.pop(1))
    installed = Path.cwd() / "managed" / "installed.py"
    serving = str(installed.with_name("serving.py"))
    with timing.open("x", encoding="ascii", buffering=1) as events:
        def profile(frame, event, _value):
            if (event in ("call", "return") and frame.f_code.co_qualname == "Serving.check"
                    and frame.f_code.co_filename == serving):
                events.write(f"{event} {time.monotonic_ns()}\n")

        sys.setprofile(profile)
        try:
            runpy.run_path(str(installed), run_name="__main__")
        finally:
            sys.setprofile(None)
