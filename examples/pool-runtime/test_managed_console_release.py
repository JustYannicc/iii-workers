"""The console beside the pool: what is pinned, what the container gets and what it may reach."""
import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from managed import console_host, console_port, console_release, installed, release
import test_managed_release

HERE = Path(console_release.__file__).resolve().parent
IMAGE = "example.invalid/private/console@sha256:" + "c" * 64


def start_module():
    spec = importlib.util.spec_from_file_location("console_start", HERE / "console/console_start.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def packed(name="ade", data=b"console", extra=False):
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w:gz") as tar:
        for leaf in (name, *(("more",) if extra else ())):
            member = tarfile.TarInfo(leaf)
            member.size = len(data)
            tar.addfile(member, io.BytesIO(data))
    return archive.getvalue()


def decide(start, rules, number, arch, args):
    """Run a filter as the kernel does, on one system call."""
    data = struct.pack("=IIQ6Q", number, arch, 0, *args, *[0] * (6 - len(args)))
    at = value = 0
    while True:
        code, yes, no, operand = rules[at]
        at += 1
        if code == start.LOAD:
            value, = struct.unpack_from("=I", data, operand)
        elif code == start.MASK:
            value &= operand
        elif code == start.RETURN:
            return operand
        else:
            true = {start.EQUAL: value == operand, start.AT_LEAST: value >= operand,
                    start.ANY_BIT: bool(value & operand)}[code]
            at += yes if true else no


class Pin(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()

    def test_only_the_pinned_single_binary_is_staged(self):
        good = packed()
        pin = {"target": "t", "sha256": hashlib.sha256(good).hexdigest(),
               "binarySha256": hashlib.sha256(b"console").hexdigest()}
        archive = self.root / "ade.tar.gz"
        archive.write_bytes(good)
        with patch.object(console_release, "PIN", pin):
            console_release.stage_console(self.root / "console", archive)
        self.assertEqual({path.name for path in (self.root / "console").iterdir()},
                         {"ade", "Dockerfile", "config.yaml", "console_start.py", "workspace.json"})
        self.assertEqual((self.root / "console/ade").read_bytes(), b"console")
        for name, data in (("extra", packed(extra=True)), ("renamed", packed("other")), ("changed", packed(data=b"x"))):
            with self.subTest(name), patch.object(
                    console_release, "PIN", {**pin, "sha256": hashlib.sha256(data).hexdigest()}), \
                    self.assertRaises(ValueError):
                console_release.binary(data)
        with self.assertRaises(ValueError):
            console_release.binary(good)

    def test_the_release_names_the_console_apart_from_the_pools_images(self):
        fixture = test_managed_release.Release()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        stage = self.root / "stage"
        args = argparse.Namespace(output=stage, runtime=test_managed_release.RUNTIME, backend="onepassword",
                                  vault="test", iii=None, tailscale=None, tailscale_sha256=None,
                                  archives=None, receipts=None, slack=None, proxy=None, console=Path("archive"))
        with patch.object(release, "stage_engine", test_managed_release.context), \
                patch.object(release, "stage_proxy", test_managed_release.context), \
                patch.object(release, "stage_worker", test_managed_release.context), \
                patch.object(release, "stage_console", test_managed_release.context), \
                patch.object(release, "stage_commands", test_managed_release.commands):
            checksum = release.stage(args)
        output = self.root / "release.tar.gz"
        built = []

        def build(_root, name, *_):
            built.append(name)
            return IMAGE.replace("console", name)

        with patch.object(release, "build", side_effect=build):
            release.publish(argparse.Namespace(output=output, stage=stage, sha256=checksum,
                                               repository="example.invalid/private"))
        self.assertEqual(built, [*installed.SERVICES, "console"])
        with tarfile.open(output) as archive:
            manifest = json.loads(archive.extractfile("release.json").read())
        self.assertEqual(set(manifest["images"]), set(installed.SERVICES))
        self.assertEqual(manifest["consoleImage"], IMAGE)


class Beside(unittest.TestCase):
    def test_the_container_gets_no_mount_no_secret_and_no_rights(self):
        service, = console_host.plan(IMAGE, None)["services"].values()
        self.assertEqual(service["image"], IMAGE)
        self.assertTrue(service["read_only"])
        self.assertEqual(service["cap_drop"], ["ALL"])
        self.assertEqual(service["security_opt"], ["no-new-privileges:true"])
        self.assertEqual(service["user"], "10011:10011")
        self.assertEqual(service["mem_limit"], service["memswap_limit"])
        self.assertFalse({"volumes", "secrets", "configs", "env_file", "privileged", "cap_add", "devices", "pid", "ipc"}
                         & service.keys())
        self.assertEqual(service["environment"], {
            "HOME": "/run/console", "RUST_LOG": "warn", "III_NAMESPACE": "console",
            "III_TELEMETRY_ENABLED": "false", "III_CONSOLE_ONBOARDING_AUTO_OPEN": "false",
            "III_URL": "ws://127.0.0.1:18375"})

    def test_the_supervisor_does_not_count_it_as_a_pool(self):
        from managed.host_control import PROJECT
        self.assertIsNone(PROJECT.fullmatch(console_host.PROJECT))

    def test_the_command_starts_stops_and_refuses_by_name(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            (root / "managed").mkdir()
            manifest = {"images": {name: IMAGE for name in installed.SERVICES}}

            def command(*args):
                (root / "release.json").write_text(json.dumps(manifest))
                with patch.object(sys, "argv", ["installed.py", "console", *args]), \
                        patch.object(installed, "HERE", root / "managed"), \
                        patch.object(console_host, "answers", return_value=True), \
                        patch.object(subprocess, "run") as docker, patch("sys.stdout"):
                    status = installed.main()
                return status, docker.call_args

            with self.assertRaisesRegex(installed.InvalidStart, "built without a console"):
                command()
            manifest["consoleImage"] = IMAGE
            status, call = command("--origin", "https://example.org")
            self.assertEqual(status, 0)
            self.assertEqual(call.args[0][-2:], ["--detach", "--force-recreate"])
            service = json.loads(call.kwargs["input"])["services"]["console"]
            self.assertEqual(service["environment"]["CONSOLE_ORIGIN"], "https://example.org")
            self.assertEqual(command("--stop")[1].args[0][-1], "down")
            for origin in ("http://example.org", "https://example.org/", "https://example.org:443"):
                with self.subTest(origin), self.assertRaises(installed.InvalidStart):
                    command("--origin", origin)


class Start(unittest.TestCase):
    def test_settings_and_layout_agree_with_the_port_and_the_page(self):
        start = start_module()
        start.FILES = HERE / "console"
        self.assertEqual(start.ENGINE, console_port.HOST_PORT)
        plain = start.settings("")
        self.assertIn(f"http_port: {start.WEB}\n", plain)
        self.assertIn(f"http_port_up_to: {start.WEB}\n", plain)
        self.assertIn("http_host: 127.0.0.1\n", plain)
        self.assertNotIn("allowed_origins", plain)
        self.assertTrue(start.settings("https://example.org:8443").endswith(
            'allowed_origins: ["https://example.org:8443"]\n'))
        added = start.settings('x"]\nhttp_host: 0.0.0.0').removeprefix(plain)
        self.assertEqual((added.count("\n"), json.loads(added.removeprefix("allowed_origins: "))),
                         (1, ['x"]\nhttp_host: 0.0.0.0']))
        layout = json.loads((HERE / "console/workspace.json").read_text())
        page = (HERE.parents[2] / "workers/gateway/ui/pool.tsx").read_text()
        self.assertEqual(layout["tabs"][0]["screens"], ["ext:gateway-models"])
        self.assertIn('id: "gateway-models"', page)

    def test_the_filter_allows_ordinary_tcp_and_nothing_else(self):
        start = start_module()
        inet, inet6, unix, netlink = 2, 10, 1, 16
        stream, datagram, raw, flags = 1, 2, 3, 0o2004000
        fast = 0x20000000
        for machine, (arch, calls) in start.MACHINES.items():
            rules = start.program(machine)

            def verdict(call, *args, arch=arch):
                number = calls.get(call, call)
                return decide(start, rules, number, arch, args)

            with self.subTest(machine):
                self.assertEqual(verdict("socket", inet, stream, 0), start.ALLOW)
                self.assertEqual(verdict("socket", inet, stream | flags, 6), start.ALLOW)
                for args in ((inet, stream, 262), (inet, datagram, 0), (inet, datagram, 17), (inet, raw, 6),
                             (inet, stream, 132), (inet6, stream, 0), (unix, stream, 0), (netlink, raw, 0)):
                    self.assertEqual(verdict("socket", *args), start.REFUSE, args)
                self.assertEqual(verdict("socketpair", unix, stream, 0), start.ALLOW)
                self.assertEqual(verdict("socketpair", inet, stream, 0), start.REFUSE)
                for call, at in (("sendto", 3), ("sendmsg", 2), ("sendmmsg", 3)):
                    args = [0x7F00000000 + fast] * 6
                    args[at] = 0x4000
                    self.assertEqual(verdict(call, *args), start.ALLOW, call)
                    args[at] |= fast
                    self.assertEqual(verdict(call, *args), start.REFUSE, call)
                self.assertEqual(verdict(425), start.REFUSE)
                self.assertEqual(verdict(1), start.ALLOW)
                self.assertEqual(verdict(1 | 0x40000000), start.REFUSE)
                self.assertEqual(verdict("socket", inet, stream, 0, arch=arch ^ 1), start.KILL)

    def test_a_host_that_cannot_confine_it_gets_a_reason(self):
        start = start_module()
        with tempfile.TemporaryDirectory() as folder:
            start.FILES, start.DATA = HERE / "console", Path(folder)
            for version, machine, reason in ((3, "aarch64", "Linux 6.7"), (4, "riscv64", "riscv64")):
                with self.subTest(reason), patch.object(start, "landlock_version", return_value=version), \
                        patch.object(start.platform, "machine", return_value=machine), \
                        patch.object(os, "execv") as become, self.assertRaises(SystemExit) as stopped:
                    start.main()
                self.assertIn(reason, stopped.exception.code)
                self.assertIn("The console did not start", stopped.exception.code)
                become.assert_not_called()

    def test_an_unexpected_error_while_confining_also_stops_it_with_a_reason(self):
        start = start_module()
        with tempfile.TemporaryDirectory() as folder, patch.object(os, "execv") as become, \
                patch.object(start, "confine", side_effect=OSError("out of descriptors")), \
                self.assertRaises(SystemExit) as stopped:
            start.FILES, start.DATA = HERE / "console", Path(folder)
            start.main()
        self.assertIn("The console did not start", stopped.exception.code)
        self.assertIn("out of descriptors", stopped.exception.code)
        become.assert_not_called()

    def test_the_start_command_repeats_the_consoles_own_reason(self):
        with patch.object(console_host, "compose"), patch.object(console_host, "answers", return_value=False), \
                patch.object(subprocess, "run") as docker, patch("sys.stderr", new_callable=io.StringIO) as said:
            docker.return_value.stdout = "The console did not start, because of this.\n"
            self.assertEqual(console_host.run(IMAGE, wait=0), 1)
        self.assertIn("because of this", said.getvalue())

    @unittest.skipUnless(sys.platform == "linux", "Landlock is Linux")
    def test_the_kernel_leaves_two_ports_and_ordinary_tcp(self):
        if start_module().landlock_version() < 4:
            self.skipTest("This kernel cannot restrict TCP")
        with socket.socket() as open_port:
            open_port.bind(("127.0.0.1", 0))
            open_port.listen()
            check = f"import sys; sys.path[:0] = {[str(HERE / 'console'), str(HERE / 'tests')]!r}; " \
                    f"import console_reach; console_reach.check({open_port.getsockname()[1]})"
            result = subprocess.run([sys.executable, "-IBSc", check], capture_output=True, env={"PATH": os.defpath})
        self.assertEqual((result.returncode, result.stderr, result.stdout), (0, b"", b"confined\n"))


if __name__ == "__main__":
    unittest.main()
