"""Does the writer get its turn when Watch is already dead (D280)? Asks the tested release's own stop code.

Only the function that runs Docker is made up. With Watch ended well the writer must get its turn on every release,
otherwise this question is asked wrongly and the job stops here.
"""
import os
from pathlib import Path
import re
import sys
import time
from unittest import mock

NAMES = ("engine", "proxy", "pools", "access", "ledger", "watch")


LABEL = '{{index .Config.Labels "com.docker.compose.service"}}'
KNOWN = {"exec", "inspect", "kill", "ps", "stop", "wait"}


def shown(form, name, ident, code):
    """What `docker inspect --format` prints for a container that runs (code None) or has ended."""
    ended = code is not None
    values = {"{{.Id}}": ident, LABEL: name, "{{.State.Status}}": "exited" if ended else "running", "{{.State.ExitCode}}": code or 0,
              "{{.State.OOMKilled}}": "false", "{{.State.Running}}": "false" if ended else "true", "{{.RestartCount}}": 0,
              "{{.State.Pid}}": 0 if ended else 8, "{{.State.FinishedAt}}": "2026-12-26T00:00:00Z" if ended else "0001-01-01T00:00:00Z"}
    return re.sub(r"\{\{.*?\}\}", lambda found: str(values[found[0]]), form)


def turn(root, code):
    """Whether Pools is asked to stop before anybody kills it, with Watch gone with this exit code."""
    sys.path.insert(0, str(Path(root).resolve() / "examples/pool-runtime"))
    with mock.patch.dict(os.environ, {"POOLS_IMAGE": "made-up", "HOME": os.environ.get("HOME", "/")}):
        from managed import docker_task, launch
        ids = {name: f"{number:x}" * 64 for number, name in enumerate(NAMES, 1)}
        ends, asked, strange = {ids["watch"]: code} if code else {}, [], []

        def command(*args, **_):
            found = [(name, one) for name, one in ids.items() if one in args]
            what = args[1] if args[0] == "docker" else None
            if what in ("kill", "stop"):
                (_, ident), = found
                asked.append((what, ident))
                ends.setdefault(ident, 137 if what == "kill" else 0)
            elif what == "wait":
                return "\n".join(str(ends.get(one, 0)) for _, one in found).encode()
            elif what == "inspect" and found:
                try:
                    return "\n".join(shown(args[args.index("--format") + 1], name, one, ends.get(one)) for name, one in found).encode()
                except KeyError as unknown:
                    strange.append(str(unknown))
                    raise
            elif what == "ps":
                return "\n".join(ids.values()).encode()
            elif what == "compose" and "ps" in args and args[-1] in ids:
                return ids[args[-1]].encode()
            elif what not in KNOWN | {"compose"}:
                strange.append(what)
            return b""

        with mock.patch.object(docker_task, "command", command):
            driver = docker_task.DockerTask(Path("/made-up"), Path("/made-up"), Path("/made-up"), "made-up", 90_000)
            driver.started, driver.exited = dict(ids), "watch" if code else None
            stopping = mock.Mock(is_set=lambda: True, requested=False, begin=lambda: time.monotonic() + launch.SHUTDOWN_SECONDS)
            task = launch.Task(driver, stopping)
            task.started = set(NAMES)
            task.shutdown(launch.writer_seconds(90_000))
    assert not strange, f"The stop code asks Docker what this file cannot answer: {strange}"
    first = next((what for what, ident in asked if ident == ids["pools"]), None)
    return first == "stop"


def finishes(root="."):
    assert turn(root, 0), "The writer gets no turn even in an ordinary stop: look at writer_turn.py"
    return turn(root, 137)


if __name__ == "__main__":
    print("the writer finishes" if finishes(*sys.argv[1:]) else "the writer is killed")
