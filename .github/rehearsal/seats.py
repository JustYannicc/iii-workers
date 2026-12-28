"""A Claude seat without a weekly limit for all models beside an ordinary Claude account. Everything is made up."""
from contextlib import contextmanager
import json
import re
import os
from pathlib import Path
import signal
import subprocess
import time

import database
import fixtures
import gateway
import gateway_cases
import inside_calls
import observe
import routes
import sampling
from cases import case, clean, finish, open_front, wait_ready

OPUS, FABLE = "claude-opus-5-6", "claude-fable-5-2"
ORDINARY, SEAT = "a1", "a2"
SLOTS = (ORDINARY, SEAT)
LIMITS = ["five_hour", "seven_day", "seven_day_fable"]
# The provider is asked once a minute, and the report follows.
NOTICED = 200


def later(hours):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + hours * 3600))


def usage(*, session=10, week=None, fable=10, **more):
    """One answer about the limits. Without a week it is the seat's."""
    counter = lambda used, hours: {"utilization": used, "resets_at": later(hours)}
    row = lambda kind, used, hours, scope=None: {"kind": kind, "percent": used, "resets_at": later(hours), "scope": scope}
    rows = [row("session", session, 4)]
    if week is not None:
        rows.append(row("weekly_all", week, 72))
    if fable is not None:
        rows.append(row("weekly_scoped", fable, 72, {"model": {"display_name": "Fable"}}))
    return {"five_hour": counter(session, 4), "seven_day": None if week is None else counter(week, 72),
            "limits": rows, "extra_usage": {"is_enabled": False}, **more}


class Provider:
    """What the made-up provider says about each account, and what it saw."""

    def __init__(self, state):
        self.state = state

    def put(self, name, text):
        fresh = self.state / (name + ".new")
        fresh.write_text(text)
        fresh.chmod(0o444)
        fresh.rename(self.state / name)

    def say(self, slot, body):
        """From its next reading on. Returns how often it was read until now."""
        self.put(f"usage-{slot}.json", json.dumps(body))
        return self.count("readings", slot)

    def refuse(self, slot, wait):
        """Every model request gets a 429, with this wait or without any."""
        self.put(f"refuse-{slot}", str(wait))

    def accept(self, slot):
        (self.state / f"refuse-{slot}").unlink(missing_ok=True)

    def count(self, kind, slot):
        path = self.state / f"{kind}-{slot}"
        return path.stat().st_size if path.exists() else 0

    def seen(self, kind):
        return {slot: self.count(kind, slot) for slot in SLOTS}


def ask(provider, key, model):
    """One request: its status, its waiting time, and what each account was asked and served for it."""
    asked, served = provider.seen("asked"), provider.seen("served")
    body = json.dumps({"model": model, "max_tokens": 32, "stream": True,
                       "messages": [{"role": "user", "content": "hello"}]}).encode()
    headers = {**gateway_cases.headers(key), "anthropic-version": "2023-06-01"}
    status, fields, reply = inside_calls.request("/v1/messages", body, headers)
    assert (status == 200) == (b"message_stop" in reply)
    now, done = provider.seen("asked"), provider.seen("served")
    # The made-up policy allows 60 requests a minute.
    time.sleep(1.2)
    # Only the fixed words of an error, never its text.
    code = sorted({word.decode() for word in re.findall(rb'"(?:code|type)"\s*:\s*"([a-z_]{1,40})"', reply)}) if status != 200 else []
    return {"status": status, "wait": dict(fields).get("retry-after"), "code": code,
            "asked": {slot: now[slot] - asked[slot] for slot in SLOTS},
            "served": {slot: done[slot] - served[slot] for slot in SLOTS}}


def many(provider, key, model, number, name):
    rows = [ask(provider, key, model) for _ in range(number)]
    total = lambda kind: {slot: sum(row[kind][slot] for row in rows) for slot in SLOTS}
    result = {"statuses": sorted({row["status"] for row in rows}), "asked": total("asked"), "served": total("served")}
    print("REQUESTS", name, "|", number, "for", model, "|", json.dumps(result), flush=True)
    return result


