"""What the jobs about an account's life share: switches of the made-up providers, load, answers, journal, reports."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import time

import database
import fixtures
import gateway_cases
import gateway_wire
import inside_calls
import observe
import outputs
import printed
import routes
import sampling
import trace_checks
import verdicts
from build import run
from cases import case, open_front, wait_ready

HERE = Path(__file__).resolve().parent
JOB = json.loads((HERE / "life_job.json").read_bytes())
SLOTS = {row["slot"]: row for row in JOB["slots"]}
MARKS = (b"mu-access-", b"mu-refresh-", b"mu-code-")
NAMED = {"access token": "mu-access-", "refresh token": "mu-refresh-", "sign-in code": "mu-code-"}
# Every key and session a member got here. Only to look for them, never to print them.
ISSUED = []
WINDOWS = {"codex-session": None, "codex-week": ["secondary"],
           "claude-session": ["five_hour", "seven_day"],
           "claude-families": ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"],
           "claude-fable": ["five_hour", "seven_day", "seven_day_fable", "seven_day_opus", "seven_day_sonnet"],
           "claude-week": ["seven_day", "seven_day_opus", "seven_day_sonnet"]}
NAMES = ("session", "week", "five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable")


def pooled():
    return [slot for slot, row in SLOTS.items() if not row.get("outside")]


def only_told(name, look):
    """Something a job only writes down. If it cannot be had, the log says so and the job goes on."""
    try:
        return look()
    except Exception as error:  # noqa: BLE001 - never a judgement
        print("Not to be had, only for the log:", name, type(error).__name__)
        return None


def until(what, seconds, found, *, every=1.0, child=None):
    """Wait for a true answer. A pool that ends meanwhile is a failure at once."""
    end = time.monotonic() + seconds
    while not (answer := found()):
        assert child is None or child.poll() is None, "The pool ended while waiting"
        if time.monotonic() >= end:
            print("Waited in vain for:", what, flush=True)
            raise TimeoutError
        time.sleep(every)
    return answer


# --- the made-up providers

def folder(host):
    return host / "engine/state/life"


def switch(host, name, text):
    """A whole file at once. The provider's user reads it and takes one-time switches away."""
    path = folder(host) / name
    fresh = path.with_name(path.name + ".host")
    fresh.write_text(str(text))
    fresh.chmod(0o444)
    fresh.replace(path)


def unswitch(host, name):
    (folder(host) / name).unlink(missing_ok=True)


def events(host, **wanted):
    path = folder(host) / "events.jsonl"
    rows = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
    return [row for row in rows if all(row.get(key) == value for key, value in wanted.items())]


def grants(host, slot, result="sent"):
    """Renewals and sign-ins of one account that ended this way."""
    return [row for row in events(host, slot=slot, step="end", result=result) if row["kind"] in ("renewal", "sign-in")]


def renewals(host, slot):
    return events(host, slot=slot, kind="renewal", step="start")


def due(host, slot):
    """Second at which the pool may renew this account: half its lifetime, and on a newer release a share later."""
    last = grants(host, slot)[-1]
    return last["at"] / 1000 + last["seconds"] / 2 * spread(slot)


def spread(slot):
    """The proxy's own share per account: FNV-1a over the name (examples/cliproxy/renewals.go)."""
    if not JOB["fixed"]:
        return 1
    value = 0x811C9DC5
    for byte in slot.encode():
        value = (value ^ byte) * 0x01000193 % 2 ** 32
    return 1 + value % 1024 / 1024 / 8


def next_renewal(host, slot, seconds, child):
    """Wait for the next one to start and to end, and return its end."""
    before = len(renewals(host, slot))
    until(f"a renewal of {slot}", seconds, lambda: len(renewals(host, slot)) > before, every=0.2, child=child)
    ends = len(events(host, slot=slot, kind="renewal", step="end"))
    started = len(renewals(host, slot))
    if ends < started:
        until(f"the end of {slot}'s renewal", 60, lambda: len(events(host, slot=slot, kind="renewal", step="end")) >= started,
              every=0.2, child=child)
    return events(host, slot=slot, kind="renewal", step="end")[-1]


