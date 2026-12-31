"""A week of one Claude model family is nearly used up. Do requests for another family still run freely?

Everything is made up. Of ten Claude accounts most are used up, so that the pool has to use the one or two that are left.
The provider's figures stand still, except where a step moves them. Between two starts the pool asks the usage page only
twice an hour and goes by what the answers say, so a figure moves here by an answer to one Fable request on the account
itself, and only downwards. What has to go up again waits for the second start, which asks the page of every account.
"""
from collections import Counter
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


def figures(open_, fable, week=None):
    """The provider's words: used up but for the accounts in `open_`, and what is used of Fable's and the common week."""
    return {"quota": {"round": 1, "answer": 0, "used": {
                slot: 10 if slot in open_ or slot not in CLAUDE else 100 for slot in SLOTS}},
            "family": {slot: {"fable": fable.get(slot, 10), "week": (week or {}).get(slot, 10)} for slot in CLAUDE}}


# The first start: two accounts. Fable can only go to the first, whose week for it is nearly empty.
FIRST = {"open_": [ONE, TWO], "week": {ONE: 10, TWO: 50}}
# The second: one account, first with 5 % left for Fable.
SECOND = {"open_": [ONE]}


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


def told(pool, table, bearer, fable, start):
    """The provider moves Fable's week of the first account, and one Fable request there brings the word back."""
    pool.provider.settings(**figures(start["open_"], {ONE: fable, TWO: 100}, start.get("week")))
    since = time.time()
    answer, = in_turn(bearer, 1, FABLE)
    what = "full" if fable >= 100 else "turn"
    seen = [row for row in pool.provider.events(what, ONE, since=since) if row["model"] == FABLE]
    table.cell(f"one Fable request met the account with {100 - fable} % left for it, so the pool has heard", len(seen) == 1,
               (answer.status, answer.code, answer.retry_after, len(seen)))
    return seen[0]["at"] / 1000 if seen else since


def rank(pool, table, bearer):
    since = time.time()
    answers = in_turn(bearer, TEN, OPUS)
    took = by_account(pool, since)
    table.cell("two accounts: the one with more of the common week left gets the Opus requests",
               served(answers) == TEN and took.get(ONE, 0) == TEN, (served(answers), took))


def nearly_empty(pool, table, bearer, left):
    since = time.time()
    together = at_once(bearer, TEN, OPUS)
    table.cell(f"one account, {left} % left for Fable: ten Opus requests at once are served", served(together) == TEN,
               (served(together), words(together), by_account(pool, since)))
    since = time.time()
    after = in_turn(bearer, TEN, OPUS)
    table.cell(f"one account, {left} % left for Fable: ten Opus requests one after another", served(after) == TEN,
               (served(after), words(after), {"seconds": round(time.time() - since, 1)}))


def own_family(pool, table, bearer):
    # The pool hands out one list of the accounts for 45 seconds. One from before the answer that said 1 % still says 5 %,
    # and by that several fit at once. So wait until every list is newer than that answer.
    waited = max(0, pool.heard + 50 - time.time())
    time.sleep(waited)
    table.note("seconds waited for a list that knows of the 1 %", round(waited))
    since = time.time()
    answers = at_once(bearer, TEN, FABLE)
    table.cell("one account, 1 % left for Fable: Fable itself is still held back", 1 <= served(answers) <= 2,
               (served(answers), words(answers)))
    full = pool.provider.events("full", since=since)
    table.cell("no request reached the provider on a used-up limit", not full, len(full))
    # What was served is booked until the next list, and with 1 % left nothing else fits beside it. The next step's one
    # Fable request has to reach the account, so wait for that list too.
    time.sleep(50)


