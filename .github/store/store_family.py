"""A week of one Claude model family is nearly used up. Do requests for another family still run freely?

Everything is made up. Of ten Claude accounts most are used up, so that the pool has to use the one or two that are left.
The provider's figures stand still, except where a step moves them. The same job runs on the commit before the change.
"""
from collections import Counter
from pathlib import Path
import threading
import time

import database
import pool14
import routes
from cases import case, finish
from pool14 import CLAUDE, SLOTS, Answer, key
from store_burst import PERSON, ROUTE_MS
from store_states import Table

ONE, TWO = CLAUDE[0], CLAUDE[1]
OPUS, FABLE = "claude-opus-5-6", "claude-fable-5-2"
TEN = 10
# On the commit before the change the figures are written down and only the fault itself is expected.
BEFORE = Path(__file__).with_name("only-before").exists()


class Provider:
    """What the provider says is used, in percent, and when the pool has read it."""

    def __init__(self, pool):
        self.pool, self.round = pool, 0

    def says(self, *, open_, fable, week=None, wait=True):
        self.round += 1
        since = time.time()
        self.pool.provider.settings(
            quota={"round": self.round, "answer": 0,
                   "used": {slot: 10 if slot in open_ or slot not in CLAUDE else 100 for slot in SLOTS}},
            family={slot: {"fable": fable.get(slot, 10), "week": (week or {}).get(slot, 10)} for slot in CLAUDE})
        end = time.time() + 150
        while wait and time.time() < end:
            if {row["slot"] for row in self.pool.provider.events("usage", since=since + 1)} >= set(CLAUDE):
                time.sleep(3)
                return
            time.sleep(0.5)
        assert not wait, "The pool did not read every account again"


def words(answers):
    return dict(Counter(f"{answer.status} {answer.code}, Retry-After {answer.retry_after}"
                        for answer in answers if not answer.complete))


def at_once(bearer, number, model, seconds=5):
    answers = [Answer("claude", bearer, model=model, last=seconds) for _ in range(number)]
    for answer in answers:
        answer.join(timeout=170)
    return answers


def in_turn(bearer, number, model):
    answers = []
    for _ in range(number):
        answer = Answer("claude", bearer, model=model)
        answer.join(timeout=170)
        answers.append(answer)
    return answers


def served(answers):
    return sum(answer.complete for answer in answers)


def by_account(pool, since):
    return dict(Counter(row["slot"] for row in pool.provider.events("turn", since=since)))


def judge(table, name, good, before, figures):
    """`good`: as it has to be after the change. `before`: what shows the fault on the commit before it."""
    if BEFORE:
        table.cell(f"BEFORE THE CHANGE, the fault shows: {name}", before, figures)
    else:
        table.cell(name, good, figures)


def nearly_empty(pool, table, provider, bearer, left):
    provider.says(open_=[ONE], fable={ONE: 100 - left})
    since = time.time()
    together = at_once(bearer, TEN, OPUS)
    judge(table, f"one account, {left} % left for Fable: ten Opus requests at once are served", served(together) == TEN,
          served(together) <= left, (served(together), words(together), by_account(pool, since)))
    provider.says(open_=[ONE], fable={ONE: 100 - left})
    since = time.time()
    after = in_turn(bearer, TEN, OPUS)
    read = len(pool.provider.events("usage", ONE, since))
    figures = (served(after), words(after), {"readings meanwhile": read, "seconds": round(time.time() - since, 1)})
    if BEFORE:
        table.note(f"FIGURES before the change, {left} % left, ten one after another", figures)
    else:
        table.cell(f"one account, {left} % left for Fable: ten Opus requests one after another", served(after) == TEN, figures)


def own_family(pool, table, provider, bearer):
    provider.says(open_=[ONE], fable={ONE: 99})
    answers = at_once(bearer, TEN, FABLE)
    table.cell("one account, 1 % left for Fable: Fable itself is still held back", 1 <= served(answers) <= 2,
               (served(answers), words(answers)))
    table.cell("no request reached the provider on a used-up limit", not pool.provider.events("full"),
               len(pool.provider.events("full")))