def one_at_a_time(host):
    """Never two renewals of one account at once, and never a sign-in the provider has already replaced."""
    rows = events(host)
    odd = [row["kind"] for row in rows if row["kind"] in (
        "reused-refresh", "unknown-refresh", "unknown-access", "expired-access", "unknown-host", "unknown-request",
        "bad-code", "failed-request", "wrong-account")]
    counts = {slot: len(renewals(host, slot)) for slot in pooled()}
    overlaps = sum(bool(row.get("overlap")) for row in rows)
    print("Renewals per account", counts, "overlaps", overlaps, "odd requests", odd)
    verdicts.check(verdicts.exchanges(overlaps, odd))
    sent_once(host)


# --- people and their requests

ADMIN_PAUSE = 11  # Access allows six sign-ins a minute.


def cli(host, *args, expected="ok"):
    """The command's own dispatcher. Returns what the pool answered to it, by path."""
    replies = []

    def forward(path, data, headers):
        reply = inside_calls.request(path, data, headers)
        replies.append((path, reply[0], reply[2]))
        return reply

    time.sleep(ADMIN_PAUSE)
    try:
        gateway_wire.cli(host, forward, list(args), expected=expected)
    except AssertionError:
        if expected == "ok":
            raise
    return replies


def key_of(host):
    """A member's key that lasts. The one that a client fetches by itself ends after 15 minutes."""
    session, = [json.loads(body)["session"] for path, status, body in cli(host, "login")
                if path == "/access/v1/device/poll" and status == 200]
    status, _, body = inside_calls.request(inside_calls.ISSUE, b'{"kind":"static"}', gateway_cases.headers(session))
    assert status == 200
    key = json.loads(body)["key"]
    ISSUED.extend((session, key))
    return key


def account_status(host, slot):
    """What the pool answers to `pools admin status`: the state, and why it is pending if it says so."""
    answers = [json.loads(body) for path, status, body in cli(host, "admin", "status", slot)
               if path.endswith("/sign-in/status") and status == 200]
    return answers[-1]


def account_state(host, slot):
    return account_status(host, slot).get("state")


MARKED = {}  # Every marker this test has sent, with its second. The provider notes each one it reads.


def marker():
    mark = f"mark-{secrets.token_hex(16)}"
    MARKED[mark] = time.time()
    return mark


def body_of(model, stream=True, mark=None):
    text = f"hello {mark or marker()}"
    if model.startswith("claude"):
        return inside_path(model), json.dumps({"model": model, "max_tokens": 32, "stream": stream, "messages": [
            {"role": "user", "content": text}]}).encode()
    return inside_path(model), json.dumps({"model": model, "input": text, "stream": stream}).encode()


def sent_once(host):
    """No provider began the same request twice. One this test didn't send is only told.

    The pool may try another account once after a limit (429) or its own refusal before the send. The made-up provider
    answers neither with a turn, so two turns for one marker are a second send after one that was taken.
    """
    counts, strange = {}, []
    for row in events(host, kind="turn", step="start"):
        if row.get("mark") in MARKED:
            counts[row["mark"]] = counts.get(row["mark"], 0) + 1
        else:
            strange.append((row["slot"], row["model"], row.get("path"), bool(row.get("mark"))))
    twice = [mark for mark, count in counts.items() if count > 1]
    print("Marked requests at a provider", len(counts), "of", len(MARKED), "sent | twice", len(twice), "| not from this test", len(strange), strange[:5],
          "| refused by a provider before it began", len(events(host, kind="refused-turn")))
    for mark in twice[:5]:
        print("  TWICE", [(row["slot"], row["model"], row["step"], row.get("path"), row.get("id"), round(row["at"] / 1000 - MARKED[mark], 3))
                          for row in events(host, kind="turn", mark=mark)], "(seconds from its start)")
    verdicts.check(verdicts.arrivals(len(counts), len(MARKED), len(twice)))


