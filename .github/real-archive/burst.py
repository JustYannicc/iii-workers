"""Many new connections through the route's own port, each one request, and a destination that is away.

Runs inside the engine's container: burst.py <a second> <seconds> <port> <host> <port of the host> <tls|plain>
"""
import collections
import json
import socket
import ssl
import sys
import threading
import time

rate, seconds, port, host, target, kind = float(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], int(sys.argv[5]), sys.argv[6]
context = ssl.create_default_context()
context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
rows, lock = [], threading.Lock()


def exactly(sock, size):
    data = b""
    while len(data) < size:
        more = sock.recv(size - len(data))
        if not more:
            raise ConnectionError("closed")
        data += more
    return data


def through(name, number):
    """The daemon's answer to a CONNECT by name, over a connection of its own."""
    sock = socket.create_connection(("127.0.0.1", port), 20)
    try:
        sock.sendall(b"\5\1\0")
        exactly(sock, 2)
        sock.sendall(b"\5\1\0\3" + bytes([len(name)]) + name.encode() + number.to_bytes(2, "big"))
        head = exactly(sock, 4)
        exactly(sock, {1: 4, 4: 16}[head[3]] + 2)
        return sock, head[1]
    except BaseException:
        sock.close()
        raise


def one():
    start, row = time.monotonic(), {"asked": False, "answered": False, "why": None}
    try:
        sock, code = through(host, target)
        with sock:
            row["exactly"] = time.monotonic() - start
            row["opened"] = round(row["exactly"], 2)
            if code:
                row["why"] = f"code {code}"
            else:
                with context.wrap_socket(sock, server_hostname=host) if kind == "tls" else sock as inner:
                    row["asked"] = True
                    # The far side closes first: that is what locks the port at the exit.
                    inner.sendall(b"GET /nothing HTTP/1.1\r\nHost: " + host.encode() + b"\r\nConnection: close\r\n\r\n")
                    row["answered"] = bool(inner.recv(16))
                    row["first_byte"] = time.monotonic() - start
                    while inner.recv(4096):
                        pass
    except (OSError, KeyError) as error:
        row["why"] = row["why"] or type(error).__name__
    row["took"] = round(time.monotonic() - start, 2)
    with lock:
        rows.append(row)


begin, threads = time.monotonic(), []
while time.monotonic() < begin + seconds:
    threads.append(threading.Thread(target=one))
    threads[-1].start()
    time.sleep(max(0, begin + len(threads) / rate - time.monotonic()))
for thread in threads:
    thread.join(40)
bad = [row for row in rows if not row["answered"]]
opened = sorted(row["opened"] for row in rows if row["answered"])


def spread(name):
    """In milliseconds: the middle one, and what 95 and 99 of 100 stay under."""
    found = sorted(row[name] * 1000 for row in rows if row["answered"])
    return {part: round(found[min(len(found) - 1, int(len(found) * share))], 1) for part, share in
            (("middle", 0.5), ("95", 0.95), ("99", 0.99))} if found else None


print(json.dumps({"opened_ms": spread("exactly"), "first_byte_ms": spread("first_byte"), "asked": len(rows), "failed": len(bad), "why": collections.Counter(str(row["why"]) for row in bad),
                  "failed_after": collections.Counter(str(round(row["took"])) for row in bad),
                  "requests_sent": sum(row["asked"] for row in rows), "opened_middle": opened[len(opened) // 2] if opened else None,
                  "opened_slowest": opened[-1] if opened else None, "opened_after_0.9_s": sum(one >= 0.9 for one in opened)}))
