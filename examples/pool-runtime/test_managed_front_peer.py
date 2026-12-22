"""Linux control-only checks. Synthetic Docker and proc entries, real local sockets."""
from copy import deepcopy
import json
import os
from pathlib import Path
import socket
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from managed import front_listener as listener, front_peer as peer

GATEWAY = peer.Gateway("a" * 64, "example.invalid/gateway@sha256:" + "b" * 64, "sha256:" + "c" * 64)
PATH = Path("/run/managed-front") / ("d" * 24) / "control.sock"


class ControlPeer(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def test_inspect_only_the_original_container_and_nonrecursive_bind(self):
        target = str(PATH.parent)
        row = {"Id": GATEWAY.container, "Image": GATEWAY.image_id, "RestartCount": 0,
               "Config": {"Image": GATEWAY.image, "User": "10003:10004",
                          "Entrypoint": ["node", peer.ENTRY], "Cmd": None},
               "State": {"Status": "running", "Running": True, "Pid": 333},
               "HostConfig": {"Init": True, "GroupAdd": [], "ReadonlyRootfs": True, "Privileged": False,
                              "CapAdd": [], "CapDrop": ["ALL"], "RestartPolicy": {"Name": "no"},
                              "PidMode": "", "Mounts": [{"Type": "bind", "Source": target, "Target": target,
                                                        "ReadOnly": True, "BindOptions": {"NonRecursive": True}}]},
               "Mounts": [{"Type": "bind", "Source": target, "Destination": target,
                           "RW": False, "Propagation": "rprivate"},
                          {"Type": "volume", "Destination": "/run/managed", "RW": False}]}
        deadline = time.monotonic() + 10
        docker = Mock(return_value=json.dumps([row]))
        self.assertEqual(GATEWAY.inspect(docker, PATH, deadline), 333)
        self.assertEqual(docker.call_args.args[-1], GATEWAY.container)
        for keys, bad in ((("Id",), "e" * 64), (("Image",), "other"), (("RestartCount",), 1),
                          (("State", "Status"), "exited"), (("State", "Pid"), True),
                          (("Config", "User"), "0:0"), (("Config", "Cmd"), ["other"]),
                          (("HostConfig", "GroupAdd"), ["123"]), (("HostConfig", "Init"), False),
                          (("Mounts", 1, "Destination"), "/opt"), (("Mounts", 0, "RW"), True), (("Mounts", 0, "Source"), "/other"),
                          (("HostConfig", "Mounts", 0, "BindOptions", "NonRecursive"), False)):
            changed = deepcopy(row)
            target_row = changed
            for name in keys[:-1]:
                target_row = target_row[name]
            target_row[keys[-1]] = bad
            docker.return_value = json.dumps([changed])
            with self.subTest(keys=keys), self.assertRaises(peer.Unverified):
                GATEWAY.inspect(docker, PATH, deadline)

    def test_kernel_peer_fd_is_bound_to_this_process_and_not_inherited(self):
        stream, other = socket.socketpair()
        with stream, other:
            fd = stream.getsockopt(socket.SOL_SOCKET, peer.SO_PEERPIDFD)
            try:
                self.assertFalse(os.get_inheritable(fd))
                peer.alive(fd)
                self.assertIn(f"Pid:\t{os.getpid()}\n", Path(f"/proc/self/fdinfo/{fd}").read_text())
            finally:
                os.close(fd)

    def test_no_hello_consumption_before_credential_check(self):
        host, client = socket.socketpair()
        with host, client:
            client.sendall(b"HELLO 1 12 0 4\n")
            gateway = Mock()
            with self.assertRaises(peer.Unverified):
                peer.Peer(host, gateway, None, Mock(), time.monotonic() + 10)
            gateway.inspect.assert_not_called()
            self.assertEqual(host.recv(128), b"HELLO 1 12 0 4\n")

    def test_replaced_directory_is_never_cleaned_as_the_original(self):
        base = self.root / "base"
        base.mkdir()
        # Stand in for host ownership only, leaving path identities and real sockets intact.
        def identity(path, mode, group):
            meta = path.lstat()
            peer.require(meta.st_mode == mode)
            return meta.st_dev, meta.st_ino
        with patch.object(listener, "BASE", base), patch.object(listener, "parent", return_value=(1, 2)), \
             patch.object(listener, "entry", side_effect=identity), patch.object(os, "chown"):
            with patch.object(listener.Listener, "check", side_effect=peer.Unverified()), \
                 self.assertRaises(peer.Unverified):
                listener.Listener()
            self.assertEqual(list(base.iterdir()), [])
            endpoint = listener.Listener()
            self.addCleanup(endpoint.server.close)
            self.assertFalse(endpoint.server.get_inheritable())
            self.assertIsNone(endpoint.accept(GATEWAY, Mock(), time.monotonic() + 5))
            with patch.object(listener.secrets, "token_hex", return_value=endpoint.directory.name), \
                 self.assertRaises(FileExistsError):
                listener.Listener()
            endpoint.directory.rename(base / "old")
            endpoint.directory.mkdir()
            endpoint.directory.chmod(0o710)
            endpoint.path.touch()
            with self.assertRaises(peer.Unverified):
                endpoint.remove()
            self.assertTrue(endpoint.path.exists())

    def test_identity_map_and_mount_must_be_exact(self):
        for key in ("uid_map", "gid_map"):
            (self.root / key).write_text("0 0 4294967295\n")
        peer.identity_map(self.root)
        (self.root / "gid_map").write_text("0 100000 65536\n")
        with self.assertRaises(peer.Unverified):
            peer.identity_map(self.root)
        path = self.root / "control.sock"
        path.touch()
        (self.root / "root").symlink_to("/")
        mount = self.root / "mountinfo"
        mount.write_text(f"1 2 0:5 / {self.root} ro,relatime - tmpfs tmpfs rw\n")
        peer.mounted(self.root, path)
        mount.write_text(mount.read_text().replace("ro,", "rw,"))
        with self.assertRaises(peer.Unverified):
            peer.mounted(self.root, path)

    def test_actual_node_child_and_only_that_child(self):
        node, init = self.root / "33", self.root / "22"
        (init / "task/22").mkdir(parents=True)
        (node / "root/usr/local/bin").mkdir(parents=True)
        (node / "root/usr/local/bin/node").touch()
        (node / "exe").symlink_to(node / "root/usr/local/bin/node")
        for proc in (node, init):
            (proc / "ns").mkdir()
            (proc / "cgroup").write_text("0::/example\n")
            for name in ("user", "pid", "mnt", "net", "cgroup", "ipc", "uts"):
                (proc / "ns" / name).symlink_to("/proc/self/ns/" + name)
        for key in ("uid_map", "gid_map"):
            (node / key).write_text("0 0 4294967295\n")
        children = init / "task/22/children"
        children.write_text("33 ")
        (node / "cmdline").write_bytes(b"node\0/opt/pool/worker/dist/index.js\0")
        status = ("Tgid: 33\nPPid: 22\nUid: 10003 10003 10003 10003\nGid: 10004 10004 10004 10004\n"
                  "Groups: 10004\nCapEff: 0\n")
        (node / "status").write_text(status)
        peer.process(node, 22)
        for path, data in ((children, "33 34"), (node / "cgroup", "0::/other"),
                           (node / "cmdline", "node\0other\0"),
                           (node / "status", status.replace("Groups:", "Groups: 55")),
                           (node / "status", status.replace("PPid: 22", "PPid: 44"))):
            original = path.read_bytes()
            path.write_text(data)
            with self.subTest(path=path), self.assertRaises(peer.Unverified):
                peer.process(node, 22)
            path.write_bytes(original)
