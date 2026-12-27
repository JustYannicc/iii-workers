"""Watch's own alarms and digest reach a stand-in for Slack through the packaged worker."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import time

import database
import fixtures
import observe
import outside
import replacements
import routes
import sampling
import trace_checks
from build import run
from managed import reader_rules, slack_alarms

CHANNEL = "CTEST"
TOKEN = "made-up-slack-token"
WRONG = "made-up-token-slack-refuses"
# Left over from another use. Any one of these would keep Slack from starting or open the way in.
STORED = """id: NAME
name: Slack
description: Synthetic leftover.
value:
  api_base_url: https://example.org/api
  app_token: made-up
  workspaces:
    default:
      bot_token: made-up
"""
# Docker's own resolver listens here on a random port.
RESOLVER = "0B00007F:"
FOOTER = (r"On-call: Operations · Runbook: https://example\.org/runbook\n"
          r"Event (?P<event>[0-9a-f-]{36})")
DIGEST = re.compile(r"INFO · Service checks for week starting [0-9]{4}-[0-9]{2}-[0-9]{2}\n"
                    r"codex: (?:no )?disconnect observed, coverage (?:complete|unknown)\n" + FOOTER)
SUMMARIES = {
    "heartbeat": ("pool", r"No current inventory\.", r"Inventory reporting again\."),
    "readings": ("codex", r"Readings stale or unavailable\. Look first at \"accountsOut\" in the "
                          r"operator report: an account may need a new sign-in\.", r"Readings current again\."),
}
INCIDENTS = {
    kind: re.compile(
        rf"(?:CRITICAL · {provider} · (?P<action>opened|updated)\. {active}"
        rf"|RECOVERED · {provider} · (?P<closed>recovered)\. {over})\n"
        r"Incident (?P<incident>[0-9a-f-]{36})\n" + FOOTER)
    for kind, (provider, active, over) in SUMMARIES.items()
}


class Slack:
    """Everything the stand-in got, each message matched whole against what Watch may say."""

    def __init__(self, host):
        self.state = host / "engine/state"
        self.folder = host / "engine/slack"

    def token(self, value):
        path = self.folder / "token"
        path.unlink(missing_ok=True)
        path.write_text(value + "\n")
        path.chmod(0o400)
        os.chown(path, 10001, -1)

    def rows(self):
        try:
            lines = (self.state / "slack.jsonl").read_text().splitlines()
        except FileNotFoundError:
            return []
        rows = [json.loads(line) for line in lines]
        # Nothing but the identity check at start and Watch's messages.
        assert {row["path"] for row in rows} <= {"/api/auth.test", "/api/chat.postMessage"}
        return rows

    def refused(self):
        return sum(row["body"] is not None and not row["allowed"] for row in self.rows())

    def posts(self):
        posts = []
        for row in self.rows():
            body = row["body"]
            if body is None or not row["allowed"]:
                continue
            # The engine adds the calling connection's random ID. It is not part of the message.
            assert set(body) - {"_caller_worker_id", "thread_ts"} == {"channel", "text"}
            assert body["channel"] == CHANNEL
            for kind, form in (("digest", DIGEST), *INCIDENTS.items()):
                if match := form.fullmatch(body["text"]):
                    break
            else:
                raise AssertionError("Unexpected message text")
            found = match.groupdict()
            posts.append({"kind": kind, "action": found.get("action") or found.get("closed"),
                          "incident": found.get("incident"), "event": found["event"],
                          "ts": row["ts"], "thread": body.get("thread_ts")})
        assert len({post["event"] for post in posts}) == len(posts), "A message arrived twice"
        return posts

    def wait(self, wanted, seconds, child):
        end = time.monotonic() + seconds
        while not wanted(self.posts()):
            assert child.poll() is None and time.monotonic() < end
            time.sleep(1)
        return self.posts()


def actions(posts):
    """What each incident told Slack, in the order it arrived."""
    found = {}
    for post in posts:
        if post["incident"]:
            found.setdefault((post["kind"], post["incident"]), []).append(post)
    for rows in found.values():
        assert all(row["thread"] == rows[0]["ts"] for row in rows[1:]) and rows[0]["thread"] is None
    return {key: [row["action"] for row in rows] for key, rows in found.items()}


def engine_shape(project):
    """What a pool administrator would notice of the engine: its processes, mounts and ports."""
    row = observe.processes(project)["engine"]
    # Compose and the engine carry longer titles. A plain "iii" is one of the supervisor's short calls.
    names = sorted(name for name in (line.split(None, 1)[1].split("/")[-1] for line in
                                     run("docker", "top", row["Id"], "-eo", "pid,comm").splitlines()[1:])
                   if name != "iii" and not name.startswith(("runc", "cat")))
    return {"processes": names, "mounts": sorted(m["Destination"] for m in row["Mounts"]),
            "ports": row["HostConfig"]["PortBindings"],
            "listening": sorted(address for address in re.findall(
                r"^ *[0-9]+: ([0-9A-F]+:[0-9A-F]{4}) 0+:0000 0A",
                run("docker", "exec", row["Id"], "cat", "/proc/net/tcp"), re.M) if not address.startswith(RESOLVER)),
            "slack": "POOL_SLACK=1" in row["Config"]["Env"]}


def confidential(host, tasks, project):
    """Neither token appears anywhere but in the operator's own file."""
    members = observe.processes(project)
    engine = members["engine"]["Id"]
    texts = [run("docker", "inspect", *(row["Id"] for row in members.values())),
             *(run("docker", "top", row["Id"], "-eo", "pid,args") for row in members.values()),
             json.dumps(trace_checks.call(engine, "engine::logs::list", {"limit": 1000})),
             json.dumps(trace_checks.call(engine, "configuration::list", {})),
             json.dumps(trace_checks.call(engine, "configuration::get", {"id": "default-slack", "raw": True}))]
    kept = subprocess.run(
        ["docker", "exec", "-i", engine, "grep", "-rlF", "-f", "-", "/opt/pool/project", "/run/pool"],
        input=f"{TOKEN}\n{WRONG}\n".encode(), capture_output=True, check=False, timeout=60)
    # 2 only says that some file of another service could not be read.
    assert kept.returncode in (1, 2) and not kept.stdout
    own = host / "engine/slack/token"
    for root in (host, tasks, Path("/var/lib/managed-pool")):
        for path in root.rglob("*"):
            try:
                data = path.read_bytes() if path.is_file() and not path.is_symlink() and path != own else b""
            except FileNotFoundError:
                continue
            assert TOKEN.encode() not in data and WRONG.encode() not in data
    assert all(TOKEN not in text and WRONG not in text for text in texts)
    print("No token in settings, logs, arguments, container records, task files or host records")


