"""Read only the passive snapshot inside the running Pools container."""
import http.client
import json
import os
from pathlib import Path
import socket
import sys
import time


# The proxy's own reader reads an account again after 75 seconds and looks once a second.
OLDEST_MS = 80_000
# After an unhealthy answer that reader pauses for two minutes on purpose, longer than the ordinary limit.
# Normally the writer's scheduled inventory at second 35 asks sooner, but one that gives nothing leaves only the pause.
WAIT_S = 95
WAIT_AFTER_PARTIAL_S = 150


def fetch():
    """The proxy's passive snapshot, or None while it has none."""
    client = http.client.HTTPConnection("localhost")
    client.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    client.sock.settimeout(3)
    try:
        client.sock.connect(os.environ["POOL_PROXY_SOCKET"])
        key = Path(os.environ["POOL_PROXY_KEY_FILE"]).read_text()
        client.request("POST", "/snapshot", b"", {"Authorization": "Bearer " + key})
        response = client.getresponse()
        if response.status == 503:
            return None
        assert response.status == 200
        return json.loads(response.read(8 << 20))
    finally:
        client.close()


def current(expected):
    """Whether no reading the pool goes by is older than its own reader allows."""
    snapshot = fetch()
    now = time.time_ns() // 1_000_000
    return snapshot is not None and all(
        now - cap["observedAt"] < OLDEST_MS for cap in snapshot["capabilities"]
        if not (expected == "held" and cap["account"] == "a2"))


def published(expected, since=0, until=0):
    snapshot = fetch()
    if snapshot is None:
        return False
    routes = {r["account"]: r for r in snapshot["inventory"]}
    caps = {c["account"]: c for c in snapshot["capabilities"]}
    assert len(snapshot["inventory"]) == len(snapshot["capabilities"]) == 2
    assert routes.keys() == caps.keys() == {"a1", "a2"}
    now = time.time_ns() // 1_000_000
    for slot, route in routes.items():
        if expected == "held" and slot == "a2":
            continue
        cap = caps[slot]
        if not 0 <= now - cap["observedAt"] < 120_000:
            return False
        if cap["observedAt"] < since or (until and cap["observedAt"] > until):
            return False
        complete = slot == "a1" or expected == "complete"
        if cap["status"] != ("connected" if complete else "unknown_quota"):
            return False
        assert route["connected"] is True and route["healthy"] is complete
        assert len(route["windows"]) == (2 if complete else 0)
    return True


def main():
    expected, since, until, mode = sys.argv[1:]
    deadline = time.monotonic() + (WAIT_AFTER_PARTIAL_S if mode == "after-partial" else WAIT_S)
    while not published(expected, int(since), int(until)):
        assert mode != "once"
        assert mode != "aged" or current(expected)
        assert not int(until) or time.time_ns() // 1_000_000 < int(until)
        assert time.monotonic() < deadline
        time.sleep(0.5)
    print("Snapshot verified")


if __name__ == "__main__":
    main()
