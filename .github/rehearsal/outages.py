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
import gateway_wire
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
from cases import answers_ready, case, clean, closing, finish, open_front, wait_ready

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

    def lost_bookings(self, now):
        """How often the writer ended itself since then because it could not know whether a finished answer was booked.
        Anything else that replaced it, or a replacement that did not come back by itself, is no such case."""
        since = [row for row in now["history"] if row.get("eventSequence", 0) > self.before["eventSequence"]]
        back = [row for row in since if row["state"] == "restart_recovered"]
        ends = [row for row in since if row["state"] in ("writer_exit", "restart_blocked", "terminal")]
        times = now["launches"] - self.before["launches"]
        known = (
            times > 0 and now["lifecycle"] == self.before["lifecycle"] and now["runSequence"] == self.before["runSequence"]
            and all(now[key] - self.before[key] == times for key in ("launchOrdinal", "recovered", "generation"))
            and len(back) == times and all(row.get("trigger") == "settlement_failed" and row["exitCode"] == 81 for row in back)
            and all(row["state"] == "writer_exit" and row.get("firstFault") == "settlement_failed" for row in ends))
        return times if known else 0

    def check(self, *, database=False):
        """`database`: it was restarted under a running answer, so the writer may have ended itself on purpose."""
        assert self.child.poll() is None, "The supervisor ended"
        now = self.reader._read()
        if database and (times := self.lost_bookings(now)):
            print("A database restart hit an answer's final booking. The pool replaced itself, times", times)
            return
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


def serves_again(child, answers):
    """After a replacement the member is served again without anybody's help."""
    if isinstance(answers[-1][1], str):
        until(lambda: child.poll() is not None or answers[-1][1] == 200, 150, "The pool did not come back by itself")
        assert child.poll() is None, "The supervisor ended"


def longest_gap(answers):
    served = [at for at, status in answers if status == 200]
    return round(max((b - a for a, b in zip(served, served[1:])), default=0), 1)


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


def quarter_outage(release, cluster, child, project, sign_in):
    engine = observe.processes(project)["engine"]["Id"]
    until(lambda: ledger(engine) == "ready", 30, "Ledger was not ready before the outage")
    same, states = Same(release, child, project), []
    # A member's key lives 15 minutes, as long as the wait can be. So the member signs in after it.
    before_quarter(20)
    key, left = sign_in(), 900 - time.time() % 900 - 2
    assert 0 < left < 20, "The sign-in took longer than the time before the quarter hour"
    time.sleep(left)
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
        serves_again(child, answers)
    told(answers)
    served = next((at for at, status in answers if at > back and status == 200), None)
    assert served and answers[-1][1] == 200, "No answer after the return"
    print("First answer after the return, seconds", round(served - back, 1))
    same.check(database=True)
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
            # A start of the pool is not what these restarts are for.
            serves_again(child, answers)
        time.sleep(30)
        serves_again(child, answers)
    print("Ordinary database restarts", times, "longest seconds", round(longest, 2))
    told(answers)
    print("Longest time between two answers, seconds", longest_gap(answers))
    assert answers[-1][1] == 200
    same.check(database=True)


def crash(release, cluster, child, project, key):
    """The database dies without a clean stop and has to recover before it answers."""
    same = Same(release, child, project)
    with asking(key) as answers:
        for _ in range(3):
            began = time.monotonic()
            server(cluster, "restart", "immediate")
            print("Database crashed and recovered in seconds", round(time.monotonic() - began, 2))
            time.sleep(20)
            serves_again(child, answers)
    told(answers)
    assert answers[-1][1] == 200
    same.check(database=True)


def refused_for(release, cluster, child, task, seconds, *, promised):
    """Longer than the grace. The pool is replaced by itself, as long as a start still finds the database."""
    # It may have been replaced before.
    token, ordinal = host_observer.HostObserver(release)._read()["generation"], control()["launchOrdinal"]
    began = time.monotonic()
    with gone(cluster) as at:
        time.sleep(seconds - (time.monotonic() - at))
    ready = task.with_name(f"{task.name}.restart-{ordinal + 1}") / "ready"
    end = time.monotonic() + 300
    while child.poll() is None and time.monotonic() < end and not (ready.is_file() and ready.read_text().strip()):
        time.sleep(0.5)
    found = "replaced" if child.poll() is None and ready.is_file() else "ended" if child.poll() is not None else "neither"
    print("Database refused connections for seconds", seconds, "and the pool", found, "after seconds",
          round(time.monotonic() - began), "record", control()["state"], "launches", control()["launches"])
    if promised:
        assert found == "replaced" and int(ready.read_text()) == token + 1
        return control()["project"], token + 1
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
                quarter_outage(release, cluster, child, project, site.key)
            project = control()["project"]
            with case(failures, "ordinary database restarts"):
                ordinary_restarts(release, cluster, child, project, site.key())
            project = control()["project"]
            with case(failures, "database crashes and recovers"):
                crash(release, cluster, child, project, site.key())
            with case(failures, "database refused for 28 seconds"):
                project, token = refused_for(release, cluster, child, task, 28, promised=True)
                open_front(project, child, token, provisioning=True)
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
                with site.pool("long", diagnose=False) as (child, _, task, _, _):
                    refused_for(release, cluster, child, task, 180, promised=False)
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
                key = site.key()
                with case(failures, "guide: the look for running answers before a planned stop"):
                    import guide_queries
                    guide_queries.answers_running(site, key)
    finish(failures)


