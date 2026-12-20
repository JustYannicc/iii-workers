"""In-container assertions for the synthetic profile only."""
import errno
import http.client
import json
import os
import socket
import stat
import statistics
import sys

directory = "/run/managed"
path = directory + "/worker.sock"


def request(status):
    conn = http.client.HTTPConnection("127.0.0.1", 39870, timeout=6)
    conn.request("GET", "/v1")
    response = conn.getresponse()
    body = response.read()
    conn.close()
    assert response.status == status, (response.status, body)
    return body


def metadata():
    for name, mode in ((directory, stat.S_IFDIR | 0o710), (path, stat.S_IFSOCK | 0o660)):
        entry = os.lstat(name)
        assert (entry.st_uid, entry.st_gid, entry.st_mode) == (10002, 10004, mode)
    assert os.statvfs(directory).f_flag & os.ST_RDONLY


def no_writer_file():
    for path in ("/private/pools.dsn", "/private/gateway.dsn", "/proof/writer.dsn"):
        try:
            with open(path, "rb"):
                raise AssertionError("unexpected writer file")
        except FileNotFoundError:
            pass


def no_owner():
    no_writer_file()
    assert not any(k.startswith(("PG", "POOL_", "POOLS_", "ACCESS_")) or k == "DATABASE_URL" for k in os.environ)
    for name in ("/run/pool/state/owner", "/private", "/run/pool/in", "/run/pool/out"):
        try:
            os.stat(name)
        except FileNotFoundError:
            continue
        raise AssertionError("unexpected Gateway mount")


def client():
    assert os.getuid() == 10003 and os.getgid() == 10004
    metadata()
    try:
        open(directory + "/unexpected", "xb").close()
    except OSError as error:
        assert error.errno in (errno.EACCES, errno.EROFS)
    else:
        raise AssertionError("Gateway wrote to the socket directory")
    calls = [json.loads(request(200)) for _ in range(20)]
    assert all(row["answer"] == "pong" for row in calls)
    for key in ("clientMs", "serverMs"):
        samples = sorted(row[key] for row in calls)
        print(key, "20 fresh sockets, median %.2f, p95 %.2f" % (statistics.median(samples), samples[18]))


def refused(number):
    with socket.socket(socket.AF_UNIX) as stream:
        stream.settimeout(2)
        assert stream.connect_ex(path) == number


def replacement():
    # Disposable test only. Bind as the owner, then listen under a different UID.
    # This keeps both filesystem checks valid while changing the actual peer.
    assert os.getuid() == 0 and os.getgid() == 10004
    os.seteuid(10002)
    os.unlink(path)
    os.umask(0o117)
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(path)
        os.seteuid(0)
        os.setuid(10005)
        assert os.getresuid() == (10005, 10005, 10005)
        server.listen(1)
        server.settimeout(15)
        print("listening", flush=True)
        conn, _ = server.accept()
        with conn:
            conn.settimeout(5)
            assert conn.recv(1) == b""
    print("different UID accepted connection and received zero bytes")


if __name__ == "__main__":
    assert __debug__
    action, = sys.argv[1:]
    if action in ("personal", "client"):
        no_owner()
        print("Gateway has no owner path, private mounts or database environment inputs")
    if action == "owner":
        assert os.getuid() == 10001
        os.umask(0o077)
        with open("/run/pool/state/owner", "xb") as marker:
            marker.write(b"fixture")
        assert os.stat("/run/pool/state/owner").st_size == 7
    elif action == "personal":
        assert not os.path.lexists(directory)
        assert request(200) == b"personal"
    elif action == "writer":
        assert os.getuid() == 10002
        name = os.environ["POOL_DATABASE_URL_FILE"]
        assert name == "/private/pools.dsn" and os.statvfs(name).f_flag & os.ST_RDONLY
        with open(name, "rb") as source:
            assert source.read() == b"synthetic marker"
    elif action == "client":
        client()
    elif action == "unmounted":
        no_writer_file()
        assert os.getuid() == 10001 and 10004 not in [os.getgid(), *os.getgroups()]
        assert not os.path.lexists(directory)
        refused(errno.ENOENT)
    elif action == "unrelated":
        assert os.getuid() == 10001 and os.path.ismount(directory)
        refused(errno.EACCES)
    elif action == "wrong-client":
        # Forced test identity with the client group. The service still checks the UID.
        assert os.getuid() == 10005 and os.getgid() == 10004
        with socket.socket(socket.AF_UNIX) as stream:
            stream.settimeout(4)
            stream.connect(path)
            assert stream.recv(1) == b""
    elif action == "stale":
        metadata()
        refused(errno.ECONNREFUSED)
        assert request(503) == b"unavailable"
    elif action == "replace":
        replacement()
    elif action == "replaced":
        metadata()
        assert request(503) == b"unavailable"
    else:
        raise ValueError(action)
    print(action, "passed")
