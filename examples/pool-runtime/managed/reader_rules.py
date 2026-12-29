"""Decide what the outside reader says. No message holds anything but these sentences."""
from collections import Counter
from dataclasses import dataclass, field
import time

from managed import host_schema

GUIDE = "Follow \"Restart by hand after a crash\" in the supervisor guide."
WAIT = "If all of that is in order, see \"Wait for something outside the pool\" in the supervisor guide."
REPAIR = "The steps are in \"Wait for the usage records\" in the supervisor guide."
SENTENCES = {
    # The pool as a whole. Only one of these can be open.
    "blocked": "The pool is down and waits for a person. " + GUIDE,
    "exhausted": "The pool is down and has stopped trying to replace itself. " + GUIDE,
    "silent": ("The pool's supervisor has stopped reporting. The pool may still answer, "
               "but nothing supervises it. " + GUIDE),
    "unreadable": "The pool's host records cannot be read. Check the host. Nothing here can confirm the pool's state.",
    "rebooted": "The host restarted and the pool is not running. Nothing starts it by itself. " + GUIDE,
    "waiting": "The pool has not been serving for several minutes. Its supervisor is still working on it.",
    "office_route": ("The pool waits for the office route and refuses requests. It serves again by itself. Leave it "
                     "running: a new start needs the route too. Check the office line, then this host's own "
                     "connection, then that the route's Tailscale node is signed in. " + WAIT),
    "address_check": ("The pool waits for its address check, which gets no answer in time, and refuses requests. It "
                      "serves again by itself. Leave it running: a new start needs the answer too. Check the office "
                      "line, then this host's own connection, then the check page, then that the route's Tailscale "
                      "node is signed in. " + WAIT),
    "secret_store": ("The pool waits for its secret store and refuses requests. It serves again by itself, usually "
                     "within five minutes of the store's return. After a request limit it can take an hour or more. Leave it "
                     "running: a new start needs the store too. See \"secretStore\" in the operator report for what is "
                     "wrong. Check the store's own status and its request limit, then the pool's token and its access "
                     "to the vault. " + WAIT),
    "secret_store_unclear": (
        "The pool waits for its secret store and refuses requests. The store answered in a way that this release "
        "does not understand, most likely a refusal. A proxy or a portal on the way can answer like that too. Leave "
        "the pool running: it serves again by itself once the store lets it in. Check the pool's token and its access "
        "to the vault, then ask whoever looks after this release. " + WAIT),
    "secret_store_unclear_limited": (
        "The pool waits for its secret store and refuses requests. The store first answered in a way that this release "
        "does not understand, most likely a refusal, and is over its request limit now. Until the limit ends nobody can "
        "tell whether the pool still has access, so it can take that long: with 1Password up to an hour, or up to 24 "
        "hours for the daily limit. Leave the pool running: it asks again by itself then. If you can, check the pool's "
        "token and its access to the vault at the store meanwhile. " + WAIT),
    "usage_database": (
        "The pool refuses requests, because its database does not let it keep usage records. What it recorded is kept. "
        "Leave it running: it serves again by itself once the database lets it, mostly within seconds, sometimes only "
        "after up to 16 minutes. Delete nothing. Whoever runs the database can repair this: something may lock the "
        "pool's tables, its login may lack a right, or the disk may be full. Until then a restart does not help. If the "
        "database shows none of that and the pool is still closed after 16 minutes, one restart by hand can. " + REPAIR),
    "usage_record": (
        "The pool refuses requests, because one of its usage records cannot be delivered. What it recorded is kept. "
        "Leave it running: a restart does not help, since a new writer meets the same record. Delete nothing: there is "
        "no safe repair by hand. Ask whoever looks after this release, and say whether anybody changed or restored the "
        "database. " + REPAIR),
    "usage_quarter": (
        "The pool refuses requests, because its database and its writer disagree about a quarter hour of usage records "
        "that has to be closed. What it recorded is kept. Leave it running and do not restart it: a new writer may not start at all. "
        "Delete nothing: there is no safe repair by hand. Ask whoever looks after this release, and say whether anybody "
        "changed or restored the database. " + REPAIR),
    # A serving pool that needs attention.
    "losing": ("The pool keeps losing one of its own workers. It refuses requests for seconds each time and serves "
               "again by itself. The host history names the worker."),
    "watch_silent": "Watch has not reported for 120 seconds. Capacity alarms may be missing.",
    "unhealthy": ("Watch reports that the pool needs attention. See \"accountsOut\" in the operator report first, "
                  "\"usagePages\" and \"answers\" too, then capacity and quota readings."),
    "undelivered": "Watch could not deliver a notice. Check its destination.",
    "writer_silent": "The pool's writer has not updated its health files for 90 seconds.",
    "audit": "Delivery of administrative records is delayed or cannot be confirmed.",
    "usage": "Some usage records expired before they were confirmed. Never replay them.",
    "renewal": ("The sign-in of an account could not be renewed, and its access ends within 15 minutes or has ended. "
                "The pool keeps trying by itself. See \"renewals\" in the operator report for the reason."),
    # Not faults, so they never hold back an all-clear. Each is said once, whatever restarts.
    "account": ("The pool leaves out an account, because use beyond its plan would be paid. Nothing is spent. It can "
                "stay out for weeks and is not said again. See \"leftOut\" in the operator report for which one and "
                "what to do."),
    "account_back": "An account that was left out because of paid use is used again, as far as its plan goes.",
    "unserved_claude": ("Nobody can use Claude now. None of its accounts serves, and at least one is left out because "
                        "use beyond its plan would be paid. See \"leftOut\" in the operator report for what to do."),
    "unserved_codex": ("Nobody can use Codex now. None of its accounts serves, and at least one is left out because "
                       "use beyond its plan would be paid. See \"leftOut\" in the operator report for what to do."),
    "unserved_claude_back": "An account serves Claude again.",
    "unserved_codex_back": "An account serves Codex again.",
    "page": ("An account's usage page has given no complete answer for six hours. A Claude account serves on by what Claude's "
             "answers say. A ChatGPT account does so for a day at most, and only if \"answers\" in the operator report "
             "calls it proven. Until the page answers, nobody sees that an owner uses an account outside the pool, changes "
             "its plan or allows paid use while the pool does not use it. This is not said again. See "
             "\"usagePages\" and \"answers\" in the operator report for which ones."),
    "page_back": "The usage pages answer again for every account.",
    "gateway": "The supervised Gateway is not available. The pool behind it still runs.",
    "unrecorded": "The supervisor could not write its record. Automatic replacement is off for this run.",
    "unfound": "The health folders of this run cannot be found. Watch and the writer are not being checked.",
    # Good news.
    "recovered": "The pool replaced itself after a fault and is serving again. Requests in flight may have ended early.",
    "cleared": "The pool is serving and the reported problems have cleared.",
}
HOST_MS = 30_000
WATCH_MS = 120_000
WRITER_MS = 90_000
RENEWAL_MS = 900_000
# A writer that read its accounts and wrote no such list for so long is one from before it.
UNLISTED_MS = 900_000
# Reasons of an account that is already out.
GONE = ("lost", "unconfirmed")
FRONT_MS = 60_000
# How long a serving pool must stay free of problems before we say so.
SETTLE_MS = 180_000
# The supervisor needs a moment to notice a dead service. Without this a crash
# would be reported by its side effects first and then again as a block.
HOLD_MS = 15_000
# The supervisor records the wait after 20 seconds. Say it after a minute, then remind.
AWAY = host_schema.WAITS.keys()
REMIND_FIRST_MS = 3_600_000
REMIND_MS = 86_400_000
# One crash is over in seconds. The same worker missing this often within an hour needs a person.
LOSSES = 3
LOSSES_MS = 3_600_000
HOLDS = {
    "office_route": 40_000, "address_check": 40_000,
    "blocked": 0, "exhausted": 0,
    "silent": 30_000, "unreadable": 30_000, "unfound": 30_000,
    # A service manager may be about to start the pool again.
    "rebooted": 120_000,
    # One failed reading is normal during a tolerated database pause.
    "audit": 45_000, "undelivered": 45_000, "gateway": 45_000,
    # Two inventories in a row. A failed read must not pass for a provider without any account that serves.
    "account": 90_000, "unserved_claude": 240_000, "unserved_codex": 240_000,
}
# What the writer says of accounts out because of paid use, and of silent usage pages. One look without an answer starts no hold anew.
LEFT_OUT = ("account", "unserved_claude", "unserved_codex", "page")
# How long a usage page may be silent before somebody hears of it.
PAGE_MS = 21_600_000
UNKNOWN_MS = 120_000
# Longer than a verified replacement, and than every startup wait together.
REPLACE_MS = 360_000
START_MS = 1_200_000
SLEPT_MS = 60_000


