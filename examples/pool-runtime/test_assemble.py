"""Check the frozen project and the files admitted to the build context."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

from assemble import HERE, WORKERS, assemble, stage
from supervise import compose_env


class Assembly(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.pool = self.root / "pool"
        self.workers = self.root / "workers"
        self.binary = self.root / "tailscale"
        self.binary.write_bytes(b"fixture")
        self.digest = hashlib.sha256(b"fixture").hexdigest()
        for name, keys in WORKERS.items():
            build = self.workers / name / "build"
            (build / "dist").mkdir(parents=True)
            (build / "package.json").write_text(json.dumps({"name": name, "type": "module"}))
            (build / "dist/index.js").write_bytes(b" ".join((*keys, b"POOL_NAME", b"POOL_OWNER_FILE")))
            (build / ".env").write_text("private")
            (build / "dist/debug.log").write_text("private")
        ui = self.workers / "gateway/build/ui/dist"
        ui.mkdir(parents=True)
        for asset in ("page.js", "styles.css"):
            (ui / asset).write_text("asset")

    def test_only_runtime_files_and_one_gateway(self):
        stage(self.workers, self.binary, self.pool, self.digest)
        project = self.pool / "project"
        spec = yaml.safe_load((project / "worker-compose.yaml").read_text())
        lock = yaml.safe_load((project / "worker-compose.lock").read_text())
        self.assertEqual(spec["engine"]["url"], "ws://127.0.0.1:39869")
        workers = spec["containers"]
        self.assertEqual(set(workers), {"cron", "secrets", "state", "tailscale", "access", "watch", "ledger"})
        self.assertEqual(set(lock["containers"]), {"cron", "secrets", "state"})
        for name, worker in workers.items():
            if name in lock["containers"]:
                pin = lock["containers"][name]
                self.assertEqual(worker["worker"], pin["worker"])
                self.assertEqual(worker["version"], pin["resolved"]["version"])
                self.assertRegex(pin["resolved"]["artifacts"]["aarch64-unknown-linux-gnu"]["sha256"],
                                 r"^[0-9a-f]{64}$")
            else:
                self.assertEqual(worker["worker"], f"path://./workers/{name}")
                self.assertTrue((project / "workers" / name).is_dir())
        self.assertEqual(workers["tailscale"]["scripts"]["run"], "./tailscale --config /private/tailscale.yaml")
        self.assertTrue(os.access(project / "workers/tailscale/tailscale", os.X_OK))
        self.assertFalse(any(p.name in {".env", "debug.log"} for p in project.rglob("*")))
        launcher = self.pool / "gateway"
        self.assertTrue(os.access(launcher, os.X_OK))
        for mode, url in (("personal", spec["engine"]["url"]), ("team", "ws://127.0.0.1:39868")):
            result = subprocess.run([launcher], env={"GATEWAY_MODE": mode, "III_URL": url}, check=False)
            self.assertEqual(result.returncode, 1)

    def test_wrong_worker_incomplete_bundle_and_link_are_refused(self):
        build = self.workers / "gateway/build"
        for index, (source, contents) in enumerate((("package.json", '{"name":"other","type":"module"}'),
                                 ("dist/index.js", "personal"), ("dist/index.js", None))):
            path = build / source
            original = path.read_bytes()
            path.unlink()
            if contents is None:
                path.symlink_to(self.binary)
            else:
                path.write_text(contents)
            with self.assertRaises(ValueError):
                stage(self.workers, self.binary, self.root / f"output-{index}", self.digest)
            path.unlink()
            path.write_bytes(original)
        with self.assertRaises(ValueError):
            assemble(self.workers, self.binary, self.binary, self.pool, self.digest)
        self.assertFalse(self.pool.exists())

    def test_wrong_digest_and_linked_build_parents_are_refused(self):
        with self.assertRaisesRegex(ValueError, "Unexpected Tailscale"):
            stage(self.workers, self.binary, self.root / "wrong-worker", "0" * 64)
        nested = self.workers / "gateway/build/ui"
        nested.rename(self.root / "other")
        nested.symlink_to(self.root / "other", target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "Linked build"):
            stage(self.workers, self.binary, self.pool, self.digest)

    def test_worker_paths_do_not_inherit_gateway_credentials(self):
        spec = yaml.safe_load((HERE / "worker-compose.yaml").read_text())["containers"]
        task = yaml.safe_load((HERE / "task.yaml").read_text())
        containers = task["Resources"]["Task"]["Properties"]["ContainerDefinitions"]
        engine = next(row for row in containers if row["Name"] == "engine")
        env = {entry["Name"]: entry["Value"] for entry in engine["Environment"]}
        inherited = compose_env(env)
        self.assertEqual(set(inherited), {"POOL_NAME", "III_DISABLE_TRACE_PAYLOADS"})
        self.assertEqual(env["POOL_DATABASE_URL_FILE"], "/private/gateway.dsn")
        for name in ("ledger", "watch", "access"):
            worker = spec[name]["environment"]
            self.assertEqual(worker["POOL_OWNER_FILE"], env["POOL_OWNER_FILE"])
            if name != "access":
                self.assertEqual(worker["POOL_DATABASE_URL_FILE"], f"/private/{name}.dsn")
                self.assertIn("cron", spec[name]["start_after"])
        self.assertEqual(spec["access"]["environment"]["ACCESS_CONFIG_FILE"], "/private/access.json")
        watch = spec["watch"]["environment"]
        self.assertEqual(watch["POOL_WATCH_CONFIG_FILE"], "/private/watch.json")
        self.assertEqual(watch["POOL_WATCH_HEALTH"], env["POOL_WATCH_HEALTH"])
        ledger = spec["ledger"]["environment"]
        self.assertEqual(ledger["LEDGER_PRICING"], "offline")
        self.assertEqual(ledger["LEDGER_MAINTENANCE"], "enabled")


if __name__ == "__main__":
    unittest.main()
