"""Read only the passive snapshot inside the running Pools container."""
import http.client
import json
import os
from pathlib import Path
import socket
import sys
import time


def published(expected, since=0, until=0):
    client = http.client.HTTPConnection("localhost")
    client.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    client.sock.settimeout(3)
    try:
        client.sock.connect(os.environ["POOL_PROXY_SOCKET"])
        key = Path(os.environ["POOL_PROXY_KEY_FILE"]).read_text()
        client.request("POST", "/snapshot", b"", {"Authorization": "Bearer " + key})
        response = client.getresponse()
        if response.status == 503:
            return False
        assert response.status == 200
        snapshot = json.loads(response.read(8 << 20))
    finally:
        client.close()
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


if __name__ == "__main__":
    deadline = time.monotonic() + 95
    expected, since, until, mode = sys.argv[1:]
    while not published(expected, int(since), int(until)):
        assert mode != "once"
        assert not int(until) or time.time_ns() // 1_000_000 < int(until)
        assert time.monotonic() < deadline
        time.sleep(0.5)
    print("Snapshot verified")
