"""One of two needed accounts is signed out: the forecast keeps its count, and the dial says why it is gone."""
import json
from pathlib import Path
import time

import console_browser
import gateway_wire
import inside_calls
import inside_panels
import observe
import sampling
import seeded_weeks
from cases import case, finish, open_front, wait_ready

PAID = 2
# The last minutes before a sign-out are estimated. Watch needs a reading from well before them.
SETTLED = 200


def exercise(host, tasks, candidate, previous, cluster, supervise, _, cutoff):
    try:
        rehearse(host, tasks, candidate, previous, cluster, supervise, cutoff)
    finally:
        console_browser.remove()


def promised(source=Path("packages/health-contract/src/gauges.ts")):
    """Whether this commit says on the page that an account is signed out."""
    return "signedOut" in source.read_text()


def look(task, project, cluster, name):
    """What the two panels answer after Watch's next reading but one, so that a whole minute lies after the last step."""
    for _ in range(2):
        inside_panels.wait_for_tick(task, time.time_ns() // 1_000_000)
    rows = dict(inside_panels.reads(project, cluster, "account"))
    gauge, forecast = (rows[key].split() for key in ("gauges", "forecast"))
    dial = dict(zip(("state", "out", "of", "spare"), gauge[1:5]))
    count = dict(zip(("quality", "required", "paid", "healthy", "additional", "seconds"), forecast[1:7]))
    print("SIGNED OUT", name, "| dial", json.dumps(dial), "| forecast", json.dumps(count), flush=True)
    return dial, count


def accounts(number):
    return f"{number} account{'' if number == 1 else 's'}"


def verdict(count):
    """The page's chip and words, worked out from the answer as the page does."""
    needed, paid, healthy, more = (int(count[key]) for key in ("required", "paid", "healthy", "additional"))
    out = min(paid, needed) - healthy
    if more > 0:
        return "Tight", f"Current enrolment needs {accounts(needed)}; the pool pays for {paid}" + (
            f", and {healthy} work now." if out > 0 else ".")
    covers = f"{accounts(needed)} cover{'s' if needed == 1 else ''} current enrolment"
    if out > 0:
        return "Sign in", f"{covers} once {out} {'is' if out == 1 else 'are'} signed in."
    return "Covered", covers + "."


def whole(dial, count, least):
    assert dial["state"] == "ready" and dial["spare"] != "none", "The dial shows no figure"
    assert count["quality"] == "ready" and int(count["paid"]) == int(count["healthy"]) == PAID
    assert int(count["required"]) >= least, "The count fell"


def rehearse(host, tasks, candidate, previous, cluster, supervise, cutoff):
    release, new, failures = candidate.directory, promised(), []
    print("RULE", "the count stays and the dial says why" if new else "older release: the count goes, nothing says why")
    seeded_weeks.seed(host, cluster, cutoff)
    task = tasks / "signed-out"
    with supervise(host, release, task, "--sampling-inputs", supervised_front=True, console=True,
                   previous=previous) as (child, log):
        project, token = wait_ready(child, task, log)
        open_front(project, child, token, console=True)
        inside_calls.exercise(host, cluster)
        writer = observe.processes(project)["pools"]["Id"]

        def admin(*args):
            # Gateway lets one address start three administrator sign-ins in a row and then one every ten seconds.
            time.sleep(12)
            gateway_wire.cli(host, inside_calls.request, list(args))

        ready = (task / "ready").stat().st_mtime
        time.sleep(max(0, ready + SETTLED + 60 - time.time()))
        console_browser.start(release)
        with console_browser.tab(host) as page:
            def shows(dial_words, forecast_words):
                page.ask("again")
                for panel, words in (("gauges", dial_words), ("forecast", forecast_words)):
                    for text in words:
                        page.ask(f"says {panel} {text}")

            page.ask("panels")
            with case(failures, "before: dial and count"):
                dial, before = look(task, project, cluster, "before")
                whole(dial, before, PAID)
                assert int(before["required"]) >= PAID, "The pool does not need both accounts, so this would prove nothing"
                shows([], verdict(before))
                page.ask("pictures signed-out-1-before")
            least = int(before["required"])
            with case(failures, "one account signed out"):
                admin("admin", "disconnect", "a2")
                dial, count = look(task, project, cluster, "signed out")
                if new:
                    assert (dial["state"], dial["out"], dial["of"]) == ("unavailable", "1", str(PAID)), "The dial does not say why"
                    assert count["quality"] == "ready" and int(count["required"]) >= least, "The count is gone or fell"
                    if int(count["required"]) != least:
                        # The sign-out lies in the current week, and the count is learned from closed ones.
                        print("LOOK the count moved from", least, "to", count["required"], "although no closed week changed")
                    assert (int(count["paid"]), int(count["healthy"])) == (PAID, PAID - 1)
                    shows([f"1 of {accounts(PAID)} signed out", "The dial comes back once every account is signed in."],
                          verdict(count))
                else:
                    assert dial["state"] == "unavailable" and dial["out"] == "none" and count["required"] == "none"
                    # No number at all. In which words it says so depends on the history.
                    shows(["Reading unavailable"], ["Not sized yet"])
                page.ask("lacks forecast Not enough time to plan while an account is signed out")
                assert child.poll() is None and int((task / "ready").read_text()) == token
                # The other account goes on serving.
                assert inside_calls.exercise(host, cluster)
                page.ask("pictures signed-out-2-out")
            with case(failures, "signed in again"):
                admin("sign-in", "a2")
                sampling.observations(writer, "complete")
                dial, after = look(task, project, cluster, "signed in again")
                whole(dial, after, least)
                shows([], verdict(after))
                page.ask("lacks gauges signed out")
                page.ask("pictures signed-out-3-back")
        console_browser.stop(release)
    finish(failures)