@dataclass(frozen=True)
class View:
    run: int | None = None
    recovered: int | None = None
    beat: int | None = None
    down: str | None = None
    service: str | None = None
    hold: int | None = None
    since: str | None = None
    # What the secret store it waits for did: "_unclear" when its worker did not understand the answer,
    # "_unclear_limited" when it is over its request limit since.
    store: str = ""
    ready: int | None = None
    # False while Watch's first readings after a start cannot show a problem yet.
    judged: bool = False
    problems: frozenset = field(default_factory=frozenset)
    # What is left out because of paid use, by name and position, or None while nobody can say.
    left: frozenset | None = None
    # Which of them would be over for sure.
    back: frozenset = field(default_factory=frozenset)


def ready_at(snapshot):
    """When this launch became ready, or None while the supervisor does anything else."""
    ready = None
    for row in reversed([row for row in snapshot["history"] if row["state"] == "stage"]):
        if row["cause"] != "task_ready":
            break
        # A pause of seconds ends with another such row. Watch and the writer kept reporting through it.
        ready = row["at"]
    return ready


def host(control, snapshot, now):
    """Judge the pool as a whole. The control record decides, the snapshot explains."""
    run, state = control["runSequence"], control["state"]
    if snapshot is not None and snapshot["runSequence"] != run:
        snapshot = None
    known = {"run": run, "recovered": control["recovered"]}
    if state == "stopped":
        return View(**known)
    if state == "blocked":
        history = snapshot["history"] if snapshot else []
        decisions = [row["state"] for row in history if row["state"].startswith("restart_")]
        service = None
        for row in history:
            if row["launchOrdinal"] != control["launchOrdinal"]:
                continue
            if row["cause"] == "task_ready":
                # The pool served again, so what failed before is not what ended it.
                service = None
            # A command that failed names whom it asked, and a look that closed the pool only
            # what it saw first. Neither says who is at fault.
            elif (row["state"] == "failure" and row["cause"] != "command_failed"
                  and tuple(row[part] for part in ("state", "cause", "stage", "service")) not in host_schema.CLOSINGS):
                service = service or row["service"]
        return View(**known, service=service,
                    down="exhausted" if decisions[-1:] == ["restart_exhausted"] else "blocked")
    if (snapshot is None or snapshot["lifecycle"] != "active"
            or not -5_000 <= now - snapshot["checkedAt"] <= HOST_MS):
        return View(**known, down="silent")
    known["beat"] = snapshot["checkedAt"]
    ready = ready_at(snapshot)
    if ready is None:
        names = {key: name for name, key in host_schema.WAITS.items()}
        name = since = None
        # The cause can change during one wait. It is as old as its first row.
        for row in reversed([row for row in snapshot["history"] if row["state"] == "stage"]):
            found = names.get(tuple(row[part] for part in ("state", "cause", "stage", "service")))
            if found is None:
                break
            name, since = name or found, row["at"]
        if name:
            return View(**known, down=name, since=time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(since / 1000)))
        served = any(row["cause"] == "task_ready" for row in snapshot["history"])
        return View(**known, down="waiting", hold=REPLACE_MS if served else START_MS)
    return View(**known, ready=ready)


