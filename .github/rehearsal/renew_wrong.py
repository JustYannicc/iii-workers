"""Renewals that go wrong, one kind per account, then the guide's repair with the pool stopped.

life_job.json says which release this is. "fixed": false is the release of 25 December 2026, where any failed call
costs the account. "fixed": true expects that a clear 503 and a lost route cost nothing."""
import json
import secrets
import subprocess
import time

import everything
import life
import life_member
from build import run
from cases import finish

SHARED = ["gpt-5", "claude-sonnet-5-6"]
FIXED = life.JOB["fixed"]
# False as long as a lost account stays silent on the writer that lost it.
TOLD = life.JOB["told"]
# account: (its own model, what goes wrong, out for good today, out for good after the fix)
CASES = {
    "c2": ("gpt-5.1", "refuse", True, True),
    "k2": ("claude-opus-5-6", "refuse", True, True),
    "c3": ("gpt-5.2", "error", True, False),
    "k3": ("claude-opus-5-5", "error", True, False),
    "k4": ("claude-opus-5", "lose", True, True),
    "k6": ("claude-haiku-5-5", "late 27", True, True),
    "k5": ("claude-sonnet-5-5", "slow 12", False, False),
    "c4": ("gpt-5.3", "route", True, False),
    "k7": ("claude-sonnet-5", "route", True, False),
}
SETUP = "pool-vault-setup"


def lost():
    return {slot for slot, row in CASES.items() if row[3 if FIXED else 2]}


def go_wrong(pool, child):
    """Every account that the provider spoils has its turn, one after the other.

    A newer release lets one account try for all of its provider after trouble. Side by side they would wait for each
    other, so a success or a refusal follows each lost answer as far as possible."""
    host = pool.host
    slots = ["c2", "k2", "c3", "k3", "k4", "k5", "k6"]
    assert set(slots) == {slot for slot, row in CASES.items() if row[1] != "route"}
    first = int(time.time()) + 345
    # Two answers lost in a row would make the next account of that provider wait for minutes.
    moments = dict(zip(slots, (0, 50, 100, 150, 200, 250, 400)))
    for slot, at in moments.items():
        life.switch(host, f"due-{slot}", first + at)
    life.until("every account to have its own moment", 270, lambda: not any(
        (life.folder(host) / f"due-{slot}").exists() for slot in slots), child=child)
    before = {slot: len(life.renewals(host, slot)) for slot in slots}
    for slot in slots:
        life.switch(host, f"life-{slot}", 7200)
        life.switch(host, f"exchange-{slot}", CASES[slot][1])
    life.until("every spoiled renewal", first + max(moments.values()) - time.time() + 400, lambda: all(
        len(life.renewals(host, slot)) > before[slot] for slot in slots), child=child)
    time.sleep(40)
    for slot in slots:
        row = life.renewals(host, slot)[before[slot]]
        assert row["what"] == CASES[slot][1].split()[0], "A renewal came before its switch"
    return before


def route_gone(pool, key, child):
    """The office route is away for fifteen seconds after two renewals were admitted. The supervisor's own grace is 20.

    Before that the writer checks the route itself and starts no renewal. Here an answer is still running on both
    accounts when their renewal is admitted, and the route goes while the renewal waits for it. A renewal starts within
    a minute of its due moment, and waits at most 90 seconds. So the answers end 78 seconds after that moment."""
    host, slots = pool.host, ("c4", "k7")
    at = int(time.time()) + 400
    for slot in slots:
        life.switch(host, f"due-{slot}", at)
    life.until("both to share one moment", 290, lambda: not any(
        (life.folder(host) / f"due-{slot}").exists() for slot in slots), child=child)
    for slot in slots:
        life.switch(host, f"life-{slot}", 7200)
    before = {slot: len(life.renewals(host, slot)) for slot in slots}
    away = host / "engine/state/route-down"
    time.sleep(max(0, at - 8 - time.time()))
    with life.threads(2) as people:
        answers = [people.submit(life.running_answer, host, key, CASES[slot][0], 85) for slot in slots]
        time.sleep(max(0, at + 71 - time.time()))
        phases = {slot: life.journal(pool.cluster).get(slot) for slot in slots}
        away.touch()
        down = time.time()
        try:
            time.sleep(15)
            reached = [slot for slot in slots if len(life.renewals(host, slot)) > before[slot]]
            meanwhile = {slot: life.journal(pool.cluster).get(slot) for slot in slots}
        finally:
            away.unlink()
        lasted = round(time.time() - down, 1)
        results = [answer.result(timeout=60) for answer in answers]
    ended = [round(result[1] - down, 1) for result in results]
    print("Office route away for", lasted, "s. Journal before that", phases, "answers complete",
          [result[2] for result in results], "ended", ended, "s after the route went, renewals that reached a provider", {slot: len(life.renewals(host, slot)) - before[slot] for slot in slots})
    print("Journal at the end of that time", meanwhile, "| asked a provider meanwhile", reached)
    assert all(row and row[0] == "draining" for row in phases.values()), "The renewals were not waiting yet"
    assert all(0 < at < lasted for at in ended), "The answers did not end while the route was away"
    assert not reached and all(row[0] != "draining" for row in meanwhile.values()), "The route did not hit the exchange"
    assert child.poll() is None
    return {**before, "route": down * 1000}