def rank(pool, table, provider, bearer):
    provider.says(open_=[ONE, TWO], fable={ONE: 99}, week={ONE: 10, TWO: 50})
    since = time.time()
    answers = in_turn(bearer, TEN, OPUS)
    took = by_account(pool, since)
    judge(table, "two accounts: the one with more of the common week left gets the Opus requests",
          served(answers) == TEN and took.get(ONE, 0) == TEN, took.get(TWO, 0) >= TEN - 1, (served(answers), took))


def runs_out(pool, table, provider, bearer, open_):
    """Fable's week goes from 1 % left to nothing while eight agents work with Opus."""
    name = "two accounts" if len(open_) == 2 else "one account"
    provider.says(open_=open_, fable={ONE: 99})
    seen, end, lock = [], time.time() + 160, threading.Lock()

    def agent():
        while time.time() < end:
            began = time.time()
            answer = Answer("claude", bearer, model=OPUS, last=3)
            answer.join(timeout=170)
            with lock:
                seen.append((began, answer))
            time.sleep(1)

    threads = [threading.Thread(target=agent, daemon=True) for _ in range(8)]
    for thread in threads:
        thread.start()
    time.sleep(20)
    provider.says(open_=open_, fable={ONE: 100}, wait=False)
    changed = time.time()
    for thread in threads:
        thread.join(timeout=200)
    read = next((row["at"] / 1000 for row in pool.provider.events("usage", ONE, changed)), changed)
    # A request that began just before can still meet it.
    early = [answer for at, answer in seen if at < read - 2]
    # The proxy rests the account for one reading at most, and the first choice after that is the last resort.
    middle = [(at, answer) for at, answer in seen if read - 2 <= at < read + 50]
    late = [answer for at, answer in seen if at >= read + 50]
    bad = [answer for _, answer in seen if not answer.complete]
    figures = {"asked": len(seen), "before the pool read it": (len(early), words(early)),
               "in the 50 s after": (len(middle), words([answer for _, answer in middle])),
               "later": (len(late), words(late)), "by account": by_account(pool, changed)}
    if BEFORE:
        table.note(f"FIGURES before the change, {name}, Fable's week runs out while eight agents work with Opus", figures)
        return
    table.cell(f"{name}: nobody is refused before Fable's week runs out", served(early) == len(early), figures)
    # A last resort that meets a new reading right before it is sent is refused, as it was before the change.
    table.cell(f"{name}: 50 s after it ran out Opus is served again, but for two at most that meet a new reading",
               late and len(late) - served(late) <= 2, (len(late), words(late)))
    table.cell(f"{name}: whoever is refused in between is told 1 to 45 seconds", all(
        answer.status in (429, 503) and 1 <= int(answer.retry_after or 0) <= 45
        for _, answer in middle if not answer.complete), words([answer for _, answer in middle]))
    if len(open_) == 2:
        table.cell(f"{name}: at most one refusal for each agent", len(bad) <= 8, (len(bad), words(bad)))
    else:
        table.note(f"FIGURES, {name}: refused in all", (len(bad), words(bad)))


def used_up(pool, table, provider, bearer):
    provider.says(open_=[ONE], fable={ONE: 100})
    since = time.time()
    answers = at_once(bearer, TEN, OPUS)
    table.cell("one account, nothing left for Fable: ten Opus requests at once are served, as before", served(answers) == TEN,
               (served(answers), words(answers), by_account(pool, since)))
    fable = at_once(bearer, 2, FABLE)
    table.cell("one account, nothing left for Fable: Fable is refused", served(fable) == 0, words(fable))


def exercise(place, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(place, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("family", failures)
    pool14.MODELS["claude"].append(FABLE)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=TEN + 2, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)
        # Fable's week is in the first reading already, as it would be with a real account.
        pool14.Provider(host).settings(family={slot: {"fable": 10, "week": 10} for slot in CLAUDE})
        with case(failures, "family", release=release), pool14.started(host, release, tasks / "family") as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=2)
            pool.front()
            provider = Provider(pool)

            def step(name, work, *more):
                # A member's key lasts for minutes only, so each step signs in anew.
                with case(failures, name):
                    work(pool, table, provider, key(host), *more)

            step("5 % left", nearly_empty, 5)
            step("1 % left", nearly_empty, 1)
            step("Fable itself", own_family)
            step("the rank", rank)
            step("runs out, two accounts", runs_out, [ONE, TWO])
            step("runs out, one account", runs_out, [ONE])
            step("nothing left", used_up)
    table.sign_ins()
    finish(failures)
