"""Something outside the pool goes away and comes back: the database at bad moments, and the office route for long."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from http.client import HTTPException
import json
import subprocess
import sys
import threading
import time

import database
import fixtures
import gateway_cases
import host_observer
import inside_calls
import inside_provisioning
import observe
import outside
import replacements
import routes
import sampling
import trace_checks
from build import run
from cases import answers_ready, case, clean, finish, open_front, wait_ready

KEPT = ("runSequence", "launchOrdinal", "launches", "recovered", "generation", "lifecycle")
WAITING = "Waiting for something outside the pool: office_route"


def until(done, seconds, why):
    end = time.monotonic() + seconds
    while not done():
        assert time.monotonic() < end, why
        time.sleep(0.5)


def control():
    return json.loads(replacements.CONTROL.read_bytes())


def answer(key):
    """Status of one member's request, or the kind of failure. Never its text."""
    try:
        return inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key), timeout=20)[0]
    except (OSError, HTTPException) as error:
        return type(error).__name__


class Same:
    """The run, generation and containers a pool had, to be compared later."""

    def __init__(self, release, child, project):
        self.reader, self.child, self.project = host_observer.HostObserver(release), child, project
        self.before, self.members = self.reader._read(), self.look()

    def look(self):
        return {role: (row["Id"], row["State"]["StartedAt"], row["RestartCount"])
                for role, row in observe.processes(self.project).items()}

    def check(self):
        assert self.child.poll() is None, "The supervisor ended"
        now = self.reader._read()
        changed = [key for key in KEPT if now[key] != self.before[key]]
        print("Host record changed in", changed, "containers unchanged", self.look() == self.members)
        assert not changed and self.look() == self.members, "The pool was stopped or replaced"


@contextmanager
def asking(key, every=2):
    """A member who keeps asking. The made-up policy allows 60 requests a minute."""
    ended, answers = threading.Event(), []

    def ask():
        while not ended.is_set():
            answers.append((time.monotonic(), answer(key)))
            ended.wait(every)

    with ThreadPoolExecutor(max_workers=1) as worker:
        running = worker.submit(ask)
        try:
            yield answers
        finally:
            ended.set()
            running.result(timeout=60)


def told(answers):
    counts = {}
    for _, status in answers:
        counts[status] = counts.get(status, 0) + 1
    print("Answers to a member meanwhile", {str(key): value for key, value in counts.items()})
    # A refusal may say "not now". It must not look like a lost sign-in.
    assert 401 not in counts and 403 not in counts, "A member was told to sign in again"


def server(cluster, command, mode="fast"):
    database._run(["runuser", "-u", "postgres", "--", str(database.PG_BIN / "pg_ctl"), "-D", str(cluster.data),
                   "-l", str(cluster.directory / "postgres.log"), "-m", mode, "-w", "-t", "30", command], timeout=40)


@contextmanager
def gone(cluster):
    """New connections are refused and open ones are dropped."""
    server(cluster, "stop")
    try:
        yield time.monotonic()
    finally:
        server(cluster, "start")


