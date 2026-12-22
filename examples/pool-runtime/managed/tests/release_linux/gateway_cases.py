"""Private assertions on the disposable CLI, issuer, writer and provider."""
import json
import time
import uuid

from gateway_runtime import local, request
from gateway_wire import cli, instrumented

START = "/access/v1/device/start"
POLL = "/access/v1/device/poll"
ISSUE = "/access/v1/keys/issue"
MODEL = "/v1/responses"
POLICY = "/pool/v1/models/policy"
SET = "/pool/v1/models/set-enabled"
REVOKE = "/access/v1/keys/revoke"
DISCONNECT = "/pool/v1/accounts/disconnect"
ADMIN = (SET, POLICY, REVOKE, DISCONNECT, "/access/v1/keys/list",
         "/pool/v1/sign-in/start", "/pool/v1/sign-in/complete", "/pool/v1/sign-in/status")
MESSAGES = {
    SET: "Policy change unconfirmed. Read pools admin models --url <same-origin> and check the private audit log before deciding whether to try again.",
    REVOKE: "Key revocation unconfirmed. Check pools admin keys --url <same-origin> and the private audit log before deciding whether to try again.",
    DISCONNECT: "Disconnect unconfirmed. Run pools admin status <account> --url <same-origin>. Check pool_account_audit and pool_admin_audit. Repeating the same disconnect is safe before any new sign-in. Do not sign in again until status says the account was disconnected by an administrator.",
}


def headers(token=None):
    return {"Content-Type": "application/json", **({"Authorization": "Bearer " + token} if token else {})}


def direct_login(host):
    # Consume the five poll permits just before the CLI's first real poll.
    polls = []
    keys = []

    def forward(path, data, fields):
        if path == POLL and not polls:
            for _ in range(5):
                assert request(POLL, b"{}", headers())[0] == 400
        reply = request(path, data, fields)
        if path == ISSUE and reply[0] == 200:
            keys.append(json.loads(reply[2])["key"])
        if path == POLL:
            polls.append(reply[0])
            if len(polls) == 1:
                assert reply[2] == b'{"source":"gateway","error":"slow_down"}'
        return reply

    cli(host, request, ["admin", "models"])
    print("First CLI administrator sign-in, policy read and logout via the direct socket")
    cli(host, forward, ["login"])
    assert polls == [400, 200]
    key, = keys
    discovery = request("/v1/models", headers=headers(key))
    assert discovery[0] == 200 and any(row["id"] == "gpt-5" for row in json.loads(discovery[2])["data"])
    print("Direct CLI login saw local slow_down, then a grant, short key and model discovery")


def quota(cluster, state):
    # A charge is per window, not per request. Keep admissions, turns, active
    # tickets and the sum of local basis-point adjustments separate.
    row = cluster.admin("""
        SELECT (SELECT count(*) FROM (SELECT delivery FROM public.ledger_attempts
                      UNION SELECT delivery FROM public.gateway_outbox) attempts),
               jsonb_array_length(body::jsonb->'active'),
               (SELECT coalesce(sum((charge->>'amount')::bigint),0)
                FROM jsonb_array_elements(body::jsonb->'settled') charge
                WHERE charge->>'unit'='basis_points')
        FROM public.gateway_route_state WHERE pool='proof';
    """, db="managed")
    turns = state / "turns"
    return (turns.stat().st_size if turns.exists() else 0, *map(int, row.strip().split(b"|")))