def inside_path(model):
    return "/v1/messages" if model.startswith("claude") else inside_calls.MODEL


def headers(key, model):
    return {**gateway_cases.headers(key), **({"anthropic-version": "2023-06-01"} if model.startswith("claude") else {})}


DONE = (b"response.completed", b"message_stop")
DELTA = (b"response.output_text.delta", b"content_block_delta")


def ask(key, model, mark=None):
    path, body = body_of(model, mark=mark)
    status, public, answer = inside_calls.request(path, body, headers(key, model))
    if status == 200 and not any(mark in answer for mark in DONE):
        status = 0
    return status, dict(public).get("retry-after"), answer


def code_of(status, body):
    """The fixed word of a refusal, never its text."""
    if status == 200:
        return None
    try:
        code = json.loads(body).get("error")
        code = code.get("code") or code.get("type") if isinstance(code, dict) else code
    except (ValueError, AttributeError):
        return "answer"
    return code if isinstance(code, str) and re.fullmatch(r"[a-z_]{1,60}", code) else "other"


def serves(host, key, model, *, seconds=0, child=None):
    """A model that only one account offers says whether that account serves."""
    status = None

    def once():
        nonlocal status
        status, _, _ = ask(key, model)
        return status == 200

    if seconds:
        until(f"an answer from {model}", seconds, once, every=5, child=child)
        return True
    return once()


class Load(threading.Thread):
    """Small requests all the time, for one model after the other. The policy of the test allows them."""

    def __init__(self, key, models):
        super().__init__(daemon=True)
        self.key, self.models, self.rows, self.over = key, models, [], threading.Event()

    def run(self):
        count = 0
        while not self.over.is_set():
            model = self.models[count % len(self.models)]
            count += 1
            started = time.time()
            try:
                status, retry, body = ask(self.key, model)
                code = code_of(status, body)
            except (OSError, HTTPException, AssertionError):
                status, retry, code = -1, None, "no_answer"
            self.rows.append((started, time.time(), model, status, retry, code))
            self.answered(self.rows[-1])
            self.over.wait(max(0, 2.5 - (time.time() - started)))

    def __enter__(self):
        self.start()
        return self

    def __exit__(self, *_):
        self.over.set()
        self.join(timeout=170)

    def gaps(self, since=0):
        """Per model, how long nobody got an answer."""
        found = {}
        for model in self.models:
            longest, begun = 0, None
            for started, ended, _, status, *_ in [row for row in self.rows if row[2] == model and row[0] >= since]:
                if status == 200:
                    longest = max(longest, ended - begun) if begun else longest
                    begun = None
                else:
                    begun = begun or started
            if begun:
                longest = max(longest, time.time() - begun)
            found[model] = round(longest, 1)
        return found

    def answered(self, row):
        """For a load that looks closer after each answer."""

    def report(self, name, *, longest, since=0, allowed=(200, 503), says_when=True):
        rows = [row for row in self.rows if row[0] >= since]
        kinds = {}
        for row in rows:
            kinds[row[3]] = kinds.get(row[3], 0) + 1
        gaps = self.gaps(since)
        print("Load", name, "requests", len(rows), "by status", kinds, "longest gap per model", gaps,
              "slowest answer", round(max(row[1] - row[0] for row in rows), 1), "| longest gap allowed", longest)
        bare = sum(row[3] == 502 or (row[3] == 503 and not row[4]) for row in rows)
        if bare:
            print("NOTE", name, "requests refused with a 502 or without a time to try again:", bare)
        verdicts.check(verdicts.load(kinds, gaps, bare, longest, allowed=allowed, says_when=says_when))