def before_quarter(seconds):
    """Sleep until this many seconds before :00, :15, :30 or :45, with time left to prepare."""
    now = time.time()
    at = (int(now + seconds + 20) // 900 + 1) * 900 - seconds
    print("Next quarter hour in seconds", round(at - now), flush=True)
    time.sleep(at - now)


def ledger(engine):
    return trace_checks.call(engine, "ledger::status", {})["state"]


def quarter_outage(release, cluster, child, project, key):
    engine = observe.processes(project)["engine"]["Id"]
    until(lambda: ledger(engine) == "ready", 30, "Ledger was not ready before the outage")
    same, states = Same(release, child, project), []
    before_quarter(2)
    with asking(key) as answers:
        with gone(cluster) as began:
            while time.monotonic() - began < 7:
                states.append(ledger(engine))
                time.sleep(0.2)
        back = time.monotonic()
        print("Database gone over", datetime.now(timezone.utc).strftime("%H:%M:%S"), "for seconds", round(back - began, 1))
        until(lambda: ledger(engine) == "ready", 20, "Ledger stayed unavailable")
        print("Ledger said", sorted(set(states)), "and was ready again after seconds", round(time.monotonic() - back, 1))
        # Longer than the supervisor's grace of 20 seconds with its last look.
        time.sleep(max(0, 45 - (time.monotonic() - back)))
    told(answers)
    served = next((at for at, status in answers if at > back and status == 200), None)
    assert served and answers[-1][1] == 200, "No answer after the return"
    print("First answer after the return, seconds", round(served - back, 1))
    same.check()
    assert "unavailable" in states, "The outage missed Ledger's look, so this proves nothing"


def ordinary_restarts(release, cluster, child, project, key, times=25):
    """A database restart takes under a second. The host's look at the lease comes every two seconds."""
    same, longest = Same(release, child, project), 0
    with asking(key) as answers:
        for number in range(times):
            began = time.monotonic()
            server(cluster, "restart")
            longest = max(longest, time.monotonic() - began)
            assert child.poll() is None, f"The pool ended at restart {number + 1}"
            # Moves through the two seconds, so that some looks fall into the gap.
            time.sleep(5.3)
        time.sleep(30)
    print("Ordinary database restarts", times, "longest seconds", round(longest, 2))
    told(answers)
    assert answers[-1][1] == 200
    same.check()


def crash(release, cluster, child, project, key):
    """The database dies without a clean stop and has to recover before it answers."""
    same = Same(release, child, project)
    with asking(key) as answers:
        for _ in range(3):
            began = time.monotonic()
            server(cluster, "restart", "immediate")
            print("Database crashed and recovered in seconds", round(time.monotonic() - began, 2))
            time.sleep(20)
    told(answers)
    assert answers[-1][1] == 200
    same.check()


def refused_for(cluster, child, task, token, seconds, *, promised):
    """Longer than the grace. The pool is replaced by itself, as long as a start still finds the database."""
    began = time.monotonic()
    with gone(cluster) as at:
        time.sleep(seconds - (time.monotonic() - at))
    ready = task.with_name(task.name + ".restart-1") / "ready"
    end = time.monotonic() + 300
    while child.poll() is None and time.monotonic() < end and not (ready.is_file() and ready.read_text().strip()):
        time.sleep(0.5)
    found = "replaced" if child.poll() is None and ready.is_file() else "ended" if child.poll() is not None else "neither"
    print("Database refused connections for seconds", seconds, "and the pool", found, "after seconds",
          round(time.monotonic() - began), "record", control()["state"], "launches", control()["launches"])
    if promised:
        assert found == "replaced" and int(ready.read_text()) == token + 1
        return control()["project"]
    return None


@contextmanager
def right_missing(cluster):
    cluster.admin("REVOKE DELETE ON public.ledger_attempts FROM pool_ledger;", db="managed")
    try:
        yield
    finally:
        cluster.admin("GRANT DELETE ON public.ledger_attempts TO pool_ledger;", db="managed")


class Site:
    def __init__(self, work, host, tasks, install, node_trust, supervise):
        self.work, self.host, self.tasks = work, host, tasks
        self.install, self.node_trust, self.supervise = install, node_trust, supervise

    @contextmanager
    def prepared(self):
        ca = self.work / "ca"
        self.node_trust(self.host, ca)
        approval = json.loads((self.work / "approved.json").read_bytes())[1]
        candidate = self.install(self.work, self.host, approval, 2, 1)
        self.release = candidate.directory
        (self.host / "limits.json").write_text(json.dumps(
            {name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
        with database.provision(self.host, self.release, ca) as (dsn, self.cluster), \
                routes.issuer(self.host, ca, dsn) as check:
            fixtures.prepare(self.host, ca)
            task = self.tasks / "initial"
            with self.supervise(self.host, self.release, task, "--snapshot-only") as (child, log):
                project, _ = wait_ready(child, task, log)
                writer = observe.verify(project, candidate.images, task, 2, self.host / "engine", False)
                sampling.bootstrap(self.host, self.release, project, task, writer)
                check(project, candidate.images, directory_only=True)
            yield

    @contextmanager
    def pool(self, name, **options):
        task = self.tasks / name
        with self.supervise(self.host, self.release, task, "--sampling-inputs", supervised_front=True,
                            provisioning=True, **options) as (child, log):
            project, token = wait_ready(child, task, log)
            open_front(project, child, token, provisioning=True)
            yield child, log, task, project, token

    def key(self):
        key = inside_calls.signed_in_key(self.host)
        inside_calls.model_turn(self.host, self.cluster, key)
        return key


def exercise_database(site):
    failures = []
    with site.prepared():
        release, cluster = site.release, site.cluster
        with case(failures, "database pool", release=release), site.pool("database") as (child, _, task, project, token):
            with case(failures, "database gone at the quarter hour"):
                quarter_outage(release, cluster, child, project, site.key())
            with case(failures, "ordinary database restarts"):
                ordinary_restarts(release, cluster, child, project, site.key())
            with case(failures, "database crashes and recovers"):
                crash(release, cluster, child, project, site.key())
            with case(failures, "database refused for 28 seconds"):
                project = refused_for(cluster, child, task, token, 28, promised=True)
                open_front(project, child, token + 1, provisioning=True)
                site.key()

        with case(failures, "a right is missing", release=release), \
                site.pool("right", expected_result=1, diagnose=False) as (child, log, *_), right_missing(cluster):
            # Ledger needs the right again at its next quarter hour.
            assert child.wait(timeout=1000) == 1
            assert "readiness grace expired" in log.read_text() and control()["state"] == "blocked"
            print("Without one right the pool ended after its grace and waits for a person")
        clean(release)

        # Nobody has promised anything for a long outage. Write down what a site would see.
        with case(failures, "database refused for three minutes", release=release):
            try:
                with site.pool("long", diagnose=False) as (child, _, task, _, token):
                    refused_for(cluster, child, task, token, 180, promised=False)
            except AssertionError:
                if child.returncode != 1:
                    raise
            clean(release)
    finish(failures)


@contextmanager
def route_away(host):
    switch = host / "engine/state/route-away"
    switch.touch()
    switch.chmod(0o444)
    try:
        yield time.monotonic()
    finally:
        switch.unlink()


def waits(child, log, times=1):
    until(lambda: child.poll() is not None or log.read_text().count(WAITING) >= times, 90, "The pool never said it waits")
    assert child.poll() is None, "The pool ended instead of waiting"


def turns(host):
    path = host / "engine/state/turns"
    return path.stat().st_size if path.exists() else 0


def says_away(release, task):
    """The word the writer's own report has for what is away. Fixed words only."""
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                            cwd=release, capture_output=True, text=True, timeout=10, check=False)
    try:
        field = json.loads(result.stdout).get("outside")
    except (ValueError, AttributeError):
        return "no report"
    return field.get("state") if isinstance(field, dict) else field


def watch_reading(task):
    """Watch's own words about its health, without any figure."""
    value = json.loads((task / "watch-health/watch.json").read_bytes())
    return {name: field for name, field in value.items() if isinstance(field, (bool, str))}


def ten_minutes(site, messages, child, log, task, project):
    """Closed the whole time, one message, and somebody leaves meanwhile."""
    host, connector = site.host, inside_provisioning.Connector(site.host)
    person = connector.populate()
    key = site.key()
    same = Same(site.release, child, project)
    engine = observe.processes(project)["engine"]["Id"]
    with route_away(host) as began:
        until(lambda: answer(key) != 200, 15, "The pool went on serving without its route")
        print("Closed after seconds", round(time.monotonic() - began, 1))
        sent = turns(host)
        waits(child, log)
        messages.wait("office_route", seconds=120)
        # Between two looks the report can say "checking" for a moment.
        until(lambda: says_away(site.release, task) == "office_route", 30, "The report never named the route")
        connector.active(person, False)
        refused = []
        while time.monotonic() - began < 600:
            refused.append(answer(key))
            assert child.poll() is None, "The pool ended while it waited"
            time.sleep(10)
        assert 200 not in refused and turns(host) == sent, "Something reached the provider without the route"
        print("Ten minutes without the route: requests refused", len(refused), "none reached the provider")
    back = time.monotonic()
    until(lambda: answers_ready(engine), 60, "The pool did not come back by itself")
    print("Ready again after seconds", round(time.monotonic() - back, 1))
    until(lambda: answer(key) == 401, 60, "A person who left during the wait was not refused")
    connector.active(person, True)
    site.key()
    print("The person who left meanwhile stayed out, and a new sign-in serves")
    same.check()
    until(lambda: says_away(site.release, task) == "unknown", 30, "The report still names the route")
    print("The writer's report named the route while it was away and nothing afterwards")
    try:
        # Three minutes of service and a healthy Watch. A message in between would be one too many.
        messages.wait("cleared", seconds=330)
    except AssertionError:
        print("Watch says", watch_reading(task))
        raise


def breaks_while_waiting(site, child, log, task, project, token):
    host, sequence = site.host, control()["runSequence"]
    seen = log.read_text().count(WAITING)
    with route_away(host):
        waits(child, log, seen + 1)
        with replacements.reject_renewal(site.cluster, token):
            replacements.writer_exit(observe.processes(project)["pools"]["Id"], 81, task, token, sequence, 0)
    ready = task.with_name(task.name + ".restart-1") / "ready"
    until(lambda: child.poll() is not None or (ready.is_file() and ready.read_text().strip()), 260, "No replacement")
    assert child.poll() is None and int(ready.read_text()) == token + 1
    project = control()["project"]
    open_front(project, child, token + 1, provisioning=True)
    site.key()
    print("A writer that lost its lease during the wait was replaced at generation", token + 1)
    return project, token + 1


def exercise_away(site):
    failures = []
    with site.prepared():
        release, host = site.release, site.host
        with outside.installed(release) as messages:
            with case(failures, "pool without its office route", release=release), \
                    site.pool("away") as (child, log, task, project, token):
                with case(failures, "office route away for ten minutes"):
                    ten_minutes(site, messages, child, log, task, project)
                with case(failures, "the writer breaks during the wait"):
                    project, token = breaks_while_waiting(site, child, log, task, project, token)
                seen = log.read_text().count(WAITING)
                with route_away(host):
                    waits(child, log, seen + 1)
                    began = time.monotonic()
                    child.terminate()
                    assert child.wait(timeout=270) == 0
                    assert not observe.containers(project) and control()["state"] == "stopped"
                    print("Planned stop during the wait, seconds", round(time.monotonic() - began))

            with case(failures, "Access dies during the wait", release=release), \
                    site.pool("broken", expected_result=1, diagnose=False) as (child, log, _, project, _):
                with route_away(host):
                    waits(child, log)
                    began = time.monotonic()
                    run("docker", "kill", observe.processes(project)["access"]["Id"])
                    assert child.wait(timeout=300) == 1 and control()["state"] == "blocked"
                    print("A dead service during the wait ended the pool, seconds", round(time.monotonic() - began))
            clean(release)

            with case(failures, "an ordinary start afterwards", release=release), site.pool("after"):
                site.key()
    finish(failures)


def exercise(mode, *site):
    {"database": exercise_database, "away": exercise_away}[mode](Site(*site))