ISSUE = b'{"kind":"short","includeCredential":true}'
# The Gateway's own plain words. Anything else without a code is only called that.
PLAIN = (b"Gateway could not confirm the outcome.", b"Gateway refused the request.")


def ask_for(path, data, key):
    """What a member gets: done, or status, Retry-After and the refusal's own word, or the kind of failure."""
    try:
        status, headers, body = inside_calls.request(path, data, gateway_cases.headers(key), timeout=20)
    except (OSError, HTTPException) as error:
        return type(error).__name__, None
    try:
        found = json.loads(body)
    except ValueError:
        found = None
    found = found if isinstance(found, dict) else {}
    if status == 200:
        return "done" if path == inside_calls.ISSUE or found.get("status") == "completed" else "200 without an answer", found
    error = found.get("error")
    word = error.get("code") if isinstance(error, dict) else error if isinstance(error, str) else \
        body.decode() if body in PLAIN else "other words"
    wait = {name.lower(): value for name, value in dict(headers).items()}.get("retry-after")
    return f"{status}, Retry-After {wait}, {word}", None


class Member:
    """Signs in once. The session has to outlive every outage: nobody may have to sign in again."""

    def __init__(self, host):
        # The made-up provider answers turns only while this file is there.
        (host / "engine/state/serve-turns").touch(exist_ok=True)
        kept = {}

        def forward(path, data, headers):
            reply = inside_calls.request(path, data, headers)
            if path == inside_calls.ISSUE and reply[0] == 200:
                sent = {name.lower(): value for name, value in headers.items()}
                kept["session"] = sent["authorization"].removeprefix("Bearer ")
            return reply

        gateway_wire.cli(host, forward, ["login"])
        self.session, self.answers = kept["session"], []
        self.key = self.fresh()
        assert self.turn() == "done"

    def fresh(self):
        """A new short key from the same session, as a member's own command does it."""
        answer, found = ask_for(inside_calls.ISSUE, ISSUE, self.session)
        assert answer == "done", f"The old session got {answer}"
        return found["key"]

    def key_after(self, seconds):
        """The first new key from the old session. Every answer until then counts."""
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            sent = time.monotonic()
            answer, found = ask_for(inside_calls.ISSUE, ISSUE, self.session)
            self.answers.append(("new key", sent, answer, time.monotonic()))
            if answer == "done":
                self.key = found["key"]
                return
            # The Gateway allows 60 a minute.
            time.sleep(2)
        raise AssertionError("The old session gets no key")

    def turn(self):
        return ask_for(inside_calls.MODEL, inside_calls.TURN, self.key)[0]

    @contextmanager
    def asking(self, every, name):
        """Asks the model all the time, and with every fifth request for a new key as well. Says what came back."""
        ended, start = threading.Event(), time.monotonic()

        def ask():
            count = 0
            while not ended.is_set():
                sent = time.monotonic()
                self.answers.append(("model", sent, self.turn(), time.monotonic()))
                if count % 5 == 0:
                    sent = time.monotonic()
                    self.answers.append(("new key", sent, ask_for(inside_calls.ISSUE, ISSUE, self.session)[0], time.monotonic()))
                count += 1
                ended.wait(every)

        with ThreadPoolExecutor(max_workers=1) as worker:
            running = worker.submit(ask)
            try:
                yield
            finally:
                ended.set()
                try:
                    running.result(timeout=60)
                finally:
                    self.report(start, name)
        assert not any(answer.startswith(("401", "403")) for _, _, answer, _ in self.answers), \
            "A member was told to sign in again"

    def report(self, start, name):
        for kind in ("model", "new key"):
            last, rows = None, sorted(row for row in self.answers if row[0] == kind)
            for _, sent, answer, _ in rows:
                if answer != last:
                    print(name, kind, "| sent at second", round(sent - start, 1), "|", answer)
                    last = answer
            print(name, kind, "| requests", len(rows))


def heard(messages, began, seconds, name):
    """Seconds until the outside reader said it. Nothing else may have been said until now, or shortly after."""
    until(lambda: len(messages.texts()) > messages.checked, seconds, f"The outside reader never said {name}")
    print("Outside reader spoke at second", round(time.monotonic() - began))
    messages.wait(name, seconds=1)


def history(release):
    """What the person on call reads: the command from the supervisor guide."""
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state", "/var/lib/managed-pool/operator"],
                            cwd=release, capture_output=True, text=True, timeout=10, check=False)
    rows = json.loads(result.stdout)["history"]
    # Which failure ends the pool can differ. The tries afterwards name the database.
    print("Operator report, exit", result.returncode, "| failures",
          [(row["cause"], row.get("service")) for row in rows if row["state"] == "failure"], "| restart rows",
          list(dict.fromkeys((row["state"], row["cause"]) for row in rows if row["state"].startswith("restart_"))))
    return rows