def running_answer(host, key, model, seconds):
    """One long streamed answer. Returns when it began and ended, and whether it ended properly."""
    path, body = body_of(model)
    switch(host, f"slow-{model}", seconds)
    connection = HTTPConnection(inside_calls.HOST, inside_calls.PORT, timeout=90)
    seen, began = b"", None
    try:
        connection.request("POST", path, body, headers(key, model))
        reply = connection.getresponse()
        assert reply.status == 200, "The long answer was refused"
        try:
            while part := reply.read1(65536):
                seen = seen[-200:] + part
                if began is None and any(mark in seen for mark in DELTA):
                    began = time.time()
                    unswitch(host, f"slow-{model}")
        except (OSError, HTTPException):
            pass
    finally:
        unswitch(host, f"slow-{model}")
        connection.close()
    assert began
    return began, time.time(), any(mark in seen for mark in DONE)


# --- the pool's own records

def journal(cluster, *, operation="refresh"):
    """{account: (phase, outcome, reconciled)} of the newest row."""
    rows = cluster.admin(f"""
        SELECT DISTINCT ON (account) account, phase, coalesce(outcome, 'none'), reconciled_at IS NOT NULL
        FROM public.pool_account_audit WHERE pool='proof' AND operation='{operation}' ORDER BY account, started_at DESC;
    """, db="managed").decode().split()
    return {row.split("|")[0]: tuple(row.split("|")[1:]) for row in rows}


def changes(cluster):
    """{account: [(start, end)]} of every renewal the journal has, in seconds. One under way has no end yet."""
    rows = cluster.admin("""
        SELECT account, extract(epoch FROM started_at), coalesce(extract(epoch FROM resolved_at), 'Infinity')
        FROM public.pool_account_audit WHERE pool = 'proof' AND operation = 'refresh' ORDER BY started_at;
    """, db="managed").decode().split()
    spans = {}
    for account, start, end in (row.split("|") for row in rows):
        spans.setdefault(account, []).append((float(start), float(end)))
    return spans


def held(cluster):
    """The query of guides/team.md for held accounts."""
    rows = cluster.admin("""
        SELECT account, phase FROM public.pool_account_audit
        WHERE pool = 'proof' AND reconciled_at IS NULL AND (outcome IS NULL OR outcome = 'uncertain');
    """, db="managed").decode().split()
    return dict(row.split("|") for row in rows)


def writer_report(release, root):
    """What the operator reads. Only its fixed words are printed."""
    result = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--writer-health", root / "pools-health"],
                            cwd=release, capture_output=True, timeout=15)
    value = json.loads(result.stdout)
    short = {"status": value["status"], "inventory": value.get("inventoryEvidence", {}).get("state"),
             "team": value.get("teamAvailability", {}).get("verdict"), "why": value.get("teamAvailability", {}).get("reason"),
             "checked": value.get("usageShape", {}).get("checked"), "codes": value.get("usageShape", {}).get("codes"),
             "store": value.get("secretStore", {}).get("state")}
    if "renewals" in value:
        # Places in the accounts file, never names.
        short["renewals"] = value["renewals"] and [(row["position"], row["reason"]) for row in value["renewals"]]
    return short, {row["code"] for row in value.get("rows", []) if row["current"]}


def lists_lost(release):
    """Whether this release still lists a lost account after a restart (#1729). Before it the list starts empty."""
    return "UNLISTED_MS" in (release / "managed/reader_rules.py").read_text(encoding="utf-8")


def looks_again(release):
    """Whether the writer looks again for a sign-in that the store saved but did not show (#1728)."""
    return "The store confirms the write, and the read that checks it fails" in (
        release / "guides/team.md").read_text(encoding="utf-8")


def listed_report(release, root, seconds=100):
    """A report that knows its accounts without a renewal. For moments it says None: nobody can say."""
    end = time.monotonic() + seconds
    while True:
        short, rows = writer_report(release, root)
        if short.get("renewals") is not None or time.monotonic() >= end:
            return short, rows
        time.sleep(3)


def healthy_report(release, root, providers, *, child=None, seconds=150):
    def good():
        short, _ = writer_report(release, root)
        return short if (short["status"], short["inventory"], short["team"]) == (
            "fresh_snapshot", "available", "Team account observed") and sorted(short["checked"]) == sorted(providers) else None

    found = until("a healthy operator report", seconds, good, every=5, child=child)
    print("Operator report", found)
    assert found["codes"] == []


