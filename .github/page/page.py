"""Two ChatGPT accounts whose usage page fails and then refuses. Everything is made up."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import subprocess
import time

import database
import fixtures
import gateway
import gateway_cases
import inside_calls
import observe
import outside
import routes
import sampling
from cases import case, finish, open_front, wait_ready
from managed import reader_rules

SLOTS = ("a1", "a2")
SAID = reader_rules.SENTENCES
TURN = b'{"model":"gpt-5","input":"hello","stream":true}'
# A member's key lasts 15 minutes. A client gets the next one before that.
KEY_SECONDS = 600
# Minutes from the first request: the page fails, it refuses, credits arrive at a2, the page answers again.
FAILS, REFUSES, CREDITS, BACK = 75, 95, 115, 125
# Minutes from before the pool starts, which takes a few. Five hours end at a1 while the page fails, at a2 while it refuses.
ENDS = {"a1": 87, "a2": 107}
PAUSE = 6


class HarnessFault(Exception):
    """This script did something wrong. It says nothing about the pool."""


class Provider:
    """What the made-up provider says, and what it saw."""

    def __init__(self, state):
        self.state = state

    def put(self, name, value, mode=0o444):
        fresh = self.state / (name + ".new")
        fresh.write_text(json.dumps(value))
        fresh.chmod(mode)
        fresh.rename(self.state / name)

    def accounts(self):
        now = int(time.time())
        for index, slot in enumerate(SLOTS):
            self.put(f"chatgpt-{slot}.json", {"session": 30, "sessionEnd": now + ENDS[slot] * 60, "week": 20 + index, "weekEnd": now + 80 * 3600}, 0o666)

    def control(self, *, page="answers", credits=()):
        self.put("control.json", {"page": page, "credits": list(credits), "cost": 0.05})

    def seen(self, kind):
        return {slot: path.stat().st_size if (path := self.state / f"{kind}-{slot}").exists() else 0 for slot in SLOTS}

    def ended(self):
        return {slot: json.loads((self.state / f"chatgpt-{slot}.json").read_text()).get("ended", 0) for slot in SLOTS}


def report(release, task):
    found = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                           cwd=release, capture_output=True, timeout=10, check=False)
    said = json.loads(found.stdout)
    return {"answers": said.get("answers"), "usagePages": said.get("usagePages"), "leftOut": (said.get("leftOut") or {}).get("accounts"),
            "accountsOut": said.get("accountsOut"), "codes": said["usageShape"]["codes"]}


def captures(cluster, since):
    """Stored minutes from here on: how many, how many without any account, and the longest gap in seconds."""
    row = cluster.admin(f"""SELECT json_build_object('all', count(*), 'lost', count(*) FILTER (WHERE payload::jsonb ? 'unavailable'),
        'gap', coalesce(max(at_ms - before), 0) / 1000) FROM (SELECT at_ms, payload, lag(at_ms) OVER (ORDER BY at_ms) AS before
        FROM public.watch_readings WHERE at_ms >= {int(since * 1000)}) AS minutes;""", db="managed")
    return json.loads(row)


class Load:
    """One request every few seconds. A line every five minutes, and one for every caller who was refused."""

    def __init__(self, provider, host, release, task):
        self.provider, self.host, self.release, self.task = provider, host, release, task
        self.began, self.rows = time.monotonic(), []
        self.sign_in()

    def sign_in(self):
        self.key, self.signed = inside_calls.signed_in_key(self.host), time.monotonic()

    def minutes(self):
        return (time.monotonic() - self.began) / 60

    def ask(self):
        if time.monotonic() - self.signed >= KEY_SECONDS:
            self.sign_in()
        status, fields, reply = inside_calls.request(inside_calls.MODEL, TURN, gateway_cases.headers(self.key))
        if status == 401:
            print("HARNESS FAULT: the member's key ran out at minute", round(self.minutes(), 1), flush=True)
            raise HarnessFault
        good = status == 200 and b"response.completed" in reply
        if not good:
            # Only the fixed words of an error, never its text.
            words = sorted({word.decode() for word in re.findall(rb'"(?:code|type)"\s*:\s*"([a-z_]{1,40})"', reply)})
            print("REFUSED minute", round(self.minutes(), 1), status, words, "wait", dict(fields).get("retry-after"), flush=True)
        return good

    def until(self, minute, name, done=lambda: False):
        """Requests until then: how many, and how many were served."""
        block, line = [], self.minutes()
        while self.minutes() < minute and not done():
            block.append(self.ask())
            if self.minutes() - line >= 5:
                self.tell(name, block)
                line = self.minutes()
            time.sleep(PAUSE)
        self.tell(name, block)
        self.rows += block
        return len(block), sum(block)

    def tell(self, name, block):
        seen = {kind: self.provider.seen(kind) for kind in ("served", "page-answers", "page-fails", "page-refuses", "empty", "paid")}
        print("MINUTE", round(self.minutes()), "|", name, "|", sum(block), "of", len(block), "served |", json.dumps(seen), flush=True)

    def reported(self, name):
        found = report(self.release, self.task)
        print("REPORT", name, "| minute", round(self.minutes()), "|", json.dumps(found), flush=True)
        return found


def declare(host, release, project):
    start = time.time_ns() // 1_000_000
    command = sampling.draft_command(project, start, start + 7 * 86_400_000)
    end = time.monotonic() + 150
    while True:
        try:
            sampling.check_draft(release, command)
            break
        except subprocess.CalledProcessError:
            assert time.monotonic() < end, "The packaged draft check never passed"
            time.sleep(3)
    draft = host / "inputs/draft.json"
    subprocess.run([*command, "--output", draft], cwd=release, capture_output=True, check=True, timeout=60)
    draft.rename(host / "inputs/expected-inventory.json")
    (host / "provision/sampler.dsn").rename(host / "inputs/sampler.dsn")


def exercise(work, host, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(host, ca)
    earlier, later_one = json.loads((work / "approved.json").read_bytes())
    old = install(work, host, earlier, 1, 1)
    new = install(work, host, later_one, 2, 2)
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in new.images}))
    failures = []
    with database.provision(host, new.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        provider = Provider(host / "engine/state")
        provider.accounts()
        provider.control()
        task = tasks / "initial"
        with supervise(host, new.directory, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            observe.verify(project, new.images, task, 2, host / "engine", False)
            declare(host, new.directory, project)
            check(project, new.images, directory_only=True)

        @contextmanager
        def pool(release, name):
            place = tasks / name
            with supervise(host, release.directory, place, "--sampling-inputs", supervised_front=True) as (child, log):
                project, token = wait_ready(child, place, log)
                open_front(project, child, token)
                yield child, place, project
                assert child.poll() is None, "The pool ended by itself"

        with outside.installed(new.directory) as messages:
            try:
                story(failures, new, host, provider, pool, cluster, messages)
                before(failures, old, host, provider, pool)
            finally:
                print("EVERY outside message:", *(f"\n  {text}" for text in messages.texts()[1:]), flush=True)
    finish(failures)


def told(messages, name, since, seconds=300):
    """Seconds until the outside reader has said this sentence, counting what it said from there on."""
    end = time.monotonic() + seconds
    while not any(SAID[name] in text for text in messages.texts()[since:]):
        assert time.monotonic() < end, "The outside reader never said it: " + name
        time.sleep(1)
    print("OUTSIDE said", name, "|", SAID[name], flush=True)


def story(failures, new, host, provider, pool, cluster, messages):
    release = new.directory
    # Nobody has read these yet: the next pool brings a provider of its own.
    provider.accounts()
    with case(failures, "1: proven, the page fails and refuses, credits arrive, the page is back", release=release), \
            pool(new, "proving") as (_, task, _):
        since, load = time.time(), Load(provider, host, release, task)
        words = lambda: [row["word"] for row in report(release, task)["answers"] or []]
        load.until(8, "the page answers")
        assert words() == ["learning", "learning"], "Proven after eight minutes"
        load.until(FAILS, "until both have proven themselves")
        assert load.reported("proven")["answers"] == [{"position": n, "provider": "codex", "word": "proven"} for n in (1, 2)]
        assert all(load.rows), "Somebody was refused while the page answered"
        assert provider.ended() == {"a1": 0, "a2": 0}

        provider.control(page="fails")
        # Whoever reads the page in the next minute still serves by its last answer.
        sent, served = load.until(REFUSES, "the page fails")
        found = load.reported("the page fails")
        failed = provider.seen("page-fails")
        print("THE PAGE FAILS | served", served, "of", sent, "| questions in 20 minutes", json.dumps(failed), flush=True)
        assert served >= sent - 1, "The pool stood still"
        assert all(row["word"] == "proven" and row["answered"] is True and row["since"] > 0 for row in found["answers"])
        assert found["usagePages"] == [] and found["leftOut"] == [] and found["accountsOut"] == []
        assert max(failed.values()) <= 12, "The page was asked too often"

        provider.control(page="refuses")
        sent, served = load.until(CREDITS, "the page refuses")
        refused = provider.seen("page-refuses")
        print("THE PAGE REFUSES | served", served, "of", sent, "| questions in 20 minutes", json.dumps(refused), flush=True)
        assert served >= sent - 1, "The pool stood still"
        assert max(refused.values()) <= 7, "The page was asked too often"
        assert provider.seen("empty") == provider.seen("paid") == {slot: 0 for slot in SLOTS}
        assert min(provider.ended().values()) >= 1, "No five hours ended in the silence"

        said = len(messages.texts())
        provider.control(page="refuses", credits=["a2"])
        sent, served = load.until(BACK, "credits arrive at a2")
        found = load.reported("credits at a2")
        print("CREDITS ARRIVE | served", served, "of", sent, "| a2 got", provider.seen("while-credits")["a2"], "more, paid",
              json.dumps(provider.seen("paid")), flush=True)
        assert provider.seen("while-credits")["a2"] == 1, "One request at a time, so one answer has to close the account"
        assert provider.seen("paid") == {slot: 0 for slot in SLOTS}
        assert served >= sent - 1, "The other account did not go on"
        assert [(row["position"], row["reason"]) for row in found["leftOut"]] == [(2, "credits_available")]
        told(messages, "account", said)

        said, before = len(messages.texts()), provider.seen("served")["a2"]
        provider.control()
        # A refusal is looked at again after 15 minutes at most by an account that is out.
        load.until(BACK + 20, "the page is back", done=lambda: provider.seen("served")["a2"] >= before + 3)
        print("THE PAGE IS BACK | a2 serves again after minutes", round(load.minutes() - BACK, 1), flush=True)
        assert provider.seen("served")["a2"] >= before + 3, "a2 never came back"
        # The report tells what the last inventory said, which can be a minute old. Requests go on meanwhile.
        since_back = time.time()
        while report(release, task)["leftOut"] != [] and time.time() < since_back + 150:
            load.until(load.minutes() + .1, "until the report has heard of it")
        found = load.reported("the page is back")
        print("THE REPORT HAS HEARD OF IT | seconds after a2 served again", round(time.time() - since_back), flush=True)
        assert found["leftOut"] == []
        told(messages, "account_back", said, seconds=400)
        load.until(load.minutes() + 3, "a few more")
        found = load.reported("at the end")
        # An account that serves meanwhile asks a page that refused only once an hour, so a1 may not know yet.
        assert "since" not in found["answers"][1], "A page that answers is called silent"
        stored = captures(cluster, since + 120)
        print("CAPTURES |", json.dumps(stored), flush=True)
        assert stored["lost"] == 0 and stored["gap"] < 130, "Watch lost a minute"
        print("IN ALL | served", sum(load.rows), "of", len(load.rows), "| paid", json.dumps(provider.seen("paid")), "| at an empty limit",
              json.dumps(provider.seen("empty")), "| the outside reader said", len(messages.texts()) - 1, "things", flush=True)


def before(failures, old, host, provider, pool):
    """The release before, for comparison. It is expected to stand still. If it doesn't, that is told and not judged."""
    release = old.directory
    with case(failures, "2: the release before, under the same failing page", release=release):
        provider.control()
        with pool(old, "earlier") as (_, task, _):
            load = Load(provider, host, release, task)
            load.until(3, "the release before, the page answers")
            assert all(load.rows), "The release before did not serve at all"
            asked = provider.seen("page-fails")
            provider.control(page="fails")
            load.until(4.5, "the release before, the last answers of the page")
            sent, served = load.until(9.5, "the release before, the page fails")
            now = provider.seen("page-fails")
            print("THE RELEASE BEFORE | served", served, "of", sent, "| questions in 6.5 minutes",
                  json.dumps({slot: now[slot] - asked[slot] for slot in SLOTS}), flush=True)
            # Whatever it does says something about the release before and nothing about the candidate, so it makes nothing red.
            print("RESULT, THE RELEASE BEFORE |", "stands still, as expected" if served == 0 else
                  f"NOT AS EXPECTED: it served {served} of {sent} under a failing page. Not judged", flush=True)