def delivery_failed(root):
    try:
        return json.loads((root / "watch-health/watch.json").read_bytes())["deliveryFailed"]
    except (FileNotFoundError, json.JSONDecodeError):
        return None


@contextmanager
def without_readings(cluster):
    """Watch opens its own incidents once the last reading is two minutes old."""
    cluster.admin("REVOKE INSERT ON public.watch_readings FROM pool_sampler", db="managed")
    try:
        yield
    finally:
        cluster.admin("GRANT INSERT ON public.watch_readings TO pool_sampler", db="managed")


def open_incidents(cluster):
    rows = cluster.admin("SELECT kind FROM pool_watch.watch_incidents WHERE state='open'", db="managed")
    return set(rows.decode().split())


def receipts(root, child):
    """Watch has recorded every message that Slack accepted."""
    end = time.monotonic() + 60
    while delivery_failed(root) is not False:
        assert child.poll() is None and time.monotonic() < end
        time.sleep(1)


def replace(child, cluster, root, project, token, ordinal):
    writer = observe.processes(project)["pools"]["Id"]
    sequence = json.loads(replacements.CONTROL.read_bytes())["runSequence"]
    with replacements.reject_renewal(cluster, token):
        replacements.writer_exit(writer, 81, root, token, sequence, ordinal)
    ready = root.with_name(f"{root.name}.restart-{ordinal + 1}") / "ready"
    end = time.monotonic() + 260
    while not (ready.is_file() and ready.read_text().strip()):
        assert child.poll() is None and time.monotonic() < end
        time.sleep(0.5)
    assert int(ready.read_text()) == token + 1
    print("Automatic replacement serves generation", token + 1)
    return json.loads(replacements.CONTROL.read_bytes())["project"], token + 1


def wrong_token(child, slack, messages, root):
    end = time.monotonic() + 200
    said = reader_rules.SENTENCES["undelivered"]
    while not (delivery_failed(root) and any(said in text for text in messages.texts())):
        assert child.poll() is None and time.monotonic() < end
        time.sleep(1)
    assert slack.refused() and not slack.posts()
    print("Wrong token: the pool serves, Watch shows deliveryFailed and the outside reader says so")


