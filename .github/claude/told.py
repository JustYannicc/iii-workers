"""Every message of a run, from Watch to a made-up Slack and from the outside reader, with its time. Each one is expected or it is false."""
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import threading
import time

import members
import slack_delivery
from managed import reader_rules

# Two checks of Watch, the reader's hold and the sender.
TOLD = 330
DELIVERY = Path("workers/watch/src/delivery.ts")


def stale_words(source):
    """What the candidate says when Claude's readings stopped, from its own source. One text for all providers, or one for Claude."""
    found = [text.replace("\\'", "'") for text in re.findall(r"'(Readings stale or unavailable\.(?:[^'\\]|\\.)*)'", source)]
    own = [text for text in found if "usagePages" in text]
    assert len(found) in (1, 2) and len(own) == len(found) - 1, "The source says it in a way nobody here knows"
    return (own or found)[0]


SLACK = (
    # Kind, what it is called when it ends, and how the two sentences go.
    ("readings", r"Readings stale or unavailable\..*", r"Readings current again\."),
    ("heartbeat", r"No current inventory\.", r"Inventory reporting again\."),
    ("nobody", r"Nobody can use claude now\. .*", r"An account serves again\."),
    ("account", r"(?:A slot|Slot \S+) is left out on purpose\. .*", r"(?:A slot|Slot \S+) is used again, as far as its plan goes\."),
    ("disconnected", r"Slot .*disconnected\..*", r"Slot reconnected\."),
    ("exhausted", r"At detection, current or forecast capacity: exhausted or near exhaustion\..*", None),
    ("low", r"At detection, current or forecast capacity: low\..*", None),
    ("capacity", r"(?!)", r"Capacity pressure cleared\."),
)


def slack_kind(line):
    """One word for the first line of a message, or `unknown`."""
    if line.startswith("INFO · Service checks for week starting "):
        return "digest"
    head = re.fullmatch(r"(CRITICAL|WARNING|RECOVERED) · ([a-z]+) · (opened|updated|recovered)\. (.*)", line)
    if not head:
        return "unknown"
    severity, _, action, text = head.groups()
    for kind, active, over in SLACK:
        if action == "recovered" and over and re.fullmatch(over, text):
            return kind + " over"
        if action != "recovered" and re.fullmatch(active, text):
            # The word in the text and the word in front of it have to agree.
            if (severity == "CRITICAL") != (kind in ("readings", "heartbeat", "nobody", "disconnected", "exhausted")):
                return "unknown"
            return kind + (" again" if action == "updated" else "")
    return "unknown"


