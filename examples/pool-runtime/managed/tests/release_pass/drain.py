"""Running answers finish when a pool is stopped, when Watch dies and across an upgrade. New requests are refused."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPException
import base64
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import threading
import time

import database
import fixtures
import gateway_cases
import host_observer
import inside_calls
import new_password
import observe
import routes
import sampling
from cases import case, clean, finish, open_front, wait_ready
from crashes import FRONT, long_answer, victim, writer_end

# The made-up policy allows 60 requests a minute.
EVERY = 1.2
# From one moment to the time a process took to notice it.
SLACK = 3


class Events:
    """Every signal and every end of a container, with Docker's own time."""

    def __init__(self):
        self.process = subprocess.Popen(
            ["docker", "events", "--filter", "type=container", "--filter", "event=kill", "--filter", "event=die",
             "--format", "{{json .}}"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.rows, self.changed = [], threading.Condition()
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        for line in self.process.stdout:
            row = json.loads(line)
            names = row["Actor"]["Attributes"]
            role = names.get("com.docker.compose.service")
            if role:
                with self.changed:
                    self.rows.append({"at": row["timeNano"] / 1e9, "role": role, "what": row["Action"],
                                      "signal": names.get("signal"), "code": names.get("exitCode"),
                                      "project": names.get("com.docker.compose.project")})
                    self.changed.notify_all()

    def of(self, project, role, what):
        with self.changed:
            return [row for row in self.rows if (row["project"], row["role"], row["what"]) == (project, role, what)]

    def wait(self, project, role, what, seconds):
        with self.changed:
            found = lambda: [row for row in self.rows
                             if (row["project"], row["role"], row["what"]) == (project, role, what)]
            assert self.changed.wait_for(found, timeout=seconds), f"No {what} of {role} was seen"
            return found()[0]["at"]

    def close(self):
        self.process.kill()
        self.process.wait(timeout=10)


class Idle:
    """One open WebSocket on which nothing is ever sent. Knows when it was closed, not by whom."""

    def __init__(self, key):
        fields = {**gateway_cases.headers(key), "Host": f"{inside_calls.HOST}:{inside_calls.PORT}",
                  "Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13",
                  "Sec-WebSocket-Key": base64.b64encode(secrets.token_bytes(16)).decode("ascii")}
        self.closed = None
        self.socket = socket.create_connection((inside_calls.HOST, inside_calls.PORT), timeout=20)
        self.socket.sendall((f"GET {inside_calls.MODEL} HTTP/1.1\r\n"
                             + "".join(f"{name}: {value}\r\n" for name, value in fields.items()) + "\r\n").encode("ascii"))
        head = b""
        while b"\r\n\r\n" not in head:
            part = self.socket.recv(1)
            assert part, "The WebSocket was closed before its answer"
            head += part
        assert head.startswith(b"HTTP/1.1 101 "), "The WebSocket was not opened"
        self.socket.settimeout(None)
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        try:
            while self.socket.recv(4096):
                pass
        except OSError:
            pass
        self.closed = time.time()

    def close(self):
        self.socket.close()


def ask(key):
    """One ordinary request: when it began and ended, its status or the kind of failure, and what it says about a retry."""
    began = time.time()
    try:
        status, fields, _ = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key), timeout=20)
        fields = dict(fields)
        return began, time.time(), status, fields.get("retry-after"), fields.get("x-should-retry")
    except (OSError, HTTPException) as error:
        return began, time.time(), type(error).__name__, None, None


@contextmanager
def asking(key):
    ended, rows = threading.Event(), []

    def loop():
        while not ended.is_set():
            rows.append(ask(key))
            ended.wait(EVERY)

    with ThreadPoolExecutor(max_workers=1) as worker:
        running = worker.submit(loop)
        try:
            yield rows
        finally:
            ended.set()
            running.result(timeout=60)


@contextmanager
def answering(host, key, seconds):
    """One answer of so many seconds is running. Every request after it is an ordinary one."""
    slow, begun = host / "engine/state/slow-stream", threading.Event()
    slow.write_text(str(seconds))
    slow.chmod(0o444)
    with ThreadPoolExecutor(max_workers=1) as worker:
        try:
            running = worker.submit(long_answer, key, begun)
            assert begun.wait(20) and not running.done(), "The long answer never began"
        finally:
            slow.unlink()
        yield running