def slack_texts(host):
    return [line for _, line, _ in slack_lines(host)]


def slack_lines(host):
    """When each message arrived, its first line by the fixed words Watch can use, and the incident it is about."""
    path = host / "engine/state/slack.jsonl"
    if not path.exists():
        return []
    rows = [row for row in map(json.loads, path.read_text().splitlines()) if row["body"] and row["allowed"]]
    lines = [(float(row["ts"]), row["body"]["text"].split("\n")[0],
              (re.search(r"^Incident ([0-9a-f-]{36})$", row["body"]["text"], re.M) or [None, None])[1]) for row in rows]
    known = re.compile(r"(CRITICAL|WARNING|INFO|RECOVERED) · [A-Za-z0-9 ·.,:/_\"'-]{1,400}")
    return [(at, line if known.fullmatch(line) else "a line with unexpected characters", incident)
            for at, line, incident in lines]


def alarms(host, start="CRITICAL", word="disconnected"):
    """Incidents of the messages about lost accounts, or about ones that are back. A repeated one shows twice."""
    return [incident for _, line, incident in slack_lines(host) if line.startswith(start) and word in line]


def told_about(lines, slots):
    """Whether messages cover every lost account. Without a list of names for Watch they name none, and only count."""
    named = {match[1] for line in lines if (match := re.search(r"Slot ([a-z][a-z0-9-]*) disconnected", line))}
    print("Messages about lost accounts", len(lines), "naming", sorted(named) or "none", "lost", sorted(slots))
    return named >= set(slots) if named else len(lines) >= len(slots)


# --- nothing secret anywhere

# How many entries of the engine's log are asked for.
LOG_ENTRIES = 1000
# What the containers of the running pool print, from their start on. They keep no log of their own.
READ = []


def holding(text):
    """Whether it holds a token or a code of the made-up providers."""
    data = text if isinstance(text, bytes) else text.encode()
    return any(mark in data for mark in MARKS)


def files_holding(host, tasks):
    """The names of files outside that hold a token or a code. The pool's own keys and passwords have their files here, so not those."""
    found = []
    for root in (host, tasks, Path("/var/lib/managed-pool")):
        for path in root.rglob("*"):
            if not path.is_file() or path.is_symlink() or "/unpacked-" in str(path) or path.suffix == ".gz":
                continue
            try:
                data = path.read_bytes()
            except FileNotFoundError:
                continue
            if holding(data):
                found.append(path.name)
    return found


def files_inside(engine):
    """The same inside the engine's container, but for the stand-ins, which name the marks in their code."""
    inside = subprocess.run(["docker", "exec", "-i", engine, "grep", "-rlF", "-f", "-", "/opt/pool/project", "/run/pool"],
                            input=b"\n".join(MARKS) + b"\n", capture_output=True, check=False, timeout=60)
    assert inside.returncode in (0, 1, 2)
    return [Path(line).name for line in inside.stdout.decode().splitlines() if "/workers/proof-vault/dist/" not in line]


def dumped(cluster):
    dump = subprocess.run(["runuser", "-u", "postgres", "--", database.PG_BIN / "pg_dump", "-h", cluster.sockets,
                           "-p", str(cluster.port), "-d", "managed"], capture_output=True, check=True, timeout=120).stdout
    assert b"pool_account_audit" in dump
    return dump.decode("utf-8", "replace")


