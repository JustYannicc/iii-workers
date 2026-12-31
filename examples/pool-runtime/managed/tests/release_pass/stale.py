"""A packaged ChatGPT pool is watched while its limits end as planned, and then its readings really stop. After that one
account's empty limit disappears from the provider's answers: the operator report has to say so until its reset."""
import base64
import json
import os
import subprocess
import sys
import time
import zlib

import database
import fixtures
import gateway_cases
import inside_calls
import observe
import routes
import sampling
import cases
from cases import case, finish, open_front
from slack_delivery import CHANNEL, SUMMARIES, TOKEN, Slack, actions, open_incidents, receipts, without_readings

SHORT, WEEK = "18000", "604800"
ACCOUNTS = ("a1", "a2")


def clock(ms):
    return time.strftime("%H:%M:%S", time.gmtime(ms / 1000))


class Limits:
    def __init__(self, state):
        self.path = state / "limits.json"
        now = int(time.time())
        self.rows = {slot: {SHORT: {"end": now + 4 * 3600, "used": 30}, WEEK: {"end": now + 3 * 86_400, "used": 20}}
                     for slot in ACCOUNTS}
        self.publish()

    def publish(self):
        part = self.path.with_suffix(".part")
        part.write_text(json.dumps(self.rows))
        part.chmod(0o600)
        os.chown(part, 10001, -1)
        part.replace(self.path)

    def end(self, slots, at):
        for slot in slots:
            self.rows[slot][SHORT] = {"end": at, "used": 60}
        self.publish()


def readings(cluster, since):
    """Each regular minute since then, and how many of its accounts have no balance."""
    rows = cluster.admin(f"SELECT at_ms || ' ' || payload FROM public.watch_readings WHERE at_ms >= {since} ORDER BY at_ms",
                         db="managed").decode().splitlines()
    return [(int(at), payload) for at, _, payload in (row.partition(" ") for row in rows)]


def lacks(payload):
    """How many accounts have no balance. A capture that failed as a whole has none."""
    row = json.loads(payload)
    if row.get("unavailable"):
        return len(ACCOUNTS)
    packed = row["layout"]
    slots = json.loads(zlib.decompress(base64.urlsafe_b64decode(packed + "=" * (-len(packed) % 4)), -15))["slots"]
    assert len(slots) == len(ACCOUNTS)
    return sum(slot.get("unavailable") is True for slot in slots)