def renewed_later(pool, child, before):
    """An account that kept its sign-in tries again by itself, and gets a new one."""
    host = pool.host
    for slot in ("c3", "k3", "c4", "k7"):
        since = life.renewals(host, slot)[before[slot]]["at"] if CASES[slot][1] == "error" else before["route"]
        got = life.until(f"a later renewal of {slot}", 480, lambda: [
            row for row in life.grants(host, slot) if row["at"] > since], every=2, child=child)
        print("Renewed later by itself", slot, CASES[slot][1], "after", round((got[0]["at"] - since) / 1000), "s, tries",
              len(life.renewals(host, slot)) - before[slot])


def observe(pool, key, child, before):
    """What each account does now, what the administrator is told, and that nobody asks the provider again."""
    host = pool.host
    end = time.monotonic() + 480
    while time.monotonic() < end:
        out = {slot for slot, row in CASES.items() if not life.serves(host, key, row[0])}
        if out == lost():
            break
        time.sleep(15)
    print("Accounts out now", sorted(out), "expected", sorted(lost()))
    time.sleep(5)
    for slot, (model, what, *_) in CASES.items():
        status, retry, body = life.ask(key, model)
        try:
            code = json.loads(body).get("error")
            code = code.get("code") or code.get("type") if isinstance(code, dict) else code
        except (ValueError, AttributeError):
            code = "answer"
        print("Account", slot, what, "| its model answers", status, code if status != 200 else "", "retry", retry,
              "| status", life.account_state(host, slot), "| journal", life.journal(pool.cluster).get(slot),
              "| asked the provider", len(life.renewals(host, slot)) - before.get(slot, 0))
    assert out == lost()
    for model in SHARED:
        assert life.serves(host, key, model, seconds=30, child=child)


def told(pool, task, key, when):
    """Every word an administrator gets about the accounts that are out."""
    short, rows = life.writer_report(pool.release, task)
    states = {slot: life.account_state(pool.host, slot) for slot in life.held(pool.cluster)}
    notices = [line for line in life.slack_texts(pool.host) if line.startswith("CRITICAL") and "disconnected" in line]
    print("Told", when, "| status of the held accounts", states, "| operator report", short)
    print("Told", when, "| current rows of the report", sorted(rows))
    for line in life.slack_texts(pool.host):
        print("Slack", when, line)
    return states, notices


def without_a_stop(pool, key, slot, child):
    """Sign the held account out and in again while the pool runs."""
    life_member.session(pool.host, [
        {"name": f"disconnect-{slot}", "args": ["pools", "admin", "disconnect", slot],
         "mentions": ["Account disconnected. Routing has stopped"]}, *life_member.sign_in(slot)])
    assert life.serves(pool.host, key, CASES[slot][0], seconds=90, child=child)
    assert slot not in life.held(pool.cluster)
    print("Repaired without a stop:", slot)