def nothing_secret(host, tasks, project, cluster):
    """Every part is searched to its end and says for itself what it found, whatever the others found. Judged only after that."""
    members, wanted, bad = observe.processes(project), printed.kinds(host, NAMED, ISSUED), []
    engine, said = members["engine"]["Id"], READ[-1].texts()
    control = tasks / "control-of-the-search"
    print("Lines that the containers have printed so far", {name: len(outputs.own_lines(text)) for name, text in sorted(said.items())})

    def part(name, look):
        """`look`: the texts, searched for everything."""
        try:
            texts = look()
            found = printed.count(texts, wanted)
            empty = [where for where, text in texts.items() if not text.strip()]
        except Exception as error:  # noqa: BLE001 - told, and judged below
            print(f"SEARCHED | {name} | NOT TO ITS END, {type(error).__name__}", flush=True)
            bad.append(name)
            return
        printed.tell(name, found)
        print(f"SEARCHED | {name} | {len(texts)} texts, {sum(map(len, texts.values()))} characters, empty {empty} | places with a secret {len(found)}", flush=True)
        if found:
            bad.append(name)

    def names(name, look, expected):
        """`look`: names of files that hold a made-up token or code."""
        try:
            found = look()
        except Exception as error:  # noqa: BLE001 - told, and judged below
            print(f"SEARCHED | {name} | NOT TO ITS END, {type(error).__name__}", flush=True)
            bad.append(name)
            return
        print(f"SEARCHED | {name} | files that hold a made-up token or code", found, "| expected", expected, flush=True)
        if found != expected:
            bad.append(name)

    part("what the containers print", lambda: said)
    part("arguments", lambda: {role: run("docker", "top", row["Id"], "-eo", "pid,args") for role, row in members.items()})
    part("container records", lambda: {role: run("docker", "inspect", row["Id"]) for role, row in members.items()})
    def engine_log():
        given = trace_checks.call(engine, "engine::logs::list", {"limit": LOG_ENTRIES})
        entries = next((value for value in given.values() if isinstance(value, list)), None) if isinstance(given, dict) else given
        # As many as were asked for: there may be older ones that nobody searched.
        print("ENTRIES of the engine's log that were given", "unknown" if entries is None else len(entries), "of at most", LOG_ENTRIES,
              "| only the newest" if entries is not None and len(entries) >= LOG_ENTRIES else "", flush=True)
        return {"engine": json.dumps(given)}

    part("the engine's log", engine_log)
    part("settings", lambda: {"engine": json.dumps(trace_checks.call(engine, "configuration::list", {}))})
    part("the database", lambda: {"dump": dumped(cluster)})
    part("the database's log", lambda: {"log": (cluster.directory / "postgres.log").read_text("utf-8", "replace")})
    names("files inside the engine", lambda: files_inside(engine), [])
    control.write_text("mu-access-control")
    try:
        names("files outside", lambda: files_holding(host, tasks), [control.name])
    finally:
        control.unlink()
    assert printed.sure(wanted), "The search does not find its own control"
    assert not bad, "Not searched to its end, or a secret found: " + ", ".join(bad)
    print("Nothing secret in any part. The control was found.")
    printed.readable(said)


# --- the pool

def plan_of(host, slot):
    path = folder(host) / f"plan-{slot}"
    return path.read_text().strip() if path.exists() else SLOTS[slot]["plan"]


def draft_command(project):
    start = time.time_ns() // 1_000_000
    return sampling.draft_command(project, start, start + 7 * 86_400_000)


def draft(host, release, project, inputs, *, seconds=200):
    """The guide's draft: check, write, and compare it with what the made-up providers offer."""
    command = draft_command(project)
    end = time.monotonic() + seconds
    while True:
        checked = subprocess.run([*command, "--check"], cwd=release, capture_output=True, timeout=60)
        if checked.returncode == 0 and checked.stdout == b"Draft checks passed. No file written.\n":
            break
        assert time.monotonic() < end, "The packaged draft check never passed"
        time.sleep(3)
    path = inputs / "draft.json"
    subprocess.run([*command, "--output", path], cwd=release, capture_output=True, check=True, timeout=60)
    drafted = {row["account"]: row for row in json.loads(path.read_bytes())["accounts"]}
    listed = {row["account"]: row for row in json.loads((inputs / "accounts.json").read_bytes())}
    assert drafted.keys() == listed.keys()
    wrong = []
    for slot, row in drafted.items():
        wanted = WINDOWS[plan_of(host, slot)]
        name = SLOTS[slot]["provider"] + "Windows"
        found = row.get(name)
        # The proxy lists an account's models in any order once a pool has more than twelve of them in all.
        models = [sorted(entry["model"] for entry in source["models"]) for source in (row, listed[slot])]
        right = {"provider": row["provider"] == SLOTS[slot]["provider"], "bucket": row["bucket"] == "proof-" + slot,
                 "models": models[0] == models[1], "limits": (sorted(found) if found else None) == wanted}
        wrong += [f"{slot} {what}" for what, fits in right.items() if not fits]
        print("Drafted", slot, plan_of(host, slot), found or "both Codex limits")
    print("Wrong in the draft", wrong)
    assert not wrong
    return path


