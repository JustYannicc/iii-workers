"""A made-up Claude with two accounts, what a member asks of it, and what the pool says of them. Everything is made up."""
import json
import re
from pathlib import Path
import subprocess
import time

import chosen
import gateway_cases
import inside_calls
import observe
import sampling

OPUS, FABLE = "claude-opus-5-6", "claude-fable-5-2"
FIRST, SECOND = SLOTS = ("a1", "a2")
CHAT = "c1"
ALL = ["five_hour", "seven_day", "seven_day_fable"]
MINUTE, HOUR = 60_000, 3_600_000
KINDS = ("page-answered", "page-refused", "empty", "paid", "refused", "renewed", "served")


class HarnessFault(Exception):
    """This script did something wrong. It says nothing about the pool."""


def ahead(minutes):
    """That long from now, on a whole minute as Claude's own dates are."""
    return (int(time.time()) // 60 + minutes) * MINUTE


class Provider:
    """What the made-up Claude says, in one file that it reads for every answer, and what it saw."""

    def __init__(self, state):
        self.state, self.round = state, 0
        self.words = {"lifetime": chosen.LIFETIME, "cost": 0.05, "hold": [300, 2800], "holdFable": [300, 2800],
                      "page": {"hour": 1, "refuse": False, "perHour": 30}, "accounts": {},
                      "chat": {"sessionEnd": ahead(290), "weekEnd": ahead(5 * 1440)}}

    def write(self):
        fresh = self.state / "claude.json.new"
        fresh.write_text(json.dumps(self.words))
        fresh.chmod(0o444)
        fresh.rename(self.state / "claude.json")

    def all(self, **words):
        self.words.update(words)
        self.write()

    def figures(self, slot, *, session=10, week=10, fable=10, session_ends=240, week_ends=72 * 60, seat=False, **words):
        """New figures, in percent used and minutes to the end. A seat has no common week unless one is given."""
        self.round += 1
        self.words["accounts"][slot] = {
            "extra": False, "moves": False, "fields": {}, "refuse": None, **words, "round": self.round, "seat": seat,
            "session": session, "sessionEnd": ahead(session_ends), "week": week, "weekEnd": ahead(week_ends), "fable": fable}
        self.write()

    def seat(self, slot, **words):
        self.figures(slot, **{"week": None, "seat": True, **words})

    def move(self, slot, **figures):
        """Other shares, the same ends."""
        assert figures.keys() <= {"session", "week", "fable"}
        self.round += 1
        self.words["accounts"][slot].update(figures, round=self.round)
        self.write()

    def change(self, slot, **words):
        """Everything but the figures: extra, moves, fields, refuse."""
        assert words.keys() <= {"extra", "moves", "fields", "refuse"}
        self.words["accounts"][slot].update(words)
        self.write()

    def refuse(self, slot, after, *, family=None, headers=None):
        """Every request gets a 429 with this wait or without any, whatever the page shows."""
        self.change(slot, refuse={"family": family, "after": after, "headers": headers or {}})

    def accept(self, slot):
        self.change(slot, refuse=None)

    def page(self, *, refuse):
        self.words["page"]["refuse"] = refuse
        self.write()

    def new_hour(self):
        """As if nobody had asked the page for an hour. Without that a second visit to the release before would meet its limit."""
        self.words["page"]["hour"] += 1
        self.write()

    def end_of(self, slot, which):
        return self.words["accounts"][slot][which + "End"]

    def count(self, kind, slot):
        path = self.state / f"{kind}-{slot}"
        return path.stat().st_size if path.exists() else 0

    def seen(self, kind, slots=SLOTS):
        return {slot: self.count(kind, slot) for slot in slots}

    def ended(self, slot):
        """How many of its sessions have ended by themselves."""
        try:
            return json.loads((self.state / f"figures-{slot}.json").read_text()).get("ended", 0)
        except FileNotFoundError:
            return 0

    def most_at_once(self):
        path = self.state / "most-at-once"
        return int(path.read_text()) if path.exists() else 0

    def sound(self):
        """The made-up Claude itself never stumbled, and nobody paid."""
        fault = self.state / "made-up-fault"
        if fault.exists():
            print("HARNESS FAULT: the made-up provider stumbled", fault.read_text().split()[:5], flush=True)
            raise HarnessFault
        assert self.seen("paid") == {slot: 0 for slot in SLOTS}, "Somebody paid"


def ask(provider, key, model, *, pace=1.2):
    """One request: its status, its waiting time, and what each account was asked and served for it."""
    asked, served = provider.seen("asked"), provider.seen("served")
    body = json.dumps({"model": model, "max_tokens": 32, "stream": True,
                       "messages": [{"role": "user", "content": "hello"}]}).encode()
    headers = {**gateway_cases.headers(key), "anthropic-version": "2023-06-01"}
    status, fields, reply = inside_calls.request("/v1/messages", body, headers)
    assert (status == 200) == (b"message_stop" in reply)
    now, done = provider.seen("asked"), provider.seen("served")
    # The made-up policy allows 60 requests a minute where a job does not raise it.
    time.sleep(pace)
    # Only the fixed words of an error, never its text.
    code = sorted({word.decode() for word in re.findall(rb'"(?:code|type)"\s*:\s*"([a-z_]{1,40})"', reply)}) if status != 200 else []
    return {"status": status, "wait": dict(fields).get("retry-after"), "code": code,
            "asked": {slot: now[slot] - asked[slot] for slot in SLOTS},
            "served": {slot: done[slot] - served[slot] for slot in SLOTS}}


def many(provider, key, model, number, name, *, pace=1.2):
    rows = [ask(provider, key, model, pace=pace) for _ in range(number)]
    total = lambda kind: {slot: sum(row[kind][slot] for row in rows) for slot in SLOTS}
    result = {"statuses": sorted({row["status"] for row in rows}), "asked": total("asked"), "served": total("served")}
    codes = sorted({(row["status"], row["wait"], *row["code"]) for row in rows if row["status"] != 200}, key=str)
    print("REQUESTS", name, "|", number, "for", model, "|", json.dumps(result), *(["| refused with", codes[:4]] if codes else []), flush=True)
    return result


def until(provider, key, model, done, name, *, seconds, always=True, pace=1.2):
    """Ask until this happens. While another account is free, every request on the way has to be served."""
    began, statuses = time.monotonic(), []
    while True:
        row = ask(provider, key, model, pace=pace)
        statuses.append(row["status"])
        if done(row):
            break
        assert time.monotonic() - began < seconds, name + ": never happened"
    print("AFTER seconds", round(time.monotonic() - began), "-", name, "| statuses", sorted(set(statuses)), flush=True)
    assert not always or set(statuses) == {200}, name + ": somebody was refused"
    return row


def resting(cluster):
    """How many seconds each account still rests after a refusal, from the pool's own state."""
    row = cluster.admin("SELECT coalesce(body::jsonb->'cooldowns', '[]'::jsonb) FROM public.gateway_route_state WHERE pool='proof';",
                        db="managed")
    now = time.time() * 1000
    return {entry["account"]: round((entry["retryAt"] - now) / 1000) for entry in json.loads(row) if entry["retryAt"] > now}


def booked(cluster, slot):
    """What the pool has booked for each request that runs on this account now, by limit, in basis points of that limit. Before it
    has learned what requests take that is 100 each."""
    row = cluster.admin("SELECT coalesce(body::jsonb->'active', '[]'::jsonb) FROM public.gateway_route_state WHERE pool='proof';",
                        db="managed")
    found = {}
    for hold in json.loads(row):
        if hold["account"] == slot:
            for part in hold["estimates"]:
                found.setdefault(part["bucket"].rsplit("-", 1)[1], []).append(part["amount"])
    return found


def awake(cluster, slot, seconds):
    """A rest from an earlier step outlives a restart of the pool, so wait for its end."""
    end = time.monotonic() + seconds
    while slot in (left := resting(cluster)):
        assert time.monotonic() < end, f"The account goes on resting for {left[slot]} seconds"
        time.sleep(2)


def report(release, task):
    """The operator report, by the fields this release has."""
    found = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                           cwd=release, capture_output=True, timeout=10, check=False)
    said = json.loads(found.stdout)
    left, shape = said.get("leftOut") or {}, said.get("usageShape") or {}
    return {"withoutWeek": left.get("withoutWeek"), "leftOut": left.get("accounts"), "unserved": left.get("unserved"),
            "accountsOut": said.get("accountsOut"), "usagePages": said.get("usagePages"),
            "checked": shape.get("checked"), "codes": shape.get("codes"), "missed": said.get("missedInventory")}