def result_of(running, seconds):
    ended, parts, whole = running.result(timeout=seconds)
    # The helper measures on the other clock.
    return ended + time.time() - time.monotonic(), parts, whole


class Stop:
    """What Docker, the host's record and the callers saw of one stop."""

    def __init__(self, release, events, project, began):
        self.events, self.project, self.began = events, project, began
        self.writer_term = next((row["at"] for row in events.of(project, "pools", "kill")), None)
        self.writer_end = events.wait(project, "pools", "die", 10)
        self.writer_code = events.of(project, "pools", "die")[0]["code"]
        self.gateway_term = next((row["at"] for row in events.of(project, "gateway", "kill")), None)
        self.gateway_end = events.wait(project, "gateway", "die", 10)
        self.gateway_killed = [row["signal"] for row in events.of(project, "gateway", "kill") if row["signal"] == "9"]
        history = host_observer.HostObserver(release)._read(allow_terminal_history=True)["history"]
        self.word = writer_end(history)
        self.front = json.loads(FRONT.read_bytes())["history"]
        self.gateway_exit = next(row["at"] / 1000 for row in reversed(self.front) if row["phase"] == "gateway_exit")

    def after(self, at):
        return None if at is None else round(at - self.began, 1)

    def say(self, name, **more):
        row = {"writer's TERM": self.after(self.writer_term), "writer's end": self.after(self.writer_end),
               "writer": self.word, "Gateway's TERM": self.after(self.gateway_term),
               "Gateway's end": self.after(self.gateway_end), "recorded": self.after(self.gateway_exit),
               "Gateway killed": bool(self.gateway_killed), **more}
        print("DRAIN", name, "| seconds after the beginning |", json.dumps(row), flush=True)

    def writer_first(self):
        """Gateway carries the writer's answers, so it has to outlive the writer."""
        assert self.word == ["writer_clean", 0] and self.writer_code == "0", "The writer did not end normally"
        assert self.gateway_term is not None and self.gateway_term >= self.writer_end, "Gateway was stopped before the writer's end"
        assert self.gateway_exit >= self.writer_end, "Gateway's end was recorded before the writer's"
        self.not_killed()

    def not_killed(self):
        assert not self.gateway_killed and not any(row["reason"] == "gateway_killed" for row in self.front), \
            "Gateway had to be killed"


def refusals(stop, rows, since):
    """Refused politely from this moment until Gateway is told to stop, and never told to sign in again."""
    told = {}
    for began, ended, status, retry, _ in rows:
        when = ("before" if began < stop.began else "first seconds" if began < since else
                "drain" if ended < stop.gateway_term else "Gateway's end" if began < stop.gateway_end else "afterwards")
        name = f"{status} retry {retry}" if type(status) is int else status
        told.setdefault(when, {}).setdefault(name, 0)
        told[when][name] += 1
    first = next((round(began - stop.began, 1) for began, _, status, *_ in rows if began > stop.began and status == 503), None)
    print("DRAIN new requests:", json.dumps(told), "| first 503 at second", first)
    assert not {401, 403} & {row[2] for row in rows}, "A member was told to sign in again"
    assert set(told.get("before", {})) <= {"200 retry None"}, "A request before the stop was refused"
    assert told.get("drain") and set(told["drain"]) == {"503 retry 5"}, "A new request in the drain got something else than 503 with Retry-After 5"
    assert not any(name[0].isdigit() for name in told.get("afterwards", {})), "Something still answered after Gateway's end"
    return first


def held_nothing(stop, idle, answer_end):
    print("DRAIN idle WebSocket closed at second", stop.after(idle.closed))
    assert idle.closed is not None, "The idle WebSocket was never closed"
    assert answer_end - 0.5 <= idle.closed <= stop.writer_end + SLACK, "The idle WebSocket did not end with the writer"


