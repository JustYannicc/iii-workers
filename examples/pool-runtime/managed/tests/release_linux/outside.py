"""Kill one part of an installed pool. Require one message, then restart by the packaged guide."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

import database
import fixtures
import observe
import replacements
import routes
import sampling
from build import run
from managed import reader_rules as rules
from test_managed_outside_reader import Receiver

UNIT = "managed-pool-reader"
STATE = Path("/var/lib/managed-pool-reader/state.json")
QUIET_SECONDS = 250


def blocks(guide, language, heading=None):
    text = guide.read_text()
    if heading:
        text = text.split(f"\n### {heading}\n", 1)[1].split("\n## ")[0].split("\n### ")[0]
    return re.findall(rf"^```{language}\n(.*?)^```$", text, re.S | re.M)


class Messages:
    """Everything the receiver got, in order. Each expectation covers all of it."""

    def __init__(self, marker):
        self.marker = marker
        self.receiver = Receiver()
        self.port = self.receiver.port
        self.checked = 0
        self.earlier = []
        self.beats = 0

    @property
    def address(self):
        return f"http://127.0.0.1:{self.port}/{self.marker}"

    def texts(self):
        return [post["text"] for post in [*self.earlier, *self.receiver.posts]]

    def close(self):
        self.receiver.close()

    def reopen(self):
        self.earlier += self.receiver.posts
        self.beats += self.receiver.beats
        self.receiver = Receiver(self.port)

    def quiet(self, seconds=0):
        time.sleep(seconds)
        self.names()

    def names(self, *expected):
        found = []
        for text in self.texts()[self.checked:]:
            # The whole line, so that nothing else can travel in a message.
            matches = [(name, re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC "
                                           + re.escape(sentence) + r"( First fault: ([a-z]+)\.)?", text))
                       for name, sentence in rules.SENTENCES.items()]
            found.append(next((name + (" " + match[2] if match[2] else "") for name, match in matches if match),
                              "unknown"))
        if found != list(expected):
            print("Outside reader said", found, "expected", list(expected))
            raise AssertionError
        self.checked += len(found)

    def wait(self, *expected, seconds):
        end = time.monotonic() + seconds
        while len(self.texts()) < self.checked + len(expected) and time.monotonic() < end:
            time.sleep(0.5)
        # A second message for the same change would follow within the holds.
        time.sleep(45)
        self.names(*expected)
        print("Outside reader said exactly", list(expected))


def service(action):
    return run("systemctl", action, UNIT)


def pid():
    value = int(run("systemctl", "show", "--property", "MainPID", "--value", UNIT))
    assert value and service("is-active") == "active"
    return value


@contextmanager
def installed(release):
    messages = Messages("private-" + secrets.token_hex(12))
    unit = Path(f"/etc/systemd/system/{UNIT}.service")
    try:
        result = run(sys.executable, "-IBS", "managed/outside_reader.py", "setup", cwd=release,
                     input=f"{messages.address}\n{messages.address}\n".encode())
        assert messages.marker not in result and len(messages.texts()) == 1
        messages.checked = 1
        # Setup calls the heartbeat once by itself.
        messages.beats = -messages.receiver.beats
        text, = blocks(release / "managed/outside-reader.md", "ini")
        unit.write_text(text.replace("RELEASE", str(release)))
        for command in blocks(release / "managed/outside-reader.md", "sh")[1:]:
            subprocess.run(["bash", "-c", command], check=True, capture_output=True, timeout=30)
        pid()
        yield messages
        journal = run("journalctl", "--unit", UNIT, "--no-pager", "--output", "cat")
        assert "Outside reader started." in journal and messages.marker not in journal
        assert messages.beats + messages.receiver.beats >= 5
        print("Heartbeat arrived. The journal holds no address.")
    finally:
        subprocess.run(["systemctl", "disable", "--now", UNIT], capture_output=True, check=False)
        unit.unlink(missing_ok=True)
        messages.close()


def restart_by_hand(release, project):
    commands = blocks(release / "managed/supervisor.md", "sh", "Restart by hand after a crash")
    assert len(commands) == 3
    started = time.monotonic()
    result = subprocess.run(["bash", "-c", "\n".join(commands)], cwd=release, capture_output=True, timeout=500)
    if result.returncode:
        print("Manual restart steps failed with", result.returncode)
        raise AssertionError
    assert b"Manual reconciliation acknowledged. No task was started." in result.stdout
    assert not observe.containers(project)
    for kind in ("volume", "network"):
        assert not run("docker", kind, "ls", "-q", "--filter", "label=com.docker.compose.project=" + project)
    print("Packaged manual steps left nothing behind, seconds", round(time.monotonic() - started))


def replaced(child, cluster, messages, task, project, token):
    """Restart the reader while the pool is down between two generations."""
    writer = observe.processes(project)["pools"]["Id"]
    sequence = json.loads(replacements.CONTROL.read_bytes())["runSequence"]
    with replacements.reject_renewal(cluster, token):
        replacements.writer_exit(writer, 81, task, token, sequence, 0)
    before = pid()
    service("restart")
    assert pid() != before
    ready = task.with_name(task.name + ".restart-1") / "ready"
    end = time.monotonic() + 260
    while not (ready.is_file() and ready.read_text().strip()):
        assert child.poll() is None and time.monotonic() < end
        time.sleep(0.5)
    assert int(ready.read_text()) == token + 1
    messages.wait("recovered", seconds=30)
    messages.quiet(QUIET_SECONDS)
    print("One message for the replacement. The new generation stayed silent.")
    return json.loads(replacements.CONTROL.read_bytes())["project"], token + 1


def scenario(host, release, tasks, cluster, messages, supervise, wait_ready, crash):
    def start(name, mode="--sampling-inputs", **options):
        return supervise(host, release, tasks / name, mode, **options)

    first = tasks / "initial"
    with start("initial", "--snapshot-only") as (child, log):
        project, _ = wait_ready(child, first, log)
        sampling.bootstrap(host, release, project, first, observe.processes(project)["pools"]["Id"])
    messages.quiet(45)
    print("Snapshot-only run and planned stop stayed silent")

    task = tasks / "crashed"
    with start("crashed", expected_result=-9 if crash == "supervisor" else 1, diagnose=False) as (child, log):
        project, token = wait_ready(child, task, log)
        messages.quiet(QUIET_SECONDS)
        print("Sampled run stayed silent")
        if crash == "engine":
            project, token = replaced(child, cluster, messages, task, project, token)
        reader = pid()
        if crash == "proxy":
            messages.close()
        if crash == "supervisor":
            child.kill()
            child.wait(timeout=10)
            messages.wait("silent", seconds=120)
            assert all(row["State"]["Running"] for row in observe.processes(project).values())
        else:
            run("docker", "kill", observe.processes(project)[crash]["Id"])
            assert child.wait(timeout=300) == 1
            assert json.loads(replacements.CONTROL.read_bytes())["state"] == "blocked"
            if crash == "engine":
                messages.wait("blocked engine", seconds=30)
        restart_by_hand(release, project)
        if crash == "supervisor":
            (task / "ready").unlink()

    after = tasks / "restarted"
    with start("restarted") as (child, log):
        _, following = wait_ready(child, after, log)
        assert following > token
        if crash == "proxy":
            # Both changes happen while nobody listens.
            end = time.monotonic() + 260
            while len(json.loads(STATE.read_bytes())["queue"]) < 2:
                assert time.monotonic() < end
                time.sleep(1)
            messages.reopen()
            messages.wait("blocked proxy", "cleared", seconds=90)
        else:
            messages.wait("cleared", seconds=240)
        assert pid() == reader
    messages.quiet(45)
    print("Pool restarted by hand after killing", crash, "at generation", following)
    print("Planned stop stayed silent. The reader never restarted on its own.")


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready, crash):
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release = candidate.directory
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        with installed(release) as messages:
            scenario(host, release, tasks, cluster, messages, supervise, wait_ready, crash)
