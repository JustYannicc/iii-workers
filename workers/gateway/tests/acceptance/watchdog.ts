// The pinned fixture calls listen(host, port) for SOCKS and listen(h2, p2)
// for HTTP. Only the kind goes to the writer. The socket supplies the address.
export const bindListener = "server.bind((h, int(p))); server.listen(16)";
export const guardedListener = [
  'kind = "socks" if (h, p) == (host, port) else "http"',
  "begin_listener(kind)",
  bindListener,
  "record_listener(server, kind)",
].join("; ");

// Match exactly the one-field JSON emitted by the runner. Recheck the
// lease after staging each heartbeat and before renaming it.
export const watchdog = (token: string) => String.raw`
import json, re
token = ${JSON.stringify(token)}
folder = os.path.dirname(token)
pid = str(os.getpid())
nonce = os.urandom(16).hex()
instance = pid + "." + nonce
pulse = os.path.join(folder, "alive." + instance)
pending = os.path.join(folder, ".next.alive." + instance)
def publish(name, data, once=False, atomic_only=False):
    target = os.path.join(folder, name)
    staging = os.path.join(folder, ".next." + name)
    try:
        if once and os.path.exists(target):
            raise FileExistsError()
        with open(staging, "w") as f:
            f.write(data)
        os.replace(staging, target)
    except OSError:
        if atomic_only:
            raise
        with open(target, "x" if once else "w") as f:
            f.write(data)
def mark(name):
    publish(name + "." + instance, nonce)
def fail():
    try:
        mark("fault")
    finally:
        os._exit(1)
def begin_listener(kind):
    try:
        check_lease()
        publish("intent." + instance + "." + kind, nonce, once=True, atomic_only=True)
        check_lease()
    except BaseException:
        fail()
def record_listener(server, kind):
    try:
        address, number = server.getsockname()[:2]
        record = dict(pid=int(pid), nonce=nonce, kind=kind, host=address,
                      port=number, at=time.time_ns() // 1000000)
        publish("listening." + instance + "." + kind, json.dumps(record), True)
    except BaseException:
        fail()
def check_lease():
    try:
        with open(token, "rb") as f:
            match = re.fullmatch(rb'\{"until":([1-9][0-9]{12})\}', f.read())
    except OSError:
        match = None
    if match and time.time_ns() // 1000000 < int(match[1]):
        return
    mark("revoked")
    os._exit(0)
def heartbeat():
    check_lease()
    with open(pending, "w") as f:
        f.write(nonce + ":" + str(time.time_ns() // 1000000))
    check_lease()
    os.replace(pending, pulse)
def watch_token():
    try:
        while True:
            time.sleep(0.05)
            heartbeat()
    finally:
        fail()
try:
    heartbeat()
    threading.Thread(target=watch_token, daemon=True).start()
except BaseException:
    fail()
`;