def declare(host, release, project, inputs=None):
    inputs = inputs or host / "inputs"
    draft(host, release, project, inputs).rename(inputs / "expected-inventory.json")
    sampler = host / "provision/sampler.dsn"
    if sampler.exists():
        sampler.rename(inputs / "sampler.dsn")


def recorded(release, task, *, readings=2, child=None):
    """That many regular readings in a row."""
    seen = set()
    # The first minute after a start can be without a reading.
    since = (time.time_ns() // 60_000_000_000 + 1) * 60_000

    def more():
        row = sampling.capture(sampling.status(release, task), since=since)
        if row and row[0] >= since:
            seen.add(row[0])
        return len(seen) >= readings

    until("regular readings", 60 * readings + 160, more, every=5, child=child)
    print("Regular readings recorded", len(seen))


class Pool:
    """One installed pool of the later release, its database and its people."""

    def __init__(self, work, host, tasks, install, node_trust, supervise):
        self.work, self.host, self.tasks, self.supervise = work, host, tasks, supervise
        self.ca = work / "ca"
        node_trust(host, self.ca)
        approval = json.loads((work / "approved.json").read_bytes())[1]
        candidate = install(work, host, approval, 2, 1)
        self.release, self.images = candidate.directory, candidate.images
        (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in self.images}))
        self.inputs = host / "inputs"
        self.failures = []

    @contextmanager
    def ready(self):
        with database.provision(self.host, self.release, self.ca) as (dsn, self.cluster), \
                routes.issuer(self.host, self.ca, dsn) as check:
            fixtures.prepare(self.host, self.ca)
            if JOB["fixed"]:
                switch(self.host, "spread", "yes")
            for name, text in JOB.get("switches", {}).items():
                switch(self.host, name, text)
            path = self.inputs / "access.json"
            config = json.loads(path.read_bytes())
            # Long answers and small requests side by side.
            config["policy"].update(maxConcurrent=JOB.get("concurrent", 8), staticPerMinute=10_000)
            path.write_text(json.dumps(config, separators=(",", ":")))
            path.chmod(0o600)
            self.directory = lambda project: check(project, self.images, directory_only=True)
            yield self

    @contextmanager
    def run(self, name, mode="--sampling-inputs", **options):
        task = self.tasks / name
        known = {key: value for key, value in options.items() if key in ("console", "provisioning")}
        READ.append(outputs.Outputs())
        late = None
        try:
            with self.supervise(self.host, self.release, task, mode, supervised_front=True, inputs=self.inputs,
                                **options) as (child, log):
                project, token = wait_ready(child, task, log)
                open_front(project, child, token, **known)
                late = outputs.Outputs() if JOB["job"] == "sign-in" else None
                yield child, task, project, token
        except BaseException:
            if late:
                late.finish(seconds=5)
            # The pool's own trouble comes first. What was printed is still told.
            texts, _ = READ.pop().finish()
            printed.tell(name, printed.count(texts, printed.kinds(self.host, NAMED, ISSUED)))
            raise
        heard = late.finish()[1] if late else None
        printed.judge(name, *READ.pop().finish(), printed.kinds(self.host, NAMED, ISSUED))
        if late:
            printed.late(name, heard)

    def case(self, name, **options):
        return case(self.failures, name, **options)

    def first(self):
        """The first start, with everybody's directory. Readings come later."""
        return self.run("initial", "--snapshot-only")


def threads(count):
    return ThreadPoolExecutor(max_workers=count)