def until(provider, key, model, done, name, *, seconds=NOTICED, always=True):
    """Ask until this happens. While another account is free, every request on the way has to be served."""
    began, statuses = time.monotonic(), []
    while True:
        row = ask(provider, key, model)
        statuses.append(row["status"])
        if done(row):
            break
        assert time.monotonic() - began < seconds, name + ": never happened"
    print("AFTER seconds", round(time.monotonic() - began), "-", name, "| statuses", sorted(set(statuses)), flush=True)
    assert not always or set(statuses) == {200}, name + ": somebody was refused"


def awake(provider, key, slots, name):
    """Until each of these has served. A rest from an earlier step outlives a restart of the pool."""
    for slot in SLOTS:
        provider.accept(slot)
    began, before = time.monotonic(), provider.seen("served")
    while any(provider.count("served", slot) == before[slot] for slot in slots):
        ask(provider, key, OPUS)
        assert time.monotonic() - began < NOTICED, name + ": an account stayed asleep"
    print("AWAKE after seconds", round(time.monotonic() - began), "-", name, flush=True)


def resting(cluster):
    """The release's own state: how many seconds each account still rests after a refusal."""
    row = cluster.admin("SELECT coalesce(body::jsonb->'cooldowns', '[]'::jsonb) FROM public.gateway_route_state WHERE pool='proof';",
                        db="managed")
    now = time.time() * 1000
    return {entry["account"]: round((entry["retryAt"] - now) / 1000) for entry in json.loads(row) if entry["retryAt"] > now}


def read_again(provider, slot, before, seconds=NOTICED):
    """Two more readings, so that the answer has certainly been used."""
    end = time.monotonic() + seconds
    while provider.count("readings", slot) < before + 2:
        assert time.monotonic() < end, "The provider was not asked again"
        time.sleep(2)
    time.sleep(3)


def report(release, task):
    result = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                            cwd=release, capture_output=True, timeout=10, check=False)
    found = json.loads(result.stdout)
    left = found.get("leftOut") or {}
    shape = found["usageShape"]
    return {"withoutWeek": left.get("withoutWeek"), "leftOut": left.get("accounts"),
            "checked": shape["checked"], "codes": shape["codes"]}


def reported(release, task, done, name):
    end = time.monotonic() + NOTICED
    while not done(found := report(release, task)) and time.monotonic() < end:
        time.sleep(3)
    print("REPORT", name, "|", json.dumps(found), flush=True)
    assert done(found), name + ": the operator report is wrong"


def windows(project):
    """The proxy's own passive answer: which limits each account shows."""
    writer = observe.processes(project)["pools"]["Id"]
    source = Path(__file__).with_name("snapshot.py").read_text().split('if __name__ == "__main__":')[0] + """
rows = (fetch() or {"inventory": []})["inventory"]
print(json.dumps({r["account"]: [r["healthy"], sorted({w["bucket"].rsplit("-", 1)[1] for w in r["windows"]})] for r in rows}))
"""
    result = subprocess.run(["docker", "exec", "-i", writer, "python3", "-IBS", "-"], input=source.encode(),
                            capture_output=True, check=True, timeout=20)
    return json.loads(result.stdout)


def shown(project):
    """What the proxy's own passive answer says of each account now: its state, how old that is, and every limit with
    what is left in points and the minutes to its end."""
    writer = observe.processes(project)["pools"]["Id"]
    source = Path(__file__).with_name("snapshot.py").read_text().split('if __name__ == "__main__":')[0] + """
now = time.time() * 1000
found = fetch() or {"inventory": [], "capabilities": []}
rows = {r["account"]: r for r in found["inventory"]}
print(json.dumps({c["account"]: [c["status"], round((now - c["observedAt"]) / 1000), rows.get(c["account"], {}).get("healthy"),
    {w["bucket"].rsplit("-", 1)[1]: [w["remaining"], None if w["resetAt"] is None else round((w["resetAt"] - now) / 60000)]
     for w in rows.get(c["account"], {}).get("windows", [])}] for c in found["capabilities"]}))
"""
    result = subprocess.run(["docker", "exec", "-i", writer, "python3", "-IBS", "-"], input=source.encode(),
                            capture_output=True, check=False, timeout=20)
    return json.loads(result.stdout) if result.returncode == 0 else "no answer"