def set_empty(pool, slots):
    """The guide's engine on its own, with no pool running: each lost account's record says empty again.

    The stand-in store keeps its records in the state directory, so that one is mounted here. The guide has a tmpfs."""
    engine = pool.host / "engine"
    setup = pool.tasks / "vault-setup"
    setup.mkdir()
    route, admin = setup / "tailscale.yaml", setup / "admin.key"
    route.write_text("node_guard:\n  ports: []\n  allow: []\n")
    admin.write_text(secrets.token_hex(32))
    run("chown", "10001:10001", route, admin)
    # The setup folder is private to root, and the container's user has to reach both files by their mounts alone.
    scratch = "uid=10001,gid=10001,mode=0700,nosuid,nodev,exec"
    places = ("/run/pool/home", "/tmp", "/opt/pool/project/.iii", "/opt/pool/project/config", "/opt/pool/project/data")
    call = ["docker", "exec", SETUP, "iii", "--no-update-check", "call"]
    where = ["--engine", "ws://127.0.0.1:39869", "--no-follow"]
    try:
        run("docker", "run", "--detach", "--init", "--name", SETUP, "--pull", "never", "--read-only",
            "--log-driver", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
            "--env", "III_DISABLE_TRACE_PAYLOADS=1", "--env", "POOL_EVENTS_FAILURE_MODE=redacted",
            "--env", "POOL_ONEPASSWORD_FAILURE_MODE=redacted",
            *(part for place in places for part in ("--tmpfs", f"{place}:{scratch}")),
            "--mount", f"type=bind,source={engine / 'state'},target=/run/pool/state",
            "--mount", f"type=bind,source={engine / 'vault'},target=/run/pool/vault",
            "--mount", f"type=bind,source={engine / 'secrets.key'},target=/private/secrets.key,readonly",
            "--mount", f"type=bind,source={route},target=/private/tailscale.yaml,readonly",
            "--mount", f"type=bind,source={admin},target=/identity/admin.key,readonly", pool.images["engine"])

        def store():
            seen = subprocess.run([*call, "secrets::get", "--json", '{"name":"pool.a1","store":"vault"}', *where],
                                  capture_output=True, timeout=20)
            return seen.returncode == 0

        life.until("the secrets worker of the engine on its own", 120, store, every=2)
        for slot in slots:
            answer = json.loads(run(*call, "secrets::set", "--json", json.dumps(
                {"name": f"pool.{slot}", "value": "empty", "consumers": ["pools"]}), *where, timeout=30))
            assert answer["consumers"] == ["pools"]
        print("Records set to empty with the engine on its own", list(slots))
    finally:
        subprocess.run(["docker", "stop", "--time", "30", SETUP], capture_output=True, timeout=60)
        subprocess.run(["docker", "rm", SETUP], capture_output=True, timeout=60)
    print("Store list afterwards", run("stat", "-c", "%u %a", engine / "vault/vault.json"))


def release_row(cluster, slot):
    """guides/team.md, Reconciling a held slot. Exactly one row changes."""
    answer = cluster.admin(f"""
        WITH released AS (UPDATE public.pool_account_audit
          SET outcome = 'uncertain', resolved_at = COALESCE(resolved_at, clock_timestamp()),
              reconciled_at = clock_timestamp()
          WHERE pool = 'proof' AND account = '{slot}' AND phase IN ('pending', 'claimed') AND reconciled_at IS NULL
            AND (outcome IS NULL OR outcome = 'uncertain') RETURNING 1)
        SELECT count(*) FROM released;
    """, db="managed").strip()
    assert answer == b"1", "The guide's update did not change exactly one row"