def incident(child, cluster, slack, root):
    away = slack.state / "slack-away"
    before = set(actions(slack.posts()))

    def fresh(posts):
        return {key: rows for key, rows in actions(posts).items() if key not in before}

    def told(*wanted):
        return lambda posts: {kind for (kind, _), rows in fresh(posts).items() if rows == list(wanted)} == set(SUMMARIES)

    away.touch()
    with without_readings(cluster):
        end = time.monotonic() + 260
        while not (open_incidents(cluster) >= set(SUMMARIES) and delivery_failed(root)):
            assert child.poll() is None and time.monotonic() < end
            time.sleep(1)
        assert not fresh(slack.posts())
        away.unlink()
        slack.wait(told("opened"), 260, child)
        receipts(root, child)
        print("Slack was away. Both opened incidents arrived once it answered again.")
        # Watch repeats an open incident after six hours. Move only its clock.
        cluster.admin("UPDATE pool_watch.watch_incidents SET last_notified_at=last_notified_at-21600000 "
                      "WHERE state='open'", db="managed")
        slack.wait(told("opened", "updated"), 150, child)
    slack.wait(told("opened", "updated", "recovered"), 420, child)
    receipts(root, child)
    print("Opened, updated and recovered arrived once each, in order and in one thread per incident")


def scenario(host, tasks, candidate, previous, cluster, supervise, wait_ready, plain):
    release = candidate.directory
    task = tasks / "without-slack"
    with supervise(host, release, task, "--sampling-inputs", previous=previous) as (child, log):
        project, _ = wait_ready(child, task, log)
        shape = engine_shape(project)
        assert shape == plain and not shape["slack"] and not any("slack" in name for name in shape["processes"])
        assert not (host / "engine/slack").exists() and "Slack" not in log.read_text()
        print("Without the option the engine has the processes, mounts and ports of the earlier release")

    # The first start of a host must find an empty settings folder. This is a later one.
    # Compose would adopt the shorter name too.
    for name in (slack_alarms.SETTINGS, "slack"):
        entry = host / f"engine/config/{name}.yaml"
        entry.write_text(STORED.replace("NAME", name))
        entry.chmod(0o600)
        os.chown(entry, 10001, -1)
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
    slack.token(WRONG)
    root = tasks / "slack"
    with outside.installed(release) as messages, \
            supervise(host, release, root, "--sampling-inputs", slack=True) as (child, log):
        project, token = wait_ready(child, root, log)
        shape = engine_shape(project)
        assert shape["mounts"] == sorted([*plain["mounts"], slack_alarms.TARGET])
        assert shape["ports"] == plain["ports"] and shape["listening"] == plain["listening"]
        assert shape["processes"] == sorted([*plain["processes"], "slack"])
        wrong_token(child, slack, messages, root)
        confidential(host, tasks, project)

        slack.token(TOKEN)
        project, token = replace(child, cluster, root, project, token, 0)
        posts = slack.wait(lambda rows: any(row["kind"] == "digest" for row in rows), 330, child)
        assert [row["kind"] for row in posts].count("digest") == 1
        print("The replacement read the corrected token and delivered last week's digest once")
        # The gap of the replacement itself can open incidents. Let them close first.
        slack.wait(lambda rows: not open_incidents(cluster) and all(
            told[-1] == "recovered" for told in actions(rows).values()), 420, child)
        incident(child, cluster, slack, root)
        confidential(host, tasks, project)

        closed = actions(slack.posts())
        project, token = replace(child, cluster, root, project, token, 1)
        with without_readings(cluster):
            rows = slack.wait(lambda rows: set(actions(rows)) - set(closed), 300, child)
        assert {key: told for key, told in actions(rows).items() if key in closed} == closed
        assert [row["kind"] for row in rows].count("digest") == 1
        print("After a second replacement a new incident arrived. No closed incident was repeated.")


def check_clock():
    now = time.gmtime()
    if (now.tm_wday, now.tm_hour) >= (6, 22) or (now.tm_wday == 0 and now.tm_hour < 9):
        print("Watch sends last week's digest from Monday 09:00 UTC. Run this later.")
        raise AssertionError


def exercise(work, host, tasks, install, node_trust, supervise, wait_ready):
    ca = work / "ca"
    node_trust(host, ca)
    one, two = json.loads((work / "approved.json").read_bytes())
    original = install(work, host, one, 1, 1)
    candidate = install(work, host, two, 2, 2)
    (host / "limits.json").write_text(json.dumps(
        {name: {"cpus": 2, "memoryMiB": 2048} for name in original.images}))
    with database.provision(host, original.directory, ca) as (dsn, cluster), routes.issuer(host, ca, dsn):
        fixtures.prepare(host, ca)
        task = tasks / "initial"
        with supervise(host, original.directory, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, original.images, task, 1, host / "engine", False)
            sampling.bootstrap(host, original.directory, project, task, writer)
            plain = engine_shape(project)
        scenario(host, tasks, candidate, one, cluster, supervise, wait_ready, plain)
