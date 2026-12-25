"""Use the published console port as a console tab would, and as a hostile page would."""
from contextlib import contextmanager
import json
import re
import subprocess
from threading import Timer
import time

import console_browser
import host_observer
import inside
import inside_calls
import inside_panels
import inside_replacements
import observe
import trace_checks

URL = "ws://127.0.0.1:18375"
RECORD = re.compile(r"CONSOLE ([a-z-]+) (ok|failed)")
GROUPS = ("secrets", "vault", "configuration", "compose", "state", "pools", "watch", "ledger", "access",
          "logs", "traces", "gateway")
SESSION = ["two-browser-tabs-at-once", "browser-tab-that-reconnects",
           *("call-" + name for name in (*GROUPS, "resets")), "listing-names-only-the-list", "observes-only-worker-changes",
           "observer-with-a-fixed-name", "pool-name-in-default-namespace", "pool-name-in-unnamed-namespace", "website",
           *(check + name for name in ("pools", "gateway", "secrets", "vault") for check in ("handler-", "page-closed-to-")),
           "page-closed-to-unnamed", "holding"]


class Client:
    def __init__(self, mode):
        self.process = subprocess.Popen(inside_panels.console_client("inside_console.mjs", URL, mode),
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, text=True)

    def send(self, value=""):
        self.process.stdin.write(value + "\n")
        self.process.stdin.flush()

    def expect(self, *names):
        # The SDK also writes to stdout. Its lines stay out of the log.
        watchdog = Timer(300, self.process.kill)
        watchdog.start()
        try:
            for name in names:
                for line in self.process.stdout:
                    match = RECORD.fullmatch(line.rstrip("\n"))
                    if match:
                        print(line.rstrip("\n"))
                        assert match.groups() == (name, "ok")
                        break
                else:
                    raise AssertionError("Console client ended early")
        finally:
            watchdog.cancel()


@contextmanager
def client(mode):
    session = Client(mode)
    try:
        yield session
        session.process.stdin.close()
        assert session.process.wait(timeout=60) == 0
    finally:
        if session.process.poll() is None:
            session.process.kill()
            session.process.wait()


def functions(engine):
    return trace_checks.call(engine, "engine::functions::list", {"include_internal": True})["functions"]


def owners(rows):
    return {(row["function_id"], row["worker_name"]) for row in rows if row["namespace"] == "default"}


def refusals(release, child, project, token):
    members = observe.processes(project)
    engine = members["engine"]["Id"]
    before = functions(engine)
    backend = json.loads((release / "release.json").read_bytes())["backend"]
    with client("session") as session:
        session.send(json.dumps({"backend": backend, "functions": [
            {"function_id": row["function_id"], "namespace": row["namespace"]} for row in before]}))
        session.expect(*SESSION)
        # Longer than the engine's five-second wait for a silent session and several serving checks,
        # while connected sessions are called pools, gateway, secrets and the vault backend.
        time.sleep(12)
        after = functions(engine)
        assert owners(after) == owners(before)
        taken = [row["function_id"] for row in after if row["namespace"] == "console"]
        assert taken and all(re.search(r"::console-[0-9a-f-]{36}$", name) for name in taken)
        workers = trace_checks.call(engine, "engine::workers::list", {})["workers"]
        names = [(row["namespace"], row["name"]) for row in workers if row["status"] == "connected"]
        for name in ("pools", "gateway", "secrets", backend):
            assert names.count(("console", name)) == names.count(("default", name)) == 1
        assert trace_checks.call(engine, "pools::status", {}) == {"protocol": 1, "ready": True}
        assert inside.snapshot(token)["available"] and child.poll() is None
        current = observe.processes(project)
        assert {name: row["Id"] for name, row in current.items()} == {name: row["Id"] for name, row in members.items()}
        print("Pool workers kept their names and functions. The supervisor saw no fault.")
        session.send()


def panels(host, release, task, project, cluster, run_root):
    # Watch needs two captures and a heartbeat of this generation before every panel answers.
    inside_panels.history(host, release, task, cluster, run_root)
    inside_panels.reads(project, cluster, console=True)


def absent():
    with client("absent") as session:
        session.expect("refused-without-gateway")


def exercise(*args):
    try:
        rehearse(*args)
    finally:
        console_browser.remove()


def rehearse(host, tasks, candidate, previous, cluster, supervise, wait_ready, rollback):
    release = candidate.directory
    reader = host_observer.HostObserver(release)
    root = task = tasks / "console"

    def serve(task, project, token):
        assert inside.wait_front(child, token)["available"]
        return inside_calls.exercise(host, cluster)

    with supervise(host, release, task, "--sampling-inputs", supervised_front=True, console=True,
                   previous=previous) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        inside.private_only(project, child, token, console=True)
        with client("follow") as tab:
            tab.send()
            tab.expect("same-session-reads-the-pool")
            # The refusals count every function in the console's namespace, so the console comes after.
            refusals(release, child, project, token)
        # A panel whose first read fails waits for a person, so the page opens once the pool has its captures.
        panels(host, release, task, project, cluster, root)
        console_browser.start(release)
        with client("follow") as tab, console_browser.tab(host) as page:
            tab.send()
            tab.expect("same-session-reads-the-pool")
            page.ask("panels")
            page.ask("strangers")
            page.ask("pictures models")
            console_browser.killed_under_a_turn(host, page)
            inside_replacements.active_generation(reader, task, project, token, 0, serve)
            page.ask("mark")
            marked = time.time()
            task, project, token = inside_replacements.replacement(
                child, reader, cluster, task, project, token, 0, 81, serve)
            ready = (task / "ready").stat().st_mtime
            print("The same browser tab read the replaced pool, seconds after it was ready",
                  round(marked + page.ask("fresh") - ready))
            tab.send()
            tab.expect("same-session-reads-the-pool")
            print("The same tab reads the replaced pool through the same port")
            page.ask("panels")
            page.ask("pictures replaced")
            seen = time.monotonic()
            panels(host, release, task, project, cluster, root)
            # A reading of the Claude limits holds for 120 seconds. Past that only a page that goes on by itself passes.
            time.sleep(max(0, seen + 125 - time.monotonic()))
            page.ask("panels")
        console_browser.stop(release)
        refusals(release, child, project, token)
        console_browser.start(release)
        inside.front_loss(reader, child, task, project, token)
        absent()
    # The option belongs to one start. Without it the port is gone.
    task = tasks / "without-console"
    with supervise(host, release, task, "--sampling-inputs", supervised_front=True) as (child, log):
        project, token = wait_ready(child, task, log, supervised_front=True)
        assert inside.wait_front(child, token)["available"]
        engine = observe.processes(project)["engine"]
        assert "39875/tcp" not in engine["HostConfig"]["PortBindings"]
        assert not inside.reachable("127.0.0.1", 18375)
        print("Without the option the console port is unpublished")
    # A console may outlive the release it came with.
    original = rollback()
    task = tasks / "earlier"
    with supervise(host, original.directory, task, "--sampling-inputs") as (child, log):
        wait_ready(child, task, log)
        console = console_browser.container()
        assert child.poll() is None and console["State"]["Running"] and not console["RestartCount"]
        print("The earlier release served while the later console waited beside it")
    console_browser.stop(release)
