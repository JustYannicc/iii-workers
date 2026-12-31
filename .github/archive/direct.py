"""The same number of requests through the same exit at the same time, by the worker's own port and without the pool.

Runs inside the engine's container. Prints how long each part took: the port, the exit (lookup and connection), TLS,
and the provider's first byte.
"""
import json
import socket
import ssl
import sys
import time

count, pause, port = int(sys.argv[1]), float(sys.argv[2]), int(sys.argv[3])
host = b"chatgpt.com"
context = ssl.create_default_context()
context.check_hostname, context.verify_mode = False, ssl.CERT_NONE


def exactly(sock, size):
    data = b""
    while len(data) < size:
        more = sock.recv(size - len(data))
        if not more:
            raise ConnectionError("closed")
        data += more
    return data


for _ in range(count):
    row, last, part = {"at": time.time(), "answered": False}, time.monotonic(), "port"

    def done(name, following):
        global last, part
        now = time.monotonic()
        row[name], last, part = round(now - last, 3), now, following

    try:
        with socket.create_connection(("127.0.0.1", port), 20) as plain:
            plain.sendall(b"\5\1\0")
            assert exactly(plain, 2) == b"\5\0"
            done("port", "exit")
            plain.sendall(b"\5\1\0\3" + bytes([len(host)]) + host + (443).to_bytes(2, "big"))
            head = exactly(plain, 4)
            assert head[1] == 0
            exactly(plain, {1: 4, 4: 16}[head[3]] + 2)
            done("exit", "tls")
            with context.wrap_socket(plain, server_hostname=host.decode()) as secure:
                done("tls", "provider")
                secure.sendall(b"GET /nothing HTTP/1.1\r\nHost: chatgpt.com\r\nConnection: close\r\n\r\n")
                row["answered"] = secure.recv(16).startswith(b"HTTP/1.1")
                done("provider", "end")
    except (OSError, AssertionError, KeyError) as error:
        row["failed_at"], row["error"], row[part] = part, type(error).__name__, round(time.monotonic() - last, 3)
    row["seconds"] = round(time.time() - row["at"], 2)
    print(json.dumps(row), flush=True)
    time.sleep(pause)
