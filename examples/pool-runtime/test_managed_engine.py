"""Check frozen managed-engine staging without Docker or external files."""

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from managed import engine_release, engine_start


class ManagedEngine(unittest.TestCase):
    def __init__(self, methodName="runTest"):
        super().__init__(methodName)
        self.root = Path()
        self.workers = Path()
        self.iii = Path()
        self.tailscale = Path()
        self.slack = Path()
        self.archives = Path()
        self.receipts = Path()
        self.events = Path()
        self.keeper = Path()
        self.onepassword = Path()
        self.context = Path()
        self.image_packages = Path()

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.workers = self.root / "workers"
        self.workers.mkdir()
        self.iii = self.root / "iii"
        self.iii.write_bytes(b"synthetic pinned iii")
        self.iii.chmod(0o555)
        self.tailscale = self.root / "tailscale"
        self.tailscale.write_bytes(b"synthetic tailscale worker")
        self.tailscale.chmod(0o555)
        self.slack = self.root / "slack"
        self.slack.write_bytes(b"synthetic slack worker")
        self.slack.chmod(0o555)
        self.archives = self.root / "archives"
        self.receipts = self.root / "receipts"
        self.archives.mkdir()
        self.receipts.mkdir()
        self.events = self.worker("events", b"EVENTS_MODE admin-only EVENTS_DATA_DIR EVENTS_ADMIN_KEY_FILE")
        self.keeper = self.worker("keeper", b"runMain keeper")
        self.onepassword = self.worker("onepassword", b"runMain OP_SERVICE_ACCOUNT_TOKEN_FILE")
        (self.onepassword / "dist/core_bg.wasm").write_bytes(b"synthetic wasm")
        self.context = self.root / "engine-image"
        self.image_packages = Path()

    def worker(self, name, bundle):
        build = self.workers / name / "build"
        (build / "dist").mkdir(parents=True)
        (build / "package.json").write_text(json.dumps({
            "name": name,
            "private": True,
            "type": "module",
            "version": "0.0.1",
        }))
        (build / "iii.worker.yaml").write_text(f"name: {name}\n")
        (build / "dist/index.js").write_bytes(bundle)
        return build

    def seed(self, home, project, inputs, system, architecture):
        self.image_packages = (home / ".iii/compose/packages").resolve()
        self.image_packages.mkdir(parents=True)
        for name, version in (("cron", "0.22.4"), ("secrets", "0.2.6"), ("state", "0.23.5")):
            directory = self.image_packages / f"{name}-{version}-aarch64-unknown-linux-gnu-{'a' * 64}"
            directory.mkdir()
            (directory / name).write_bytes(("package " + name).encode())
            (directory / ".iii-compose-integrity.json").write_text("{}")
        self.assertEqual(project, self.context / "project")
        self.assertEqual(inputs, (self.archives, self.receipts))
        self.assertEqual((system, architecture), ("linux", "arm64"))

    def stage(self, backend="keeper", vault=None):
        pin = hashlib.sha256(self.iii.read_bytes()).hexdigest()
        tail_pin = hashlib.sha256(self.tailscale.read_bytes()).hexdigest()
        slack_pin = hashlib.sha256(b"synthetic slack worker").hexdigest()
        release = {"0.28.0": {"platforms": {"linux-arm64": {"binarySha256": pin}}}}
        with patch.dict(engine_release.RELEASES, release), \
                patch.object(engine_release, "seed", side_effect=self.seed), \
                patch.object(engine_release.slack_alarms, "BINARY_SHA256", slack_pin), \
                patch.object(engine_release.assemble, "ONEPASSWORD_WASM_SHA256",
                             hashlib.sha256(b"synthetic wasm").hexdigest()):
            engine_release.stage_engine(
                self.context,
                self.workers,
                self.iii,
                self.tailscale,
                tail_pin,
                backend,
                vault,
                self.archives,
                self.receipts,
                self.slack,
            )

    def test_stages_the_external_engine_and_pinned_stock_packages(self):
        self.stage()
        project = self.context / "project"
        compose = (project / "worker-compose.yaml").read_text()
        self.assertIn("startup_timeout: 180s\n", compose)
        self.assertIn("url: ws://127.0.0.1:39869", compose)
        self.assertIn("port: 39869", compose)
        self.assertIn('"iii-worker-manager#pools":', compose)
        self.assertIn("port: 39874", compose)
        self.assertIn("idle_timeout_ms: 30000", compose)
        self.assertEqual(compose.count("    iii-worker-manager:"), 1)
        self.assertEqual(compose.count('    "iii-worker-manager#pools":'), 1)
        self.assertNotIn("version: 1", compose)
        self.assertNotIn("worker: path://./workers/state", compose)
        self.assertNotIn("worker: path://./workers/cron", compose)
        self.assertEqual(compose.count("worker: package://state"), 1)
        self.assertEqual(compose.count("worker: package://cron"), 1)
        self.assertEqual(compose.count("worker: package://secrets"), 1)
        self.assertIn("key_file: /private/secrets.key", compose)
        self.assertIn("./tailscale --config /private/tailscale.yaml", compose)
        self.assertIn('III_TAILSCALE_NODE_GUARD: required\n      III_TAILSCALE_LOCK_ROUTES: "443"\n', compose)
        self.assertIn("EVENTS_DATA_DIR: /run/pool/state/events", compose)
        self.assertIn("EVENTS_ADMIN_KEY_FILE: /identity/admin.key", compose)
        self.assertEqual((project / "worker-compose.lock").read_bytes(),
                         (engine_release.POOL_RUNTIME / "worker-compose.lock").read_bytes())
        # The second frozen project adds the pinned Slack worker and shares the stock lock.
        self.assertEqual((project / "worker-compose.slack.yaml").read_text(),
                         engine_release.slack_alarms.project(compose))
        self.assertEqual((project / "worker-compose.slack.lock").read_bytes(),
                         (project / "worker-compose.lock").read_bytes())
        self.assertEqual((project / "workers/slack/slack").read_bytes(), self.slack.read_bytes())
        self.assertTrue((project / "workers/slack/slack").stat().st_mode & 0o111)
        self.assertEqual((project / "config").stat().st_mode & 0o777, 0o700)
        self.assertFalse((project / "managed-engine.yaml").exists())
        self.assertFalse((project / "workers/state").exists())
        self.assertFalse((project / "workers/cron").exists())
        self.assertTrue((project / "workers/events/dist/index.js").is_file())
        self.assertTrue((project / "workers/keeper/dist/index.js").is_file())
        self.assertTrue((self.context / "iii").stat().st_mode & 0o111)
        self.assertIn("ARG RUNTIME", (self.context / "Dockerfile").read_text())
        self.assertEqual((self.context / "check_runtime.py").read_bytes(),
                         (engine_release.HERE / "check_runtime.py").read_bytes())
        self.assertIn("/usr/bin/python3 -IBS /check_runtime.py", (self.context / "Dockerfile").read_text())
        self.assertTrue((self.context / "engine_start.py").is_file())
        self.assertEqual({p.name.split("-", 1)[0] for p in self.image_packages.iterdir()},
                         {"cron", "secrets", "state"})

    def test_onepassword_bundle_is_staged_once_with_public_vault_label(self):
        self.stage("onepassword", "example-vault")
        compose = (self.context / "project/worker-compose.yaml").read_text()
        self.assertEqual(compose.count('  "onepassword":'), 1)
        self.assertIn("OP_SERVICE_ACCOUNT_TOKEN_FILE: /private/onepassword/bootstrap", compose)
        self.assertIn("vault: 'example-vault'", compose)
        self.assertTrue((self.context / "project/workers/onepassword/dist/core_bg.wasm").is_file())

    def test_failure_mode_bindings_are_scoped_to_the_selected_children(self):
        for backend, vault in (("keeper", None), ("onepassword", "test")):
            compose = engine_release._compose(backend, vault)
            self.assertIn("    environment:\n      III_EFFECT_FAILURE_WIRE_MODE: ${POOL_EVENTS_FAILURE_MODE}\n"
                          "      EVENTS_MODE: admin-only", compose)
            if backend == "onepassword":
                self.assertIn("    environment:\n      III_EFFECT_FAILURE_WIRE_MODE: ${POOL_ONEPASSWORD_FAILURE_MODE}\n"
                              "      OP_SERVICE_ACCOUNT_TOKEN_FILE:", compose)
            else:
                self.assertNotIn("POOL_ONEPASSWORD_FAILURE_MODE", compose)
            self.assertEqual(compose.count("III_EFFECT_FAILURE_WIRE_MODE:"), 1 + (backend == "onepassword"))

    def test_swapped_child_binding_refuses_the_image_before_staging(self):
        compose = engine_release._compose("onepassword", "test")
        wrong = compose.replace("POOL_EVENTS_FAILURE_MODE", "POOL_ONEPASSWORD_FAILURE_MODE")
        with patch.object(engine_release, "_compose", return_value=wrong), self.assertRaisesRegex(ValueError, "Events"):
            self.stage("onepassword", "test")
        self.assertFalse(self.context.exists())

    def test_backend_cannot_take_the_recorder_identity(self):
        with self.assertRaises(ValueError):
            engine_release._compose("events-recorder", None)

    def test_invalid_onepassword_label_fails_before_context_creation(self):
        with self.assertRaisesRegex(ValueError, "public vault label"):
            self.stage("onepassword", "not/a/label")
        self.assertFalse(self.context.exists())

    def test_another_slack_worker_fails_before_context_creation(self):
        self.slack.chmod(0o755)
        self.slack.write_bytes(b"another slack worker")
        with self.assertRaisesRegex(ValueError, "slack worker"):
            self.stage()
        self.assertFalse(self.context.exists())

    def test_tail_digest_mismatch_fails_before_context_creation(self):
        pin = hashlib.sha256(self.iii.read_bytes()).hexdigest()
        with patch.dict(engine_release.RELEASES, {
            "0.28.0": {"platforms": {"linux-arm64": {"binarySha256": pin}}},
        }), self.assertRaisesRegex(ValueError, "Tailscale worker digest"):
            engine_release.stage_engine(
                self.context, self.workers, self.iii, self.tailscale, "0" * 64,
                "keeper", None, self.archives, self.receipts, self.slack,
            )
        self.assertFalse(self.context.exists())


