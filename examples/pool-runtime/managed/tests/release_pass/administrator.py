"""What the guide has the first administrator do, with the built package, and what a member does in trouble."""
import json
import time

import checks
import database
import everything
import fixtures
import gateway_cases
import gateway_wire
import inside_calls
import inside_provisioning
import member_client
import observe
import operator_check
import routes
import sampling
from cases import case, finish, open_front, wait_ready

STEPS = {"models-piped", "models", "sign-in", "status", "disconnect", "status-out", "sign-in-again", "status-again", "login",
         "configure-claude", "doctor", "key", "key-with-reference", "keys", "revoke",
         "keys-after", "revoke-again", "model-off", "model-old-revision", "model-on", "rotate", "undo-claude", "undo-codex", "logout", "key-after-logout"}


def second_person(host):
    """Somebody else in the same team, with a key of their own."""
    connector = inside_provisioning.Connector(host)
    person = connector.expect(201, "POST", "/scim/v2/Users", {
        "schemas": [inside_provisioning.CORE + "User"], "externalId": "proof-second", "userName": "proof-second",
        "active": True})
    team = connector.find("Groups", inside_provisioning.TEAM)
    connector.change("Groups", team, {"op": "add", "path": "members", "value": [{"value": person["id"]}]})
    print("A second person is in the team")
    return connector, person, team, *second_sign_in(host)


def second_sign_in(host):
    """Their key and the session their computer keeps."""
    keys, sessions = [], []

    def capture(path, data, headers):
        reply = inside_calls.request(path, data, headers)
        if reply[0] == 200:
            value = json.loads(reply[2])
            if path == inside_calls.ISSUE:
                keys.append(value["key"])
            elif isinstance(value, dict) and "session" in value:
                sessions.append(value["session"])
        return reply

    switch = host / "issuer-config.json.second"
    switch.touch()
    try:
        gateway_wire.cli(host, capture, ["login"])
    finally:
        switch.unlink()
    (key,), (session,) = keys, sessions
    return key, session


def new_key(session):
    """What `pools key` asks for with a saved session."""
    status, _, body = inside_calls.request(inside_calls.ISSUE, b'{"kind":"short"}', {
        "authorization": "Bearer " + session, "content-type": "application/json"})
    return status, json.loads(body)["key"] if status == 200 else None


def answers(key):
    return inside_calls.request(inside_calls.MODEL, inside_calls.TURN, gateway_cases.headers(key))[0]


def lost_device(host, connector, person, team, key, session):
    """Nobody can sign out on a lost computer. What the directory sends has to end its session, and for good."""
    member = {"value": [{"value": person["id"]}]}
    ways = {
        "taken off the app": (lambda: connector.active(person, False), lambda: connector.active(person, True)),
        "taken out of the group": (
            lambda: connector.change("Groups", team, {"op": "remove", "path": f'members[value eq "{person["id"]}"]'}),
            lambda: connector.change("Groups", team, {"op": "add", "path": "members", **member})),
    }
    for name, (leave, come_back) in ways.items():
        status, second = new_key(session)
        assert status == 200 and [answers(key), answers(second)] == [200, 200]

        def look():
            return new_key(session)[0], answers(key), answers(second)

        asked = time.monotonic()
        leave()
        told = time.monotonic()
        first = said = look()
        while said != (401, 401, 401) and time.monotonic() - told < 60:
            time.sleep(0.5)
            said = look()
        print("Person", name + ": the pool took the change in seconds", round(told - asked, 2), "first look after it, new key and both keys",
              *first, "all refused after seconds", round(time.monotonic() - told, 2))
        assert said == (401, 401, 401), "Something of the person still works"
        come_back()
        back = look()
        print("Person is back: the old session and both old keys get", *back)
        assert back == (401, 401, 401)
        key, session = second_sign_in(host)
        assert answers(key) == 200
        print("A new sign-in works")


def exercise(work, host, tasks, install, node_trust, supervise, _):
    ca = work / "ca"
    node_trust(host, ca)
    approval = json.loads((work / "approved.json").read_bytes())[1]
    candidate = install(work, host, approval, 2, 1)
    release, images = candidate.directory, candidate.images
    (host / "limits.json").write_text(json.dumps({name: {"cpus": 2, "memoryMiB": 2048} for name in images}))
    failures = []
    with database.provision(host, release, ca) as (dsn, cluster), routes.issuer(host, ca, dsn) as check:
        fixtures.prepare(host, ca)
        checks.policy(host, adminCallbackPort=checks.FIXED_PORT)
        path = host / "inputs/egress.json"
        egress = json.loads(path.read_bytes())
        # The guide's own list for a Codex account.
        egress["hosts"] = ["auth.openai.com", "chatgpt.com"]
        path.write_text(json.dumps(egress, separators=(",", ":")) + "\n")
        (host / "engine/state/publish-both").touch()
        # Filling the directory joins a container to the pool's socket. A running Gateway would close for good over
        # that, so it happens in a start without one.
        task = tasks / "initial"
        with supervise(host, release, task, "--snapshot-only") as (child, log):
            project, _ = wait_ready(child, task, log)
            check(project, images, directory_only=True)
        task = tasks / "administrator"
        with case(failures, "administrator and member with the built package", release=release), \
                supervise(host, release, task, "--snapshot-only", supervised_front=True,
                          provisioning=True) as (child, log):
            project, token = wait_ready(child, task, log)
            open_front(project, child, token, provisioning=True)
            everything.running(work, project, images, 2)
            with case(failures, "the guide's steps with the built package"):
                connector, person, team, other, session = second_person(host)
                # Doctor's, one with the new key after revoke, one before the model is taken out, two after it is back.
                member_client.exercise(host, kind="administrator", steps=STEPS, requests=5, other=other)
            with case(failures, "a lost device"):
                lost_device(host, connector, person, team, other, session)
            with case(failures, "operator report after the sign-in"):
                operator_check.health(task, release, token)
                sampling.observations(observe.processes(project)["pools"]["Id"], "complete")
                print("Both accounts read with every limit after the new sign-in")
            with case(failures, "store and provider"):
                exchanged = (host / "engine/state/sign-ins").stat().st_size
                print("Codes exchanged at the made-up provider", exchanged)
                assert exchanged == 2
                kept = json.loads((host / "engine/state/proof-vault.json").read_bytes())
                assert not any("made-up-access" in value or "made-up-refresh" in value for value in kept.values())
                print("The store holds no credential in the clear")
    finish(failures)
