"""A packaged pool is watched while its limits end as planned. Then its readings really stop."""
import base64
import json
import os
import subprocess
import time
import zlib

import database
import fixtures
import observe
import routes
import sampling
import slack_delivery
from slack_delivery import CHANNEL, SUMMARIES, TOKEN, Slack, actions, open_incidents, receipts, without_readings

KIND, SOURCE = os.environ["ENDED_KIND"], os.environ["ENDED_SOURCE"]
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
    print(KIND, "| limits of", ",".join(slots), "end", clock(end * 1000), "UTC | whole readings before", len(whole),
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


def claude(host):
    """Both slots are Claude subscriptions with one model."""
    for name, change in (("accounts", lambda rows: [row.update(provider="claude", models=[
            {"model": "claude-opus-5-6", "aliases": [], "restriction": None}]) for row in rows]),
                         ("egress", lambda row: row.update(hosts=["api.anthropic.com"]))):
        path = host / f"inputs/{name}.json"
        value = json.loads(path.read_bytes())
        change(value)
        path.write_text(json.dumps(value, separators=(",", ":")) + "\n")


def declare(host, release, project):
    inputs = host / "inputs"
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
    subprocess.run([*command, "--output", inputs / "draft.json"], cwd=release, capture_output=True, check=True, timeout=60)
    (inputs / "draft.json").rename(inputs / "expected-inventory.json")
    (host / "provision/sampler.dsn").rename(inputs / "sampler.dsn")


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    ca = work / "ca"
    node_trust(host, ca)
    # The archives are numbered: the earlier release is 1, the candidate 2.
    candidate = install(work, host, json.loads((work / "approved.json").read_bytes())[1], 2, 2)
    release = candidate.directory
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in candidate.images}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        if KIND == "claude":
            claude(host)
        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, candidate.images, task, 2, host / "engine", False)
            if KIND == "claude":
                declare(host, release, project)
            else:
                sampling.bootstrap(host, release, project, task, writer)
        path = host / "inputs/watch.json"
        config = json.loads(path.read_bytes())
        config["delivery"] = {
            "functionId": "slack::chat::post-message", "channel": CHANNEL, "owner": "Operations",
            "signInUrl": "https://example.org/sign-in", "runbookUrl": "https://example.org/runbook",
            "providers": [KIND],
        }
        path.write_text(json.dumps(config) + "\n")
        # The week at the start can bring a digest. It has the provider's name.
        slack_delivery.DIGEST = slack_delivery.re.compile(slack_delivery.DIGEST.pattern.replace("codex", KIND))
        slack = Slack(host)
        slack.folder.mkdir(mode=0o700)
        os.chown(slack.folder, 10001, -1)
        slack.token(TOKEN)
        limits = Limits(host / "engine/state")
        root = tasks / "slack"
        with supervise(host, release, root, "--sampling-inputs", slack=True) as (child, log):
            wait_ready(child, root, log)
            one = ends(cluster, child, slack, limits, ("a1",))
            both = ends(cluster, child, slack, limits, ACCOUNTS)
            if SOURCE == "before":
                assert ("readings", "opened") in one + both, "The old source was expected to raise a false alarm"
                print("As it was: a limit that ended as planned raised an alarm")
                return
            assert one == both == [], "A limit that ended as planned was told"
            print("Limits that ended as planned: nothing said")
            stops(cluster, child, slack, root)