def exercise(work, host, tasks, install, node_trust, supervise, _):
    print("Expectations:", "after the fix" if FIXED else "the release of 25 December, known fault D236")
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        with pool.case("first start", release=pool.release), pool.first() as (child, task, project, token):
            life.until("a renewal of every account", 150, lambda: all(
                life.grants(host, slot) for slot in life.pooled()), child=child)
            pool.directory(project)
            life.declare(host, pool.release, project)
        everything.prepare_slack(host)
        path = pool.inputs / "watch.json"
        config = json.loads(path.read_bytes())
        config["delivery"]["providers"] = ["claude", "codex"]
        path.write_text(json.dumps(config) + "\n")
        stuck, before = {}, {}
        with pool.case("renewals that go wrong", release=pool.release), \
                pool.run("wrong", slack=True) as (child, task, project, token):
            key = life.key_of(host)
            for model in [*SHARED, *(row[0] for row in CASES.values())]:
                assert life.serves(host, key, model, seconds=60, child=child)
            print("Every account serves before anything goes wrong")
            with life.Load(key, SHARED) as load:
                with pool.case("the provider spoils a renewal"):
                    before.update(go_wrong(pool, child))
                with pool.case("the others serve meanwhile"):
                    load.report("while renewals fail", longest=30)
                since = time.time()
                with pool.case("the office route is lost for a moment"):
                    before.update(route_gone(pool, key, child))
                with pool.case("the others serve after the route came back"):
                    time.sleep(30)
                    load.report("route lost", longest=60, since=since, allowed=(200, 502, 503, -1), says_when=False)
            with pool.case("only the right accounts are out"):
                observe(pool, key, child, before)
            if FIXED:
                with pool.case("accounts that kept their sign-in renew later by themselves"):
                    renewed_later(pool, child, before)
            stuck = life.held(pool.cluster)
            print("Held accounts by the guide's query", stuck)
            with pool.case("nobody asks the provider again"):
                count = {slot: len(life.renewals(host, slot)) for slot in stuck}
                time.sleep(150)
                assert stuck and count == {slot: len(life.renewals(host, slot)) for slot in stuck}
            with pool.case("what people are told by the same writer"):
                states, notices = told(pool, task, key, "by the same writer")
                if TOLD:
                    assert len(notices) >= len(stuck) and "pending" not in states.values()
                    assert life.told_about(notices, stuck), "Not every lost account has a message"
                else:
                    print("EXPECTED RED until the second part of the fix: no message about", len(stuck),
                          "lost accounts. Messages:", len(notices))
                    assert not notices and set(states.values()) == {"pending"}, "This release tells people more than expected"
            with pool.case("a held account takes no new sign-in"):
                answers = [status for path_, status, _ in life.cli(host, "sign-in", sorted(stuck)[0], expected="refused")
                           if path_.endswith("/sign-in/start")]
                print("A new sign-in on a held account answers", answers)
                assert answers == [409]
            with pool.case("repair without a stop, same writer"):
                without_a_stop(pool, key, "k2", child)
            with pool.case("one renewal at a time"):
                life.one_at_a_time(host)
            with pool.case("nothing secret"):
                life.nothing_secret(host, tasks, project, pool.cluster)
        with pool.case("the next writer", release=pool.release), \
                pool.run("next", slack=True) as (child, task, project, token):
            rest = life.held(pool.cluster)
            with pool.case("what people are told by the next writer"):
                # A newer release has told people already, and says it only once per lost account.
                told_already = "disconnected" if TOLD else "Reconcile the account first"
                life.until("a message for every held account", 330, lambda: sum(
                    line.startswith("CRITICAL") and told_already in line
                    for line in life.slack_texts(host)) >= len(rest), every=5, child=child)
                states, notices = told(pool, task, key, "by the next writer")
                assert rest and set(states.values()) == {"uncertain"}
                assert life.told_about(notices, rest), "Not every lost account has a message"
            with pool.case("repair without a stop, next writer"):
                without_a_stop(pool, key, "k4", child)
        with pool.case("the guide's repair"):
            stuck = life.held(pool.cluster)
            print("Left for the guide's way", stuck)
            assert stuck and set(stuck.values()) <= {"claimed", "pending"}
            for slot in stuck:
                life.switch(host, f"revoked-{slot}", "by the administrator")
            started = time.time()
            set_empty(pool, stuck)
            for slot in stuck:
                release_row(pool.cluster, slot)
            assert not life.held(pool.cluster)
            print("Repaired", len(stuck), "accounts with the pool stopped in", round(time.time() - started), "s")
        with pool.case("the repaired accounts", release=pool.release), \
                pool.run("repaired", slack=True) as (child, task, project, token):
            life_member.session(host, [step for slot in stuck for step in life_member.sign_in(slot)])
            for slot in stuck:
                assert life.serves(host, key, CASES[slot][0], seconds=90, child=child)
            print("Every repaired account serves again")
            life.healthy_report(pool.release, task, ["claude", "codex"], child=child)
            life.recorded(pool.release, task, child=child)
            for line in life.slack_texts(host)[-len(stuck) - 3:]:
                print("Slack at the end:", line)
            life.one_at_a_time(host)
    finish(pool.failures)
