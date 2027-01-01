"""A packaged pool runs low, runs out and is refilled. A made-up Slack hears of it."""
import json
import os
from pathlib import Path
import re
import subprocess
import time

import database
import slack_delivery
from slack_delivery import CHANNEL, TOKEN, Slack, receipts

SHORT, WEEK = 18_000, 604_800
SAYS = re.compile(r"(WARNING|CRITICAL|RECOVERED) · codex · (opened|updated|recovered)\. "
                  r"(At detection, current or forecast capacity: (?:low|exhausted or near exhaustion)\."
                  r"|Capacity pressure cleared\.)\nIncident ([0-9a-f-]{36})\n")
LOW = ("WARNING", "opened", "At detection, current or forecast capacity: low.")
OUT = "At detection, current or forecast capacity: exhausted or near exhaustion."
BACK = ("RECOVERED", "recovered", "Capacity pressure cleared.")


class Provider:
    """The balances that both accounts report from now on."""

    def __init__(self, state):
        self.path = state / "balances.json"
        now = int(time.time())
        self.short = {"used_percent": 30, "reset_at": now + 4 * 3600}
        self.week = {"used_percent": 90, "reset_at": now + 3 * 86_400}
        self.publish()

    def publish(self):
        part = self.path.with_suffix(".part")
        part.write_text(json.dumps({str(SHORT): self.short, str(WEEK): self.week}))
        part.chmod(0o600)
        os.chown(part, 10001, -1)
        part.replace(self.path)

    def used(self, percent, refilled=False):
        self.week = {"used_percent": percent,
                     "reset_at": int(time.time()) + WEEK if refilled else self.week["reset_at"]}
        self.publish()


def heard(slack):
    found = []
    for row in slack.rows():
        if row["body"] is None:
            continue
        assert row["allowed"] and row["body"]["channel"] == CHANNEL
        text = row["body"]["text"]
        if "apacity" not in text:
            continue
        match = SAYS.match(text)
        assert match, "Unexpected text about capacity"
        found.append({"at": float(row["ts"]), "said": match.groups()[:3], "incident": match[4],
                      "ts": row["ts"], "thread": row["body"].get("thread_ts")})
    return found


def wait(slack, count, seconds, child, what):
    end = time.monotonic() + seconds
    while len(rows := heard(slack)) < count:
        assert child.poll() is None, "The pool stopped"
        assert time.monotonic() < end, f"No message: {what}"
        time.sleep(2)
    last = rows[count - 1]
    print(time.strftime("%H:%M:%S", time.gmtime(last["at"])), "UTC", " · ".join(last["said"]), flush=True)
    return rows


def first_reading(cluster, child, since):
    """The minute of the pool's second good reading in a row, and the one before."""
    end = time.monotonic() + 400
    while time.monotonic() < end:
        assert child.poll() is None
        rows = cluster.admin(
            f"SELECT at_ms::bigint FROM public.watch_readings WHERE at_ms >= {since} "
            "AND payload NOT LIKE '%unavailable%' ORDER BY at_ms", db="managed").decode().split()
        times = [int(row) for row in rows]
        if len(times) >= 2 and times[-1] // 60_000 == times[-2] // 60_000 + 1:
            return times[-2]
        time.sleep(3)
    raise TimeoutError("No two good readings in a row")


def seed(host, cluster, provider, first):
    """The hour before the first reading, through Watch's own capture."""
    cluster.admin(f"DELETE FROM public.watch_readings WHERE at_ms < {first}", db="managed")
    inputs = host / "inputs"
    env = dict(os.environ, POOL_NAME=database.POOL, POOL_WATCH_ALIAS_FILE=str(inputs / "watch-alias.key"),
               PROOF_INPUTS=str(inputs), PROOF_FIRST=str(first),
               PROOF_SHORT=str(provider.short["reset_at"] * 1000), PROOF_WEEK=str(provider.week["reset_at"] * 1000))
    source = Path(__file__).with_name("seed_hour.mjs")
    done = subprocess.run(["node", "--input-type=module", "-"], input=source.read_bytes(), env=env,
                          cwd=source.resolve().parents[5] / "workers/pools", capture_output=True, timeout=90)
    if done.returncode:
        # Made-up data only, but keep addresses out of the log.
        print(re.sub(rb"postgres\S*", b"<address>", done.stderr)[-1500:].decode(errors="replace"))
    assert done.returncode == 0 and done.stdout.strip() == b"SEEDED 61"
    print("The hour before the first reading: a week from 14 % to 10 %, three models, booked requests")


def exercise(*site):
    """The release's own Slack check up to the first start, then this day instead of its own."""
    slack_delivery.scenario = scenario
    slack_delivery.exercise(*site)


def scenario(host, tasks, candidate, previous, cluster, supervise, wait_ready, plain):
    release = candidate.directory
    path = host / "inputs/watch.json"
    config = json.loads(path.read_bytes())
    with supervise(host, release, tasks / "upgrade", "--sampling-inputs", previous=previous) as (child, log):
        wait_ready(child, tasks / "upgrade", log)
        print("The candidate took over from the earlier release")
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
    provider = Provider(host / "engine/state")
    root = tasks / "slack"
    with supervise(host, release, root, "--sampling-inputs", slack=True) as (child, log):
        wait_ready(child, root, log)
        seed(host, cluster, provider, first_reading(cluster, child, int(time.time() * 1000) - 30_000))
        rows = wait(slack, 1, 300, child, "low")
        assert rows[0]["said"] == LOW
        time.sleep(150)
        assert len(heard(slack)) == 1, "The warning was repeated"
        provider.used(100)
        rows = wait(slack, 2, 300, child, "exhausted")
        assert rows[1]["said"] == ("CRITICAL", "updated", OUT)
        time.sleep(150)
        assert len(heard(slack)) == 2, "The critical message was repeated"
        provider.used(0, refilled=True)
        rows = wait(slack, 3, 480, child, "recovered")
        assert rows[2]["said"] == BACK
        time.sleep(200)
        rows = heard(slack)
        assert len(rows) == 3, "Something was said after the recovery"
        assert len({row["incident"] for row in rows}) == 1
        assert rows[0]["thread"] is None and {row["thread"] for row in rows[1:]} == {rows[0]["ts"]}
        receipts(root, child)
        print("One incident in one thread: low, exhausted, recovered. Each arrived once.")
