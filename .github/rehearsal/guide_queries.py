"""The guide's two read-only queries for a key that got out or a lost computer, word for word."""
import uuid

import gateway_cases
import gateway_wire
import inside_calls

LEFT = """
SELECT c->>'kind' AS kind, c->>'id' AS key, to_timestamp((c->>'expiresAt')::bigint / 1000) AS expires
FROM pool_access.access_directory, json_array_elements(document::json->'credentials') AS c
WHERE c->>'owner' = '<id>' ORDER BY 1, 3;
"""
RECORD = """
SELECT to_timestamp(at_ms / 1000) AS at, action FROM pool_access.access_audit WHERE target = '<uuid>' ORDER BY sequence;
"""


def ask(cluster, query, name, value):
    # Only an ID goes into the query, never text somebody chose.
    value = str(uuid.UUID(value))
    rows = cluster.admin(query.replace(name, value), db="managed").decode().split("\n")
    return [row.split("|") for row in rows if row.strip()]


def exercise(host, cluster, connector):
    person = connector.populate()
    assert ask(cluster, LEFT, "<id>", person["id"]) == [], "A new person already has a session or key"
    key = inside_calls.signed_in_key(host)
    rows = ask(cluster, LEFT, "<id>", person["id"])
    kinds = [row[0] for row in rows]
    print("Guide's query, signed in:", kinds)
    assert "session" in kinds and kinds.count("short") == 1, "The query does not show the session and the key"
    short, = (row[1] for row in rows if row[0] == "short")
    assert "revoke" not in [row[1] for row in ask(cluster, RECORD, "<uuid>", short)]
    gateway_wire.cli(host, inside_calls.request, ["admin", "revoke", short])
    actions = [row[1] for row in ask(cluster, RECORD, "<uuid>", short)]
    left = ask(cluster, LEFT, "<id>", person["id"])
    print("Guide's query for the record after one revoke:", actions, "| left:", [row[0] for row in left])
    assert actions.count("revoke") == 1, "The revoke was not recorded once"
    assert short not in [row[1] for row in left] and "session" in [row[0] for row in left]
    status, _, _ = inside_calls.request("/v1/models", None, gateway_cases.headers(key))
    assert status == 401
    connector.active(person, False)
    left = ask(cluster, LEFT, "<id>", person["id"])
    print("Guide's query after taking the person off:", len(left), "rows")
    assert left == [], "A session or key is left"
    connector.active(person, True)
    assert ask(cluster, LEFT, "<id>", person["id"]) == [], "An old session or key came back"
