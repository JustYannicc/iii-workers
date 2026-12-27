"""One command of the supervisor's look fails while the pool serves. It may cost a moment, never the pool."""
from http.client import HTTPException
import json
from pathlib import Path
import shutil
import threading
import time

import gateway_cases
import inside_calls
import observe
from cases import closing

ASKED = "pools::status"
# Only the supervisor's own question fails, once, and only when asked for. The test's calls go through as always.
WRAPPER = """#!/usr/bin/env python3
import os, subprocess, sys
REAL, TRIGGER, ASKED = @WORDS@
words = sys.argv[1:]
if words[:1] == ["exec"] and words[2:3] == ["iii"] and ASKED in words and os.path.exists(TRIGGER):
    asker = subprocess.run(["ps", "-o", "command=", "-p", str(os.getppid())], capture_output=True, text=True).stdout
    if "managed/installed.py" in asker:
        try:
            os.rename(TRIGGER, TRIGGER + ".used")
        except FileNotFoundError:
            pass
        else:
            sys.exit(1)
os.execv(REAL, [REAL, *words])
"""


def known(release):
    """D251. An earlier release ends the pool over this."""
    return "class NoAnswer" in (Path(release) / "managed/docker_task.py").read_text()


def wrap(host):
    """The host's own folder of programs comes first in PATH, also for the launcher."""
    wrapper, trigger = host / "bin/docker", host / "fail-one-look"
    assert not wrapper.exists()
    words = str(Path(shutil.which("docker")).resolve()), str(trigger), ASKED
    wrapper.write_text(WRAPPER.replace("@WORDS@", json.dumps(words)))
    wrapper.chmod(0o500)
    assert Path(shutil.which("docker")) == wrapper, "The launcher would not use the wrapper"
    return trigger


def containers(project):
    return {role: (row["Id"], row["State"]["StartedAt"]) for role, row in observe.processes(project).items()}


def exercise(reader, child, log, task, project, token, key, trigger):
    before, members, ready = reader._read(), containers(project), task / "ready"
    said = len(log.read_text())
    ended, answers = threading.Event(), []

    def ask():
        while not ended.is_set():
            try:
                status = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key), timeout=20)[0]
            except (OSError, HTTPException) as error:
                status = type(error).__name__
            answers.append(status)
            ended.wait(1)

    member = threading.Thread(target=ask)
    member.start()
    closed = opened = None
    try:
        trigger.touch()
        began = time.monotonic()
        while time.monotonic() - began < 25:
            assert child.poll() is None, "One failed command ended the pool"
            try:
                there = ready.read_text().strip() == str(token)
            except FileNotFoundError:
                there = False
            if closed is None and not there:
                closed = time.monotonic()
            if closed is not None and opened is None and there:
                opened = time.monotonic()
            time.sleep(0.02)
    finally:
        ended.set()
        member.join(timeout=30)
    assert trigger.with_name(trigger.name + ".used").exists(), "The supervisor never asked"
    print("One look failed: closed", closed is not None, "for seconds", opened and round(opened - closed, 2),
          "answers to a member meanwhile", {str(name): answers.count(name) for name in dict.fromkeys(answers)})
    assert closed is not None and opened is not None and opened - closed < 10
    assert set(answers) <= {200, 503} and answers[-1] == 200
    after = reader._read()
    events = [row for row in after["history"] if row["eventSequence"] > before["eventSequence"]]
    print("Host record", [(row["state"], row["cause"], row["stage"], row.get("service")) for row in events])
    # Another short closing can fall into these seconds. It has a row of its own, and one for its end.
    events = [row for i, row in enumerate(events) if not closing(row) and not (
        row["cause"] == "task_ready" and i and closing(events[i - 1]))]
    assert [(row["state"], row["cause"], row["stage"], row.get("service")) for row in events] == [
        ("failure", "command_failed", "serving", "pools"), ("stage", "task_ready", "serving", None)]
    assert all(after[name] == before[name] for name in ("runSequence", "launchOrdinal", "launches", "recovered", "generation", "lifecycle"))
    assert containers(project) == members
    text = log.read_text()[said:]
    assert "A serving check got no answer: pools, exit 1. Admission is closed." in text
    assert "Every serving check answers again." in text
    print("Same generation and containers, no replacement. The terminal said both sentences.")
