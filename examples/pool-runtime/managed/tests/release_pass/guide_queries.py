"""The guide's read-only queries, word for word: a key that got out or a lost computer, and what runs before a planned stop."""
import subprocess
import time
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

RUNNING = """
SELECT jsonb_array_length(body::jsonb -> 'active') AS answers_running
FROM gateway_route_state WHERE pool = '<pool>';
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
    # Gateway lets one address start three administrator sign-ins in a row and then one every ten seconds. The steps before
    # this one have used up all three.
    time.sleep(25)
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


def answers_running(site, key):
    """What an administrator reads before a planned stop: 1 while one answer runs, 0 after it."""
    # Only the jobs with a slow answer bring this file along.
    import crashes
    import database

    def look():
        # The harness keeps psql's own words to itself. Whoever corrects the guide needs them.
        cluster = site.cluster
        result = subprocess.run(["runuser", "-u", "postgres", "--", str(database.PG_BIN / "psql"), "-XAtq", "-v", "ON_ERROR_STOP=1",
                                 "-h", str(cluster.sockets), "-p", str(cluster.port), "-d", "managed"],
                                input=RUNNING.replace("<pool>", "proof").encode(), capture_output=True, timeout=45, check=False)
        if result.returncode:
            return f"psql ended with {result.returncode}: " + result.stderr.decode(errors="replace").strip()[:300]
        return result.stdout.decode().strip()

    before = look()
    with crashes.answering(site, key) as running:
        during = look()
        ended, parts, whole = running.result(timeout=90)
    first, waited = look(), time.monotonic()
    after = first
    while after != "0" and time.monotonic() - waited < 10:
        time.sleep(0.5)
        after = look()
    print("GUIDE answers running | before", before, "| during one", during, "| right after it", first, "| then", after,
          "| the answer came complete", whole, "parts", parts, "| seconds until 0", round(time.monotonic() - ended, 1))
    assert whole, "The long answer was cut, so this says nothing about the guide"
    assert (before, during, after) == ("0", "1", "0"), "guide: the query for running answers says something else"
