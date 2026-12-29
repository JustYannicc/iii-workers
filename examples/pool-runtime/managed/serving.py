"""Bound transient readiness failures after the managed task has started."""
import subprocess
import sys
import time

from managed import host_schema
from managed.docker_task import LEASE_SECONDS, GenerationLost, GenerationUnavailable, NoAnswer

SERVING_GRACE = 20
WAITING_SECONDS = 5
# Between two looks that both found something outside away, a quarter of the time
# is given back to the grace. All other time is spent from it.
REFILL = 4
# The route worker needs up to 15 seconds to find that a line swallows everything.
# Not spent from the grace while its answer is still to come, and never given back.
ANSWER_SECONDS = 15
# A lock, a right or a missing table can stop Ledger as well as the writer. Ledger tries again within five minutes,
# or only at its next quarter hour. So long the wait goes on after the last look that found both.
WITH_LEDGER = ("usage_quarter", "usage_database")
LEDGER_SECONDS = 16 * 60
# A writer that only has too much to do says so and is given this long before the grace begins. It comes back once the
# pool is open again, not when the word is missing for a look.
BUSY_SECONDS = 60
# So long it even stays open. It serves meanwhile, and one slow look would refuse everybody. If it goes on, only fewer
# requests help, and closing brings that.
OPEN_BUSY_SECONDS = 10


class Failed(Exception):
    def __init__(self, reason, code=None):
        super().__init__(reason)
        self.observer_cause = code


def require(ok, reason, code=None):
    if not ok:
        raise Failed(reason, code)


def say(line):
    """A terminal that is gone or full never decides about the pool."""
    try:
        print(line, file=sys.stderr, flush=True)
    except (OSError, ValueError):
        pass