def reported(release, task, done, name, *, seconds=150):
    end = time.monotonic() + seconds
    while not done(found := report(release, task)) and time.monotonic() < end:
        time.sleep(3)
    print("REPORT", name, "|", json.dumps(found), flush=True)
    assert done(found), name + ": the operator report is wrong"
    return found


def inside_writer(project, more, *, check):
    writer = observe.processes(project)["pools"]["Id"]
    source = Path(__file__).with_name("snapshot.py").read_text().split('if __name__ == "__main__":')[0] + more
    return subprocess.run(["docker", "exec", "-i", writer, "python3", "-IBS", "-"], input=source.encode(),
                          capture_output=True, check=check, timeout=20)


def windows(project):
    """The proxy's own passive answer: which limits each account shows."""
    return json.loads(inside_writer(project, """
rows = (fetch() or {"inventory": []})["inventory"]
print(json.dumps({r["account"]: [r["healthy"], sorted({w["bucket"].rsplit("-", 1)[1] for w in r["windows"]})] for r in rows}))
""", check=True).stdout)


def show(project, wanted, name, *, seconds=120):
    """Until the proxy shows exactly these accounts with these limits. Right after a start it may have no answer yet."""
    end = time.monotonic() + seconds
    while (found := windows(project)) != wanted and time.monotonic() < end:
        time.sleep(3)
    print("ACCOUNTS", name, "|", json.dumps(found), flush=True)
    assert found == wanted, name + ": an account is gone, not read, or read with other limits"


