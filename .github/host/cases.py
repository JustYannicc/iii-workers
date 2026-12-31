"""Steps that stand alone: a failed one is recorded and cleaned up, and the next one runs."""
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import time
import traceback

import console_browser
import first_start
import inside
import observe
import trace_checks

HERE = Path(__file__).resolve().parent


def frames(error):
    """Every frame of the harness, back to the first error. Never an error's text: it can hold a reply."""
    while error is not None:
        print("  ", type(error).__name__)
        for frame, number in traceback.walk_tb(error.__traceback__):
            path = Path(frame.f_code.co_filename)
            if path.parent == HERE:
                print("   at", path.name, frame.f_code.co_name, number)
        error = error.__cause__ or error.__context__


def clean(release):
    """Leave the host as a person would after a failed run, so that the next start is an ordinary one."""
    console_browser.remove()
    if not first_start.CONTROL.is_file():
        return
    record = json.loads(first_start.CONTROL.read_bytes())
    if record["state"] != "stopped":
        first_start.retire(record["project"])
        first_start.acknowledge(release)
        print("  Cleaned up after the failed step")


@contextmanager
def case(failures, name, *, release=None):
    """With a release the step starts pools of its own, and what is left of them goes."""
    print("Step:", name, flush=True)
    started = time.monotonic()
    try:
        yield
    except Exception as error:
        failures.append(name)
        print("FAILED step:", name, flush=True)
        frames(error)
        if release is not None:
            clean(release)
    else:
        print("Passed step:", name, "seconds", round(time.monotonic() - started), flush=True)


@contextmanager
def noted(name):
    """A step that only writes something down. Whatever happens in it, the job doesn't fail for it."""
    print("Noted only:", name, flush=True)
    try:
        yield
    except Exception as error:
        print("NOT NOTED, no failure of the job:", name, flush=True)
        frames(error)


def finish(failures):
    if failures:
        print("Failed steps:", ", ".join(failures))
        raise AssertionError


def answers_ready(engine):
    try:
        return trace_checks.call(engine, "pools::status", {}) == {"protocol": 1, "ready": True}
    except (subprocess.SubprocessError, ValueError):
        return False


def wait_ready(child, task, log, *, supervised_front=False):
    """The pool's own ready answer, its generation and its project. The launcher's log decides nothing."""
    end = time.monotonic() + 400
    while time.monotonic() < end:
        assert child.poll() is None, "The launcher ended before the pool was ready"
        ready = task / "ready"
        if ready.is_file() and (text := ready.read_text().strip()):
            record = json.loads(first_start.CONTROL.read_bytes())
            engine = observe.processes(record["project"]).get("engine")
            if record["state"] == "active" and engine and answers_ready(engine["Id"]):
                print("Pool answers ready at generation", int(text))
                return record["project"], int(text)
        time.sleep(0.5)
    raise TimeoutError


def open_front(project, child, token, **ports):
    """Gateway serves. The first one on an engine still has to be given its listener."""
    end = time.monotonic() + 120
    while time.monotonic() < end:
        assert child.poll() is None
        state = inside.snapshot(token)
        phase = state["history"][-1]["phase"] if state else None
        if phase == "awaiting_configuration":
            inside.private_only(project, child, token, **ports)
            return
        if phase == "serving" and state["available"]:
            return
        assert phase not in ("retired", "blocked"), "Gateway stopped early"
        time.sleep(0.2)
    raise TimeoutError
