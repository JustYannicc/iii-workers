"""Create one private, single-use control listener per Gateway attempt."""
import os
from pathlib import Path
import secrets
import socket
import stat
import time

from managed.front_peer import GID, Peer, identity_map, require
from managed.socket_access import DEFAULT, attribute

BASE = Path("/run/managed-front")


def entry(path, mode, group):
    info = path.lstat()
    require((info.st_uid, info.st_gid, info.st_mode) == (0, group, mode)
            and attribute(path) is None)
    if stat.S_ISDIR(mode):
        require(attribute(path, DEFAULT) is None)
    else:
        require(info.st_nlink == 1)
    return info.st_dev, info.st_ino


def identity(path):
    info = path.lstat()
    return info.st_dev, info.st_ino


def parent():
    require(os.getresuid() == (0, 0, 0) and os.getresgid() == (0, 0, 0))
    identity_map(Path("/proc/self"))
    require(BASE.resolve(strict=True) == BASE)
    for path in BASE.parents:
        info = path.lstat()
        require(info.st_uid == 0 and not info.st_mode & 0o022 and stat.S_ISDIR(info.st_mode))
    return entry(BASE, stat.S_IFDIR | 0o700, 0)


class Listener:
    """The host prepares a physical 0700 base. Never reuse an attempt directory."""

    def __init__(self):
        self.base = parent()
        self.directory = BASE / secrets.token_hex(12)
        self.path = self.directory / "control.sock"
        self.directory.mkdir(mode=0o700)
        self.folder = identity(self.directory)
        self.leaf = None
        try:
            os.chown(self.directory, 0, GID, follow_symlinks=False)
            self.directory.chmod(0o710)
            require(entry(self.directory, stat.S_IFDIR | 0o710, GID) == self.folder)
            self.server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                self.server.setblocking(False)
                self.server.bind(str(self.path))
                self.leaf = identity(self.path)
                os.chown(self.path, 0, GID, follow_symlinks=False)
                self.path.chmod(0o660)
                self.check()
                require(not self.server.get_inheritable() and self.server.getsockname() == str(self.path))
                self.server.listen(1)
            except BaseException:
                self.server.close()
                raise
        except BaseException:
            # No container received this path. Preserve changed or unknown
            # entries for manual reconciliation instead of following them.
            require(parent() == self.base and identity(self.directory) == self.folder)
            if self.leaf is not None:
                require(identity(self.path) == self.leaf and stat.S_ISSOCK(self.path.lstat().st_mode))
                self.path.unlink()
            self.directory.rmdir()
            raise

    def check(self):
        require(parent() == self.base and entry(self.directory, stat.S_IFDIR | 0o710, GID) == self.folder
                and entry(self.path, stat.S_IFSOCK | 0o660, GID) == self.leaf
                and os.listdir(self.directory) == [self.path.name])

    def accept(self, gateway, docker, deadline):
        """The caller counts from Gateway start, including all verification and HELLO."""
        try:
            require(time.monotonic() < deadline)
            self.check()
            try:
                stream, _ = self.server.accept()
            except BlockingIOError:
                return None
        except BaseException:
            self.server.close()
            raise
        self.server.close()
        try:
            stream.setblocking(False)
            return Peer(stream, gateway, docker, self, deadline)
        except BaseException:
            stream.close()
            raise

    def remove(self):
        """Only after the lifecycle owner proves the Gateway mount is gone."""
        self.server.close()
        self.check()
        self.path.unlink()
        self.directory.rmdir()
