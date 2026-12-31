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
import verdicts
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
# Word for word from the operator guide, section 12, "If the sign-out does not even begin", and the block it points to.
EMPTY = """docker exec pool-vault-setup iii --no-update-check call secrets::set \\
  --json '{"name":"pool.<slot>","value":"empty","consumers":["pools"]}' \\
  --engine ws://127.0.0.1:39869 --no-follow
"""
RELEASE_ROW = """BEGIN;
UPDATE pool_account_audit
SET outcome = 'uncertain',
    resolved_at = COALESCE(resolved_at, clock_timestamp()),
    reconciled_at = clock_timestamp()
WHERE pool = '<pool>' AND account = '<slot>'
  AND phase IN ('pending', 'claimed') AND reconciled_at IS NULL
  AND (outcome IS NULL OR outcome = 'uncertain');
"""


def lost():
    return {slot for slot, row in CASES.items() if row[3 if FIXED else 2]}


def places(*slots):
    """Places in the accounts file, counted from one, as the operator report gives them."""
    order = life.pooled()
    return {order.index(slot) + 1 for slot in slots}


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
    # The pool takes its reading in the first second of a minute. One without the route would be stale for a good reason.
    at += (4 - (at + 71)) % 60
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
    return {**before, "route": down * 1000, "away": lasted}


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

    def tell(slot, model, what, state):
        status, retry, body = life.ask(key, model)
        try:
            code = json.loads(body).get("error")
            code = code.get("code") or code.get("type") if isinstance(code, dict) else code
        except (ValueError, AttributeError):
            code = "answer"
        print("Account", slot, what, "| its model answers", status, code if status != 200 else "", "retry", retry,
              "| status", state, "| journal", life.journal(pool.cluster).get(slot),
              "| asked the provider", len(life.renewals(host, slot)) - before.get(slot, 0))

    for slot, (model, what, *_) in CASES.items():
        # That the pool answers this question for every account is a judgement. The rest of the line is not.
        state = life.account_state(host, slot)
        life.only_told(f"what {slot} does", lambda: tell(slot, model, what, state))
    verdicts.check(verdicts.out(out, lost()))
    for model in SHARED:
        assert life.serves(host, key, model, seconds=30, child=child)


def told(pool, task, key, when):
    """Every word an administrator gets about the accounts that are out."""
    short, rows = life.listed_report(pool.release, task) if TOLD else life.writer_report(pool.release, task)
    states = {slot: life.account_state(pool.host, slot) for slot in life.held(pool.cluster)}
    notices = [line for line in life.slack_texts(pool.host) if line.startswith("CRITICAL") and "disconnected" in line]
    print("Told", when, "| status of the held accounts", states, "| operator report", short)
    print("Told", when, "| current rows of the report", sorted(rows))
    for line in life.slack_texts(pool.host):
        print("Slack", when, line)
    return states, notices, short.get("renewals")


def without_a_stop(pool, key, slot, child):
    """Sign the held account out and in again while the pool runs."""
    life_member.session(pool.host, [
        {"name": f"disconnect-{slot}", "args": ["pools", "admin", "disconnect", slot],
         "mentions": ["Account disconnected. Routing has stopped"]}, *life_member.sign_in(slot)])
    assert life.serves(pool.host, key, CASES[slot][0], seconds=90, child=child)
    assert slot not in life.held(pool.cluster)
    print("Repaired without a stop:", slot)


REFUSES = "engine/state/refuse-puts"


def how_soon(pool, before, slots):
    """Minutes from each loss to its message. Messages name no account, so they are matched in order, by provider."""
    late = []
    for provider in ("codex", "claude"):
        losses = sorted(life.renewals(pool.host, slot)[before[slot]]["at"] / 1000 for slot in slots
                        if life.SLOTS[slot]["provider"] == provider)
        found = [(at, incident) for at, line, incident in life.slack_lines(pool.host)
                 if line.startswith(f"CRITICAL · {provider}") and "disconnected" in line]
        messages = sorted(at for at, _ in found)
        waits = [round((at - lost) / 60, 1) for lost, at in zip(losses, messages)]
        print("Minutes from a loss to its message,", provider, waits, "losses", len(losses), "messages", len(messages))
        late += verdicts.messages(waits, len(losses), len(messages))
        assert len(messages) == len({incident for _, incident in found}), "Not one message for each loss"
    marked = pool.cluster.admin("""
        SELECT account, round(extract(epoch FROM resolved_at - started_at)) FROM public.pool_account_audit
        WHERE pool = 'proof' AND operation = 'refresh' AND outcome = 'uncertain' AND reconciled_at IS NULL;
    """, db="managed").decode().split()
    print("Seconds from the claim until an account counts as lost", marked)
    verdicts.check(verdicts.marked([int(row.split("|")[1]) for row in marked], len(slots)) + late)


