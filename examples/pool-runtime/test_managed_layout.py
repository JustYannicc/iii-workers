"""Portable checks. The Linux fixture exercises real mounts and ACL enforcement."""
from copy import deepcopy
import os
from pathlib import Path
import socket
import struct
import tempfile
import unittest
from unittest.mock import patch

import yaml

from managed import check_layout as layout
from managed import socket_access as access


def rendered():
    plan = yaml.safe_load((Path(__file__).parent / "managed/compose.yaml").read_text())
    plan["name"] = "example"
    for name, volume in plan["volumes"].items():
        volume["name"] = "example_" + name
    services = plan["services"]
    services["engine"] = {"user": "10001:10001", "cap_drop": ["ALL"]}
    for role in ("gateway", "pools", "proxy"):
        services[role].update(image="example@sha256:" + "a" * 64, cap_drop=["ALL"],
                              security_opt=["no-new-privileges:true"])
    services["pools"]["volumes"][0]["source"] = "/private/writer.dsn"
    return plan


class ManagedLayout(unittest.TestCase):
    def test_overlay(self):
        plan = rendered()
        layout.validate(plan)
        for role, field, value in [
            ("pools", "user", "10008:10008"),
            ("proxy", "user", "10001:10001"),
            ("proxy", "group_add", ["10004"]),
            ("proxy", "network_mode", "service:engine"),
            ("proxy", "ports", [8080]),
            ("proxy", "environment", {"POOL_PROXY_SOCKET": "/wrong"}),
        ]:
            with self.subTest(role=role, field=field):
                bad = deepcopy(plan)
                bad["services"][role][field] = value
                with self.assertRaises((ValueError, KeyError)):
                    layout.validate(bad)

    def test_writer_bind_renderings(self):
        plan = rendered()
        writer = plan["services"]["pools"]["volumes"][0]
        self.assertEqual(writer["bind"], {"propagation": "rprivate", "create_host_path": False})
        del writer["bind"]["create_host_path"]
        layout.validate(plan)
        for options in (None, {}, [], {"propagation": "shared"}, {"propagation": "rprivate", "future": True},
                        *({"propagation": "rprivate", "create_host_path": flag} for flag in (True, 0, None, "false"))):
            with self.subTest(options=options), self.assertRaises(layout.BindLayoutError):
                writer["bind"] = options
                layout.validate(plan)
        del writer["bind"]
        with self.assertRaisesRegex(layout.BindLayoutError, "Compose bind options"):
            layout.validate(plan)

    def test_sidecar_mount_direction_and_isolation(self):
        for role in ("pools", "proxy"):
            for name in ("inbound", "outbound"):
                bad = rendered()
                service = bad["services"][role]
                mount = next(m for m in service["volumes"] if m["source"] == name)
                mount["read_only"] = not mount.get("read_only")
                with self.assertRaises(ValueError):
                    layout.validate(bad)
                mount["read_only"] = not mount["read_only"]
                bad["services"]["engine"]["volumes"] = [{**mount, "target": "/alias"}]
                with self.assertRaises(ValueError):
                    layout.validate(bad)
                del bad["services"]["engine"]["volumes"]
                bad["volumes"]["alias"] = bad["volumes"][name]
                with self.assertRaises(ValueError):
                    layout.validate(bad)

    def test_acl_only_names_the_peer(self):
        for role, uid in (("pools", 10008), ("proxy", 10002)):
            for directory, permissions in ((True, 1), (False, 6)):
                value = access.acl(role, directory)
                self.assertEqual(struct.unpack("<I", value[:4]), (2,))
                entries = list(struct.iter_unpack("<HHI", value[4:]))
                self.assertEqual(entries, [
                    (1, 7 if directory else 6, 0xffffffff), (2, permissions, uid),
                    (4, 0, 0xffffffff), (16, permissions, 0xffffffff), (32, 0, 0xffffffff),
                ])

    def test_pools_waits_for_both_listen_callbacks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            names = set(access.LISTENERS["pools"])
            for name in names:
                with socket.socket(socket.AF_UNIX) as sock:
                    sock.bind(str(root / name))
                (root / name).chmod(0o700)
            for name in names:
                self.assertFalse(access.bound("pools", root, names))
                (root / name).chmod(0o600)
            self.assertTrue(access.bound("pools", root, names))

    def test_publish_refuses_stale_entries_before_modifying_anything(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(access, "identity"), \
                patch.object(access, "private_root"), patch.dict(access.DIRECTORIES, proxy=Path(tmp)):
            path = Path(tmp) / "proxy.sock"
            with socket.socket(socket.AF_UNIX) as server:
                server.bind(str(path))
            inode = path.stat().st_ino
            with self.assertRaisesRegex(access.LayoutError, "stale"):
                access.publish("proxy", 0)
            self.assertEqual(path.stat().st_ino, inode)

    def test_reject_wrong_file_type_owner_mode_or_hardlink(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "proxy.sock"
            with socket.socket(socket.AF_UNIX) as server:
                server.bind(str(path))
            path.chmod(0o600)
            mode = path.stat().st_mode
            with patch.dict(access.USERS, proxy=(os.getuid(), os.getgid())):
                access.entry(path, "proxy", mode)
                with self.assertRaises(access.LayoutError):
                    access.entry(path, "proxy", mode + 1)
                alias = path.with_name("symlink")
                alias.symlink_to(path)
                with self.assertRaises(access.LayoutError):
                    access.entry(alias, "proxy", mode)
                os.link(path, path.with_name("hardlink"))
                with self.assertRaises(access.LayoutError):
                    access.entry(path, "proxy", mode)
            with self.assertRaises(access.LayoutError):
                access.entry(path, "proxy", mode)