def steady(cluster, child, slack, seconds=600):
    """Three whole readings in a row and no open incident."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        assert child.poll() is None, "The pool stopped"
        rows = readings(cluster, int(time.time() * 1000) - 200_000)
        if len(rows) >= 3 and not any(lacks(row) for _, row in rows[-3:]) and not open_incidents(cluster):
            return
        time.sleep(3)
    raise TimeoutError("The readings never became steady")


def ends(cluster, child, slack, limits, slots):
    """The five hours of these accounts end between an answer and the next capture."""
    steady(cluster, child, slack)
    known = {post["event"] for post in slack.posts()}
    # An answer comes from second 35 on, and the capture at second 1.
    end = (int(time.time()) // 60 + 4) * 60 - 2
    limits.end(slots, end)
    # Six more checks after the first capture without a balance.
    while time.time() < end + 400:
        assert child.poll() is None, "The pool stopped"
        time.sleep(5)
    rows = readings(cluster, end * 1000 - 200_000)
    missing = [(at, lacks(row)) for at, row in rows if lacks(row)]
    whole = [at for at, row in rows if at < end * 1000 and not lacks(row)]
    said = [post for post in slack.posts() if post["event"] not in known]
    print("Limits of", ",".join(slots), "end", clock(end * 1000), "UTC | whole readings before", len(whole),
          "| without a balance", [(clock(at), number) for at, number in missing],
          "| Slack:", [(clock(float(post["ts"]) * 1000), post["kind"], post["action"]) for post in said], flush=True)
    # Without such a minute this proves nothing.
    assert len(whole) >= 2 and 1 <= len(missing) <= 2
    assert all(at > end * 1000 and number == len(slots) for at, number in missing)
    return [(post["kind"], post["action"]) for post in said]


def stops(cluster, child, slack, root):
    steady(cluster, child, slack)
    before = set(actions(slack.posts()))
    fresh = lambda posts: {kind: rows for (kind, ident), rows in actions(posts).items() if (kind, ident) not in before}
    with without_readings(cluster):
        last = readings(cluster, int(time.time() * 1000) - 200_000)[-1][0]
        posts = slack.wait(lambda rows: fresh(rows) == {kind: ["opened"] for kind in SUMMARIES}, 300, child)
        for post in posts:
            if (post["kind"], post["incident"]) not in before and post["incident"]:
                after = float(post["ts"]) - last / 1000
                print("Readings stopped after", clock(last), "UTC |", post["kind"], "opened", round(after), "s later", flush=True)
                assert 120 <= after < 215, "Later than two minutes and the next check"
    slack.wait(lambda rows: fresh(rows) == {kind: ["opened", "recovered"] for kind in SUMMARIES}, 420, child)
    receipts(root, child)
    print("Both alarms ended once the readings were back")


def report(release, task):
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                            cwd=release, capture_output=True, timeout=10, check=False)
    return json.loads(result.stdout).get("accountsOut")


def wait_out(release, task, child, want, name, *, seconds):
    """Until the list says exactly this. Every other answer on the way is printed once."""
    began, seen = time.monotonic(), []
    while time.monotonic() - began < seconds:
        assert child.poll() is None, "The pool stopped"
        out = report(release, task)
        if out not in seen:
            seen.append(out)
            print("REPORT", name, "after seconds", round(time.monotonic() - began), "| accountsOut", json.dumps(out), flush=True)
        if out == want:
            return
        time.sleep(2)
    raise AssertionError("The operator report never said it: " + name)


class Member:
    """Asks the model, and counts which account the made-up provider saw."""

    def __init__(self, host, cluster):
        self.host, self.state = host, host / "engine/state"
        (self.state / "serve-turns").touch(exist_ok=True)
        self.signed_in = 0
        self.ask()

    def turns(self):
        found = {}
        for slot in ACCOUNTS:
            path = self.state / f"turns-{slot}"
            found[slot] = path.stat().st_size if path.exists() else 0
        return found

    def ask(self):
        """The answer's status, and the account it came from."""
        if time.monotonic() - self.signed_in > 600 or not self.signed_in:
            # A key lasts 15 minutes.
            self.key, self.signed_in = inside_calls.signed_in_key(self.host), time.monotonic()
        before = self.turns()
        status, _, _ = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(self.key))
        after = self.turns()
        return status, [slot for slot in ACCOUNTS if after[slot] > before[slot]]

    def until_only(self, slot, seconds, name):
        """Until five requests in a row were served by this account alone. No request may be refused meanwhile."""
        end, row = time.monotonic() + seconds, 0
        while row < 5:
            assert time.monotonic() < end, name
            status, slots = self.ask()
            assert status == 200, f"{name}: a request got {status}"
            row = row + 1 if slots == [slot] else 0
            # The made-up policy allows 60 requests a minute.
            time.sleep(1.2)
        print("SERVED", name, "| five in a row by", ACCOUNTS.index(slot) + 1, flush=True)