def says(slot, name, *words):
    """What the built command tells an administrator. Each of these words has to be there."""
    return [{"name": f"{name}-{number}", "args": ["pools", "admin", "status", slot], "mentions": [text]}
            for number, text in enumerate(words)]


def reconnected(pool, count, child):
    """Whoever repaired an account hears that it worked."""
    life.until(f"{count} messages that an account is back", 400, lambda: len(
        life.alarms(pool.host, "RECOVERED", "reconnected")) >= count, every=5, child=child)
    back, alarmed = life.alarms(pool.host, "RECOVERED", "reconnected"), life.alarms(pool.host)
    print("Messages that an account is back", len(back), "that one is lost", len(alarmed))
    verdicts.check(verdicts.repairs(len(back), count, len(alarmed), len(lost())))
    assert len(back) == len(set(back)) and len(alarmed) == len(set(alarmed)) and set(back) <= set(alarmed), "One incident twice"


def store_refuses(pool, key, slot, child):
    """The provider has renewed the account, and the store refuses the new sign-in for four and a half minutes."""
    host = pool.host
    before, alarms = len(life.renewals(host, slot)), [line for line in life.slack_texts(host) if line.startswith("CRITICAL")]
    life.switch(host, f"life-{slot}", 7200)
    life.switch(host, f"exchange-{slot}", "refuse-commit")
    life.until(f"{slot}'s renewal", 560, lambda: len(life.renewals(host, slot)) > before, child=child)
    asked = life.renewals(host, slot)[before]
    assert asked["what"] == "refuse-commit", "The renewal came before the switch"
    # Longer than the time after which a lost renewal is told, and before the store is asked again at 341 seconds.
    time.sleep(max(0, asked["at"] / 1000 + 240 - time.time()))
    answer = life.account_status(host, slot)
    life_member.session(host, says(slot, "status-storing", "waiting for the secret store. Do nothing"))
    now = [line for line in life.slack_texts(host) if line.startswith("CRITICAL")]
    report = life.listed_report(pool.release, pool.tasks / "wrong", 30)[0]
    print("Store refuses", slot, "| status", answer, "| report", report, "| new alarms", now[len(alarms):])
    (host / REFUSES).unlink()
    print("The store takes writes again, seconds after the renewal", round(time.time() - asked["at"] / 1000))
    assert answer == {"state": "pending", "reason": "secret_store"} and now == alarms
    place, = places(slot)
    assert any(row[0] == place and row[1] in ("unconfirmed", "secret_store") for row in report["renewals"] or ()), "Report"
    life.until(f"{slot} to serve again by itself", 330, lambda: life.serves(host, key, CASES[slot][0]), every=3, child=child)
    assert len(life.renewals(host, slot)) == before + 1 and slot not in life.held(pool.cluster)
    print("The account came back by itself, seconds after its renewal", round(time.time() - asked["at"] / 1000))
    # Two more of Watch's checks.
    time.sleep(130)
    assert [line for line in life.slack_texts(host) if line.startswith("CRITICAL")] == alarms, "An alarm came later"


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
        for number, slot in enumerate(slots):
            before = stored(pool.host)
            answer = json.loads(run("bash", "-eo", "pipefail", "-c", EMPTY.replace("<slot>", slot), cwd=pool.release, timeout=30))
            assert answer["consumers"] == ["pools"]
            after = stored(pool.host)
            new = [value == "empty" for reference, value in after.items() if reference not in before]
            gone = len(before.keys() - after.keys())
            changed = sum(after[reference] != before[reference] for reference in before.keys() & after.keys())
            print("The guide's block for", slot, "| new records that say empty", new, "| records gone", gone, "| others changed", changed)
            print("The answer names the backend", answer.get("backend"))
            # The worker drops an old record a moment later, so the one of the slot before may go only now.
            verdicts.check(verdicts.emptied(new, max(0, gone - number), changed))
        print("Records set to empty with the engine on its own", list(slots))
    finally:
        subprocess.run(["docker", "stop", "--time", "30", SETUP], capture_output=True, timeout=60)
        subprocess.run(["docker", "rm", SETUP], capture_output=True, timeout=60)
    print("Store list afterwards", run("stat", "-c", "%u %a", engine / "vault/vault.json"))


def release_row(cluster, slot):
    """The guide's transaction as it stands. Its reader ends it with COMMIT after UPDATE 1, otherwise with ROLLBACK."""
    text = RELEASE_ROW.replace("<pool>", "proof").replace("<slot>", slot)
    said = cluster.admin(text + """\\set changed :ROW_COUNT
\\echo UPDATE :changed
SELECT :changed = 1 AS one \\gset
\\if :one
COMMIT;
\\else
ROLLBACK;
\\endif
""", db="managed").strip()
    print("The guide's transaction said", said.decode())
    assert said == b"UPDATE 1", "The guide's update did not change exactly one row"


