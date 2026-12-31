"""Three Claude accounts, four people, four closed weeks: a pool that is short, one where nobody can say, one account
unreadable and one signed out right now. What the planner answers and what the page says in a real browser.

Counted by hand. short_weeks.mjs has 20 requests a day on each account, six days a week, so 120 a week.
  short: 120 x 78 = 9,360 points of a week's 10,000 on each account, 28,080 for three people, 9,360 a person.
    Four people need 37,440. With the reserve an account gives 8,000: 4.68, so 5, 2 more than the 3 paid ones.
    Without it 10,000: 3.7, so 4, 1 more. That is the red dial.
    Seven people need 65,520: 8.19, so 9, which is 6 more than the 3 paid ones, not 4 more than today's 5 (#1929).
  large: 120 x 43 = 5,160 on each account, and 5,160 a person, plus one reading with 86 % of five hours.
    The least comes in whole tenths of an account for each person: 0.5. Four people: 2 / 0.8 = 2.5, no more than the 3 paid
    ones, and then it says only 1. Seven: 3.5 / 0.8 = 4.4, so 5."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import time

import console_browser
import database
import fixtures
import gateway
import gateway_cases
import gateway_wire
import inside_calls
import inside_panels
import inside_provisioning
import observe
import routes
import sampling
import seeded_weeks
from cases import case, finish, open_front, wait_ready

SLOTS, MODELS = ("a1", "a2", "a3"), ("claude-opus-5-6", "claude-sonnet-5-6")
SEVERAL = ("One reading shows more five-hour use than the reserve leaves on an account, and can't tell one large request "
           "from several")
UNREAD = "Some minutes of the last four weeks are missing from the record, and an account can't be read now"
RESTORE = "Restore disconnected accounts before sizing more capacity"


def plan(people, quality, *, required=None, additional=None, least=None, reason=None, healthy=3):
    return {"people": people, "quality": quality, "required": required, "additional": additional, "least": least,
            "reason": reason, "paid": 3, "healthy": healthy}


def dial(state, *, spare=None, more=None, zero=None, upper=None, accounts=None, reason=None):
    return {"state": state, "spare": spare, "more": more, "moreAtZero": zero, "atMost": upper, "accounts": accounts,
            "reason": reason}


# The planner itself gave the same for these seeds (tries/short-plan.ts), before any pool ran.
WANTED = {
    "large": {"gauges": dial("unavailable", reason=SEVERAL),
              "forecast": [plan(4, "review", least=1, reason=SEVERAL), plan(7, "review", least=5, reason=SEVERAL)]},
    "short": {"gauges": dial("ready", spare=0, more=2, zero=1),
              "forecast": [plan(4, "ready", required=5, additional=2), plan(7, "ready", required=9, additional=4)]},
    "unread": {"gauges": dial("ready", spare=0, more=2, zero=1, upper=True, accounts={"measured": 2, "unknown": 1}),
               "forecast": [plan(4, "review", least=5, reason=UNREAD, healthy=2),
                            plan(7, "review", least=9, reason=UNREAD, healthy=2)]},
    "signed-out": {"gauges": dial("unavailable", accounts={"measured": 2, "disconnected": 1, "unknown": 0}),
                   "forecast": [plan(4, "review", reason=RESTORE, healthy=2), plan(7, "review", reason=RESTORE, healthy=2)]},
}


def configure(host):
    cutoff = seeded_weeks.configure(host)
    path = host / "inputs/watch.json"
    config = json.loads(path.read_bytes())
    config["policy"]["prices"] = [{"provider": "claude", "equivalentAccount": "a1", "priceAsOf": None,
                                   "monthlyUsdPerAccount": None, "fixedMonthlyUsd": None}]
    path.write_text(json.dumps(config, separators=(",", ":")) + "\n")
    return cutoff


def declare(host, release, project):
    """Draft from what the proxy saw, compare it with what is written here, then install it."""
    inputs, start = host / "inputs", time.time_ns() // 1_000_000
    command = sampling.draft_command(project, start, start + 7 * 86_400_000)
    until = time.monotonic() + 150
    while True:
        try:
            sampling.check_draft(release, command)
            break
        except subprocess.CalledProcessError:
            assert time.monotonic() < until, "The packaged draft check never passed"
            time.sleep(3)
    draft = inputs / "draft.json"
    subprocess.run([*command, "--output", draft], cwd=release, capture_output=True, check=True, timeout=60)
    rows = json.loads(draft.read_bytes())["accounts"]
    assert [(row["provider"], sorted(row["claudeWindows"]), [model["model"] for model in row["models"]]) for row in rows] == \
        [("claude", ["five_hour", "seven_day"], list(MODELS))] * 3
    draft.rename(inputs / "expected-inventory.json")
    (host / "provision/sampler.dsn").rename(inputs / "sampler.dsn")
    print("The packaged draft declared three Claude accounts with five hours and a week")


def seed(host, cluster, cutoff, name, step):
    seeded_weeks.stopped(cluster, cutoff)
    if step == "readings":
        # The same requests, booked once. Only what they cost changes.
        cluster.admin("DELETE FROM public.watch_readings", db="managed")
    inputs, source = host / "inputs", Path(__file__).with_name("seed_short.mjs")
    env = dict(os.environ, POOL_NAME=database.POOL, POOL_WATCH_ALIAS_FILE=str(inputs / "watch-alias.key"),
               PROOF_INPUTS=str(inputs), PROOF_CUTOFF=str(cutoff), PROOF_SEED=name, PROOF_STEP=step)
    began = time.monotonic()
    result = subprocess.run(["node", "--input-type=module", "-"], input=source.read_bytes(), env=env,
                            cwd=source.resolve().parents[5] / "workers/pools", capture_output=True, timeout=900)
    print("Seed", name, step, "said", result.stdout.decode().split(), "after seconds", round(time.monotonic() - began))
    assert result.returncode == 0
    week = seeded_weeks.DAY * 28
    assert cluster.admin(f"""
        SELECT (SELECT count(*) FROM public.ledger_intervals WHERE bucket >= {cutoff - week} AND bucket < {cutoff}) = 2688
          AND (SELECT count(*) FROM public.ledger_attempts WHERE bucket >= {cutoff - week} AND bucket < {cutoff}) = 1440
          AND (SELECT count(*) FROM public.watch_readings) = 40320
          AND (SELECT verified FROM pool_watch.access_enrollment_status);
    """, db="managed").strip() == b"t", "The seeds are not all there"


def join(connector):
    person = connector.expect(201, "POST", "/scim/v2/Users", {
        "schemas": [inside_provisioning.CORE + "User"], "externalId": "proof-fourth", "userName": "proof-fourth",
        "active": True})
    team = connector.find("Groups", inside_provisioning.TEAM)
    connector.change("Groups", team, {"op": "add", "path": "members", "value": [{"value": person["id"]}]})
    print("A fourth person joined through the provisioning port")


def served(host, by):
    """One request, and which account the made-up Claude saw."""
    state = host / "engine/state"
    count = lambda: {slot: (state / f"turns-{slot}").stat().st_size if (state / f"turns-{slot}").exists() else 0
                     for slot in SLOTS}
    key, before = inside_calls.signed_in_key(host), count()
    body = json.dumps({"model": MODELS[0], "max_tokens": 32, "stream": True,
                       "messages": [{"role": "user", "content": "hello"}]}).encode()
    status, _, reply = inside_calls.request(
        "/v1/messages", body, {**gateway_cases.headers(key), "anthropic-version": "2023-06-01"})
    found = [slot for slot, turns in count().items() if turns > before[slot]]
    print("A request was answered with", status, "by account", [SLOTS.index(slot) + 1 for slot in found])
    assert status == 200 and b"message_stop" in reply and len(found) == 1 and found[0] in by


def ask(project):
    """The dial and the forecast for three more people, asked as the page asks."""
    result = subprocess.run([*inside_panels.command(project), "look"], stdin=subprocess.DEVNULL, capture_output=True, timeout=90)
    lines = [line for line in result.stdout.decode("utf-8", "replace").splitlines() if line.startswith(("LOOK ", "PANEL "))]
    failed = [line[:120] for line in lines if line.startswith("PANEL ")]
    return {line.split(" ", 2)[1]: json.loads(line.split(" ", 2)[2]) for line in lines if line.startswith("LOOK ")} or failed


def look(release, task, project, child, name, seconds):
    """Until both say what was counted by hand. Every other answer on the way is printed once."""
    at = gateway.sample(release, task, (task / "ready").stat().st_mtime_ns // 1_000_000)
    inside_panels.wait_for_tick(task, at)
    began, seen = time.monotonic(), []
    while (found := ask(project)) != WANTED[name]:
        if found not in seen:
            seen.append(found)
            print("LOOK", name, "after seconds", round(time.monotonic() - began), json.dumps(found), flush=True)
        assert child.poll() is None, "The pool stopped"
        assert time.monotonic() - began < seconds, "The figures are not those counted by hand"
        time.sleep(20)
    print("FIGURES", name, "as counted by hand after seconds", round(time.monotonic() - began), json.dumps(found), flush=True)


def page_says(page, name, says, lacks=()):
    """Each text belongs to one panel: 'gauges ...' or 'forecast ...'."""
    page.ask("again")
    page.ask("plan 3")
    for text in says:
        page.ask("says " + text)
    for text in lacks:
        page.ask("lacks " + text)
    page.ask("pictures " + name)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    try:
        rehearse(work, host, tasks, install, node_trust, supervise)
    finally:
        console_browser.remove()


def rehearse(work, host, tasks, install, node_trust, supervise):
    ca = work / "ca"
    node_trust(host, ca)
    candidate = install(work, host, json.loads((work / "approved.json").read_bytes())[1], 2, 1)
    release, images, failures = candidate.directory, candidate.images, []
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        cutoff, state = configure(host), host / "engine/state"
        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            observe.verify(project, images, task, 2, host / "engine", False)
            declare(host, release, project)
            check(project, images, directory_only=True, seeded=True)

        @contextmanager
        def pool(name):
            task = tasks / name
            with supervise(host, release, task, "--sampling-inputs", supervised_front=True, console=True,
                           provisioning=True) as (child, log):
                project, token = wait_ready(child, task, log)
                open_front(project, child, token, console=True, provisioning=True)
                console_browser.start(release)
                yield child, task, project
                console_browser.stop(release)

        seed(host, cluster, cutoff, "large", "all")
        with case(failures, "one reading with 86 % of five hours", release=release), pool("large") as (child, task, project):
            join(inside_provisioning.Connector(host))
            served(host, SLOTS)
            look(release, task, project, child, "large", 240)
            with console_browser.tab(host) as page:
                page.ask("panels")
                page.ask("dial none")
                page_says(page, "large", [
                    "gauges Projection unavailable", "gauges " + SEVERAL + ".",
                    "forecast Needed now --", "forecast At 7 people >= 5",
                    f"forecast {SEVERAL}. The accounts you have cover what today's team needs for the week, but that says "
                    "nothing about the five hours. The number for the larger team is a minimum.",
                    "forecast The usual number is back by itself four to five weeks after the last such reading."],
                    ["forecast Not enough", "forecast at least 1 "])

        seed(host, cluster, cutoff, "short", "readings")
        with case(failures, "a Claude pool that is short", release=release), pool("short") as (child, task, project):
            look(release, task, project, child, "short", 240)
            with console_browser.tab(host) as page:
                page.ask("dial short")
                page_says(page, "short", [
                    "gauges 1 more account", "gauges Not enough", "gauges To refill the reserve2 more accounts",
                    "forecast 3 healthy | 3 paid", "forecast Needed now 5 accounts (2 more)",
                    "forecast At 7 people about 9 accounts (about 6 more)",
                    "forecast The number for more people is an estimate, so count at least one account more"],
                    ["forecast 4 more", "gauges At least"])

        away = state / "page-away-a3"
        away.touch()
        away.chmod(0o444)
        try:
            with case(failures, "one account cannot be read right now", release=release), pool("unread") as (child, task, project):
                # A plan carries a balance on for four minutes, so the other answer comes first.
                look(release, task, project, child, "unread", 600)
                served(host, SLOTS[:2])
                with console_browser.tab(host) as page:
                    page.ask("dial short")
                    page_says(page, "unread", [
                        "gauges At least 1 more account", "gauges 1 of 3 accounts not measured. It counts as unused",
                        "forecast Needed now >= 5", "forecast At 7 people >= 9",
                        f"forecast {UNREAD}, so this is a minimum. Once every account can be read again, the usual number is back "
                        "after four to five weeks."])
        finally:
            away.unlink()

        with case(failures, "one account is signed out right now", release=release), pool("signed-out") as (child, task, project):
            look(release, task, project, child, "short", 600)
            print("With every account readable the numbers are back at once")
            # Gateway lets one address start three administrator sign-ins in a row and then one every ten seconds.
            time.sleep(12)
            gateway_wire.cli(host, inside_calls.request, ["admin", "disconnect", "a2"])
            look(release, task, project, child, "signed-out", 300)
            served(host, ("a1", "a3"))
            with console_browser.tab(host) as page:
                page.ask("dial none")
                page_says(page, "signed-out", [
                    "gauges 1 of 3 accounts disconnected",
                    "gauges The dial needs every account. It is back once all of them are connected.",
                    "forecast " + RESTORE, "forecast Needed now Not sized yet"], ["forecast more)"])
    finish(failures)