def named(rows, cause):
    assert cause in [row["cause"] for row in rows if row["state"].startswith("restart_")], "The report does not name the database"


def eight_minutes(site, messages, child, task, token):
    member = Member(site.host)
    messages.quiet(45)
    member.key = member.fresh()
    asked = time.monotonic()
    with member.asking(3, "Eight minutes:"):
        time.sleep(15)
        healthy = time.monotonic()
        with gone(site.cluster) as began:
            print("Eight minutes: the database went at second", round(began - asked, 1))
            heard(messages, began, 540, "waiting")
            named(history(site.release), "database_unavailable")
            time.sleep(max(0, 480 - (time.monotonic() - began)))
        back = time.monotonic()
        ready = task.with_name(task.name + ".restart-1") / "ready"
        until(lambda: child.poll() is not None or (ready.is_file() and ready.read_text().strip()), 300, "No replacement")
        assert child.poll() is None and int(ready.read_text()) == token + 1, "The pool did not replace itself"
        print("Database away for seconds", round(back - began), "| replaced after its return, seconds",
              round(time.monotonic() - back, 1))
        # The key from before may have run out by now. The session has not.
        member.key_after(120)
        until(lambda: any(kind == "model" and sent > back and answer == "done" for kind, sent, answer, _ in member.answers),
              120, "Nobody was served again")
        time.sleep(15)
    print("Eight minutes: the database came back at second", round(back - asked, 1))
    model = [row for row in member.answers if row[0] == "model"]
    _, served, _, answered = next(row for row in model if row[1] > back and row[2] == "done")
    print("First request after the database's return: sent after seconds", round(served - back, 1),
          "answered after seconds", round(answered - back, 1))
    # Until it was gone the pool served, and after the first answer it serves on.
    assert all(answer == "done" for _, sent, answer, _ in model if sent < healthy - 2 or sent >= served)
    heard(messages, began, 60, "recovered")
    # That was the all-clear. Three healthy minutes later there must not be a second one.
    messages.quiet(outside.QUIET_SECONDS)
    member.key = member.fresh()
    assert member.turn() == "done"
    print("One message for the outage and one all-clear, nothing else. The same session still serves.")


def last_word(rows):
    """The reader names the first service that failed since the pool last served. If the writer ends before the supervisor,
    that is Pools."""
    launch, service = rows[-1].get("launchOrdinal"), None
    for row in rows:
        if row.get("launchOrdinal") != launch:
            continue
        if row["cause"] == "task_ready":
            service = None
        elif row["state"] == "failure" and row["cause"] != "command_failed" and not closing(row):
            service = service or row.get("service")
    assert service in (None, "pools"), "The report blames another service"
    return "exhausted" + (" pools" if service else "")


def gives_up(site, messages, child, project):
    member = Member(site.host)
    messages.quiet(45)
    member.key = member.fresh()
    asked = time.monotonic()
    with member.asking(2, "Until it gives up:"):
        time.sleep(10)
        with gone(site.cluster) as began:
            print("Until it gives up: the database went at second", round(began - asked, 1))
            heard(messages, began, 540, "waiting")
            assert child.wait(timeout=1200) == 1
            print("The pool gave up at second", round(time.monotonic() - began), "record", control()["state"])
            assert control()["state"] == "blocked" and not observe.containers(project)
            rows = history(site.release)
            named(rows, "database_timeout")
            heard(messages, began, 60, last_word(rows))
        # The database is back. Nothing may start by itself any more.
        time.sleep(60)
        assert control()["state"] == "blocked" and not observe.containers(project)
    messages.quiet()
    print("With the database back for a minute the pool stays down and nobody says otherwise")
    outside.restart_by_hand(site.release, project)
    return member


def exercise_long(site):
    failures = []
    with site.prepared():
        release = site.release
        with outside.installed(release) as messages:
            with case(failures, "database away for eight minutes", release=release), \
                    site.pool("eight") as (child, _, task, _, token):
                eight_minutes(site, messages, child, task, token)
            # Whatever was said in a failed case is not the next one's fault. The reader looks every five seconds.
            time.sleep(10)
            messages.checked = len(messages.texts())
            with case(failures, "database away until the pool gives up", release=release):
                with site.pool("gives-up", expected_result=1, diagnose=False) as (child, _, _, project, _):
                    member = gives_up(site, messages, child, project)
                with site.pool("by-hand"):
                    began = time.monotonic()
                    member.key = member.fresh()
                    assert member.turn() == "done"
                    heard(messages, began, 400, "cleared")
                    messages.quiet(60)
                print("Restarted by hand: one all-clear, and the session from before the outage serves")
    finish(failures)


def exercise(mode, *site):
    {"database": exercise_database, "database-long": exercise_long, "away": exercise_away}[mode](Site(*site))