def stored(host):
    """What the made-up store holds. Never printed."""
    return json.loads((host / "engine/state/proof-vault.json").read_bytes())


def signed_in(host):
    return {slot: len([row for row in life.events(host, slot=slot, kind="sign-in", step="end", result="sent")]) for slot in life.pooled()}


def only_these_are_out(pool, key, emptied, before, child):
    """After the block every other account serves, and nobody had to sign it in again."""
    host = pool.host
    for slot, (model, *_) in CASES.items():
        if slot not in emptied:
            life.until(f"{slot} to serve", 90, lambda: life.serves(host, key, model), every=3, child=child)
    for model in SHARED:
        assert life.serves(host, key, model, seconds=30, child=child)
    # The others have just served. Asking them once more could meet a passing refusal.
    is_out = sorted(slot for slot in emptied if not life.serves(host, key, CASES[slot][0]))
    again = sorted(slot for slot, count in signed_in(host).items() if count != before[slot])
    print("After the guide's block and a start: out", is_out, "expected", sorted(emptied), "| signed in again", again)
    verdicts.check(verdicts.only_the_emptied(is_out, emptied, again))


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
        stuck, before, signed = {}, {}, {}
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
                    # Without the route nobody can renew or be reached. A provider's accounts come back within 45 seconds after it.
                    load.report("route lost", longest=round(before.get("away", 15) + 45), since=since, allowed=(200, 502, 503, -1), says_when=False)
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
                states, notices, listed = told(pool, task, key, "by the same writer")
                if TOLD:
                    verdicts.check(verdicts.told_by_the_same_writer(listed, places(*stuck), states, notices, life.slack_texts(host)))
                    how_soon(pool, before, stuck)
                    life_member.session(host, says("k2", "status-lost", "Run pools admin disconnect"))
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
                if TOLD:
                    # Time for three connected readings before its next renewal.
                    life.switch(host, "life-k2", 900)
                without_a_stop(pool, key, "k2", child)
                if TOLD:
                    reconnected(pool, 1, child)
            if TOLD:
                with pool.case("the store refuses for a while and nobody is alarmed"):
                    try:
                        store_refuses(pool, key, "k2", child)
                    finally:
                        (host / REFUSES).unlink(missing_ok=True)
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
                states, notices, listed = told(pool, task, key, "by the next writer")
                if life.lists_lost(pool.release):
                    out = {row[0] for row in listed or () if row[1] in ("lost", "unconfirmed")}
                    print("Lost accounts in the list after the restart", sorted(out), "expected", sorted(places(*rest)))
                    verdicts.check(verdicts.told_by_the_next_writer(listed, places(*rest), states))
                else:
                    print("Not on this release: the list of lost accounts starts empty after a restart")
                assert rest and set(states.values()) == {"uncertain"}
                assert life.told_about(notices, rest), "Not every lost account has a message"
            with pool.case("repair without a stop, next writer"):
                # One of each provider. By now both read uncertain.
                for slot in ("k4", "c2"):
                    without_a_stop(pool, key, slot, child)
                if TOLD:
                    reconnected(pool, 3, child)
        with pool.case("the guide's repair"):
            stuck = life.held(pool.cluster)
            print("Left for the guide's way", stuck)
            assert stuck and set(stuck.values()) <= {"claimed", "pending"}
            for slot in stuck:
                life.switch(host, f"revoked-{slot}", "by the administrator")
            started, signed = time.time(), signed_in(host)
            set_empty(pool, stuck)
            for slot in stuck:
                release_row(pool.cluster, slot)
            assert not life.held(pool.cluster)
            print("Repaired", len(stuck), "accounts with the pool stopped in", round(time.time() - started), "s")
        with pool.case("the repaired accounts", release=pool.release), \
                pool.run("repaired", slack=True) as (child, task, project, token):
            with pool.case("the guide's block cost no other account"):
                only_these_are_out(pool, key, set(stuck), signed, child)
            life_member.session(host, [step for slot in stuck for step in life_member.sign_in(slot)])
            for slot in stuck:
                assert life.serves(host, key, CASES[slot][0], seconds=90, child=child)
            print("Every repaired account serves again")
            life.healthy_report(pool.release, task, ["claude", "codex"], child=child)
            life.recorded(pool.release, task, child=child)
            if TOLD:
                reconnected(pool, 4, child)
            for line in life.slack_texts(host)[-len(stuck) - 3:]:
                print("Slack at the end:", line)
            life.one_at_a_time(host)
    finish(pool.failures)