def shown(project):
    """What the proxy's own passive answer says of each account now: its state, how old that is, and every limit with
    what is left in points and the minutes to its end."""
    found = inside_writer(project, """
now = time.time() * 1000
found = fetch() or {"inventory": [], "capabilities": []}
rows = {r["account"]: r for r in found["inventory"]}
print(json.dumps({c["account"]: [c["status"], round((now - c["observedAt"]) / 1000), rows.get(c["account"], {}).get("healthy"),
    {w["bucket"].rsplit("-", 1)[1]: [w["remaining"], None if w["resetAt"] is None else round((w["resetAt"] - now) / 60000)]
     for w in rows.get(c["account"], {}).get("windows", [])}] for c in found["capabilities"]}))
""", check=False)
    return json.loads(found.stdout) if found.returncode == 0 else "no answer"


def configure(host, *, models=(OPUS, FABLE), streams=2, person=None):
    """Both slots are Claude subscriptions. The third record in the vault is in no list yet."""
    path = host / "inputs/accounts.json"
    accounts = json.loads(path.read_bytes())
    for account in accounts:
        account.update(provider="claude", maxStreams=streams, models=[
            {"model": model, "aliases": [], "restriction": None} for model in models])
    path.write_text(json.dumps(accounts, separators=(",", ":")) + "\n")
    hosts(host, ["api.anthropic.com", "platform.claude.com"])
    if person is not None:
        path = host / "inputs/access.json"
        access = json.loads(path.read_bytes())
        access["policy"].update(maxConcurrent=person, staticPerMinute=600)
        path.write_text(json.dumps(access, separators=(",", ":")))


def hosts(host, names):
    path = host / "inputs/egress.json"
    egress = json.loads(path.read_bytes())
    egress["hosts"] = names
    path.write_text(json.dumps(egress, separators=(",", ":")) + "\n")


def declare(host, release, project, wanted):
    """The packaged draft, looked at and put in place. `wanted` is the limits it has to name for each account."""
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
    draft = inputs / "draft.json"
    subprocess.run([*command, "--output", draft], cwd=release, capture_output=True, check=True, timeout=60)
    accounts = json.loads(draft.read_bytes())["accounts"]
    found = {row["account"]: sorted(row.get("claudeWindows", [])) for row in accounts}
    print("DRAFT", json.dumps(found), flush=True)
    assert found == wanted, "The draft names other limits"
    draft.rename(inputs / "expected-inventory.json")
    login = host / "provision/sampler.dsn"
    if login.exists():
        login.rename(inputs / "sampler.dsn")
