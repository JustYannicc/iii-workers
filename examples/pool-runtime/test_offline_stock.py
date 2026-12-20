"""Exercise the assembly CLI up to the frozen Compose process boundary."""

import hashlib
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import tarfile
from unittest.mock import patch

import yaml

from assemble import HERE, main
import offline_stock
from test_assemble import AssemblyFixture


class OfflineStock(AssemblyFixture):
    def setUp(self):
        super().setUp()
        root = self.root.resolve()
        self.example = root / "examples/pool-runtime"
        self.example.mkdir(parents=True)
        for name in ("Base.Dockerfile", "wait.py", "worker-compose.yaml"):
            (self.example / name).write_bytes((HERE / name).read_bytes())
        scripts = root / "scripts"
        scripts.mkdir()
        release = {"binarySha256": self.digest}
        (scripts / "iii-release.json").write_text(json.dumps({
            "0.28.0": {"platforms": {"linux-arm64": release, "linux-x64": release}},
        }))

        self.archives = root / "archives"
        self.archives.mkdir()
        self.receipts = root / "receipts"
        self.arguments = ["--offline-stock", str(self.archives), str(self.receipts)]
        self.expected = {}
        lock = (HERE / "worker-compose.lock").read_bytes()
        rows = yaml.safe_load(lock)["containers"]
        target = "aarch64-unknown-linux-gnu"
        for name in ("cron", "secrets", "state"):
            package = rows[name]["resolved"]
            artifact = package["artifacts"][target]
            data = b"fixture-" + name.encode()
            archive = self.archives / f"{name}.tar.gz"
            with tarfile.open(archive, "w:gz") as tar:
                item = tarfile.TarInfo(name)
                item.mode = 0o755
                item.size = len(data)
                tar.addfile(item, io.BytesIO(data))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            lock = lock.replace(artifact["sha256"].encode(), digest.encode())
            # Synthetic receipts belong only to these inert test archives.
            tree = struct.pack(">Q", len(name)) + name.encode() + struct.pack(">I", 0o100755) + b"file" + data
            marker = json.dumps({"archive_sha256": digest, "tree_sha256": hashlib.sha256(tree).hexdigest()},
                                separators=(",", ":")).encode()
            (self.receipts / name).mkdir(parents=True)
            (self.receipts / name / ".iii-compose-integrity.json").write_bytes(marker)
            (self.receipts / name / name).write_bytes(b"ignore cached executables")
            directory = f".iii/compose/packages/{name}-{package['version']}-{target}-{digest}"
            self.expected[f"{directory}/{name}"] = (data, 0o755)
            self.expected[f"{directory}/.iii-compose-integrity.json"] = (marker, 0o644)
        self.lock = self.example / "worker-compose.lock"
        self.lock.write_bytes(lock)
        self.pin = hashlib.sha256(lock).hexdigest()
        self.machine = "aarch64"

    def invoke(self, run, *options):
        with patch("assemble.HERE", self.example), patch("assemble.platform") as platform, \
                patch("offline_stock.LOCK", self.pin), patch("assemble.subprocess.run", run):
            platform.system.return_value = "Linux"
            platform.machine.return_value = self.machine
            main([str(self.workers), str(self.binary), str(self.binary), str(self.pool),
                  "--tailscale-sha256", self.digest, "--secrets-backend", "keeper", *options])

    def test_real_lock_matches_the_supported_packages(self):
        lock = (HERE / "worker-compose.lock").read_bytes()
        packages = yaml.safe_load(lock)["containers"]
        self.assertEqual(offline_stock.locked_packages(lock), [
            (row["resolved"]["artifacts"]["aarch64-unknown-linux-gnu"]["sha256"],
             name, row["resolved"]["version"]) for name, row in packages.items()
        ])

    def test_empty_default_and_explicit_seed_both_require_frozen_build(self):
        (self.archives / ".env").write_bytes(b"ignore")
        (self.receipts / "unrelated").symlink_to(self.binary)
        calls = []

        def frozen(command, *, cwd, env, check, timeout):
            home = cwd.parent / "home"
            self.assertEqual(command, [cwd.parents[1] / "iii", "--no-update-check", "compose", "build", "--frozen"])
            self.assertEqual(cwd.name, "project")
            self.assertEqual(env, {"HOME": str(home), "PATH": os.defpath, "III_TELEMETRY_ENABLED": "false"})
            self.assertTrue(check)
            self.assertEqual(timeout, 180)
            self.assertFalse(self.pool.exists())
            self.assertFalse((cwd / ".iii").exists())
            files = {str(p.relative_to(home)): (p.read_bytes(), p.stat().st_mode & 0o7777)
                     for p in home.rglob("*") if p.is_file()}
            calls.append(files)

        with patch.dict(os.environ, {"HOME": str(self.receipts), "III_REGISTRY_URL": "unused"}):
            self.invoke(frozen)
            self.assertEqual(list((self.pool / "pool/home").iterdir()), [])
            self.pool = self.root / "offline"
            self.invoke(frozen, *self.arguments)
        self.assertEqual(calls, [{}, self.expected])
        self.assertEqual((self.pool / "pool/project/worker-compose.lock").read_bytes(), self.lock.read_bytes())

    def test_stale_incomplete_mixed_and_linked_inputs_never_reach_compose(self):
        archive = self.archives / "state.tar.gz"
        receipt = self.receipts / "state/.iii-compose-integrity.json"
        other = self.receipts / "cron/.iii-compose-integrity.json"
        stale = json.loads(receipt.read_bytes())
        stale["tree_sha256"] = "0" * 64
        for path, bad in (
            (self.lock, self.lock.read_bytes() + b"\n"),
            (archive, None), (archive, b"stale"), (archive, self.archives / "cron.tar.gz"),
            (receipt, None), (receipt, other.read_bytes()), (receipt, receipt.read_bytes() + b"\n"),
            (receipt, json.dumps(stale, separators=(",", ":")).encode()),
            (receipt, other),
        ):
            with self.subTest(file=path.name, kind=type(bad).__name__):
                original = path.read_bytes()
                path.unlink()
                if isinstance(bad, Path):
                    path.symlink_to(bad)
                elif bad is not None:
                    path.write_bytes(bad)
                with self.assertRaises(ValueError):
                    self.invoke(self.fail, *self.arguments)
                self.assertFalse(self.pool.exists())
                path.unlink(missing_ok=True)
                path.write_bytes(original)

    def test_refuses_linked_directories_hardlinks_and_other_platforms(self):
        linked = self.root.resolve() / "linked"
        linked.symlink_to(self.receipts)
        with self.assertRaises(ValueError):
            self.invoke(self.fail, "--offline-stock", str(self.archives), str(linked))
        os.link(self.archives / "cron.tar.gz", self.root / "alias")
        with self.assertRaisesRegex(ValueError, "regular stock input"):
            self.invoke(self.fail, *self.arguments)
        self.machine = "x86_64"
        with self.assertRaisesRegex(ValueError, "Linux ARM64"):
            self.invoke(self.fail, *self.arguments)

    def test_failed_frozen_build_discards_the_temporary_home(self):
        def refused(command, **kwargs):
            raise subprocess.CalledProcessError(1, command)

        before = set(self.root.iterdir())
        with self.assertRaises(subprocess.CalledProcessError):
            self.invoke(refused, *self.arguments)
        self.assertEqual(set(self.root.iterdir()), before)
