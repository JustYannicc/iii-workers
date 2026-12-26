"""Private assertions on the disposable CLI, issuer, writer and provider."""
import base64
import json
import secrets
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

from gateway_runtime import local, request, wait_ready
from gateway_wire import cli, instrumented

START = "/access/v1/device/start"
POLL = "/access/v1/device/poll"
ISSUE = "/access/v1/keys/issue"
MODEL = "/v1/responses"
TURN = b'{"model":"gpt-5","input":"hello","stream":false}'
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


def direct_login(host, cluster):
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

    cli(host, request, ["admin", "status", "a1"])
    print("First CLI administrator sign-in, status read and logout via the direct socket")
    cli(host, forward, ["login"])
    assert polls == [400, 200]
    key, = keys
    discovery = request("/v1/models", headers=headers(key))
    assert discovery[0] == 200 and any(row["id"] == "gpt-5" for row in json.loads(discovery[2])["data"])
    print("Direct CLI login saw local slow_down, then a grant, short key and model discovery")
    state = host / "engine/state"
    (state / "serve-turns").touch()
    before = quota(cluster, state)
    code, _, body = request(MODEL, TURN, headers(key))
    assert code == 200 and json.loads(body)["status"] == "completed"
    assert quota(cluster, state)[0] == before[0] + 1
    print("Direct packaged Gateway and writer completed one synthetic turn with the CLI key")


def quota(cluster, state):
    # A charge is per window, not per request. Keep admissions, turns, active
    # tickets and the sum of local basis-point adjustments separate. A bucket's
    # entries are running totals, so its largest is the whole amount.
    row = cluster.admin("""
        SELECT (SELECT count(*) FROM (SELECT delivery FROM public.ledger_attempts
                      UNION SELECT delivery FROM public.gateway_outbox) attempts),
               jsonb_array_length(body::jsonb->'active'),
               (SELECT coalesce(sum(amount),0) FROM (
                SELECT max((charge->>'amount')::bigint) AS amount
                FROM jsonb_array_elements(body::jsonb->'settled') charge
                WHERE charge->>'unit'='basis_points'
                GROUP BY charge->>'provider', charge->>'bucket') buckets),
               (SELECT coalesce(max((charge->>'settledAt')::bigint),0)
                FROM jsonb_array_elements(body::jsonb->'settled') charge
                WHERE charge->>'unit'='basis_points' AND (charge->>'amount')::bigint > 0)
        FROM public.gateway_route_state WHERE pool='proof';
    """, db="managed")
    turns = state / "turns"
    return (turns.stat().st_size if turns.exists() else 0, *map(int, row.strip().split(b"|")))


def discovery_and_upgrade(wire, key):
    upgrade = {"Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13",
               "Sec-WebSocket-Key": base64.b64encode(secrets.token_bytes(16)).decode()}
    for path, fields, expected in (("/v1/models", headers(key), 200), (MODEL, {**headers(key), **upgrade}, 101)):
        code, public, body = wire.exchange_http(path, None, fields, "down")
        assert code == 503 and dict(public).get("retry-after") == "5"
        assert body == b'{"error":{"code":"managed_unavailable"}}'
        result = wire.exchange_http(path, None, fields, "lost")
        local(result, 502)
        assert dict(result[1]).get("x-should-retry") == "false"
        assert wire.completed[-1][1][0] == expected
        print("GET", path, "nothing written 503 with Retry-After 5, withheld writer", expected,
              "public 502 plain unconfirmed outcome, x-should-retry false, no Retry-After")


def measured_turn(wire, key, fault, cluster, state, before):
    # The writer can consolidate overlapping debits, and a later provider
    # reading can cover an older adjustment. Check settlement time as well.
    gate = state / "hold-reply"
    with ThreadPoolExecutor(max_workers=1) as worker:
        gate.touch(exist_ok=False)
        try:
            reply = worker.submit(wire.exchange_http, MODEL, TURN, headers(key), fault)
            until = time.monotonic() + 15
            while time.monotonic() < until and not reply.done():
                if (state / "turns").exists() and (state / "turns").stat().st_size > before[0]:
                    active = quota(cluster, state)
                    assert active[:3] == (before[0] + 1, before[1] + 1, 1)
                    print("Provider received one complete request with one active ticket")
                    break
                time.sleep(0.04)
            else:
                if reply.done():
                    print("No provider receipt, public status", reply.result()[0])
                raise AssertionError
        finally:
            gate.unlink()
        return reply.result(timeout=20)


def identity_refusal(wire, key, cluster, state):
    before = quota(cluster, state)
    status, fields, raw = wire.exchange_http(MODEL, TURN, headers(key), "identity")
    print("Writer identity outage status", status, "Retry-After 1", dict(fields).get("retry-after") == "1")
    assert status == 503 and dict(fields).get("retry-after") == "1"
    assert json.loads(raw) == {"error": {"code": "unavailable", "message": "unavailable"}}
    assert quota(cluster, state) == before
    print("Complete writer 503 Retry-After 1 passed unchanged, no provider turn, hold or debit")