def losing(snapshot, now):
    """Whether one and the same worker was missing often enough within the hour."""
    lost = Counter(host_schema.MISSING.get(tuple(row[part] for part in ("state", "cause", "stage", "service")))
                   for row in snapshot["history"] if now - row["at"] <= LOSSES_MS)
    return any(name and count >= LOSSES for name, count in lost.items())


def gateway_down(front, snapshot, now, since):
    expected = tuple(snapshot[key] for key in ("runSequence", "launchOrdinal", "generation"))
    try:
        found = tuple(front[key] for key in ("runSequence", "launchOrdinal", "generation"))
        last = front["history"][-1]
        phase, at = last["phase"], last["at"]
        alarmed = front["firstAlarm"] is not None and front["available"] is not True
    except (TypeError, KeyError, IndexError):
        found = None
    if found != expected:
        return now - since > WATCH_MS
    return phase in ("retired", "blocked") or alarmed or now - max(at, since) > FRONT_MS


class Rules:
    """Turn views into messages. Only `state` has to survive a restart of the reader."""

    def __init__(self, state=None, out=None):
        # `boot` is the host boot in which a supervisor was last seen at work,
        # `down` the outages already said and `reported` what still needs a "cleared".
        self.state = state or {"version": 1, "recovered": None, "down": [], "open": [],
                               "reported": "", "boot": None, "queue": [], "remind": None}
        # What was said of accounts out because of paid use. No restart ends it.
        self.out = out or []
        self.answered = None
        # Whether the limit in the present wait was said. A new reader says it once more.
        self.limited = False
        self.looked = self.began = self.up = None
        self.awake = 0
        self.seen = {}
        self.absent = {}

    def look(self, now):
        # Records after a clock correction are older than the start we noted.
        if self.began is None or now < self.looked:
            self.began = now
        # After the host slept every file is old. Give its owners time to write.
        if self.looked is not None and not 0 <= now - self.looked <= SLEPT_MS:
            self.awake = now
            self.up = None
            self.seen.clear()
            self.absent.clear()
        self.looked = now

    def carry(self):
        """Start over for the next run, except for an account that was reported: it can be out for longer."""
        self.state["open"] = [name for name in self.state["open"] if name == "renewal"]

    def still_reported(self):
        """The new run names such an account too, so the report from before is owed its all-clear."""
        self.state["reported"] = self.state["reported"] or "problem"

    def held(self, names, now, hold=None):
        for name in self.seen.keys() - names:
            del self.seen[name]
        return [name for name in sorted(names)
                if now - self.seen.setdefault(name, now) >= (HOLDS.get(name.split()[0], HOLD_MS) if hold is None else hold)]

    def step(self, view, now, boot):
        state, said = self.state, []

        def say(name):
            self.limited = self.limited or name == "secret_store" and view.store == "_unclear_limited"
            text = SENTENCES[name + view.store if name == "secret_store" else name]
            if view.service and name in ("blocked", "exhausted"):
                text += f" First fault: {view.service}."
            if view.since:
                text += f" Waiting since {view.since}."
            said.append(text)

        down = view.down
        if view.beat is not None:
            # A record from just before a quick reboot is still young.
            if view.beat > self.began:
                state["boot"] = boot
        elif down in ("blocked", "exhausted"):
            # That run is over. A reboot cannot end it a second time.
            state["boot"] = None
        elif view.run is not None and down in (None, "silent"):
            if state["boot"] not in (None, boot):
                down = "rebooted"
            elif down is None:
                state["boot"] = None
        if view.recovered is not None:
            if state["recovered"] is not None and view.recovered > state["recovered"]:
                say("recovered")
                if [name for name, _ in state["down"]] == ["waiting"]:
                    state["reported"] = "problem" if state["open"] else ""
                # We just said that it serves again. Whatever follows is new.
                state["down"] = []
                self.seen.clear()
            state["recovered"] = view.recovered
        # Judge an outage by itself. Any other open problem would otherwise
        # keep it on record and hide the next one.
        self.up = None if down is not None else self.up or now
        if self.up is not None and now - self.up >= SETTLE_MS:
            state["down"] = []
        if not any(name in AWAY for name, _ in state["down"]):
            state["remind"] = None
            self.limited = False
        if down is not None:
            self.absent.clear()
            outage = [down, state["boot"] if down == "rebooted" else view.run]
            # A wait for the outside is one outage whatever its cause. Usage records are another
            # person's work, so each of theirs is said too. All share one hold, or a pool whose causes
            # take turns would stay silent. If a wait goes on after another outage was said, it is said again.
            alike = host_schema.OUTSIDE if down in host_schema.OUTSIDE else {down}
            held = self.held({"office_route" if down in AWAY else down}, now, view.hold)
            before = state["down"]
            if down in AWAY and not all(name in AWAY and run == view.run for name, run in before[-1:]):
                before = []
            known = any(name in alike for name, _ in before) if down in AWAY else outage in before
            if held and known and down in AWAY and now >= (state["remind"] or now):
                say(down)
                state["remind"] = now + REMIND_MS
            elif held and known and view.store == "_unclear_limited" and not self.limited:
                # The same outage, but now nobody can do anything until the limit ends.
                say(down)
            elif held and not known:
                self.limited = self.limited and down in host_schema.RECORDS
                say(down)
                state["remind"] = now + REMIND_FIRST_MS if down in AWAY else None
                # "waiting" says that the supervisor is back, so it can be lost again.
                state["down"] = [outage] if down == "waiting" else [*before, outage]
                state["reported"] = "outage"
                if down in ("blocked", "exhausted", "rebooted"):
                    self.carry()
        elif view.ready is None:
            # A clean stop. What was wrong with the last run no longer matters,
            # but a reported outage stays open until the pool serves again. An
            # account may still be out, which the next run has to say itself: a
            # release from before this one forgets it.
            self.seen.clear()
            self.absent.clear()
            self.carry()
            if state["reported"] == "problem":
                state["reported"] = ""
        else:
            self.serving(view, now, say)
        return said

    def serving(self, view, now, say):
        state = self.state
        left, known = view.left, view.left is not None
        if known:
            self.answered = now
        recent = self.answered is not None and now - self.answered <= UNKNOWN_MS
        if recent and not known:
            left = {name for name in self.seen if name.split()[0] in LEFT_OUT}
        held = self.held(view.problems | (left or frozenset()), now)
        out = [name for name in held if known and name not in view.problems and name not in self.out]
        for sentence in dict.fromkeys(name.split()[0] for name in out):
            say(sentence)
        ended = {name for name in self.out
                 if name in view.back and now - self.absent.setdefault(name, now) >= SETTLE_MS}
        if known or not recent:
            for name in set(self.out) - view.back:
                self.absent.pop(name, None)
        for sentence in dict.fromkeys(name.split()[0] for name in sorted(ended)):
            say(sentence + "_back")
        self.out = [name for name in self.out if name not in ended] + out
        for name in held:
            if name in view.problems and name not in state["open"]:
                say(name)
                state["open"].append(name)
                state["reported"] = state["reported"] or "problem"
        for name in ("pool", *state["open"]):
            present = view.problems if name == "pool" else {name} & view.problems
            if present:
                self.absent.pop(name, None)
            else:
                self.absent.setdefault(name, now)
        gone = {name for name, since in self.absent.items() if now - since >= SETTLE_MS
                and (view.judged or name not in ("pool", "unhealthy"))}
        state["open"] = [name for name in state["open"] if name not in gone]
        if state["reported"] and "pool" in gone:
            state["reported"] = ""
            say("cleared")
