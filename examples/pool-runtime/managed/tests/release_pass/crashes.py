"""Every helper of the engine and every container of the pool dies once, just when the supervisor looks."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, nullcontext
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import threading
import time

import gateway_cases
import host_observer
import inside_calls
import observe
import outside
from build import run
from cases import case, clean, finish
from outages import Site, answer, control, until

STOCK = ("secrets", "state", "cron")
CONTAINERS = ("proxy", "access", "ledger", "watch", "gateway", "pools", "engine")
# Longer than the supervisor's grace of 20 seconds with its last look.
SETTLE, LONGEST, TRIES = 45, 300, 6
# The engine starts a worker again five times and forgets that once it has held for a minute.
APART = 65
FRONT = Path("/var/lib/managed-pool/operator/front.json")
PERSON, ALONE = "a person has to come", "the pool runs on without Gateway, a person has to come"


def gateway_gone():
    """Gateway's supervisor has given it up for this run."""
    try:
        return json.loads(FRONT.read_bytes())["history"][-1]["phase"] in ("retired", "blocked")
    except (OSError, ValueError, KeyError, IndexError):
        return False


def helpers(engine, proc=Path("/proc")):
    """The engine's own workers by name. Its compose starts each as a process and starts it again when it dies."""
    found = {}
    for line in run("docker", "top", engine, "-eo", "pid,comm").splitlines()[1:]:
        pid = int(line.split()[0])
        try:
            name = Path(os.readlink(proc / str(pid) / "exe")).name
            if name not in STOCK:
                # Each worker is started in its own folder. The stand-in for Tailscale runs another one's file.
                words = [os.fsencode(os.readlink(proc / str(pid) / "cwd")), *(proc / str(pid) / "cmdline").read_bytes().split(b"\0")]
                named = [match[1].decode() for word in words if (match := re.search(rb"(?:^|/)workers/([a-z-]+)(?:/|$)", word))]
                name = named[0] if named else None
        except OSError:
            continue
        if name:
            # A shell in front of a worker has the lower number and the same words. The worker itself is the last one.
            found[name] = max(pid, found.get(name, 0))
    return found