class Serving:
    """Retry only observations of an already serving generation."""

    def __init__(self, driver, stopping, token, *, decisions=None):
        self.decisions = decisions
        self.driver = driver
        self.stopping = stopping
        self.token = token
        self.paused = False
        self.paused_at = None
        self.waiting = None
        self.cause = None, 0
        self.starting = self.records = self.busy = self.only_pools = self.ledger_down = False
        self.with_ledger = None, 0
        # What failed to answer or was missing since the pool last served: (cause, stage, service).
        self.unanswered = set()
        # What this look found wrong, in the order it looks, as (words for the terminal, row for the history),
        # and the words said and rows written since the pool last served.
        self.found, self.said, self.noted = [], set(), set()
        # The check that was under way when the time ran out, should nothing else have a name.
        self.cut = None
        # This look could not verify the containers or the generation, or could not even start a command.
        self.unverified = False

    def pause(self):
        if not self.paused:
            if getattr(self.driver, "health", None):
                self.driver.health.interrupted()
            self.driver.suspend_admission()
            self.paused = True
            self.paused_at = time.monotonic()
            if self.decisions:
                self.decisions.pause()

    def ask(self, check, *args, late):
        """Return whether the check was answered, and its answer. `late`: what to say when it took too long."""
        try:
            return True, check(*args)
        except NoAnswer as error:
            self.missed(error)
        except (TimeoutError, subprocess.TimeoutExpired):
            end = self.driver.probe_deadline
            words, *row = late
            if end is None or time.monotonic() < end:
                self.found.append((words + " took too long", ("command_timeout", *row)))
            elif self.cut is None:
                # It got only the rest of the time, or was never started, so it is not to blame.
                self.cut = "the time ran out during " + words, ("command_timeout", *row)
        return False, None

    def tell(self, seconds):
        """Say which looks keep the pool closed, each once until it serves again. Seconds later nobody could find out."""
        if self.cut and not (self.found or self.said or self.unanswered or self.waiting):
            self.found = [self.cut]
        order = list(host_schema.CLOSINGS)
        news = sorted(((words, row) for words, row in self.found if words not in self.said),
                      key=lambda one: order.index(("failure", *one[1])))
        if not news:
            return
        self.said.update(words for words, _ in news)
        # Different words can stand for the same row.
        for row in dict.fromkeys(row for _, row in news if row not in self.noted):
            self.noted.add(row)
            self.record("failure", *row, short=True)
        say(f"Admission is closed: {', '.join(words for words, _ in news)} (this look took {seconds:.1f} s).")

    def missed(self, error):
        """Close admission. The terminal hears of every failure, the short host history of the first of each kind."""
        if error.stage != "serving" or error.reason == "not started":
            self.unverified = True
        # A service manager that signals the whole group reaches a running command too.
        if self.stopping.is_set():
            return
        self.pause()
        self.first("command_failed", error.stage, error.service)
        say(f"A serving check got no answer: {error.service or error.stage}, {error.reason}. Admission is closed.")

    def absent(self, names):
        """Close admission. The engine starts its own workers again, and the others reconnect by themselves."""
        self.pause()
        # Said here. What this look still finds has its own cause.
        self.driver.clear_failure()
        for name in names:
            self.first("registration_missing", *host_schema.missing_worker(name))
        say(f"Not registered with the engine: {', '.join(names)}. Admission is closed.")

    def first(self, *finding):
        if finding not in self.unanswered:
            self.unanswered.add(finding)
            self.record("failure", *finding)

    def live(self):
        answered, live = self.ask(self.driver.live, late=("the look at the containers", "inspect", None))
        if not answered:
            self.unverified = True
        require(live or not answered, "a managed service exited", "service_state_unverified")
        return answered

    def status(self, role):
        name = role.capitalize()
        answered, value = self.ask(self.driver.status, role, late=(f"the answer from {name}", "detection", role))
        if not answered:
            return False
        if role == "ledger":
            require(value in ({"state": "ready"}, {"state": "unavailable"}), "invalid Ledger status")
            if value["state"] == "unavailable":
                self.ledger_down = True
                self.found.append(("Ledger is unavailable", ("readiness_lost", "detection", role)))
            return value["state"] == "ready"
        require(isinstance(value, dict) and type(value.get("ready")) is bool, "invalid readiness")
        if role == "access":
            require(set(value) == {"ready"}, "invalid Access status")
        else:
            require(type(value.get("protocol")) is int and value["protocol"] == 1, "invalid Pools status")
            if value["ready"]:
                require(set(value) == {"protocol", "ready"}, "invalid Pools status")
            else:
                require(set(value) == {"protocol", "ready", "reason"} and
                        value["reason"] in ("starting", "access_unavailable", "ledger_unavailable", "busy"),
                        "Pools stopped or invalid status")
                self.starting = value["reason"] == "starting"
                self.records = value["reason"] == "ledger_unavailable"
                self.busy = value["reason"] == "busy"
        if not value["ready"]:
            reason = f" ({value['reason']})" if "reason" in value else ""
            self.found.append((f"{name} is not ready{reason}", ("readiness_lost", "detection", role)))
        return value["ready"]

    def lease(self):
        """Read the generation. Every look starts a new program with its own name lookup and connection, so a
        single lost packet can fail it while the pool still holds its lease over the connections it has. An open
        pool therefore closes only if two of them find nothing out. They share the time one look always had, and
        a round that has less than that left has one look, as a closed pool does."""
        left = self.driver.probe_deadline - time.monotonic()
        return self.driver.generation(twice=not self.paused and left >= LEASE_SECONDS)

    def observe(self):
        self.starting = self.records = self.busy = self.only_pools = self.ledger_down = False
        self.unverified = False
        self.found, self.cut = [], None
        if not self.live():
            return False, False
        answered, registered = self.ask(self.driver.serving_registered,
                                        late=("the list of workers", "detection", "engine"))
        if not answered:
            return False, False
        gone = () if registered else self.driver.missing
        require(registered or gone, "lost worker registration", "registration_missing")
        if gone:
            self.absent(gone)
        healthy = others = not gone
        for role in ("pools", "ledger", "access"):
            if role not in gone and not self.status(role):
                healthy = False
                others = others and (role == "pools" or role == "ledger" and self.ledger_down)
                # Only `check` can tell whether the writer is just busy: this look isn't over.
                if not (role == "pools" and self.busy):
                    self.pause()
        # Only a positive connection failure on this final check can identify
        # database unavailability. No evidence carries across attempts.
        try:
            answered, generation = self.ask(self.lease, late=("the look at the lease", "database", None))
        except GenerationLost:
            raise Failed("lost the task generation", "generation_changed") from None
        except GenerationUnavailable as error:
            self.found.append(("the database could not be used" if error.database_unavailable else "the lease could not be read",
                               ("generation_unverified", "detection", None)))
            return False, error.database_unavailable and not gone
        if not answered:
            return False, False
        require(type(generation) is int and generation == self.token, "lost the task generation", "generation_changed")
        self.only_pools = others
        return healthy, False

    def outside(self):
        """Name what the pool waits for, once this look has found everything else in order.

        The writer looks at its usage records first and stops there, so its word has to fit its reason."""
        if not self.only_pools:
            return None
        away = self.driver.outside() if self.starting or self.records or self.busy else None
        if (away in host_schema.RECORDS) is not self.records:
            return None
        now = time.monotonic()
        if not self.ledger_down:
            # What Ledger says from here on is a fault of its own.
            self.with_ledger = None, 0
            return away
        if away in WITH_LEDGER:
            self.with_ledger = away, now + LEDGER_SECONDS
        word, until = self.with_ledger
        # Another word beside it doesn't explain Ledger, and without one only the end of such a wait does.
        return word if away in (None, word) and not self.starting and now < until else None

    def only_busy(self):
        """Whether the writer has nothing but too much to do: this look verified the containers, the registrations, the
        lease and its generation, Ledger and Access, and the writer of this launch reports no fault, no stop and nothing
        outside that is away."""
        return (self.busy and self.only_pools and not self.ledger_down and self.driver.undisturbed()
                and self.driver.outside() in (None, "checking"))

    def wait_outside(self, away):
        """Record the wait as soon as the ordinary grace would have ended, and another cause once it has held as long."""
        now = time.monotonic()
        if self.cause[0] != away:
            self.cause = away, now
        if away == self.waiting or now - (self.cause[1] if self.waiting else self.paused_at) < SERVING_GRACE:
            return
        self.waiting = away
        self.record(*host_schema.WAITS[away])
        what = "the usage records" if away in host_schema.RECORDS else "something outside the pool"
        say(f"Waiting for {what}: {away}. Admission stays closed.")

    def resumed(self):
        self.with_ledger = None, 0
        if self.unanswered or self.said:
            say("Every serving check answers again.")
        if self.waiting or self.unanswered or self.said:
            # The end of a closing goes with its beginning, so that neither pushes out anything else.
            short = not (self.waiting or self.unanswered)
            self.waiting = None
            self.unanswered.clear()
            self.said.clear()
            self.noted.clear()
            self.record("stage", "task_ready", "serving", generation=self.token, short=short)

    def record(self, *event, **details):
        observer = getattr(self.driver, "observer", None)
        if observer:
            observer.record(*event, **details)

    def expired(self, unavailable):
        if unavailable:
            self.driver.serving_failure = "database_grace_expired"
            raise Failed("database_grace_expired")
        raise Failed("readiness grace expired", "readiness_grace_expired")

    def check(self):
        left, start, known = SERVING_GRACE, time.monotonic(), False
        began = start
        patience, calm = ANSWER_SECONDS, BUSY_SECONDS
        busy_since = None
        try:
            while not self.stopping.is_set():
                # Time after a look that found something away is settled by the
                # next one. Until then only the length of one look is bounded.
                deadline = start + (SERVING_GRACE if known else left)
                self.driver.probe_deadline = deadline
                began = time.monotonic()
                healthy, unavailable = self.observe()
                if self.stopping.is_set():
                    return
                busy = not (healthy or unavailable) and self.only_busy()
                busy_since = (began if busy_since is None else busy_since) if busy else None
                if not healthy and not (busy and time.monotonic() - busy_since < OPEN_BUSY_SECONDS):
                    self.pause()
                # A slow final lease read can outlive the process that
                # answered the health probes. Recheck before readmission
                # or attributing an outage to the database.
                if ((healthy and self.paused) or unavailable) and time.monotonic() < deadline:
                    if not self.live():
                        healthy = unavailable = False
                    if self.stopping.is_set():
                        return
                if not healthy and self.paused:
                    self.tell(time.monotonic() - began)
                away = None if healthy or unavailable else self.outside()
                now = time.monotonic()
                if healthy and now < deadline:
                    if self.paused:
                        self.driver.admission(self.token)
                        self.paused = False
                        self.resumed()
                        if self.decisions and not self.stopping.is_set():
                            self.decisions.resume(self.token)
                    return
                spent = now - start
                if away == "checking":
                    away = None
                    excused = min(patience, spent)
                    patience -= excused
                    spent -= excused
                if busy and not away:
                    excused = min(calm, spent)
                    calm -= excused
                    spent -= excused
                left = min(SERVING_GRACE, left + spent / REFILL) if known and away else left - spent
                start, known = now, away is not None
                if left <= 0:
                    self.expired(unavailable and now < deadline)
                if away:
                    self.wait_outside(away)
                # A word about the usage records can be over in a moment, right after an outage.
                patient = away and (self.waiting or away not in host_schema.RECORDS)
                self.stopping.wait(WAITING_SECONDS if patient else min(1, left))
                if self.stopping.is_set():
                    return
                if not away and time.monotonic() - start >= left:
                    self.expired(unavailable)
        except Exception:
            # What else that look found would be lost with the task.
            if not self.stopping.is_set():
                self.tell(time.monotonic() - began)
            raise
        finally:
            self.driver.probe_deadline = None
