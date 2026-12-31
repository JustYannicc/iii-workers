"""Connections of the worker to its daemon, while the caller waits for one that nobody answers, until the caller is cut.

Runs inside the engine's container: pending.py <port> <host>. Says "waiting" once it waits, then one line of JSON.
"""
import json
import re
import select
import socket
import sys
import time
from pathlib import Path

port, host = int(sys.argv[1]), sys.argv[2].encode()


def daemon():
    for one in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            found = re.search(rb"--socks5-server=127\.0\.0\.1:([0-9]+)", one.read_bytes())
        except OSError:
            continue
        if found:
            return int(found[1])
    raise LookupError("no daemon")


inner = f"0100007F:{daemon():04X}"


def behind():
    """Open connections to the daemon's own proxy, counted at the worker's end."""
    lines = Path("/proc/net/tcp").read_text().splitlines()[1:]
    return sum(line.split()[2] == inner and line.split()[3] == "01" for line in lines)


before = behind()
with socket.create_connection(("127.0.0.1", port), 20) as sock:
    sock.sendall(b"\5\1\0")
    assert sock.recv(2) == b"\5\0"
    start = time.time()
    sock.sendall(b"\5\1\0\3" + bytes([len(host)]) + host + (443).to_bytes(2, "big"))
    print("waiting", flush=True)
    seen, end, got = [], None, None
    while time.time() < start + 9:
        now = behind() - before
        if not seen or seen[-1][1] != now:
            seen.append([round(time.time() - start, 2), now])
        if end is None and select.select([sock], [], [], 0.05)[0]:
            try:
                got = sock.recv(64).hex()
            except OSError as error:
                got = type(error).__name__
            end = time.time()
        elif end is not None:
            time.sleep(0.05)
            if time.time() > end + 1:
                break
print(json.dumps({"started": start, "ended": end, "after": end and round(end - start, 2), "got": got, "most": max(n for _, n in seen),
                  "left_at_end": seen[-1][1], "seen": seen}))