class EngineStart(unittest.TestCase):
    def __init__(self, methodName="runTest"):
        super().__init__(methodName)
        self.root = Path()
        self.source = Path()
        self.home = Path()

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.source = self.root / "source/packages"
        self.source.mkdir(parents=True)
        for name, version in (("cron", "0.22.4"), ("secrets", "0.2.6"), ("state", "0.23.5")):
            package = self.source / f"{name}-{version}-aarch64-unknown-linux-gnu-{'b' * 64}"
            package.mkdir()
            (package / name).write_bytes(name.encode())
            (package / ".iii-compose-integrity.json").write_text("{}")
        self.home = self.root / "home"
        self.home.mkdir(mode=0o700)

    def test_runtime_home_gets_only_the_three_stock_packages(self):
        packages = self.home / ".iii/compose/packages"
        with patch.object(engine_start, "IMAGE_PACKAGES", self.source), \
                patch.object(engine_start, "RUNTIME_HOME", self.home), \
                patch.object(engine_start, "RUNTIME_PACKAGES", packages):
            engine_start.prepare_home()
        self.assertEqual({path.name.split("-", 1)[0] for path in packages.iterdir()},
                         {"cron", "secrets", "state"})
        for path in self.source.iterdir():
            self.assertEqual((packages / path.name / path.name.split("-", 1)[0]).read_bytes(),
                             (path / path.name.split("-", 1)[0]).read_bytes())

    def test_runtime_home_refuses_to_overwrite_an_existing_cache(self):
        packages = self.home / ".iii/compose/packages"
        packages.mkdir(parents=True)
        with patch.object(engine_start, "IMAGE_PACKAGES", self.source), \
                patch.object(engine_start, "RUNTIME_HOME", self.home), \
                patch.object(engine_start, "RUNTIME_PACKAGES", packages), \
                self.assertRaises(FileExistsError):
            engine_start.prepare_home()

    def test_cli_uses_the_frozen_project_and_one_integrated_engine(self):
        args = engine_start.command("worker-compose.yaml")
        self.assertEqual(args[:5], [engine_start.III, "--no-update-check", "compose", "--up", "--frozen"])
        self.assertEqual(args[5:], ["--file", "/opt/pool/project/worker-compose.yaml"])


if __name__ == "__main__":
    unittest.main()
