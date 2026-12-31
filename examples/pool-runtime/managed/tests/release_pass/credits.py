"""A ChatGPT account that has bought credits is left alone until they are gone. Two made-up accounts, one member."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import threading
import time

import gateway_cases
import inside_calls
from crashes import long_answer

CODE = "codex_credits_available"
SLOTS = ("a1", "a2")
# The next reading comes after a minute at most, and the report follows it.
NOTICED = 150
SOME, NONE = ({"has_credits": True, "unlimited": False, "balance": "5"}, {"has_credits": False, "unlimited": False, "balance": "0"})


def promised(source=Path("examples/cliproxy/codex_credits.go")):
    """Whether this commit knows accounts with credits."""
    return source.is_file()


def say(state, slot, credits):
    """What the made-up provider says about this account from its next reading on."""
    path, fresh = state / f"credits-{slot}", state / "credits-new"
    fresh.write_text(json.dumps(credits))
    fresh.chmod(0o444)
    fresh.rename(path)


def turns(state, kind="turns"):
    return {slot: path.stat().st_size if (path := state / f"{kind}-{slot}").exists() else 0 for slot in SLOTS}


def ask(state, key, number, *, every=1.2):
    """So many requests: how many each account served, every status, and whether an answer named the reason."""
    before, statuses, told = turns(state), [], False
    for _ in range(number):
        status, _, body = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))
        statuses.append(status)
        told = told or b"credit" in body.lower()
        # The made-up policy allows 60 requests a minute.
        time.sleep(every)
    after = turns(state)
    return {slot: after[slot] - before[slot] for slot in SLOTS}, statuses, told


def shape(release, task):
    result = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                            cwd=release, capture_output=True, timeout=10, check=False)
    return json.loads(result.stdout)["usageShape"]


def wait_shape(release, task, done):
    end = time.monotonic() + NOTICED
    while not done(found := shape(release, task)) and time.monotonic() < end:
        time.sleep(3)
    return found


def only(state, key, slot):
    """Seconds until ten requests in a row went to this account alone. Every request meanwhile has to be served."""
    began, seen = time.monotonic(), []
    while time.monotonic() - began < NOTICED:
        served, statuses, told = ask(state, key, 10)
        seen += statuses
        if served[slot] == 10:
            return round(time.monotonic() - began), seen, told
    return None, seen, told


def exercise(host, release, task, key, child):
    state, knows, begun = host / "engine/state", promised(), threading.Event()
    print("RULE", "an account with credits is left alone" if knows else "this commit doesn't know credits, so this only writes down")
    served, statuses, _ = ask(state, key, 6)
    first = max(SLOTS, key=served.get)
    other, = set(SLOTS) - {first}
    print("CREDITS without any: served by", served, "statuses", sorted(set(statuses)))
    assert set(statuses) == {200} and served[first], "A request was refused before anything happened"
    slow = state / "slow-stream"
    try:
        with ThreadPoolExecutor(max_workers=1) as worker:
            at = turns(state)
            slow.touch()
            try:
                running = worker.submit(long_answer, key, begun)
                assert begun.wait(20) and not running.done(), "The long answer never began"
            finally:
                slow.unlink()
            # The long answer decides which account gets credits, so that it runs on that one.
            after = turns(state)
            first, = (slot for slot in SLOTS if after[slot] > at[slot])
            other, = set(SLOTS) - {first}
            say(state, first, SOME)
            seconds, seen, told = only(state, key, other)
            # Asked about for a while with requests coming in: its answer has to be kept like any other's.
            began, was = time.monotonic(), turns(state, "readings")
            _, more, also = ask(state, key, 40)
            now = turns(state, "readings")
            read, lasted = {slot: now[slot] - was[slot] for slot in SLOTS}, round(time.monotonic() - began)
            seen, told = seen + more, told or also
            print("CREDITS readings at the provider in seconds", lasted, "with", len(more), "requests:",
                  read[first], "of the account with credits,", read[other], "of the other")
            found = wait_shape(release, task, lambda value: CODE in value["codes"])
            _, parts, whole = running.result(timeout=90)
        print("CREDITS on the serving account: all requests on the other after seconds", seconds, "statuses", sorted(set(seen)),
              "| report", json.dumps(found), "| the running answer came complete", whole, "parts", parts)
        if not knows:
            return
        assert seconds is not None, "The account with credits went on being used"
        assert set(seen) == {200}, "A member was refused although the other account was free"
        assert whole, "The running answer was cut"
        assert CODE in found["codes"] and "codex" not in found["checked"], "The report does not name it"
        assert not told, "A member was told about credits"
        assert read[first] <= len(more) / 4, "The provider was asked about the account with nearly every request"
        say(state, first, NONE)
        found = wait_shape(release, task, lambda value: CODE not in value["codes"] and "codex" in value["checked"])
        print("CREDITS used up: report", json.dumps(found))
        assert CODE not in found["codes"] and "codex" in found["checked"], "The report still names it"
        # Now the first one has to serve alone, however the pool chooses between two free accounts.
        say(state, other, SOME)
        seconds, seen, told = only(state, key, first)
        print("CREDITS on the other account: all requests on the first after seconds", seconds, "statuses", sorted(set(seen)))
        assert seconds is not None and set(seen) == {200} and not told, "The first account did not come back"
        assert child.poll() is None, "The pool ended"
    finally:
        for slot in SLOTS:
            (state / f"credits-{slot}").unlink(missing_ok=True)
        wait_shape(release, task, lambda value: CODE not in value["codes"])
