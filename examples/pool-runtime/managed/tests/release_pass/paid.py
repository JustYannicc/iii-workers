"""An account left out because of paid use is told once and hides nothing. Two made-up accounts, Watch, Slack, outside reader."""
import base64
from contextlib import contextmanager
import json
import os
import subprocess
import threading
import time
import zlib

import credits
import database
import everything
import fixtures
import gateway_cases
import inside_calls
import inside_provisioning
import observe
import outside
import routes
import sampling
import slack_delivery
from build import run
from cases import case, finish, open_front, wait_ready
from managed import reader_rules

SOME, NONE, SLOTS = credits.SOME, credits.NONE, credits.SLOTS
SAID = reader_rules.SENTENCES
# A minute until the provider is asked again, two checks of Watch, and the sender.
TOLD = 330
# The page of the account that is left out stays silent for so long. The report has to say so after at most the second time.
SILENT, REPORTED = 480, 420
# The same requests before that, while the page still answers. Until the pool has learned what one takes it books 1 % for each.
CONTROL = 240


class Look:
    """Every health file Watch writes, and every message, with the time it was first seen."""

    def __init__(self, state, messages):
        self.state, self.messages, self.root = state, messages, None
        self.health, self.slack, self.outside = [], [], []
        self.lock, self.ending = threading.Lock(), threading.Event()
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def loop(self):
        while not self.ending.wait(1):
            now = time.monotonic()
            with self.lock:
                try:
                    row = json.loads((self.root / "watch-health/watch.json").read_text())
                    if not self.health or self.health[-1][1] != row["checkedAt"] or self.health[-1][2] != row["healthy"]:
                        self.health.append((now, row["checkedAt"], row["healthy"], row["deliveryFailed"]))
                except (OSError, ValueError, TypeError, KeyError, AttributeError):
                    pass
                try:
                    rows = [json.loads(line) for line in (self.state / "slack.jsonl").read_text().splitlines()]
                except (OSError, ValueError):
                    rows = None
                if rows is not None:
                    texts = [row["body"]["text"].splitlines()[0] for row in rows if row["body"] and row["allowed"]]
                    self.slack += [(now, text) for text in texts[len(self.slack):]]
                texts = self.messages.texts()[1:]
                self.outside += [(now, text) for text in texts[len(self.outside):]]

    def since(self, at):
        with self.lock:
            return ([row for row in self.health if row[0] >= at], [text for when, text in self.slack if when >= at],
                    [text for when, text in self.outside if when >= at])

    def wait(self, what, done, *, since, seconds, child):
        """Seconds until this was seen after that moment."""
        end = time.monotonic() + seconds
        while not (found := done(*self.since(since))):
            if child.poll() is not None or time.monotonic() > end:
                health, slack, told = self.since(since)
                print("NOT SEEN:", what, "| health", [row[2] for row in health][-8:], "| Slack", slack, "| outside", told)
                raise AssertionError(what)
            time.sleep(1)
        took = round(time.monotonic() - since)
        print("SEEN after seconds", took, "-", what, flush=True)
        return took if found is True else found

    def quiet(self, name, since, *, healthy=True):
        """All of it since then: healthy in every file, and nothing said."""
        health, slack, told = self.since(since)
        # A digest of the week has nothing to do with this.
        slack = [text for text in slack if not text.startswith("INFO")]
        print("QUIET", name, "seconds", round(time.monotonic() - since), "health files", len(health), "unhealthy",
              sum(not row[2] for row in health), "| Slack", slack, "| outside", told, flush=True)
        assert len(health) >= (time.monotonic() - since) / 90, "Watch stopped writing"
        assert not healthy or all(row[2] and not row[3] for row in health), "A false alarm"
        assert not slack and not told, "Something was said"


def switch(state, name, on):
    path = state / name
    if on:
        path.touch()
        path.chmod(0o444)
    else:
        path.unlink(missing_ok=True)


def report(release, task, name="leftOut"):
    result = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                            cwd=release, capture_output=True, timeout=10, check=False)
    found = json.loads(result.stdout)
    return found[name] if name else found


def wait_report(release, task, done, name):
    end = time.monotonic() + 150
    while not done(found := report(release, task) or {}) and time.monotonic() < end:
        time.sleep(2)
    print("REPORT", name, json.dumps(found), flush=True)
    assert done(found), "The operator report is wrong"


