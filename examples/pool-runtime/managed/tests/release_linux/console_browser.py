"""Run the installed release's console and open it in a real browser on the disposable host."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
from pathlib import Path
import pwd
import re
import signal
import subprocess
import sys
from threading import Timer
import time

import gateway_cases
import inside_calls
from build import run

PROJECT = "managed-pool-console"
PICTURES = Path("/tmp/console-pictures")
# The checkout's pinned one. The runner cannot enter the folder that root's is in.
NODE = Path(__file__).resolve().parents[5] / "node_modules/.bin/node"
ADDRESS = "http://127.0.0.1:3113"
FAILED = re.compile(r"PANEL failed [a-z -]+: [A-Za-z#:.,’' -]{1,160}")
RECORD = re.compile(r"BROWSER ([a-z-]+) (ok|failed)(?: ([0-9]+))?")
REACH = Path(__file__).parents[1] / "console_reach.py"


def container():
    ident = run("docker", "ps", "-aq", "--no-trunc", "--filter", "label=com.docker.compose.project=" + PROJECT)
    row, = json.loads(run("docker", "inspect", ident))
    return row


def command(release, *args):
    return run(sys.executable, "-IBS", "managed/installed.py", "console", *args, cwd=release)


def start(release):
    assert command(release) == "The console answers on this host at " + ADDRESS
    row = container()
    host = row["HostConfig"]
    assert not row["Mounts"] and not host["Binds"] and row["Config"]["User"] == "10011:10011"
    assert host["ReadonlyRootfs"] and host["CapDrop"] == ["ALL"] and not host["Privileged"]
    assert host["SecurityOpt"] == ["no-new-privileges:true"] and host["Memory"] == 256 * 1024 * 1024
    assert not any("pool" in name.lower() or "token" in name.lower() for name in
                   (value.partition("=")[0] for value in row["Config"]["Env"]))
    assert run("docker", "run", "--rm", "--network", "host", "--read-only", "--cap-drop", "ALL", "--user", "10011:10011",
               "--security-opt", "no-new-privileges", "--volume", f"{REACH.parent}:/reach:ro", "--entrypoint", "/usr/bin/python3",
               row["Config"]["Image"], "-IBSc", "import sys; sys.path[:0] = ['/opt/console', '/reach']; "
               "import console_reach; console_reach.check(18317, engine=True)") == "confined"
    # The running console, not only its image: one filter more than its init, which has Docker's.
    init = row["State"]["Pid"]
    assert filters(ade(init)) == filters(init) + 1
    print("The console has no mount and no secret, and reaches only the restricted port")


def ade(init):
    child, = map(int, Path(f"/proc/{init}/task/{init}/children").read_text().split())
    assert Path(f"/proc/{child}/exe").readlink().name == "ade"
    return child


def filters(pid):
    return int(re.search(r"^Seccomp_filters:\s+([0-9]+)$", Path(f"/proc/{pid}/status").read_text(), re.M)[1])


def stop(release):
    command(release, "--stop")
    assert not run("docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=" + PROJECT)
    print("The console was removed")


def remove():
    """After a failure nothing of the console stays behind to fail the next check."""
    left = run("docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=" + PROJECT).split()
    if left:
        run("docker", "rm", "--force", *left)


def memory():
    path = Path(f"/sys/fs/cgroup/system.slice/docker-{container()['Id']}.scope/memory.peak")
    print("Console memory peak MiB", int(path.read_text()) // 1024**2 if path.is_file() else "not observed")


class Page:
    def __init__(self, folder):
        # The browser is installed for the runner, and has no business being root.
        user = pwd.getpwnam(os.environ["SUDO_USER"])
        folder.mkdir(parents=True, exist_ok=True)
        os.chown(folder, user.pw_uid, user.pw_gid)
        self.process = subprocess.Popen(
            [NODE, Path(__file__).with_name("browser.mjs"), ADDRESS, folder],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            user=user.pw_uid, group=user.pw_gid, extra_groups=[], cwd=user.pw_dir,
            env={"HOME": user.pw_dir, "PATH": os.environ["PATH"]})
        self.expect("open")

    def expect(self, name):
        watchdog = Timer(360, self.process.kill)
        watchdog.start()
        try:
            line = self.process.stdout.readline().rstrip("\n")
            while FAILED.fullmatch(line):
                print(line)
                line = self.process.stdout.readline().rstrip("\n")
        finally:
            watchdog.cancel()
        match = RECORD.fullmatch(line)
        if match:
            print(line)
        assert match and match.group(1, 2) == (name, "ok")
        return int(match[3] or 0)

    def ask(self, line):
        self.process.stdin.write(line + "\n")
        self.process.stdin.flush()
        return self.expect(line.split()[0])


@contextmanager
def tab(host):
    page = Page(PICTURES)
    try:
        yield page
        page.process.stdin.close()
        page.expect("nothing-outside")
        assert page.process.wait(timeout=60) == 0
        memory()
    finally:
        if page.process.poll() is None:
            page.process.kill()
            page.process.wait()


def killed_under_a_turn(host, page):
    """The console dies while a model is answering. The answer arrives, and Docker starts the console again."""
    key = inside_calls.signed_in_key(host)
    state = host / "engine" / "state"
    (state / "serve-turns").touch(exist_ok=True)
    gate, turns = state / "hold-reply", state / "turns"
    size = turns.stat().st_size if turns.exists() else 0
    before = container()
    page.ask("mark")
    gate.touch(exist_ok=False)
    with ThreadPoolExecutor(max_workers=1) as clients:
        try:
            turn = clients.submit(inside_calls.request, inside_calls.MODEL, inside_calls.TURN,
                                  gateway_cases.headers(key))
            deadline = time.monotonic() + 10
            while not (turns.exists() and turns.stat().st_size > size):
                assert not turn.done() and time.monotonic() < deadline
                time.sleep(0.02)
            # Docker takes its own kill for a person's decision and would leave the container stopped.
            os.kill(ade(before["State"]["Pid"]), signal.SIGKILL)
            # The stand-in model holds an answer for seven seconds at most.
            deadline = time.monotonic() + 5
            while (current := container())["RestartCount"] == before["RestartCount"] or not current["State"]["Running"]:
                assert time.monotonic() < deadline, "Docker did not start the console again in time"
                time.sleep(0.1)
            assert not turn.done()
        finally:
            gate.unlink(missing_ok=True)
        status, _, body = turn.result(timeout=60)
    assert status == 200 and json.loads(body)["status"] == "completed"
    print("The model's answer arrived although the console was killed meanwhile")
    page.ask("fresh")