def configure(host):
    path = host / "inputs/accounts.json"
    accounts = json.loads(path.read_bytes())
    for account in accounts:
        account.update(provider="claude", models=[
            {"model": model, "aliases": [], "restriction": None} for model in (OPUS, FABLE)])
    path.write_text(json.dumps(accounts, separators=(",", ":")) + "\n")
    path = host / "inputs/egress.json"
    egress = json.loads(path.read_bytes())
    egress["hosts"] = ["api.anthropic.com"]
    path.write_text(json.dumps(egress, separators=(",", ":")) + "\n")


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
    draft = inputs / "draft.json"
    subprocess.run([*command, "--output", draft], cwd=release, capture_output=True, check=True, timeout=60)
    accounts = json.loads(draft.read_bytes())["accounts"]
    print("DRAFT", {row["account"]: sorted(row["claudeWindows"]) for row in accounts})
    assert [sorted(row["claudeWindows"]) for row in accounts] == [LIMITS, LIMITS]
    draft.rename(inputs / "expected-inventory.json")
    (host / "provision/sampler.dsn").rename(inputs / "sampler.dsn")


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
        configure(host)
        provider = Provider(host / "engine/state")
        provider.say(ORDINARY, usage(week=10))
        provider.say(SEAT, usage())
        task = tasks / "initial"
        with supervise(host, new.directory, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            observe.verify(project, new.images, task, 2, host / "engine", False)
            declare(host, new.directory, project)
            print("LIMITS the proxy sees", json.dumps(windows(project)))
            check(project, new.images, directory_only=True)

        @contextmanager
        def pool(release, name):
            place = tasks / name
            with supervise(host, release.directory, place, "--sampling-inputs", supervised_front=True) as (child, log):
                project, token = wait_ready(child, place, log)
                open_front(project, child, token)
                yield child, place, project
                assert child.poll() is None, "The pool ended by itself"

        # Points 1 to 4 passed twice, in the first and the second run.
        if os.environ.get("ALL_POINTS"):
            serving(failures, new, host, provider, pool)
            forgotten(failures, new, host, tasks, provider, pool, supervise)
        everybody(failures, new, host, provider, pool)
        back(failures, old, host, provider, pool, cluster)
    finish(failures)


def serving(failures, new, host, provider, pool):
    release = new.directory
    with case(failures, "1, 2 and 4: a seat beside an ordinary account", release=release), pool(new, "seats") as (child, task, project):
        gateway.sample(release, task, (task / "ready").stat().st_mtime_ns // 1_000_000)
        key = inside_calls.signed_in_key(host)
        reported(release, task, lambda row: row["withoutWeek"] == [2] and row["leftOut"] == []
                 and "claude" in row["checked"] and not row["codes"], "the seat is named by its place")
        got = many(provider, key, OPUS, 6, "both free")
        assert got["statuses"] == [200]

        # Only the seat has room now, and its Fable week is used up.
        provider.say(ORDINARY, usage(session=100, week=10))
        provider.say(SEAT, usage(fable=100))
        until(provider, key, OPUS, lambda row: row["served"] == {ORDINARY: 0, SEAT: 1}, "Opus goes to the seat")
        until(provider, key, FABLE, lambda row: row["status"] != 200, "Fable is refused", always=False)
        got = many(provider, key, OPUS, 10, "Opus, seat with Fable at 100, ordinary account without a session")
        assert got["statuses"] == [200] and got["served"] == {ORDINARY: 0, SEAT: 10}
        got = many(provider, key, FABLE, 5, "Fable in the same state")
        assert 200 not in got["statuses"] and got["asked"] == {ORDINARY: 0, SEAT: 0}, "Fable reached the provider"
        gateway.sample(release, task, time.time_ns() // 1_000_000)

        # An unknown field, with the ordinary account free again.
        provider.say(ORDINARY, usage(week=10))
        until(provider, key, OPUS, lambda row: row["served"][ORDINARY] == 1, "the ordinary account is back")
        before = provider.say(SEAT, usage(new_limit={"percent": 40}))
        until(provider, key, OPUS, lambda _: provider.count("readings", SEAT) >= before + 2, "the unknown field was read")
        got = many(provider, key, OPUS, 20, "unknown field at the seat")
        assert got["statuses"] == [200] and got["served"] == {ORDINARY: 20, SEAT: 0}
        reported(release, task, lambda row: "claude_week_unclear" in row["codes"] and row["withoutWeek"] == [], "unknown field")
        gateway.sample(release, task, time.time_ns() // 1_000_000)
        provider.say(SEAT, usage())
        reported(release, task, lambda row: row["withoutWeek"] == [2] and "claude_week_unclear" not in row["codes"], "the field is gone")


def forgotten(failures, new, host, tasks, provider, pool, supervise):
    release = new.directory
    ended = {}
    with case(failures, "3: a common week at 100 that turns null", release=release):
        provider.say(ORDINARY, usage(week=10))
        provider.say(SEAT, usage(week=100))
        task = tasks / "empty-week"
        try:
            with supervise(host, release, task, "--sampling-inputs", supervised_front=True, diagnose=False) as (child, log):
                project, token = wait_ready(child, task, log)
                open_front(project, child, token)
                key = inside_calls.signed_in_key(host)
                got = many(provider, key, OPUS, 10, "common week at 100")
                assert got["statuses"] == [200] and got["served"] == {ORDINARY: 10, SEAT: 0}
                before = provider.say(SEAT, usage())
                until(provider, key, OPUS, lambda _: provider.count("readings", SEAT) >= before + 3, "null was read three times")
                got = many(provider, key, OPUS, 20, "that week is null now")
                assert got["statuses"] == [200] and got["served"] == {ORDINARY: 20, SEAT: 0}, "The seat opened"
                print("REPORT while the week is remembered |", json.dumps(report(release, task)))
                active = observe.processes(project)
                proxy = active["proxy"]["Id"]
                os.kill(active["pools"]["State"]["Pid"], signal.SIGKILL)
                end = time.monotonic() + 240
                while child.poll() is None and time.monotonic() < end:
                    time.sleep(1)
                ended.update(code=child.poll(), proxy=proxy)
                print("The writer was killed. The supervisor ended with", child.poll())
        except AssertionError:
            if ended.get("code") != 1:
                raise
        alive = subprocess.run(["docker", "inspect", "-f", "{{.State.Running}}", ended["proxy"]],
                               capture_output=True, check=False).stdout.strip() == b"true"
        print("WRITER RESTART: the supervisor took the whole pool down:", ended["code"] == 1, "| the old proxy is still there:", alive)
        assert not alive, "The proxy outlived the writer, so this is another case than the one written down"
        clean(release)
        # What the guide asks of a person: a killed writer could not give its lease back, so let it expire.
        time.sleep(45)
    with case(failures, "3: after the restart the proxy has forgotten that week", release=release), pool(new, "after") as (child, task, project):
        key = inside_calls.signed_in_key(host)
        # The provider knows that the week is used up, although it says null.
        provider.refuse(SEAT, 90)
        reported(release, task, lambda row: row["withoutWeek"] == [2], "after the restart")
        until(provider, key, OPUS, lambda row: row["asked"][SEAT] == 1, "the seat is asked and refuses")
        got = many(provider, key, OPUS, 20, "the seat has refused once")
        assert got["statuses"] == [200] and got["served"] == {ORDINARY: 20, SEAT: 0}
        assert got["asked"][SEAT] == 0, "The seat was asked again while it rests"
        # The same without a waiting time, for ten minutes.
        provider.refuse(SEAT, "none")
        until(provider, key, OPUS, lambda row: row["asked"][SEAT] == 1, "asked again after its rest")
        began, rows = time.monotonic(), []
        while time.monotonic() - began < 600:
            rows.append(ask(provider, key, OPUS))
            time.sleep(4)
        tries = sum(row["asked"][SEAT] for row in rows)
        print("REST without a time: the seat was tried", tries, "times in seconds", round(time.monotonic() - began), "with",
              len(rows), "requests | statuses", sorted({row["status"] for row in rows}), flush=True)
        assert {row["status"] for row in rows} == {200} and 1 <= tries <= 11, "The seat does not rest a minute"
        provider.accept(SEAT)


def everybody(failures, new, host, provider, pool):
    release = new.directory
    with case(failures, "5: only seats, and all refuse at once", release=release):
        for slot in SLOTS:
            provider.say(slot, usage())
        with pool(new, "only-seats") as (child, task, project):
            key = inside_calls.signed_in_key(host)
            reported(release, task, lambda row: row["withoutWeek"] == [1, 2], "both are seats")
            for wait, longest in ((90, 90), ("none", 60)):
                awake(provider, key, SLOTS, "both seats serve")
                for slot in SLOTS:
                    provider.refuse(slot, wait)
                began, first = time.monotonic(), ask(provider, key, OPUS)
                print("ALL REFUSE, provider's wait", wait, "| the first caller gets", json.dumps(first), flush=True)
                assert first["status"] == 429 and first["asked"] == {ORDINARY: 1, SEAT: 1}
                assert 1 <= int(first["wait"]) <= longest
                rows = [ask(provider, key, OPUS) for _ in range(8)]
                print("  the next eight get", [(row["status"], row["wait"]) for row in rows], "| the provider was asked",
                      sum(sum(row["asked"].values()) for row in rows), "times")
                assert all(row["status"] == 429 and int(row["wait"]) <= longest and not any(row["asked"].values()) for row in rows)
                for slot in SLOTS:
                    provider.accept(slot)
                until(provider, key, OPUS, lambda row: row["status"] == 200, "served again by itself", always=False)
                print("  served again seconds after the refusal", round(time.monotonic() - began), flush=True)
                assert child.poll() is None and (task / "ready").read_text().strip(), "The pool did not stay up"
            gateway.sample(release, task, time.time_ns() // 1_000_000)


def back(failures, old, host, provider, pool, cluster):
    release = old.directory
    with case(failures, "6: the previous release with the same declaration", release=release):
        provider.say(ORDINARY, usage(week=10))
        provider.say(SEAT, usage())
        with pool(old, "back") as (child, task, project):
            at = gateway.sample(release, task, (task / "ready").stat().st_mtime_ns // 1_000_000)
            print("The previous release recorded a regular capture at", at)
            print("LIMITS its proxy sees", json.dumps(found := windows(project)))
            assert found == {ORDINARY: [True, LIMITS], SEAT: [False, []]}
            key = inside_calls.signed_in_key(host)
            for slot in SLOTS:
                provider.accept(slot)
            print("RESTING at the start of the previous release, seconds", json.dumps(resting(cluster)))
            end = time.monotonic() + NOTICED
            while ORDINARY in resting(cluster):
                assert time.monotonic() < end, "The ordinary account never stopped resting"
                time.sleep(2)
            print("RESTING before the requests", json.dumps(resting(cluster)))
            got = many(provider, key, OPUS, 20, "previous release")
            assert got["statuses"] == [200] and got["served"] == {ORDINARY: 20, SEAT: 0}
            print("REPORT of the previous release |", json.dumps(report(release, task)))
            # The ordinary account refuses once. The rest has to end by itself.
            provider.refuse(ORDINARY, 30)
            began, seen = time.monotonic(), []
            while True:
                row = ask(provider, key, OPUS)
                seen.append((round(time.monotonic() - began), row["status"], row["wait"]))
                provider.accept(ORDINARY)
                if row["status"] == 200:
                    break
                assert time.monotonic() - began < NOTICED, "The previous release never served again"
                time.sleep(3)
            print("REFUSED ONCE by the ordinary account, wait 30 | second, status, wait", seen, flush=True)
            assert seen[0][1] in (429, 503) and 28 <= seen[-1][0] <= 60
            got = many(provider, key, OPUS, 5, "previous release after the rest")
            assert got["statuses"] == [200] and got["served"] == {ORDINARY: 5, SEAT: 0}
            gateway.sample(release, task, time.time_ns() // 1_000_000)