def inventory_refusal(wire, key, cluster, state):
    # Hold both synthetic subscriptions through the real writer journal.
    # Resolve only the two fixture rows, even if the exchange fails.
    first, second = uuid.uuid4(), uuid.uuid4()
    before = quota(cluster, state)
    try:
        held = cluster.admin(f"""
            SET ROLE pool_writer;
            INSERT INTO public.pool_account_audit(id,pool,generation,account,operation,phase)
            SELECT test.id, l.pool, l.generation, test.account, 'refresh', 'draining'
            FROM public.pool_leases l CROSS JOIN
              (VALUES ('{first}'::uuid,'a1'), ('{second}'::uuid,'a2')) AS test(id,account)
            WHERE l.pool='proof' AND l.expires_at > clock_timestamp()
            RETURNING account;
        """, db="managed")
        assert sorted(held.splitlines()) == [b"a1", b"a2"]
        status, fields, raw = wire.exchange_http(MODEL, TURN, headers(key))
        assert status == 503 and dict(fields).get("retry-after") == "5"
        assert json.loads(raw) == {"error": {"code": "inventory_unavailable", "message": "inventory_unavailable"}}
        assert wire.completed[-1][1][0] == status and wire.completed[-1][1][2] == raw
        after = quota(cluster, state)
        assert after == (before[0], before[1] + 1, 0, *before[3:])
        print("Complete writer inventory refusal passed unchanged with Retry-After 5, one attempt, no send or debit")
    finally:
        cluster.admin(f"""
            SET ROLE pool_writer;
            UPDATE public.pool_account_audit
            SET phase='abandoned', outcome='abandoned', resolved_at=clock_timestamp()
            WHERE pool='proof' AND id IN ('{first}','{second}') AND phase='draining' AND outcome IS NULL;
        """, db="managed")


def models(wire, key, cluster, state):
    (state / "serve-turns").touch(exist_ok=True)
    data = TURN
    before = quota(cluster, state)
    for fault in ("down", "lost", None):
        if fault == "down":
            code, public, body = wire.exchange_http(MODEL, data, headers(key), fault)
        else:
            code, public, body = measured_turn(wire, key, fault, cluster, state, before)
        retry = dict(public).get("retry-after")
        after = quota(cluster, state)
        for _ in range(30):
            if not after[2]:
                break
            time.sleep(0.1)
            after = quota(cluster, state)
        assert retry == ("5" if fault == "down" else None)
        print("Model", fault or "explicit retry", "status", code, "Retry-After", retry,
              "provider turns, recorded attempts, active holds, settled basis points", before[:4], "to", after[:4])
        if fault == "lost":
            assert body == b"Gateway could not confirm the outcome."
            assert dict(public).get("x-should-retry") == "false"
            print("Model POST after write, plain unconfirmed outcome, x-should-retry false")
        if fault == "down":
            assert body == b'{"error":{"code":"managed_unavailable"}}'
            print("Local model body matched nested managed_unavailable")
            assert code == 503 and after == before
        else:
            writer = wire.completed[-1][1]
            assert writer[0] == 200 and json.loads(writer[2])["status"] == "completed"
            assert after[0] == before[0] + 1 and after[1] == before[1] + 1
            assert after[2] == 0 and after[3] > 0 and after[4] > before[4]
            if fault == "lost":
                assert code == 502
            else:
                assert code == 200
        before = after


def controls(host, wire, cluster, check):
    start = wire.exchange_http(START, b"{}", headers())
    assert start[0] == 200
    device = json.loads(start[2])
    time.sleep(device["interval"] + 0.1)
    grant = wire.exchange_http(POLL, json.dumps({"deviceCode": device["deviceCode"]}).encode(), headers())
    assert grant[0] == 200
    session = json.loads(grant[2])["session"]
    issued = wire.exchange_http(ISSUE, b'{"kind":"short","includeCredential":true}', headers(session))
    assert issued[0] == 200
    key = json.loads(issued[2])["key"]
    with check("inventory refusal"):
        inventory_refusal(wire, key, cluster, host / "engine/state")
    with check("model retry"):
        models(wire, key, cluster, host / "engine/state")
    with check("discovery and upgrade"):
        discovery_and_upgrade(wire, key)
    with check("writer identity outage"):
        identity_refusal(wire, key, cluster, host / "engine/state")
    wait_ready(True)
    cli(host, wire.exchange_http, ["admin", "status", "a1"])
    # The archive leaves POOL_TOOLS disabled. The writer still owns this
    # route's empty 404 and the Gateway must preserve it byte for byte.
    tools, _, empty = wire.exchange_http("/access/v1/tools", b"{}", headers(key))
    print("Writer tools route status", tools)
    assert tools == 404 and empty == b""
    # Check the live credential before rotation invalidates it.
    for path in ADMIN:
        status, _, body = wire.exchange_http(path, b"{}", headers(key))
        print("Administrator route with member key", path, status)
        assert status in (401, 403) and body == b'{"error":"access_denied"}'
    assert wire.exchange_http("/access/v1/keys/rotate", b'{"kind":"short"}', headers(session))[0] == 200
    assert wire.exchange_http("/access/v1/logout", b"{}", headers(session))[0] == 200
    paths = {path for path, _ in wire.completed} - {MODEL, "/v1/models"}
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
                    return wire.exchange_http(route, body, fields)
                result = wire.exchange_http(route, body, fields, fault)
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
