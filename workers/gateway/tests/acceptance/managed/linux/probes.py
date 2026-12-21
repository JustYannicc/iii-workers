"""Non-root controls. A failed connect is never evidence of peer rejection."""
import errno
import os
import socket
import stat
import sys
from pathlib import Path
from time import monotonic

MANAGED = Path("/mnt/managed/worker.sock")
PROXY = Path("/mnt/proxy/proxy.sock")
REQUEST = b"GET /readyz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"


def require(condition):
    if not condition:
        raise RuntimeError("unexpected socket result")


def check_entry(path, kind, mode, uid, gid):
    info = path.lstat()
    require((info.st_uid, info.st_gid, info.st_mode) == (uid, gid, kind | mode))


def sidecar(stream, case):
    # lstat as Pools also proves the directory is searchable.
    check_entry(PROXY, stat.S_IFSOCK, 0o660 if case == "shared" else 0o600, 10001, 10001)
    if case != "private":
        stream.connect(str(PROXY))
        return
    try:
        stream.connect(str(PROXY))
    except OSError as error:
        require(error.errno == errno.EACCES)
        return
    raise RuntimeError("unexpected proxy access")


def probe(stream, path, refused):
    started = monotonic()
    stream.connect(str(path))
    # A reset during write alone cannot tell us whether bytes arrived.
    try:
        stream.sendall(REQUEST)
    except (BrokenPipeError, ConnectionResetError):
        if not refused:
            raise
    try:
        first = stream.recv(1, socket.MSG_PEEK)
    except ConnectionResetError:
        if not refused:
            raise
        first = b""
    if refused:
        # Both production timeouts are two seconds. A late close is inconclusive.
        require(first == b"" and monotonic() - started < 1.75)
        return
    with stream.makefile("rb") as response:
        require(response.readline(128).startswith(b"HTTP/1.1 200 "))


def answer(stream):
    # Identical behavior for every connection, including bad metadata.
    # Never close first. EOF is the only acceptable zero-byte result.
    stream.settimeout(4)
    with stream.makefile("rb") as reader:
        request = reader.read(len(REQUEST))
    if request:
        require(request == REQUEST)
        stream.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
    return len(request)


def listener():
    require(os.getresuid() == (10002,) * 3 and os.getresgid() == (10004,) * 3)
    require(not os.getgroups())
    with socket.socket(socket.AF_UNIX) as server:
        server.settimeout(15)
        server.bind(str(MANAGED))
        MANAGED.chmod(0o660)
        server.listen()
        print("listening", flush=True)
        valid = (0o660, 10002)
        for mode, owner in (valid, (0o666, 10002), valid, (0o660, 10005), valid):
            stream, _ = server.accept()
            with stream:
                check_entry(MANAGED, stat.S_IFSOCK, mode, owner, 10004)
                received = answer(stream)
                require(received == (len(REQUEST) if (mode, owner) == valid else 0))
            print("request" if received else "zero bytes", flush=True)
    MANAGED.unlink()


def main(case):
    if case == "listener":
        return listener()
    uid, gid, groups = {
        "owner": (10001, 10001, []),
        "private": (10002, 10004, []),
        "shared": (10002, 10004, []),
        "uid": (10005, 10004, []),
        # Search/connect via supplementary group. SO_PEERCRED reports primary.
        "gid": (10003, 10005, [10004]),
        "mode": (10003, 10004, []),
        "control": (10003, 10004, []),
    }[case]
    require(os.getresuid() == (uid,) * 3 and os.getresgid() == (gid,) * 3)
    require(os.getgroups() == groups)
    with socket.socket(socket.AF_UNIX) as stream:
        stream.settimeout(5)
        if case in ("owner", "private", "shared"):
            sidecar(stream, case)
            return
        require(os.statvfs(MANAGED.parent).f_flag & os.ST_RDONLY)
        check_entry(MANAGED.parent, stat.S_IFDIR, 0o710, 10002, 10004)
        check_entry(MANAGED, stat.S_IFSOCK, 0o666 if case == "mode" else 0o660, 10002, 10004)
        probe(stream, MANAGED, case != "control")


if __name__ == "__main__":
    main(sys.argv[1])
    print("checked", sys.argv[1])
