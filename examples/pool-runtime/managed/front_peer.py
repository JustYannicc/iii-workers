"""Linux identity checks for the supervisor's private control stream only."""
from contextlib import ExitStack
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import select
import socket
import struct
import sys
import time

from managed.installed import PIN
from managed.socket_access import USERS

UID, GID = USERS["gateway"]
ENTRY = "/opt/pool/worker/dist/index.js"
NODE = "/usr/local/bin/node"
# Linux asm-generic/socket.h, available since 6.5. No numeric PID fallback.
SO_PEERPIDFD = getattr(socket, "SO_PEERPIDFD", 77)


class Unverified(Exception):
    """The lifecycle owner must withdraw and retire this attempt."""


def require(ok):
    if not ok:
        raise Unverified("Unverified Gateway control connection")


def identity_map(proc):
    for name in ("uid_map", "gid_map"):
        require((proc / name).read_text().split() == ["0", "0", "4294967295"])


def alive(fd):
    poll = select.poll()
    poll.register(fd, select.POLLIN)
    require(not poll.poll(0))


def process(proc, parent):
    fields = dict(line.split(":", 1) for line in (proc / "status").read_text().splitlines())
    require(fields["PPid"].split() == [str(parent)] and fields["Tgid"].split() == [proc.name]
            and fields["Uid"].split() == [str(UID)] * 4 and fields["Gid"].split() == [str(GID)] * 4
            and set(fields["Groups"].split()) <= {str(GID)} and int(fields["CapEff"], 16) == 0)
    require((proc / "cmdline").read_bytes() == b"node\0" + ENTRY.encode() + b"\0"
            and (proc / "exe").samefile(proc / "root" / NODE[1:]))
    init = proc.parent / str(parent)
    require((init / "task" / str(parent) / "children").read_text().split() == [proc.name])
    require((proc / "cgroup").read_bytes() == (init / "cgroup").read_bytes())
    for namespace in ("user", "pid", "mnt", "net", "cgroup", "ipc", "uts"):
        require((proc / "ns" / namespace).samefile(init / "ns" / namespace))
    require((proc / "ns/user").samefile("/proc/self/ns/user"))
    identity_map(proc)


def mounted(proc, path):
    directory = path.parent
    entries = [line.split() for line in (proc / "mountinfo").read_text().splitlines()]
    match, = [row for row in entries if row[4] == str(directory)]
    require("ro" in match[5].split(",") and not any(row[4].startswith(str(directory) + "/") for row in entries))
    for item in (directory, path):
        require((proc / "root" / str(item)[1:]).samefile(item))


@dataclass(frozen=True)
class Gateway:
    container: str
    image: str
    image_id: str

    def __post_init__(self):
        require(re.fullmatch("[0-9a-f]{64}", self.container) and re.fullmatch(PIN, self.image)
                and re.fullmatch("sha256:[0-9a-f]{64}", self.image_id))

    def inspect(self, docker, path, deadline):
        left = deadline - time.monotonic()
        require(left > 0)
        row, = json.loads(docker("inspect", "--type", "container", self.container, timeout=min(2, left)))
        config, host, state = row["Config"], row["HostConfig"], row["State"]
        require(row["Id"] == self.container and row["Image"] == self.image_id and config["Image"] == self.image
                and state["Status"] == "running" and state["Running"] is True and row["RestartCount"] == 0
                and type(state["Pid"]) is int and state["Pid"] > 1)
        require(host["Init"] is True and not host["GroupAdd"] and host["ReadonlyRootfs"] is True
                and not host["Privileged"] and not host["CapAdd"] and host["CapDrop"] == ["ALL"]
                and host["RestartPolicy"]["Name"] == "no" and host["PidMode"] in ("", "private")
                and config["User"] == f"{UID}:{GID}" and config["Entrypoint"] == ["node", ENTRY]
                and not config["Cmd"])
        # Neither an alternate executable nor a replacement script may be
        # supplied by a mount over the image. Only the writer and control
        # mounts belong on this Gateway.
        target = str(path.parent)
        require(len(row["Mounts"]) == 2 and {item["Destination"] for item in row["Mounts"]}
                == {target, "/run/managed"})
        require(all(item["RW"] is False for item in row["Mounts"]) and not host.get("Tmpfs"))
        writer, = [item for item in row["Mounts"] if item["Destination"] == "/run/managed"]
        require(writer["Type"] == "volume")
        bind, = [m for m in row["Mounts"] if m["Destination"] == target]
        require(bind["Type"] == "bind" and bind["Source"] == target and bind["RW"] is False
                and bind["Propagation"] == "rprivate")
        spec, = [m for m in host["Mounts"] if m["Target"] == target]
        require(spec["Type"] == "bind" and spec["Source"] == target and spec["ReadOnly"] is True
                and spec["BindOptions"]["NonRecursive"] is True)
        require(time.monotonic() < deadline)
        return state["Pid"]


class Peer:
    """Keep the kernel's connection-time process and its original init pinned."""

    def __init__(self, stream, gateway, docker, listener, deadline):
        self.listener = listener
        self.gateway = gateway
        self.docker = docker
        self.stream = stream
        self.descriptors = ExitStack()
        with ExitStack() as stack:
            require(sys.platform == "linux" and os.uname().machine in ("aarch64", "x86_64"))
            self.node_fd = stream.getsockopt(socket.SOL_SOCKET, SO_PEERPIDFD)
            stack.callback(os.close, self.node_fd)
            require(not os.get_inheritable(self.node_fd))
            self.peer = struct.unpack("iII", stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            pid, uid, gid = self.peer
            require(pid > 1 and (uid, gid) == (UID, GID))
            self.proc = Path("/proc") / str(pid)
            self.parent = gateway.inspect(docker, listener.path, deadline)
            self.init_fd = os.pidfd_open(self.parent)
            stack.callback(os.close, self.init_fd)
            self.verify(deadline)
            self.descriptors = stack.pop_all()

    def verify(self, deadline, *, inspect=None):
        self.check()
        args = self.docker, self.listener.path, deadline
        if inspect is None:
            observed = self.gateway.inspect(*args)
        else:
            # Only the Docker read leaves the control thread. Never share
            # the stream or its descriptors with a pending verification.
            observed = inspect(self.gateway.inspect, *args)
            if observed is None:
                return False
        require(observed == self.parent)
        self.check()
        require(time.monotonic() < deadline)
        return True

    def check(self):
        alive(self.node_fd)
        alive(self.init_fd)
        self.listener.check()
        require(not self.stream.get_inheritable() and self.stream.family == socket.AF_UNIX
                and self.stream.getsockopt(socket.SOL_SOCKET, socket.SO_TYPE) == socket.SOCK_STREAM
                and self.stream.getsockname() == str(self.listener.path))
        process(self.proc, self.parent)
        mounted(self.proc, self.listener.path)
        alive(self.init_fd)
        alive(self.node_fd)

    def close(self):
        self.stream.close()
        self.descriptors.close()