def runs_out(pool, table, bearer, start):
    """Fable's week goes from 1 % left to nothing while eight agents work with Opus. One Fable request finds out."""
    name = "two accounts" if len(start["open_"]) == 2 else "one account"
    began, seen, end, lock = time.time(), [], time.time() + 110, threading.Lock()

    def agent():
        while time.time() < end:
            asked = time.time()
            answer = Answer("claude", bearer, model=OPUS, last=3)
            answer.join(timeout=170)
            with lock:
                seen.append((asked, answer))
            time.sleep(1)

    threads = [threading.Thread(target=agent, daemon=True) for _ in range(8)]
    for thread in threads:
        thread.start()
    time.sleep(20)
    heard = told(pool, table, bearer, 100, start)
    for thread in threads:
        thread.join(timeout=200)
    # A request that began just before can still meet it.
    early = [answer for at, answer in seen if at < heard - 2]
    # A request that meets the new word right before it is sent can be told to come back. The pool looks at an account
    # again within 45 seconds at most.
    middle = [answer for at, answer in seen if heard - 2 <= at < heard + 50]
    late = [answer for at, answer in seen if at >= heard + 50]
    bad = [answer for _, answer in seen if not answer.complete]
    what = {"asked": len(seen), "before the pool heard it": (len(early), words(early)),
            "in the 50 s after": (len(middle), words(middle)), "later": (len(late), words(late)),
            "by account": by_account(pool, heard)}
    table.cell(f"{name}: no Opus request is refused before Fable's week runs out", early and served(early) == len(early), what)
    # Without anything left for Fable the account is a last resort. One that meets a new word on it is refused, as before.
    table.cell(f"{name}: 50 s after it ran out Opus is served again, but for two at most that meet a new word",
               late and len(late) - served(late) <= 2, (len(late), words(late)))
    table.cell(f"{name}: whoever is refused in between is told 1 to 45 seconds", all(
        answer.status in (429, 503) and 1 <= int(answer.retry_after or 0) <= 45 for answer in middle if not answer.complete),
               words(middle))
    table.cell(f"{name}: at most one refusal for each agent", len(bad) <= 8, (len(bad), words(bad)))
    table.cell(f"{name}: Opus went on on the account without anything left for Fable", what["by account"].get(ONE, 0) > 0,
               what["by account"])
    table.note(f"FIGURES, {name}: seconds, refused in all", (round(time.time() - began), len(bad)))


def used_up(pool, table, bearer):
    since = time.time()
    answers = at_once(bearer, TEN, OPUS)
    table.cell("one account, nothing left for Fable: ten Opus requests at once are served", served(answers) == TEN,
               (served(answers), words(answers), by_account(pool, since)))
    since = time.time()
    fable = at_once(bearer, 2, FABLE)
    table.cell("one account, nothing left for Fable: Fable is refused", served(fable) == 0, words(fable))
    full = pool.provider.events("full", since=since)
    table.cell("the pool refuses it by itself, the provider isn't asked", not full, len(full))


def exercise(place, host, tasks, installer, node_trust):
    ca, candidate = pool14.install(place, host, installer, node_trust)
    release, failures = candidate.directory, []
    table = Table("family", failures)
    pool14.MODELS["claude"].append(FABLE)
    with database.provision(host, release, ca) as (dsn, _), routes.issuer(host, ca, dsn) as check:
        pool14.prepare(host, ca, streams=TEN + 2, person=PERSON)
        pool14.route_takes(host, ROUTE_MS)

        def step(name, work, *more):
            # A member's key lasts for minutes only, so each step signs in anew.
            with case(failures, name):
                work(pool, table, key(host), *more)

        # Fable's week is in the first reading of each start already, as it would be with a real account.
        pool14.Provider(host).settings(**figures(FIRST["open_"], {ONE: 99, TWO: 100}, FIRST["week"]))
        with case(failures, "two accounts", release=release), pool14.started(host, release, tasks / "two") as pool:
            table.note("seconds to ready", round(pool.ready(), 1))
            check(pool.project, candidate.images, directory_only=True, seeded=2)
            pool.front()
            step("the rank", rank)
            step("runs out, two accounts", runs_out, FIRST)
        pool14.Provider(host).settings(**figures(SECOND["open_"], {ONE: 95, TWO: 100}))
        with case(failures, "one account", release=release), pool14.started(host, release, tasks / "one") as pool:
            table.note("seconds to ready again", round(pool.ready(), 1))
            pool.front()
            step("5 % left", nearly_empty, 5)
            with case(failures, "from 5 to 1 %"):
                pool.heard = told(pool, table, key(host), 99, SECOND)
            step("1 % left", nearly_empty, 1)
            step("Fable itself", own_family)
            step("runs out, one account", runs_out, SECOND)
            step("nothing left", used_up)
    table.sign_ins()
    finish(failures)