def lost(look, state, slot, child, name):
    """Seconds until Watch, Slack and the outside reader say that this account's readings stopped, then the return."""
    at = time.monotonic()
    switch(state, f"fail-usage-{slot}", True)
    try:
        took = look.wait(name + ": Watch is unhealthy", lambda health, *_: any(not row[2] for row in health),
                         since=at, seconds=240, child=child)
        slack = look.wait(name + ": Slack says readings stale", lambda _, texts, __: any(
            text.startswith("CRITICAL · codex · opened. Readings stale or unavailable.") for text in texts), since=at, seconds=60, child=child)
        look.wait(name + ": the outside reader says it", lambda _, __, texts: any(SAID["unhealthy"] in text for text in texts),
                  since=at, seconds=90, child=child)
        # A few checks more: nothing about its use may be said while it can't be read.
        time.sleep(200)
        _, texts, told = look.since(at)
        assert not [text for text in texts if "left out" in text or "used again" in text or "serves again" in text], texts
        assert not [text for text in told if SAID["account"] in text or SAID["account_back"] in text], told
    finally:
        switch(state, f"fail-usage-{slot}", False)
    back = time.monotonic()
    look.wait(name + ": all clear", lambda health, texts, told: (
        any("Readings current again." in text for text in texts) and any(SAID["cleared"] in text for text in told)
        and health[-1][2]), since=back, seconds=480, child=child)
    return took, slack


def percents(payload):
    """What a stored reading says is left of each limit in percent, one list for each account, the shortest first. Pure."""
    row = json.loads(payload)
    if row.get("unavailable"):
        return None
    packed, at, found = row["layout"], 0, []
    for slot in json.loads(zlib.decompress(base64.urlsafe_b64decode(packed + "=" * (-len(packed) % 4)), -15))["slots"]:
        at, own = at + 1, []
        for window in slot["windows"]:
            own.append(round(100 * row["values"][at] / window["limit"], 1))
            at += 3
        # An account that could not be read is no account without figures.
        found.append(["unread"] if slot.get("unavailable") else own)
    return sorted(found, key=len)


def readings(cluster, since):
    rows = cluster.admin(f"SELECT payload FROM public.watch_readings WHERE at_ms >= {round(since * 1000)} "
                         "AND payload::jsonb->>'regular' = 'true' ORDER BY at_ms", db="managed").decode().splitlines()
    return [percents(row) for row in rows]


def silent(look, release, task, cluster, host, state, slot, other, left, child):
    """The page of the account that is left out answers no more. Since #1965 nobody is told of that after a minute: the pool goes on by the
    last word, that credits can be spent, and the operator report says since when the page is silent (decided by the supervisor, 31 December).
    So nothing may be sent with that account, and nothing else may change. Then the page answers again and the credits are gone."""
    key = inside_calls.signed_in_key(host)
    out = [{"position": 1, "provider": "codex", "reason": "credits_available"}]
    quiet, asked, at = readings(cluster, time.time() - 130)[-1], [], time.monotonic()
    while time.monotonic() < at + CONTROL:
        assert child.poll() is None, "The pool stopped"
        asked.append(inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))[0])
        time.sleep(6)
    control = readings(cluster, time.time() - CONTROL)
    before = control[-1]
    print("THE SAME REQUESTS WHILE ITS PAGE STILL ANSWERS |", len(asked), "by status", {status: asked.count(status) for status in set(asked)},
          "| percent left before them", quiet, "| in each minute since", control, flush=True)
    assert set(asked) == {200}, "Refused before the page was silent"
    assert before is not None and list(map(len, before)) == [0, 2], ("One account without figures and one with two limits", before)
    turns, began, at = credits.turns(state), time.time(), time.monotonic()
    switch(state, f"fail-usage-{slot}", True)
    try:
        statuses, lists, named = [], [], None
        while time.monotonic() < at + SILENT:
            assert child.poll() is None, "The pool stopped"
            statuses.append(inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))[0])
            found = report(release, task, None)
            lists.append((found["leftOut"] or {}).get("accounts"))
            row = next((row for row in found["answers"] or () if row["position"] == 1), {})
            if named is None and "since" in row:
                named = round(time.monotonic() - at), row["word"], row["answered"], round(row["since"] / 1000 - began)
            time.sleep(6)
        after = credits.turns(state)
        rows = readings(cluster, began + 61)
        print("THE LEFT-OUT ACCOUNT'S PAGE IS SILENT | requests", len(statuses), "by status", {status: statuses.count(status) for status in set(statuses)},
              "| that reached a provider with it", after[slot] - turns[slot], "with the other", after[other] - turns[other], flush=True)
        print("  in leftOut", sum(row == out for row in lists), "of", len(lists), "looks, nobody could say", lists.count(None))
        print("  named in answers after seconds, word, answered before, since (seconds from the first failure)", named)
        print("  percent left in Watch's readings, before", before, "| in each minute since", rows, flush=True)
        assert set(statuses) == {200} and after[slot] == turns[slot] and after[other] - turns[other] == len(statuses), "Sent with the account that is out, or refused"
        # A look now and then can meet a report that is just being written.
        assert all(row in (out, None) for row in lists) and lists.count(None) <= 2 and lists[-1] == out, "Not left out all the time"
        assert named and named[0] <= REPORTED and named[2] is True and -90 <= named[3] <= 5, "The report doesn't say since when the page is silent"
        assert len(rows) >= SILENT // 60 - 2 and all(row is not None and list(map(len, row)) == [0, 2] and all(
            abs(new - old) <= 1 for new, old in zip(row[1], before[1])) for row in rows), "Watch's figures changed"
        look.quiet("while the left-out account's page is silent", at)
    finally:
        # The first answer already says that the credits are gone.
        credits.say(state, slot, NONE)
        switch(state, f"extra-{slot}", False)
        switch(state, f"fail-usage-{slot}", False)
    at = time.monotonic()
    look.wait("the page answers and the credits are gone: Slack says it is used again", lambda _, texts, __: any(
        "A slot is used again, as far as its plan goes." in text for text in texts), since=at, seconds=TOLD + 60, child=child)
    look.wait("the page answers and the credits are gone: the outside reader says it", lambda _, __, texts: any(
        SAID["account_back"] in text for text in texts), since=at, seconds=TOLD + 60, child=child)
    wait_report(release, task, lambda found: found.get("accounts") == [], "it is not left out any more")
    served, statuses, _ = credits.ask(state, inside_calls.signed_in_key(host), 20)
    print("AFTER THE PAGE IS BACK | served by", served, "by status", {status: statuses.count(status) for status in set(statuses)}, flush=True)
    assert set(statuses) == {200} and served[slot] > 0, "It does not serve again"
    time.sleep(60)
    health, texts, told = look.since(at)
    texts = [text for text in texts if not text.startswith("INFO")]
    assert len(texts) == 1 and len(told) == 1 and all(row[2] for row in health), ("Said more than once, or a false alarm", texts, told)
    # As before for what comes next: this account is out because of credits, and everybody knows.
    at = time.monotonic()
    credits.say(state, slot, SOME)
    switch(state, f"extra-{slot}", True)
    look.wait("Slack names the account again", lambda _, texts, __: any(left in text for text in texts), since=at, seconds=TOLD, child=child)
    look.wait("the outside reader says it again", lambda _, __, texts: any(SAID["account"] in text for text in texts), since=at, seconds=TOLD, child=child)
    wait_report(release, task, lambda found: found.get("accounts") == out, "it is out again")