def vanishes(host, release, task, cluster, child, limits, slack):
    """The first account's five hours are used up, and then the provider answers null for them. Counted by hand: the account
    stands at place 1, its limit ends when the provider said last, and nothing else is out."""
    first, other = ACCOUNTS
    steady(cluster, child, slack=None)
    member = Member(host, cluster)
    wait_out(release, task, child, [], "both serve", seconds=150)
    said = len(slack.rows())
    end = int(time.time()) + 600
    limits.rows[first][SHORT] = {"end": end, "used": 100}
    limits.publish()
    print("The first account's five hours are used up until", clock(end * 1000), "UTC", flush=True)
    member.until_only(other, 150, "the empty account rests while the provider names the limit")
    # A limit that the provider still names shows in the balance. The list is for those that it doesn't name.
    assert report(release, task) in ([], None), "Listed although the provider names the limit"
    limits.rows[first][SHORT] = {"end": end, "used": 100, "gone": True}
    limits.publish()
    print("From now on the provider answers null for it")
    wanted = [{"position": 1, "provider": "codex", "reason": "empty_limit", "until": end * 1000}]
    wait_out(release, task, child, wanted, "the limit is empty and no longer named", seconds=150)
    member.until_only(other, 60, "the other account serves meanwhile")
    # Until half a minute before the reset the first account gets nothing, although the provider names no empty limit.
    before = member.turns()[first]
    while time.time() < end - 30:
        status, slots = member.ask()
        assert status == 200 and slots == [other], (status, slots)
        out = report(release, task)
        # Null means for a moment that nobody can say.
        assert out in (wanted, None), out
        time.sleep(5)
    assert member.turns()[first] == before
    time.sleep(max(0, end - time.time()))
    wait_out(release, task, child, [], "after the reset", seconds=240)
    # The other one's five hours are used up now, so only the first one can answer.
    limits.rows[other][SHORT] = {"end": int(time.time()) + 3600, "used": 100}
    limits.publish()
    member.until_only(first, 200, "the account serves again after its reset")
    texts = [row["body"]["text"].splitlines()[0] for row in slack.rows()[said:] if row["body"] and row["allowed"]]
    # Written down, not judged: nobody has said yet what Watch should tell about such an account.
    print("SLACK meanwhile:", texts)


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    ca = work / "ca"
    node_trust(host, ca)
    # The archives are numbered: the earlier release is 1, the candidate 2.
    candidate = install(work, host, json.loads((work / "approved.json").read_bytes())[1], 2, 2)
    release = candidate.directory
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, candidate.images, task, 2, host / "engine", False)
            sampling.bootstrap(host, release, project, task, writer)
            # Nobody can sign in before the directory knows a member and an administrator.
            check(project, candidate.images, directory_only=True)
        path = host / "inputs/watch.json"
        config = json.loads(path.read_bytes())
        config["delivery"] = {
            "functionId": "slack::chat::post-message", "channel": CHANNEL, "owner": "Operations",
            "signInUrl": "https://example.org/sign-in", "runbookUrl": "https://example.org/runbook",
            "providers": ["codex"],
        }
        path.write_text(json.dumps(config) + "\n")
        slack = Slack(host)
        slack.folder.mkdir(mode=0o700)
        os.chown(slack.folder, 10001, -1)
        slack.token(TOKEN)
        limits = Limits(host / "engine/state")
        root = tasks / "slack"
        failures = []
        with case(failures, "limits end as planned, then the readings stop", release=release), \
                supervise(host, release, root, "--sampling-inputs", slack=True) as (child, log):
            wait_ready(child, root, log)
            one = ends(cluster, child, slack, limits, ("a1",))
            both = ends(cluster, child, slack, limits, ACCOUNTS)
            assert one == both == [], "A limit that ended as planned was told"
            print("Limits that ended as planned: nothing said")
            stops(cluster, child, slack, root)
        limits = Limits(host / "engine/state")
        task = tasks / "empty"
        with case(failures, "an empty limit that the provider stops naming", release=release), \
                supervise(host, release, task, "--sampling-inputs", supervised_front=True, slack=True) as (child, log):
            project, token = cases.wait_ready(child, task, log)
            open_front(project, child, token)
            vanishes(host, release, task, cluster, child, limits, slack)
    finish(failures)
