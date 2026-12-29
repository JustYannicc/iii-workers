"""A part of the pool dies while an account renews. What becomes of the account once a person has started the pool again?

With D280 in the tested release (writer_turn.py asks its stop code) every account has to come back. Without it a lost
one is only told. Always a fault: the pool does not come back, an account is lost that was not renewing, or a lost one
is not named by `pools admin status`.
"""
from contextlib import contextmanager
import json
import os
import signal
import subprocess
import threading
import time

import life
import observe
from cases import clean, finish

SHARED = ["gpt-5", "claude-sonnet-5-6"]
OWN = {"k2": "claude-haiku-5-5", "k3": "claude-opus-5-5", "k4": "claude-opus-5", "k5": "claude-sonnet-5-5"}
# The part that dies, the account, and what is under way.
CASES = (("watch", "k2", "hold-commit"), ("access", "k3", "hold-commit"), ("watch", "k4", "slow 15"),
         ("access", "k5", "slow 15"))
WORDS = {"hold-commit": "the store has not saved the new sign-in yet", "slow 15": "the provider is still answering"}


class Ends:
    """The end of each container of one pool, as Docker reports it."""

    def __init__(self, project):
        self.rows = []
        self.process = subprocess.Popen(
            ["docker", "events", "--filter", "type=container", "--filter", "event=die", "--filter",
             f"label=com.docker.compose.project={project}", "--format", "{{json .}}"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        for line in self.process.stdout:
            row = json.loads(line)
            words = row["Actor"]["Attributes"]
            self.rows.append((words.get("com.docker.compose.service"), int(words.get("exitCode", -1)), row["timeNano"] / 1e9))

    def close(self):
        time.sleep(1)
        self.process.kill()
        self.process.wait(timeout=10)


@contextmanager
def any_end(pool, name):
    """A pool that may end by itself with a fault, once the step has seen what it wanted."""
    seen = {}
    try:
        with pool.run(name, diagnose=False) as (child, task, project, token):
            seen["child"] = child
            yield child, task, project, token
            seen["done"] = True
    except AssertionError:
        if not (seen.get("done") and seen["child"].returncode):
            raise


def uncertain(cluster):
    return {slot for slot, (_, outcome, repaired) in life.journal(cluster).items() if outcome == "uncertain" and repaired != "t"}


def judge(finishes, role, writer, slot, serves, lost, renewing, states):
    """What is wrong after a crash. `lost` are the accounts it cost, `renewing` those with a renewal under way in it."""
    wrong = []
    if role == "watch" and writer and (writer[-1][0] == 0) != finishes:
        wrong.append(f"the writer ended with {writer[-1][0]}, the release's stop code says otherwise")
    if strangers := sorted(lost - renewing):
        wrong.append(f"lost without a renewal under way: {strangers}")
    if unnamed := sorted(one for one in lost if states[one] != "uncertain"):
        wrong.append(f"lost, and `pools admin status` does not say so: {unnamed}")
    if not serves and slot not in lost:
        wrong.append(f"{slot} does not serve, and nothing says that it is lost")
    if finishes and lost:
        wrong.append(f"lost although the writer finishes: {sorted(lost)}")
    return wrong


def crash(pool, child, project, role, slot, what):
    """Kill that part in the middle of this account's renewal, and wait for the pool's end."""
    host, state = pool.host, pool.host / "engine/state"
    before = len(life.renewals(host, slot))
    life.switch(host, f"life-{slot}", 7200)
    life.switch(host, f"exchange-{slot}", what)
    life.until(f"{slot}'s renewal", 300, lambda: len(life.renewals(host, slot)) > before, every=0.1, child=child)
    assert life.renewals(host, slot)[before]["what"] == what.split()[0], "The renewal came before the switch"
    if what == "hold-commit":
        life.until("the store to be asked to save it", 30, lambda: (state / "saving").exists(), every=0.05, child=child)
    pid, ends = observe.processes(project)[role]["State"]["Pid"], Ends(project)
    # Docker needs a moment until it reports.
    time.sleep(1)
    try:
        looked, row = time.time(), life.journal(pool.cluster).get(slot)
        os.kill(pid, signal.SIGKILL)
        killed, end = time.time(), time.monotonic() + 240
        while child.poll() is None and time.monotonic() < end:
            time.sleep(0.2)
        ended = child.poll() is not None
    finally:
        ends.close()
    print("KILLED", role, "while", WORDS[what], "| account", slot, "journal at that moment", row, "| the pool",
          f"ended after {round(time.time() - killed - 1, 1)} s, launcher exit {child.returncode}" if ended else "went on")
    print("  ends of the containers, seconds after it:", [(name, code, round(at - killed, 1)) for name, code, at in ends.rows])
    writer = [(code, round(at - killed, 1)) for name, code, at in ends.rows if name == "pools"]
    over = time.time()
    renewing = {name for name, spans in life.changes(pool.cluster).items() if any(a <= over and b >= looked for a, b in spans)}
    assert slot in renewing, "The crash came after the renewal, so it tried nothing"
    print("  renewing in the crash:", sorted(renewing))
    return before, writer, renewing


def afterwards(pool, key, slot, before, child, task):
    """Whether the account comes back by itself. Two minutes are longer than a renewal's hold after a start."""
    host = pool.host
    for model in SHARED:
        life.until(f"an answer from {model}", 90, lambda: life.serves(host, key, model), every=3, child=child)
    began, serves = time.time(), False
    while not serves and time.time() - began < 120:
        serves = life.serves(host, key, OWN[slot])
        time.sleep(0 if serves else 5)
    status, journal = life.account_status(host, slot), life.journal(pool.cluster).get(slot)
    out = slot in life.held(pool.cluster)
    report = life.only_told("the report", lambda: life.listed_report(pool.release, task, 60)[0]) or {}
    place = life.pooled().index(slot) + 1
    return {"serves": serves, "status": status, "report names it": any(row[0] == place for row in report.get("renewals") or ()),
            "renewals in the report": report.get("renewals"), "all held": life.held(pool.cluster), "journal": journal, "held": out,
            "provider asked in all": len(life.renewals(host, slot)) - before,
            "somebody has to sign in again": "no" if serves and not out else "yes" if out and status["state"] == "uncertain" else "unclear"}


def exercise(work, host, tasks, install, node_trust, supervise, _):
    told, key, known = [], None, set()
    with life.Pool(work, host, tasks, install, node_trust, supervise).ready() as pool:
        with pool.case("first start", release=pool.release), pool.first() as (child, task, project, token):
            life.until("a renewal of every account", 150, lambda: all(
                life.grants(host, slot) for slot in life.pooled()), child=child)
            pool.directory(project)
            life.declare(host, pool.release, project)
        finishes = life.JOB["finishes"]
        print("RULE", "D280 is in the tested release: every account comes back" if finishes else
              "D280 is not in the tested release: an account that was renewing may be lost, which is only told")
        for number, (role, slot, what) in enumerate(CASES):
            if slot in known:
                print("SKIPPED", role, slot, "an earlier crash has already cost this account")
                continue
            with pool.case(f"{role} dies, {WORDS[what]}", release=pool.release):
                with any_end(pool, f"killed-{number}") as (child, task, project, token):
                    key = key or life.key_of(host)
                    life.until("the account to serve", 90, lambda: life.serves(host, key, OWN[slot]), every=3, child=child)
                    already = uncertain(pool.cluster)
                    quietly, known = sorted(already - known), known | already
                    before, writer, renewing = crash(pool, child, project, role, slot, what)
                # What a person does then, with the guide's wait: a writer that was ended hard holds its lease for 30 seconds.
                clean(pool.release)
                saved = (host / "engine/state/saved-held").exists()
                for name in ("saving", "saved-held", "hold-put"):
                    (host / "engine/state" / name).unlink(missing_ok=True)
                time.sleep(30)
                with pool.run(f"again-{number}") as (child, task, project, token):
                    found = afterwards(pool, key, slot, before, child, task)
                    lost = uncertain(pool.cluster) - already
                    known |= lost
                    states = {one: found["status"]["state"] if one == slot else life.account_state(host, one) for one in lost}
                found.update({"writer's exit code and seconds": writer, "the held save landed": saved})
                told.append((role, WORDS[what], slot, found))
                print("AFTER", role, slot, json.dumps(found))
                life.one_at_a_time(host)
                wrong = judge(finishes, role, writer, slot, found["serves"], lost, renewing, states)
                if quietly:
                    wrong.append(f"lost in an ordinary stop or start before this crash: {quietly}")
                print("VERDICT", role, slot, "| lost", sorted(lost), "| wrong", wrong or "nothing")
                assert not wrong, wrong
    print("SUMMARY", life.JOB.get("commit"), "what a crash in the middle of a renewal costs")
    for role, words, slot, found in told:
        print("SUMMARY", role, "died while", words, "| account", slot, "| writer", found["writer's exit code and seconds"],
              "| serves again by itself", found["serves"], "| status", found["status"].get("state"),
              "| somebody has to sign in again:", found["somebody has to sign in again"],
              "| the operator report names it", found["report names it"], "| the guide's query names it", found["held"])
    finish(pool.failures)