class Looks:
    """The supervisor's questions to the engine. Docker reports each such command at once.

    Gateway's own supervisor asks for the same list. What is asked next tells the two apart.
    """

    KINDS = (("engine::workers::list", "list"), ("prefix=watch::", "supervisor"), ("prefix=gateway::", "Gateway"))

    def __init__(self, engine):
        self.process = subprocess.Popen(["docker", "events", "--filter", "type=container", "--filter", "container=" + engine,
                                         "--format", "{{json .}}"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.seen, self.changed = [], threading.Condition()
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        for line in self.process.stdout:
            action = json.loads(line).get("Action", "")
            kind = next((kind for text, kind in self.KINDS if text in action), None) if action.startswith("exec_start") else None
            if kind:
                with self.changed:
                    self.seen.append((time.monotonic(), kind))
                    self.changed.notify_all()

    def wait(self, kind):
        """Return in the moment this question is asked the next time."""
        with self.changed:
            old = len(self.seen)
            assert self.changed.wait_for(lambda: kind in [found for _, found in self.seen[old:]], timeout=30), \
                "The supervisor did not look for 30 seconds"

    def whose(self, at):
        """Who asked for the list that was hit. Gateway asks for its own functions right after it. After a pause of the
        pool Gateway asks too, but for a list first."""
        after = next((kind for seen, kind in self.seen if seen > at), None)
        return "Gateway" if after == "Gateway" else "supervisor"

    def close(self):
        self.process.kill()
        self.process.wait(timeout=10)


@contextmanager
def any_end(site, name, ends):
    """A pool that may end by itself, but only if the last row says so."""
    seen = {}
    try:
        with site.pool(name, diagnose=False) as pool:
            seen["child"] = pool[0]
            yield pool
            seen["done"] = True
    except AssertionError:
        if not (seen.get("done") and seen["child"].returncode == 1 and ends and ends[-1]["outcome"] == PERSON):
            raise


def missed(row):
    """The supervisor found a worker of the engine missing and wrote it down."""
    return "registration_missing" in [cause for _, cause, _ in row["record"]]


def writer_end(history):
    """How the writer ended: the last such row's word and exit code."""
    return next(([row["cause"], row.get("exitCode")] for row in reversed(history) if row["state"] == "writer_exit"), None)


def ends_well(release):
    """Whether this release promises that the writer stops normally after Watch died, and gives its lease back."""
    return "POST_SECONDS" in (release / "managed/launch.py").read_text()


def finishes(release):
    """Whether this release promises that running answers finish at a stop: Gateway stays until the writer has ended."""
    return "def _hold(self):" in (release / "managed/gateway_front.py").read_text()


def victim(project, role):
    rows = observe.processes(project)
    return rows[role]["State"]["Pid"] if role in CONTAINERS else helpers(rows["engine"]["Id"])[role]


def running(project):
    """Every container of the pool, so that a restart of any other part shows."""
    return {role: (row["Id"], row["State"]["StartedAt"]) for role, row in observe.processes(project).items()}


def said(texts):
    """The outside reader's messages by name. Its sentences are fixed and hold nothing of a site."""
    when = r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC "
    return [next((name for name, sentence in outside.rules.SENTENCES.items()
                  if re.fullmatch(when + re.escape(sentence) + r"( First fault: [a-z]+\.)?", text)), "other words") for text in texts]


def listen(messages, name, since, seconds):
    """Wait for this message. After how many seconds it came, or None, and the names of all that came until then."""
    while name not in said(messages.texts()[messages.checked:]) and time.monotonic() - since < seconds:
        time.sleep(0.5)
    at, names = round(time.monotonic() - since), said(messages.texts()[messages.checked:])
    messages.checked += len(names)
    for found in names:
        print("  Outside reader said", found, "|", outside.rules.SENTENCES.get(found, "not one of its sentences"))
    return at if name in names else None, names


STREAM = b'{"model":"gpt-5","input":"hello","stream":true}'


def long_answer(key, begun):
    """An answer of 45 seconds. When it ended, how much of it came, and whether it ended properly."""
    connection, seen = HTTPConnection(inside_calls.HOST, inside_calls.PORT, timeout=60), b""
    try:
        connection.request("POST", inside_calls.MODEL, STREAM, gateway_cases.headers(key))
        reply = connection.getresponse()
        if reply.status != 200:
            print("  The long answer got status", reply.status)
        while part := reply.read1(65536):
            seen += part
            if b"response.output_text.delta" in seen:
                begun.set()
    except (OSError, HTTPException):
        pass
    finally:
        begun.set()
        connection.close()
    return time.monotonic(), seen.count(b"response.output_text.delta"), b"response.completed" in seen


@contextmanager
def answering(site, key):
    """One answer is running. Every request after it is an ordinary one."""
    slow, begun = site.host / "engine/state/slow-stream", threading.Event()
    slow.touch()
    with ThreadPoolExecutor(max_workers=1) as worker:
        try:
            running = worker.submit(long_answer, key, begun)
            assert begun.wait(20) and not running.done(), "The long answer never began"
        finally:
            slow.unlink()
        yield running


def crash(site, child, task, project, key, looks, role, moment):
    """Kill it once and write down what the pool makes of it."""
    reader, before = host_observer.HostObserver(site.release), control()
    known = max((row["eventSequence"] for row in reader._read()["history"]), default=0)
    failed = lambda **how: [(row["stage"], row["cause"], row["service"]) for row in reader._read(**how)["history"]
                            if row["state"] == "failure" and row["eventSequence"] > known]
    pid, others = victim(project, role), running(project)
    looks.wait("list" if moment == "in the look" else "supervisor")
    os.kill(pid, signal.SIGKILL)
    killed, answers, back = time.monotonic(), [], None
    ready = task.with_name(task.name + ".restart-1") / "ready"
    replaced = False
    while (gone := time.monotonic() - killed) < LONGEST:
        answers.append((gone, answer(key)))
        if child.poll() is not None:
            break
        replaced = replaced or control()["launches"] > before["launches"]
        if back is None and not replaced:
            try:
                # A dead container has the number 0.
                back = round(time.monotonic() - killed, 1) if victim(project, role) not in (0, pid) else None
            except (KeyError, subprocess.CalledProcessError):
                pass
        served = answers[-1][1] == 200
        if gone > SETTLE and role == "gateway" and not served and gateway_gone() and (task / "ready").exists():
            break
        if gone > SETTLE and served and (not replaced or (ready.is_file() and ready.read_text().strip())):
            break
        time.sleep(1)
    refused = [row for row in answers if row[1] != 200]
    ended = child.poll() is not None
    alone = role == "gateway" and not ended and answers[-1][1] != 200 and gateway_gone()
    outcome = (PERSON if ended else ALONE if alone else "neither within five minutes" if answers[-1][1] != 200
               else "replaced itself" if replaced else "back by itself")
    kinds = sorted({str(status) for _, status in refused})
    row = {"part": role, "killed": moment, "look of": looks.whose(killed) if moment == "in the look" else "supervisor", "outcome": outcome, "record": failed(allow_terminal_history=ended), "part back after s": back,
           "refused": f"{len(refused)} of {len(answers)}", "with": kinds,
           "served again after s": None if ended or answers[-1][1] != 200 else
           round(next(at for at, status in answers if status == 200 and at > (refused[-1][0] if refused else -1)), 1)}
    if ended:
        row["writer's end"] = writer_end(reader._read(allow_terminal_history=True)["history"])
    if not ended:
        now = running(project)
        row["other containers restarted"] = sorted(name for name in others if name != role and now.get(name) != others[name])
    row["killed at"] = killed
    print("CRASH", json.dumps({name: value for name, value in row.items() if name != "killed at"}), flush=True)
    assert not {401, 403} & {status for _, status in answers}, "A member was told to sign in again"
    assert outcome != "neither within five minutes", "Nobody knows what the pool is doing"
    return row


def exercise(survive, only, *site):
    site, failures, rows = Site(*site), [], []
    with site.prepared():
        release = site.release
        # The store's worker has another name in the rehearsal than on a real site.
        with case(failures, "which helpers there are", release=release), site.pool("look") as (_, _, _, project, _):
            names = helpers(observe.processes(project)["engine"]["Id"])
            print("Helpers of the engine:", sorted(names))
            assert {"secrets", "state", "cron", "tailscale", "events"} < set(names) and len(names) == 6
        plan = [(name, moment) for name in sorted(names) for moment in ("in the look", "right after the look")]
        last = None
        plan = [row for row in plan if not only] + [(name, "in the look") for name in only or CONTAINERS]
        for number, (role, moment) in enumerate(plan):
            if failures and failures[-1] == last:
                # The last pool may have been ended hard. Its writer's lease has to run out first.
                time.sleep(35)
            last = f"{role} dies {moment}"
            # Without Gateway the pool runs on, so only the outside reader brings a person in.
            with case(failures, f"{role} dies {moment}", release=release), \
                    outside.installed(release) if role == "gateway" else nullcontext() as messages:
                ends = []
                with any_end(site, f"crash-{number}", ends) as (child, _, task, project, _):
                    key, looks = site.key(), Looks(observe.processes(project)["engine"]["Id"])
                    try:
                        # A hit can come a moment too late, or in Gateway's look. A helper that got through dies again, until
                        # the pool's own record says that the supervisor missed it.
                        if messages:
                            messages.names()
                        if role in CONTAINERS:
                            with answering(site, key) as running:
                                row = crash(site, child, task, project, key, looks, role, moment)
                                ended, parts, whole = running.result(timeout=90)
                            row["running answer"] = "complete" if whole else f"cut {round(ended - row['killed at'], 1)} s after the crash"
                            print("  An answer of 45 seconds was running:", row["running answer"], "parts", parts)
                            rows.append(row)
                            ends.append(row)
                            assert whole or role not in ("watch", "ledger") or not finishes(release), "The running answer was cut"
                            if messages:
                                at, names = listen(messages, "gateway", row["killed at"], 180)
                                row["outside reader"] = f"{names}, that Gateway is gone at second {at}"
                                print("  Outside reader after the kill:", row["outside reader"])
                                assert at is not None or row["outcome"] != ALONE, "Nobody was told that Gateway is gone"
                        for _ in range(0 if role in CONTAINERS else TRIES if moment == "in the look" else 1):
                            row = crash(site, child, task, project, key, looks, role, moment)
                            rows.append(row)
                            ends.append(row)
                            if row["outcome"] != "back by itself" or missed(row):
                                break
                            time.sleep(APART - SETTLE if role not in CONTAINERS and moment == "in the look" else 0)
                    finally:
                        looks.close()
                # What a person does then, with the guide's wait: a writer that was ended hard holds its lease for 30 seconds.
                # The next pool only starts if that worked.
                clean(release)
                if row["outcome"] != "back by itself":
                    # Without the engine the writer has no network, so it can't give its lease back, however it ends.
                    free = role != "engine" and ends_well(release) and row.get("writer's end") == ["writer_clean", 0]
                    if role == "watch" and ends_well(release):
                        assert free, "The writer did not stop normally after Watch died"
                    if row["outcome"] == PERSON and not free:
                        time.sleep(30)
                    # How long members are without the pool if somebody acts at once.
                    with site.pool(f"again-{number}"):
                        site.key()
                        # Only here did nobody serve in between, and only here is the wait the person's own.
                        if row["outcome"] == PERSON:
                            row["away s, person at once"] = round(time.monotonic() - row["killed at"])
                        print("  The next pool serves. Seconds after the crash, if a person acts at once:",
                              row.get("away s, person at once", "not measured here"))
                        if messages:
                            # By its rules a planned stop closes a reported problem without a word. Only say what comes.
                            at, names = listen(messages, "cleared", time.monotonic(), outside.QUIET_SECONDS)
                            row["after the restart"] = f"{names}, all-clear at second {at}"
                            print("  Outside reader after the restart:", row["after the restart"])
                if survive and role not in CONTAINERS:
                    assert row["outcome"] == "back by itself", "A helper that came back in a second ended the pool"
                    assert not any(one["other containers restarted"] for one in ends), "Another part of the pool was restarted"
                    assert moment != "in the look" or missed(ends[-1]), "The supervisor never saw it missing, so this proves nothing"
    print("SUMMARY what follows when a part dies")
    for row in rows:
        print("SUMMARY", row["part"], "|", row["killed"], "of the", row["look of"], "|", row["outcome"], "|", row["record"], "| back", row["part back after s"],
              "| served again", row["served again after s"], "| refused", row["refused"], row["with"],
              "| running answer", row.get("running answer"), "| away with a person at once", row.get("away s, person at once"),
              "| writer's end", row.get("writer's end"), "| outside reader", row.get("outside reader"), "| after the restart", row.get("after the restart"))
    finish(failures)