def exercise(work, host, tasks, install, node_trust, supervise, _):
    slack_delivery.check_clock()
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    failures, state = [], host / "engine/state"
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)

        @contextmanager
        def pool(name):
            task = tasks / name
            with supervise(host, release, task, "--sampling-inputs", supervised_front=True, provisioning=True,
                           slack=True) as (child, log):
                project, token = wait_ready(child, task, log)
                open_front(project, child, token, provisioning=True)
                yield child, task, project

        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 2, host / "engine", False)
            sampling.bootstrap(host, release, project, task, writer)
            check(project, images, directory_only=True)
        inside_provisioning.Connector(host)
        everything.prepare_slack(host)
        with outside.installed(release) as messages:
            look = Look(state, messages)
            try:
                story(failures, release, cluster, host, state, look, pool)
            finally:
                look.ending.set()
                print("EVERY Slack message:", *(f"\n  {text}" for _, text in look.slack))
                print("EVERY outside message:", *(f"\n  {text}" for _, text in look.outside))
    finish(failures)


def story(failures, release, cluster, host, state, look, pool):
    first, other = SLOTS
    # The packaged pool gives Watch no list of the slots, so the notice says where to look.
    left = "A slot is left out on purpose. It can spend credits"
    with case(failures, "one account out, one read", release=release), pool("paid") as (child, task, _):
        look.root = task
        began = time.monotonic()
        look.wait("Watch is healthy", lambda health, *_: len(health) > 2 and all(row[2] for row in health[-3:]),
                  since=began, seconds=600, child=child)
        key = inside_calls.signed_in_key(host)
        inside_calls.model_turn(host, cluster, key)
        # What is said right after a start belongs to the start.
        time.sleep(60)
        alone = lost(look, state, other, child, "nobody left out, one account lost")
        time.sleep(30)

        at = time.monotonic()
        # The same answer with a used-up extra limit beside it was once never kept (D296).
        credits.say(state, first, SOME)
        switch(state, f"extra-{first}", True)
        look.wait("Slack names the account", lambda _, texts, __: any(left in text for text in texts), since=at, seconds=TOLD, child=child)
        look.wait("the outside reader says it", lambda _, __, texts: any(SAID["account"] in text for text in texts), since=at, seconds=TOLD, child=child)
        health, texts, told = look.since(at)
        assert all(row[2] for row in health), "Watch was unhealthy on the way"
        assert len(texts) == 1 and len(told) == 1, (texts, told)
        assert "says which one." in texts[0]
        wait_report(release, task, lambda found: found.get("accounts") == [{"position": 1, "provider": "codex", "reason": "credits_available"}]
                    and found.get("unserved") == [] and found.get("read") == [{"position": 2, "provider": "codex", "left": True}], "one is out")
        time.sleep(5)
        at, was = time.monotonic(), credits.turns(state, "readings")
        time.sleep(420)
        now = credits.turns(state, "readings")
        read = {slot: now[slot] - was[slot] for slot in SLOTS}
        print("READINGS at the provider in 420 seconds: left out", read[first], "serving", read[other])
        assert read[first] <= read[other] + 2, "The account that is out is asked more often"
        look.quiet("seven minutes", at)
        # The reminder would be due after six hours. Make the message seven hours old.
        changed = cluster.admin("""UPDATE pool_watch.watch_incidents SET opened_at=opened_at-25200000, last_notified_at=last_notified_at-25200000
          WHERE kind='paid_usage' AND state='open' RETURNING signal_key""", db="managed")
        assert changed.strip(), "No open incident"
        at = time.monotonic()
        time.sleep(200)
        look.quiet("after what counts as seven hours", at)
    with case(failures, "after a restart, then real losses", release=release), pool("paid-again") as (child, task, _):
        look.root, began = task, time.monotonic()
        look.wait("Watch is healthy again", lambda health, *_: len(health) > 2 and all(row[2] for row in health[-3:]),
                  since=began, seconds=600, child=child)
        time.sleep(300)
        _, texts, told = look.since(began)
        print("AFTER THE RESTART | Slack", texts, "| outside", told)
        assert not [text for text in texts if "left out" in text], "Told again after a restart"
        assert not [text for text in told if SAID["account"] in text], "Told again after a restart"
        beside = lost(look, state, other, child, "one left out, the other lost")
        print("REAL LOSS seconds until told | nobody out", alone, "| one left out", beside, flush=True)
        # Both wait for the provider's next reading and for Watch's next minute.
        assert beside[0] <= alone[0] + 75 and beside[0] <= 200, "A real loss was told later"
        try:
            silent(look, release, task, cluster, host, state, first, other, left, child)
        except BaseException:
            # Wherever it stopped: the next step begins with this account being out because of credits, and with its page answering.
            credits.say(state, first, SOME)
            switch(state, f"extra-{first}", True)
            switch(state, f"fail-usage-{first}", False)
            raise
    with case(failures, "nobody can use the provider", release=release), pool("paid-all") as (child, task, _):
        look.root, began = task, time.monotonic()
        look.wait("Watch is healthy once more", lambda health, *_: len(health) > 2 and all(row[2] for row in health[-3:]),
                  since=began, seconds=600, child=child)
        key, at = inside_calls.signed_in_key(host), time.monotonic()
        credits.say(state, other, SOME)
        look.wait("Slack: nobody can use it", lambda _, texts, __: any(
            text.startswith("CRITICAL · codex · opened. Nobody can use codex now.") for text in texts), since=at, seconds=TOLD, child=child)
        look.wait("outside: nobody can use it", lambda _, __, texts: any(SAID["unserved_codex"] in text for text in texts), since=at, seconds=TOLD + 180, child=child)
        status, _, _ = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))
        print("A request while nobody can use it: status", status)
        assert status in (429, 503)
        wait_report(release, task, lambda found: found.get("unserved") == ["codex"], "both are out")
        time.sleep(120)
        health, texts, told = look.since(at)
        assert all(row[2] for row in health), "Watch calls its readings bad although it has them"
        assert sum("Nobody can use" in text for text in texts) == 1 and sum(SAID["unserved_codex"] in text for text in told) == 1
        at = time.monotonic()
        for slot in SLOTS:
            credits.say(state, slot, NONE)
        switch(state, f"extra-{first}", False)
        look.wait("Slack: both are used again", lambda _, texts, __: sum(
            "A slot is used again, as far as its plan goes." in text for text in texts) == 2, since=at, seconds=TOLD + 60, child=child)
        look.wait("Slack: the all-clear", lambda _, texts, __: any("An account serves again." in text for text in texts), since=at, seconds=60, child=child)
        look.wait("outside: both all-clears", lambda _, __, texts: any(SAID["unserved_codex_back"] in text for text in texts)
                  and any(SAID["account_back"] in text for text in texts), since=at, seconds=TOLD, child=child)
        wait_report(release, task, lambda found: found.get("accounts") == [], "none is out")
        inside_calls.model_turn(host, cluster, key)
        _, texts, _ = look.since(at)
        assert len([text for text in texts if "again" in text]) == 3, texts