def models(wire, key, cluster, state):
    (state / "serve-turns").touch(exist_ok=True)
    data = b'{"model":"gpt-5","input":"hello","stream":false}'
    before = quota(cluster, state)
    for fault in ("down", "lost", None):
        code, public, body = wire.post(MODEL, data, headers(key), fault)
        retry = dict(public).get("retry-after")
        after = quota(cluster, state)
        for _ in range(30):
            if not after[2]:
                break
            time.sleep(0.1)
            after = quota(cluster, state)
        assert retry in (None, "1", "5")
        print("Model", fault or "explicit retry", "status", code, "Retry-After", retry,
              "provider turns, recorded attempts, active holds, settled basis points", before, "to", after)
        if fault == "lost":
            assert body == b"Gateway could not confirm the outcome."
            assert dict(public).get("x-should-retry") == "false"
            print("Model POST after write, plain unconfirmed outcome, x-should-retry false")
        if fault == "down":
            assert body == b'{"error":{"code":"managed_unavailable"}}'
            print("Local model body matched nested managed_unavailable")
        if fault == "down":
            assert (code, retry) == (503, "5") and after == before
        else:
            writer = wire.completed[-1][1]
            assert writer[0] == 200 and json.loads(writer[2])["status"] == "completed"
            assert after[0] == before[0] + 1 and after[1] == before[1] + 1
            assert after[2] == 0 and after[3] > 0
            if fault == "lost":
                assert (code, retry) == (502, None)
            else:
                assert code == 200
        before = after


def controls(host, wire, cluster):
    cli(host, wire.post, ["admin", "models"])
    start = wire.post(START, b"{}", headers())
    assert start[0] == 200
    device = json.loads(start[2])
    time.sleep(device["interval"] + 0.1)
    grant = wire.post(POLL, json.dumps({"deviceCode": device["deviceCode"]}).encode(), headers())
    assert grant[0] == 200
    session = json.loads(grant[2])["session"]
    issued = wire.post(ISSUE, b'{"kind":"short","includeCredential":true}', headers(session))
    assert issued[0] == 200
    key = json.loads(issued[2])["key"]
    models(wire, key, cluster, host / "engine/state")
    assert wire.post("/access/v1/tools", b"{}", headers(key))[0] in (400, 401, 403)
    # Check the live credential before rotation invalidates it.
    for path in ADMIN:
        status, _, body = wire.post(path, b"{}", headers(key))
        assert status in (401, 403) and body == b'{"error":"access_denied"}'
    assert wire.post("/access/v1/keys/rotate", b'{"kind":"short"}', headers(session))[0] == 200
    assert wire.post("/access/v1/logout", b"{}", headers(session))[0] == 200
    paths = {path for path, _ in wire.completed} - {MODEL}
    assert paths == {*ADMIN, START, POLL, ISSUE, "/access/v1/keys/rotate", "/access/v1/tools",
                     "/access/v1/logout", "/access/v1/admin/start", "/access/v1/admin/complete"}
    for path in sorted(paths):
        print("Matched status, body and public headers", path,
              sorted({answer[0] for name, answer in wire.completed if name == path}))
    print("Member inference key refused at all eight administrator routes")


def failures(host, wire):
    commands = {
        SET: ["models", "set", "codex", "gpt-5", "enable", "--revision", "0"],
        REVOKE: ["revoke", str(uuid.uuid4())],
        DISCONNECT: ["disconnect", "a2"],
    }
    last = 0
    for fault in ("down", "lost", "oversize", "timeout"):
        for path, command in commands.items():
            # One new interactive login per write. Respect the six-per-minute refill.
            time.sleep(max(0, last + 10.5 - time.monotonic()))
            last = time.monotonic()
            answers = []

            def forward(route, body, fields):
                if route != path:
                    return wire.post(route, body, fields)
                result = wire.post(route, body, fields, fault)
                answers.append(result)
                return result

            cli(host, forward, ["admin", *command], expected=MESSAGES[path])
            reply, = answers
            local(reply, 503 if fault == "down" else 502)
            print(path, fault, reply[0], "Retry-After", dict(reply[1]).get("retry-after"),
                  "Gateway could not confirm the outcome.", MESSAGES[path])
            if fault == "lost" and path == DISCONNECT:
                actual, _, data = next(answer for name, answer in reversed(wire.completed) if name == path)
                assert actual == 200 and json.loads(data) == {"state": "disconnected"}
                print("Writer completed one disconnect before the reply was dropped")


def exercise(host, images, project, cluster):
    with instrumented(images, project) as wire:
        controls(host, wire, cluster)
    with instrumented(images, project) as wire:
        failures(host, wire)