# The guide's own block. It finds the project with the guide's helper file.
HURRY = r"""
. ~/pool-ids
docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=gateway" | xargs -r docker stop -t 5
"""


def hurry(release):
    """What a person copies. The release's supervisor.md says the same in its own words, tried on 27 December."""
    part = (release / "managed/supervisor.md").read_text().split("#### End a stop in a hurry", 1)[1]
    block = re.search(r"```sh\n(.*?)```", part, re.S)[1]
    assert HURRY.strip().split("\n", 1)[1] in block, "guide: supervisor.md ends a stop in another way"
    print("GUIDE a stop in a hurry", "ended" if new_password.shell(HURRY) else "found no Gateway")


def exercise(work, host, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(host, ca)
    one, two = json.loads((work / "approved.json").read_bytes())
    old, new = install(work, host, one, 1, 1), install(work, host, two, 2, 2)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in old.images}))
    failures, events = [], Events()
    with database.provision(host, old.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, old.directory, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, old.images, task, 1, host / "engine", False)
            sampling.bootstrap(host, old.directory, project, task, writer)
            check(project, old.images, directory_only=True)

        @contextmanager
        def pool(name, installed, **options):
            """A pool that serves, a member's key and an idle WebSocket."""
            task = tasks / name
            with supervise(host, installed.directory, task, "--sampling-inputs", supervised_front=True,
                           provisioning=True, **options) as (child, log):
                project, token = wait_ready(child, task, log)
                open_front(project, child, token, provisioning=True)
                key = inside_calls.signed_in_key(host)
                inside_calls.model_turn(host, cluster, key)
                idle = Idle(key)
                try:
                    yield child, project, key, idle
                finally:
                    idle.close()

        def stopped(child, seconds=200):
            assert child.wait(timeout=seconds) == 0, "The supervisor did not end normally"

        try:
            # The release a site has now finishes a running answer at a stop too. That a cut would be seen here is shown by
            # the two last cases: one answer is cut after 85 seconds, one by the hurry after 3.5.
            with case(failures, "the release before, stopped with a 45 second answer", release=old.directory), \
                    pool("before", old) as (child, project, key, idle), answering(host, key, 45) as running:
                time.sleep(3)
                began = time.time()
                child.terminate()
                ended, parts, whole = result_of(running, 90)
                stopped(child)
                stop = Stop(old.directory, events, project, began)
                stop.say("release before", answer="complete" if whole else f"cut at second {stop.after(ended)}", parts=parts)
                assert whole and parts == 45, "The release before cut the running answer"
                assert stop.writer_end - ended <= SLACK, "The writer went on long after its last answer"
                stop.writer_first()
                held_nothing(stop, idle, ended)

            with case(failures, "planned stop with a 45 second answer, after an upgrade from the release before", release=new.directory), \
                    pool("planned", new, previous=one) as (child, project, key, idle), \
                    answering(host, key, 45) as running, asking(key) as rows:
                time.sleep(3)
                began = time.time()
                child.terminate()
                ended, parts, whole = result_of(running, 90)
                stopped(child)
                # A few more requests after everything is gone.
                time.sleep(4)
                stop = Stop(new.directory, events, project, began)
                stop.say("planned stop", answer="complete" if whole else "cut", at=stop.after(ended), parts=parts)
                assert whole and parts == 45, "The running answer was cut"
                assert stop.writer_end - ended <= SLACK, "The writer went on long after its last answer"
                stop.writer_first()
                held_nothing(stop, idle, ended)
                refusals(stop, rows, began + 3)

            # The same archive once more, so that both ends of an upgrade know how to wait.
            shutil.copyfile(host / "copy-2.tar.gz", host / "copy-1.tar.gz")
            again = install(work, host, two, 2, 3)
            with case(failures, "Watch dies with a 45 second answer, after an upgrade between two such releases", release=new.directory):
                with pool("watch", again, previous=two, expected_result=1, diagnose=False) as (child, project, key, idle), \
                        answering(host, key, 45) as running, asking(key) as rows:
                    print("The new generation serves after an upgrade between two such releases")
                    time.sleep(3)
                    os.kill(victim(project, "watch"), signal.SIGKILL)
                    began = events.wait(project, "watch", "die", 10)
                    ended, parts, whole = result_of(running, 90)
                    print("Supervisor ended with", child.wait(timeout=200))
                    time.sleep(4)
                    stop = Stop(again.directory, events, project, began)
                    stop.say("Watch dies", answer="complete" if whole else "cut", at=stop.after(ended), parts=parts)
                    assert whole and parts == 45, "The running answer was cut"
                    # Two seconds between two looks, one for the look, seven for Watch's last post, and a few Docker commands.
                    assert stop.writer_term - began <= 12, "The writer was told to stop too late"
                    stop.writer_first()
                    held_nothing(stop, idle, ended)
                    first = refusals(stop, rows, stop.writer_term + 1)
                    # One request can have begun just before.
                    assert first <= 12 + EVERY, "New requests were not refused in time"
                clean(again.directory)

            # Right after it, without waiting for a lease to run out.
            with case(failures, "the next pool starts at once and stops with only an idle WebSocket", release=again.directory), \
                    pool("idle", again) as (child, project, _, idle):
                began = time.time()
                child.terminate()
                stopped(child)
                stop = Stop(again.directory, events, project, began)
                stop.say("only an idle WebSocket")
                assert stop.writer_end - began < 3, "An idle WebSocket held the stop up"
                stop.writer_first()
                held_nothing(stop, idle, began)

            with case(failures, "planned stop with an answer that is too long", release=again.directory), \
                    pool("too-long", again) as (child, project, key, idle), \
                    answering(host, key, 130) as running, asking(key) as rows:
                time.sleep(3)
                began = time.time()
                child.terminate()
                ended, parts, whole = result_of(running, 150)
                stopped(child)
                stop = Stop(again.directory, events, project, began)
                cut = ended - stop.writer_term
                stop.say("too long", answer="complete" if whole else "cut", at=stop.after(ended), parts=parts,
                         **{"cut after the writer's TERM": round(cut, 1)})
                assert not whole and 82 <= cut <= 88, "The answer was not cut after 85 seconds"
                stop.writer_first()
                held_nothing(stop, idle, ended)
                refusals(stop, rows, began + 3)

            with case(failures, "a stop in a hurry", release=again.directory), \
                    pool("hurry", again) as (child, project, key, _), answering(host, key, 45) as running, \
                    ThreadPoolExecutor(max_workers=1) as worker:
                state = host / "engine/state"
                gate, turns = state / "hold-reply", state / "turns"
                before = turns.stat().st_size
                new_password.files(host, again.directory, tasks / "hurry", host / "inputs")
                gate.touch(exist_ok=False)
                try:
                    # The provider has this one and has not answered a byte.
                    waiting = worker.submit(ask, key)
                    end = time.monotonic() + 5
                    while turns.stat().st_size == before:
                        assert time.monotonic() < end and not waiting.done(), "The second request never reached the provider"
                        time.sleep(0.05)
                    began = time.time()
                    child.terminate()
                    events.wait(project, "pools", "kill", 20)
                    assert not waiting.done(), "The request without a first byte ended before the hurry"
                    hurried = time.time()
                    hurry(again.directory)
                    ended, parts, whole = result_of(running, 60)
                    _, _, status, retry, should = waiting.result(timeout=30)
                finally:
                    gate.unlink()
                    for name in ("pool.env", "pool-ids", "pool-scim"):
                        (new_password.ROOT / name).unlink(missing_ok=True)
                stopped(child)
                stop = Stop(again.directory, events, project, began)
                cut = ended - hurried
                stop.say("in a hurry", answer="complete" if whole else "cut", parts=parts,
                         **{"cut after the hurry": round(cut, 1), "without a first byte": [status, retry, should]})
                assert not whole and 2.5 <= cut <= 5, "The answer was not cut after 3.5 seconds"
                assert (status, retry, should) == (502, None, "false"), "A request without a first byte may be sent again"
                assert stop.word == ["writer_clean", 0] and stop.writer_code == "0", "The writer did not end normally"
                stop.not_killed()
        finally:
            events.close()
    finish(failures)
