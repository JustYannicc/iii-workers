"""What the outside reader says about an account that is lost, over a replacement, a planned stop and the repair (D272).

It reports the account while its renewal is late. The account is then lost. Both a new proxy, which has forgotten it, and
a new start may bring no all-clear while it is out. Once it is signed in again there is one, and nothing after it.
"""
import json
import re
import time

import host_observer
import inside
import inside_replacements
import life
import life_member
import outside
import verdicts
from cases import finish
from managed import reader_rules as rules

SHARED = ["gpt-5", "claude-sonnet-5-6"]
SLOT, OWN = "k2", "claude-haiku-5-5"
# The all-clear comes three minutes after the last problem. This is longer than that and the first inventory together.
QUIET = 300


def said(messages):
    """Everything the reader said, by the names of its sentences. The first message is the one of its setup."""
    found = []
    for text in messages.texts()[1:]:
        line = re.sub(r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC ", "", text)
        found.append(next((name for name, sentence in rules.SENTENCES.items() if line.startswith(sentence)), "unknown"))
    assert "unknown" not in found, "The reader said something that is not one of its sentences"
    return found


def memory():
    state = json.loads(outside.STATE.read_bytes())
    return {"open": state["open"], "reported": state["reported"]}


def listed(pool, task):
    """The reason the operator report gives for this account. None if it lists others or nobody, "unknown" without a list."""
    found = life.listed_report(pool.release, task, 90)[0].get("renewals")
    return "unknown" if found is None else dict(found).get(life.pooled().index(SLOT) + 1)


def reported(pool, messages, child):
    """The provider has trouble with this account until the reader says so, and then refuses it for good."""
    host, before = pool.host, len(life.renewals(pool.host, SLOT))
    # Only a new sign-in gets this. The renewals until then all fail.
    life.switch(host, f"life-{SLOT}", 7200)
    life.switch(host, f"exchange-{SLOT}", "error")
    life.until("the late renewal", 480, lambda: len(life.renewals(host, SLOT)) > before, child=child)
    assert life.renewals(host, SLOT)[before]["what"] == "error", "The renewal came before the switch"
    began = time.time()

    def told():
        if not (life.folder(host) / f"exchange-{SLOT}").exists():
            life.switch(host, f"exchange-{SLOT}", "error")
        return "renewal" in said(messages)

    life.until("the reader's message about the account", 400, told, child=child)
    print("The reader reported the account", round(time.time() - began), "s after its first failed renewal. Tries",
          len(life.renewals(host, SLOT)) - before, "| reader", memory())
    life.switch(host, f"exchange-{SLOT}", "refuse")
    life.until("the refusal", 600, lambda: life.events(host, slot=SLOT, kind="renewal", step="end", result="refused"), child=child)


def lost(pool, task, child):
    life.until("the account to be lost", 330, lambda: life.journal(pool.cluster)[SLOT][1] == "uncertain", every=5, child=child)
    life.until("the account in the operator report", 150, lambda: listed(pool, task) in ("lost", "unconfirmed"), every=5, child=child)


def no_all_clear(pool, messages, task, child, what, seconds=QUIET):
    """The account is out all this time. The reader keeps the report open and owes an all-clear that it does not give."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        assert child.poll() is None, "The pool ended"
        assert "cleared" not in said(messages), f"An all-clear {what} although the account is out"
        time.sleep(5)
    found = {"report": listed(pool, task), "reader": memory(), "said": said(messages), "status": life.account_state(pool.host, SLOT)}
    print("No all-clear", what, "in", seconds, "s:", found)
    verdicts.check(verdicts.no_all_clear(found))


def repaired(pool, messages, key, child):
    life_member.session(pool.host, [
        {"name": f"disconnect-{SLOT}", "args": ["pools", "admin", "disconnect", SLOT],
         "mentions": ["Account disconnected. Routing has stopped"]}, *life_member.sign_in(SLOT)])
    assert life.serves(pool.host, key, OWN, seconds=90, child=child) and SLOT not in life.held(pool.cluster)
    began = time.time()
    life.until("the all-clear", 600, lambda: "cleared" in said(messages), every=2, child=child)
    print("The all-clear came", round(time.time() - began), "s after the account served again")
    time.sleep(120)


def exercise(work, host, tasks, install, node_trust, supervise, _):
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        with pool.case("first start", release=pool.release), pool.first() as (child, task, project, token):
            life.until("a renewal of every account", 150, lambda: all(
                life.grants(host, slot) for slot in life.pooled()), child=child)
            pool.directory(project)
            life.declare(host, pool.release, project)
        observer = host_observer.HostObserver(pool.release)
        with pool.case("the outside reader and a lost account", release=pool.release), \
                outside.installed(pool.release) as messages:
            try:
                with pool.run("reported") as (child, task, project, token):
                    key = life.key_of(host)
                    assert life.serves(host, key, OWN, seconds=60, child=child)
                    reported(pool, messages, child)
                    lost(pool, task, child)
                    print("The account is lost. The reader said", said(messages), memory())

                    def serve(_task, _project, after):
                        assert inside.wait_front(child, after)["available"]
                        for model in SHARED:
                            life.serves(host, key, model, seconds=90, child=child)
                        return time.time_ns()

                    # The health files stay in the folder of the first task.
                    _, project, token = inside_replacements.replacement(
                        child, observer, pool.cluster, task, project, token, 0, 81, serve)
                    life.until("the reader's word on the replacement", 60, lambda: "recovered" in said(messages), child=child)
                    no_all_clear(pool, messages, task, child, "after the replacement, with a new proxy")
                # The reader looks every five seconds and has to see that the pool is stopped.
                time.sleep(20)
                with pool.run("started-again") as (child, task, project, token):
                    for model in SHARED:
                        assert life.serves(host, key, model, seconds=90, child=child)
                    no_all_clear(pool, messages, task, child, "after a planned stop and a new start")
                    repaired(pool, messages, key, child)
                    assert listed(pool, task) is None, "The report still lists the account"
                    life.one_at_a_time(host)
                time.sleep(20)
                names = said(messages)
                verdicts.check(verdicts.reader(names))
                print("Said besides:", [name for name in names if name not in ("renewal", "recovered", "cleared")] or "nothing")
            finally:
                print("The outside reader said, in order:", life.only_told("the messages", lambda: said(messages)))
    finish(pool.failures)
