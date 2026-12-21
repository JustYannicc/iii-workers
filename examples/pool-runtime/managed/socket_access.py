"""Open fresh private listeners to exactly one peer UID on Linux."""
import errno
import os
from pathlib import Path
import stat
import struct
import sys
import time

USERS = {"pools": (10002, 10004), "proxy": (10008, 10008), "gateway": (10003, 10004)}
DIRECTORIES = {"proxy": Path("/run/pool/in"), "pools": Path("/run/pool/out")}
LISTENERS = {"proxy": ("proxy.sock",), "pools": ("vault.sock", "socks.sock")}
ACCESS = "system.posix_acl_access"
DEFAULT = "system.posix_acl_default"


class LayoutError(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise LayoutError(reason)


def peer(role):
    return "proxy" if role == "pools" else "pools"


def acl(role, directory):
    # Linux UAPI linux/posix_acl{,_xattr}.h. The mode's group bits are
    # the ACL mask. The owning group itself gets no access.
    uid = USERS[peer(role)][0]
    owner, allowed = (7, 1) if directory else (6, 6)
    undefined = 0xffffffff
    entries = ((1, owner, undefined), (2, allowed, uid), (4, 0, undefined),
               (16, allowed, undefined), (32, 0, undefined))
    return struct.pack("<I", 2) + b"".join(struct.pack("<HHI", *entry) for entry in entries)


def attribute(path, name=ACCESS):
    try:
        return os.getxattr(path, name, follow_symlinks=False)
    except OSError as error:
        if error.errno != errno.ENODATA:
            raise
        return None


def identity(role):
    require(sys.platform == "linux", "Linux with POSIX ACLs is required")
    uid, gid = USERS[role]
    require(os.getresuid() == (uid,) * 3 and os.getresgid() == (gid,) * 3
            and not set(os.getgroups()) - {gid}, f"{role} must run as {uid}:{gid} without extra groups")


def entry(path, role, mode):
    meta = path.lstat()
    require((meta.st_uid, meta.st_gid, meta.st_mode) == (*USERS[role], mode),
            f"wrong owner or mode on {path}")
    if stat.S_ISSOCK(mode):
        require(meta.st_nlink == 1, f"linked listener at {path}")
    return meta.st_dev, meta.st_ino


def mount(directory, readonly):
    require(directory.resolve(strict=True) == directory and directory.is_mount(),
            f"expected dedicated mount at {directory}")
    require(bool(os.statvfs(directory).f_flag & os.ST_RDONLY) == readonly,
            f"wrong mount direction at {directory}")


def private_root(role):
    directory = DIRECTORIES[role]
    mount(directory, False)
    node = entry(directory, role, stat.S_IFDIR | 0o700)
    require(attribute(directory) is None and attribute(directory, DEFAULT) is None,
            f"unexpected ACL at {directory}")
    return node


def check_side(role, server):
    directory = DIRECTORIES[server]
    mount(directory, role != server)
    entry(directory, server, stat.S_IFDIR | 0o710)
    require(attribute(directory) == acl(server, True) and attribute(directory, DEFAULT) is None,
            f"unexpected directory ACL at {directory}")
    if role == server:
        require(set(os.listdir(directory)) == set(LISTENERS[server]), "unexpected listener entries")
    for name in LISTENERS[server]:
        path = directory / name
        entry(path, server, stat.S_IFSOCK | 0o660)
        require(attribute(path) == acl(server, False), f"wrong listener ACL at {path}")


def bound(role, directory, expected):
    found = set(os.listdir(directory))
    require(found <= expected, f"unexpected entry in {directory}")
    if found != expected:
        return False
    # Pools binds under 0077, then each listen callback sets 0600. A later
    # chmod would reset the ACL mask and cut off the proxy.
    return role != "pools" or all(
        (directory / name).lstat().st_mode != (stat.S_IFSOCK | 0o700) for name in expected
    )


def prepare(role):
    identity(role)
    directory = DIRECTORIES[role]
    initial = private_root(role)
    require(not os.listdir(directory), f"stale entries in {directory}, use a fresh task")
    mount(DIRECTORIES[peer(role)], True)
    return initial


def publish(role, timeout=180, alive=None, initial=None):
    if initial is None:
        initial = prepare(role)
    directory = DIRECTORIES[role]
    require(private_root(role) == initial, "socket directory replaced")
    print(f"{role} waiting for listeners", flush=True)
    deadline = time.monotonic() + timeout
    expected = set(LISTENERS[role])
    while not bound(role, directory, expected):
        require(alive is None or alive(), f"{role} exited before listeners were ready")
        require(time.monotonic() < deadline, f"listeners not ready in {directory}")
        time.sleep(0.05)
    # The directory stays private until every listener is restricted.
    require(private_root(role) == initial, "socket directory replaced")
    sockets = {}
    for name in expected:
        path = directory / name
        sockets[path] = entry(path, role, stat.S_IFSOCK | 0o600)
        require(attribute(path) is None, f"unexpected existing ACL on {path}")
    for path, node in sockets.items():
        os.setxattr(path, ACCESS, acl(role, False), os.XATTR_CREATE, follow_symlinks=False)
        require(entry(path, role, stat.S_IFSOCK | 0o660) == node, "listener replaced")
    require(private_root(role) == initial, "socket directory replaced")
    os.setxattr(directory, ACCESS, acl(role, True), os.XATTR_CREATE, follow_symlinks=False)
    check_side(role, role)
    print(f"{role} listeners shared", flush=True)


def check(role):
    identity(role)
    if role != "gateway":
        for server in DIRECTORIES:
            check_side(role, server)
    if role != "proxy":
        directory = Path("/run/managed")
        mount(directory, role == "gateway")
        entry(directory, "pools", stat.S_IFDIR | 0o710)
        entry(directory / "worker.sock", "pools", stat.S_IFSOCK | 0o660)
        require(attribute(directory) is None and attribute(directory, DEFAULT) is None
                and attribute(directory / "worker.sock") is None, "unexpected managed socket ACL")
    print(f"{role} socket layout verified")


def published(role):
    require(role == "proxy", "only proxy has a server-only readiness check")
    identity(role)
    check_side(role, role)
    print("proxy listeners verified")


if __name__ == "__main__":
    try:
        action, role = sys.argv[1:]
        if action == "publish" and role in DIRECTORIES:
            publish(role)
        elif action == "published" and role == "proxy":
            published(role)
        elif action == "check" and role in USERS:
            check(role)
        else:
            raise ValueError
    except ValueError:
        sys.exit("Use publish pools|proxy or check pools|proxy|gateway")
    except LayoutError as error:
        sys.exit(str(error))
    except OSError as error:
        sys.exit(f"Cannot verify private socket mounts or ACLs ({error.strerror})")
