"""An account that loses its sign-in: what Slack and the outside reader say, and what the operator report shows beside it."""
from contextlib import contextmanager
import json
import subprocess
import time

import database
import everything
import fixtures
import gateway_cases
import gateway_wire
import inside_calls
import inside_provisioning
import observe
import outside
import renewals
import routes
import sampling
from cases import case, finish, open_front, wait_ready
from managed import reader_rules
from paid import Look, switch

SAID = reader_rules.SENTENCES
FIRST, OTHER = "a1", "a2"
READINGS = ('CRITICAL · codex · opened. Readings stale or unavailable. Look first at "accountsOut" in the operator report: '
            "an account may need a new sign-in.")
DISCONNECTED = ('CRITICAL · codex · opened. Slot disconnected. Credential renewal was interrupted. See "accountsOut" in the '
                "operator report for which one. Disconnect it with pools admin disconnect, then sign in again at "
                "https://example.org/sign-in")


def report(release, task):
    result = subprocess.run(["python3", "-IBS", "managed/signals.py", "--writer-health", task / "pools-health"],
                            cwd=release, capture_output=True, timeout=10, check=False)
    return json.loads(result.stdout)


def wait_out(release, task, want, name, *, seconds=300):
    """Until the list says exactly this. Every other answer on the way is printed once."""
    began, seen = time.monotonic(), []
    while time.monotonic() - began < seconds:
        found = report(release, task)
        out = found.get("accountsOut")
        if out not in seen:
            seen.append(out)
            print("REPORT", name, "after seconds", round(time.monotonic() - began), "| accountsOut", json.dumps(out),
                  "| renewals", json.dumps(found.get("renewals")), flush=True)
        if out == want:
            return found
        time.sleep(2)
    raise AssertionError("The operator report never said it: " + name)


def row(position, reason):
    return {"position": position, "provider": "codex", "reason": reason}


def spoken(texts):
    """A digest of the week has nothing to do with this, so the day and hour of the run do not matter."""
    return [text for text in texts if not text.startswith("INFO")]


def exercise(work, host, tasks, install, node_trust, supervise, _):
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    failures, state = [], host / "engine/state"
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)

        @contextmanager
        def pool(name):
            task = tasks / name
            with supervise(host, release, task, "--sampling-inputs", supervised_front=True, provisioning=True,
                           slack=True) as (child, log):
                project, token = wait_ready(child, task, log)
                open_front(project, child, token, provisioning=True)
                yield child, task, token

        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            writer = observe.verify(project, images, task, 2, host / "engine", False)
            sampling.bootstrap(host, release, project, task, writer)
            check(project, images, directory_only=True)
        inside_provisioning.Connector(host)
        everything.prepare_slack(host)
        with outside.installed(release) as messages:
            look = Look(state, messages)
            try:
                story(failures, release, cluster, host, state, look, pool)
            finally:
                look.ending.set()
                print("EVERY Slack message:", *(f"\n  {text}" for _, text in look.slack))
                print("EVERY outside message:", *(f"\n  {text}" for _, text in look.outside))
                assert not [text for _, text in look.slack + look.outside if FIRST in text.split() or OTHER in text.split()], \
                    "A message names a slot"
    finish(failures)


def serves(host):
    """A member asks with a new key, since one lasts 15 minutes. The status is printed before it is judged."""
    # Gateway lets one address start three administrator sign-ins in a row and then one every ten seconds.
    time.sleep(12)
    (host / "engine/state/serve-turns").touch(exist_ok=True)
    key = inside_calls.signed_in_key(host)
    status, _, body = inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))
    print("A member's request: status", status, flush=True)
    assert status == 200 and json.loads(body)["status"] == "completed", "The pool does not serve"


def healthy(look, child):
    look.wait("Watch is healthy", lambda health, *_: len(health) > 2 and all(row[2] for row in health[-3:]),
              since=time.monotonic(), seconds=600, child=child)


def story(failures, release, cluster, host, state, look, pool):
    with case(failures, "sign-ins get lost", release=release), pool("lost") as (child, task, token):
        look.root = task
        healthy(look, child)
        serves(host)
        wait_out(release, task, [], "everybody signed in")
        # What is said right after a start belongs to the start.
        time.sleep(60)

        with case(failures, "the provider refuses one sign-in"):
            at = time.monotonic()
            switch(state, f"refuse-usage-{FIRST}", True)
            try:
                look.wait("Slack says where to look", lambda _, texts, __: READINGS in texts, since=at, seconds=300, child=child)
                wait_out(release, task, [row(1, "refused")], "the provider refuses the first account")
                look.wait("the outside reader says where to look", lambda _, __, texts: any(SAID["unhealthy"] in text for text in texts),
                          since=at, seconds=120, child=child)
                assert "accountsOut" in SAID["unhealthy"]
                # The other account goes on serving.
                serves(host)
                time.sleep(150)
                _, texts, told = look.since(at)
                print("SAID while refused | Slack", spoken(texts), "| outside", told)
                assert spoken(texts) == [READINGS] and len(told) == 1, "More than one message"
            finally:
                switch(state, f"refuse-usage-{FIRST}", False)
            back = time.monotonic()
            wait_out(release, task, [], "the provider takes it again")
            look.wait("the all clear", lambda health, texts, told: (
                any("Readings current again." in text for text in texts) and any(SAID["cleared"] in text for text in told)
                and health[-1][2]), since=back, seconds=480, child=child)

        with case(failures, "a renewal nobody finished"):
            at = time.monotonic()
            renewals.hold(cluster, token)
            look.wait("Slack says where to look", lambda _, texts, __: DISCONNECTED in texts, since=at, seconds=300, child=child)
            found = wait_out(release, task, [row(2, "unconfirmed")], "the second account is in doubt")
            assert [(each["position"], each["reason"]) for each in found["renewals"]] == [(2, "unconfirmed")]
            time.sleep(120)
            _, texts, told = look.since(at)
            print("SAID while in doubt | Slack", spoken(texts), "| outside", told)
            assert spoken(texts) == [DISCONNECTED], "Not exactly one message"

        with case(failures, "an administrator signs it out"):
            at = time.monotonic()
            # What the message asks for. It clears the doubt, and nobody is told of a sign-out on purpose.
            time.sleep(12)
            gateway_wire.cli(host, inside_calls.request, ["admin", "disconnect", OTHER])
            found = wait_out(release, task, [row(2, "signed_out")], "the second account is signed out")
            assert found["renewals"] == [], "The doubt is still there"
            look.wait("Watch is healthy without it", lambda health, *_: len(health) > 2 and all(row[2] for row in health[-3:]),
                      since=at, seconds=300, child=child)
            time.sleep(240)
            _, texts, told = look.since(at)
            print("SAID after the sign-out | Slack", spoken(texts), "| outside", told)
            assert not spoken(texts), "A sign-out on purpose was told"
            serves(host)
    with case(failures, "after a restart", release=release), pool("lost-again") as (child, task, token):
        look.root, began = task, time.monotonic()
        healthy(look, child)
        wait_out(release, task, [row(2, "signed_out")], "still signed out")
        time.sleep(180)
        _, texts, told = look.since(began)
        print("SAID after the restart | Slack", spoken(texts), "| outside", told)
        assert not [text for text in spoken(texts) if "isconnected" in text or "accountsOut" in text], "Told after a restart"
