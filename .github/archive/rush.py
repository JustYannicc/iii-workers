"""rush.py <seconds> <loops> <port> <name>: new connections without a pause through the route's own port, by name. Prints counts."""
import json, socket, sys, threading, time
seconds, loops, port, name = float(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4].encode()
end, rows, start = time.time() + seconds, [], time.time()


def once():
    with socket.create_connection(("127.0.0.1", port), 6) as s:
        s.sendall(bytes([5, 1, 0]))
        if s.recv(2) != bytes([5, 0]):
            return "closed"
        s.sendall(bytes([5, 1, 0, 3, len(name)]) + name + bytes([1, 187]))
        answer = s.recv(10)
        return "opened" if answer[1:2] == bytes([0]) else "refused" if answer else "closed"


def loop():
    while time.time() < end:
        at = time.time()
        try:
            how = once()
        except OSError as error:
            how = type(error).__name__
        rows.append((at, how))
        time.sleep(0.01 if how == "opened" else 0.04)


threads = [threading.Thread(target=loop) for _ in range(loops)]
[one.start() for one in threads], [one.join() for one in threads]
kinds, opened = {}, sorted(at for at, how in rows if how == "opened")
for _, how in rows:
    kinds[how] = kinds.get(how, 0) + 1
gap = max(((b - a, a) for a, b in zip(opened, opened[1:])), default=(None, None))
print(json.dumps({"start": start, "asked": len(rows), "kinds": kinds, "a_second": round(len(rows) / seconds, 1),
                  "longest_pause": gap[0] and round(gap[0], 1), "pause_began": gap[1]}))