def outside_kind(line):
    text = re.sub(r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC ", "", line)
    text = re.sub(r" (?:First fault: [a-z]+|Waiting since [0-9: -]+ UTC)\.$", "", text)
    return next((name for name, sentence in reader_rules.SENTENCES.items() if sentence == text), "unknown")


def difference(found, wanted, allowed):
    """What is missing and what is false. `allowed` may come, up to so often. Last week's digest says nothing about this."""
    found = Counter(kind for kind in found if kind != "digest")
    wanted, allowed = Counter(wanted), Counter(allowed)
    return sorted((wanted - found).elements()), sorted((found - wanted - allowed).elements())


def prepare_slack(host):
    path = host / "inputs/watch.json"
    config = json.loads(path.read_bytes())
    config["delivery"] = {
        "functionId": "slack::chat::post-message", "channel": slack_delivery.CHANNEL, "owner": "Operations",
        "signInUrl": "https://example.org/sign-in", "runbookUrl": "https://example.org/runbook",
        "providers": ["claude"],
    }
    path.write_text(json.dumps(config) + "\n")
    slack = slack_delivery.Slack(host)
    slack.folder.mkdir(mode=0o700)
    os.chown(slack.folder, 10001, -1)
    slack.token(slack_delivery.TOKEN)


def at_a_start(rows, starts):
    """Watch looks at second 15 of each minute, the first reading of a pool comes at second 1. So a pool that gets ready between the two
    after two minutes without readings, or for the first time, says "No current inventory" once and takes it back within some
    minutes (workers/watch/src/monitor-sample.ts, `missing`; the same in the release before). Known, and only there: opened within
    a minute around a start, closed within five. Everything else of that kind stays in."""
    kept, open_ = [], False
    for when, kind in rows:
        if kind == "heartbeat" and any(-60 <= when - start <= 60 for start in starts):
            open_, since = True, when
        elif kind == "heartbeat over" and open_ and when - since <= 300:
            open_ = False
        else:
            kept.append(kind)
    return kept + ["heartbeat"] * open_


class Told:
    """Listens from its start to its end, over every pool in between. Without `messages` it only watches for missed inventories."""

    def __init__(self, state, messages=None):
        self.state, self.messages = state, messages
        self.root = self.release = None
        self.began, self.rows, self.health, self.missed = time.monotonic(), [], [], {}
        self.read, self.starts = Counter(), []
        self.lock, self.ending = threading.Lock(), threading.Event()
        self.stale = f"CRITICAL · claude · opened. {stale_words(DELIVERY.read_text())}"
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def serve(self, release, root):
        """This pool from now on."""
        with self.lock:
            self.release, self.root, self.health = release, root, []
            self.starts.append(time.monotonic())

    def add(self, where, lines):
        for line in lines[self.read[where]:]:
            kind = (slack_kind if where == "slack" else outside_kind)(line)
            if where == "slack" and kind == "readings" and line != self.stale:
                kind = "unknown"
            now = time.monotonic()
            self.rows.append((now, where, kind))
            print("TOLD", where, "|", datetime.now(timezone.utc).strftime("%H:%M:%S"), "UTC, minute",
                  round((now - self.began) / 60, 1), "|", kind, "|", line[:420], flush=True)
        self.read[where] = max(self.read[where], len(lines))

    def look(self):
        if self.messages is not None:
            try:
                rows = [json.loads(line) for line in (self.state / "slack.jsonl").read_text().splitlines()]
                self.add("slack", [row["body"]["text"].splitlines()[0] for row in rows if row["body"] and row["allowed"]])
            except (OSError, ValueError):
                pass
            # The first one is the reader's own test message.
            self.add("outside", self.messages.texts()[1:])
        try:
            row = json.loads((self.root / "watch-health/watch.json").read_text())
            if not self.health or self.health[-1][1] != row["checkedAt"]:
                self.health.append((time.monotonic(), row["checkedAt"], row["healthy"], row["deliveryFailed"]))
        except (OSError, ValueError, TypeError, KeyError):
            pass

    def inventories(self):
        """A scheduled inventory that gave nothing, with its reason. It is written down and makes nothing red."""
        if self.root is None:
            return
        try:
            row = members.report(self.release, self.root)["missed"]
        except Exception:
            return
        if row and row["at"] not in self.missed:
            self.missed[row["at"]] = row["reason"]
            at = time.strftime("%H:%M:%S UTC", time.gmtime(row["at"] / 1000))
            print(f"::warning title=Scheduled inventory missed::The scheduled inventory of {at} gave nothing ({row['reason']}).", flush=True)

    def loop(self):
        turn = 0
        while not self.ending.wait(1):
            with self.lock:
                self.look()
            if turn % 20 == 0:
                self.inventories()
            turn += 1

    def since(self, at, where):
        with self.lock:
            return [kind for when, place, kind in self.rows if when >= at and place == where]

    def healthy(self, child, *, seconds=600):
        """Three checks of Watch in a row that find nothing. Its first look after a start knows too little."""
        end = time.monotonic() + seconds
        while True:
            with self.lock:
                rows = self.health[-3:]
            if len(rows) == 3 and all(row[2] and not row[3] for row in rows):
                print("WATCH healthy three times in a row", flush=True)
                return
            assert child.poll() is None and time.monotonic() < end, "Watch never became healthy"
            time.sleep(2)

    def wait(self, name, since, *, slack=(), outside=(), seconds=TOLD, child=None, meanwhile=None):
        """Until all of these have arrived since then."""
        end = time.monotonic() + seconds
        while True:
            missing = {where: difference(self.since(since, where), wanted, ())[0] for where, wanted in (("slack", slack), ("outside", outside))}
            if not any(missing.values()):
                print("HEARD after seconds", round(time.monotonic() - since), "-", name, flush=True)
                return
            if time.monotonic() > end or child is not None and child.poll() is not None:
                print("NOT HEARD in seconds", round(time.monotonic() - since), "-", name, "| missing", json.dumps(missing), flush=True)
                raise AssertionError(name)
            if meanwhile:
                meanwhile()
            else:
                time.sleep(1)

    def exactly(self, name, since, *, slack=(), outside=(), allow=(), allow_outside=()):
        """All messages since then, counted."""
        bad = False
        for where, wanted, allowed in (("slack", slack, allow), ("outside", outside, allow_outside)):
            found = self.since(since, where)
            if where == "slack" and "heartbeat" not in wanted:
                with self.lock:
                    judged = at_a_start([(when, kind) for when, place, kind in self.rows if when >= since and place == where], self.starts)
                if judged != found:
                    print("KNOWN AT A START | No current inventory, taken back", flush=True)
                found = judged
            missing, false = difference(found, wanted, allowed)
            print("COUNTED", where, "|", name, "| minutes", round((time.monotonic() - since) / 60, 1), "|", json.dumps(Counter(found)),
                  "| wanted", json.dumps(Counter(wanted)), "| missing", missing, "| false", false, flush=True)
            for kind in false:
                print("FALSE MESSAGE", where, kind, flush=True)
            bad = bad or missing or false
        assert not bad, name + ": other messages than expected"

    def end(self):
        self.ending.set()
        self.thread.join(timeout=30)
        for where in ("slack", "outside") if self.messages is not None else ():
            print("ALL MESSAGES", where, "|", json.dumps(Counter(kind for _, place, kind in self.rows if place == where)), flush=True)
        print("ALL MISSED INVENTORIES |", json.dumps(sorted(self.missed.values())), flush=True)
