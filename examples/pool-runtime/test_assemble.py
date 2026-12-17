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
from supervise import compose_env, gateway_env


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
        for name, keys in {**WORKERS, "keeper": (b"backend",)}.items():
            build = self.workers / name / "build"
            (build / "dist").mkdir(parents=True)
            (build / "package.json").write_text(json.dumps({"name": name, "type": "module"}))
            (build / "dist/index.js").write_bytes(b" ".join(keys))
            (build / ".env").write_text("private")
            (build / "dist/debug.log").write_text("private")
        ui = self.workers / "gateway/build/ui/dist"
        ui.mkdir(parents=True)
        for asset in ("page.js", "styles.css"):
            (ui / asset).write_text("asset")

    def test_watch_alias_is_an_explicit_pair_of_external_paths(self):
        def build(label, enabled=False):
            out = self.root / label
            stage(self.workers, self.binary, out, self.digest, "keeper", watch_alias=enabled)
            return {str(f.relative_to(out)): f.read_bytes() for f in out.rglob("*") if f.is_file()}

        baseline = build("legacy")
        markers = b" POOL_WATCH_ALIAS_FILE watch_alias_scope scope-v2 order-v2"
        for name in ("gateway", "watch"):
            with self.assertRaisesRegex(ValueError, f"Missing private runtime settings in {name}"):
                build("incompatible-" + name, True)
            entry = self.workers / name / "build/dist/index.js"
            entry.write_bytes(entry.read_bytes() + markers)
            with self.assertRaisesRegex(ValueError, "requires --watch-alias"):
                build("missing-" + name)
            baseline[f"project/workers/{name}/dist/index.js"] += markers

        selected = build("selected", True)
        compose = "project/worker-compose.yaml"
        self.assertEqual(selected.keys(), baseline.keys())
        self.assertEqual({k for k in baseline if baseline[k] != selected[k]}, {"gateway", compose})
        spec = yaml.safe_load(selected[compose])
        key = "POOL_WATCH_ALIAS_FILE"
        mount = "/private/watch-alias.key"
        self.assertEqual(spec["containers"]["watch"]["environment"].pop(key), mount)
        self.assertEqual(spec, yaml.safe_load(baseline[compose]))
        self.assertEqual(compose_env({key: "unused"}), {})
        line = f"export {key}={mount}\n".encode()
        self.assertEqual(selected["gateway"].count(line), 1)
        self.assertEqual(selected["gateway"].replace(line, b""), baseline["gateway"])

    def test_catalog_is_an_explicit_ledger_only_build_choice(self):
        ledger = self.workers / "ledger/build/dist/index.js"
        mapping = self.root / "sources.json"
        mapping.write_text("[]")
        with self.assertRaisesRegex(ValueError, "Missing private runtime settings in ledger"):
            stage(self.workers, self.binary, self.root / "old", self.digest, "keeper", ledger_catalog=mapping)
        ledger.write_bytes(ledger.read_bytes() + b" LEDGER_RATE_PROVIDERS https://models.dev/api.json")

        def build(label, choice=None):
            out = self.root / label
            stage(self.workers, self.binary, out, self.digest, "keeper", ledger_catalog=choice)
            return {str(f.relative_to(out)): f.read_bytes() for f in out.rglob("*") if f.is_file()}

        name = "project/worker-compose.yaml"
        default = build("default")
        self.assertEqual(default[name], (HERE / "worker-compose.yaml").read_bytes().replace(b"__BACKEND__", b"keeper"))
        for i, labels in enumerate(([], [{"provider": "hosted", "catalog": "example"}],
                                    [{"provider": f"alias-{n}", "catalog": "example"} for n in range(64)])):
            mapping.write_text(json.dumps(labels))
            selected = build(f"selected-{i}", mapping)
            self.assertEqual(selected.keys(), default.keys())
            self.assertEqual([f for f in default if default[f] != selected[f]], [name])
            expected = yaml.safe_load(default[name])
            config = yaml.safe_load(selected[name])
            env = config["containers"]["ledger"]["environment"]
            self.assertEqual(env["LEDGER_PRICING"], "online")
            self.assertEqual(json.loads(env.pop("LEDGER_RATE_PROVIDERS")), labels)
            env["LEDGER_PRICING"] = "offline"
            self.assertEqual(config, expected)
        self.assertEqual(build("restored"), default)
        self.assertEqual(compose_env({"LEDGER_PRICING": "online", "LEDGER_RATE_PROVIDERS": "[]"}), {})

    def test_catalog_rejects_ambiguous_or_unsafe_input(self):
        mapping = self.root / "sources.json"
        example = {"provider": "hosted", "catalog": "example"}
        bad = [None, {}, [1], [{}], [example, example], [dict(example, url="other")],
               [example, {"provider": "example", "catalog": "third"}],
               [dict(example, provider="example")],
               [dict(example, provider=f"alias-{n}") for n in range(65)]]
        for item in ["", ".", "a" * 129, "a\nb", "a'b", "α", 42, "a:b", "${HOME}", "a\\b", None]:
            bad.append([dict(example, provider=item)])
            bad.append([dict(example, catalog=item)])
        for text in [*(json.dumps(x) for x in bad), "not-json", " " * 65537 + "[]",
                     '[{"provider":"one","provider":"other","catalog":"example"}]']:
            mapping.write_text(text)
            with self.assertRaises(ValueError):
                stage(self.workers, self.binary, self.pool, self.digest, "keeper", ledger_catalog=mapping)
            self.assertFalse(self.pool.exists())
        mapping.unlink()
        mapping.symlink_to(HERE / "worker-compose.yaml")
        with self.assertRaises(OSError):
            stage(self.workers, self.binary, self.pool, self.digest, "keeper", ledger_catalog=mapping)
        self.assertFalse(self.pool.exists())

    def test_only_runtime_files_and_one_gateway(self):
        stage(self.workers, self.binary, self.pool, self.digest, "keeper")
        project = self.pool / "project"
        spec = yaml.safe_load((project / "worker-compose.yaml").read_text())
        lock = yaml.safe_load((project / "worker-compose.lock").read_text())
        self.assertEqual(spec["engine"]["url"], "ws://127.0.0.1:39869")
        workers = spec["containers"]
        self.assertEqual(set(workers), {"cron", "secrets", "state", "tailscale", "access", "watch", "ledger", "events", "keeper"})
        self.assertEqual(set(lock["containers"]), {"cron", "secrets", "state"})
        self.assertEqual(workers["secrets"]["version"], "0.2.6")
        self.assertEqual(lock["containers"]["secrets"]["requested"], "0.2.6")
        self.assertNotIn("start_after", workers["secrets"])
        self.assertEqual(workers["secrets"]["config_override"], {
            "data_dir": "/run/pool/vault",
            "key_file": "/private/secrets.key",
            "backend": {"provider": "worker", "worker": "keeper"},
        })
        self.assertNotIn("__BACKEND__", (project / "worker-compose.yaml").read_text())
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

    def test_backend_must_match_the_trusted_build_and_task(self):
        for name in ("", "../other", "keeper\n", "bad name", "a" * 49, "secrets", "gateway", "configuration"):
            with self.assertRaisesRegex(ValueError, "distinct secrets backend"):
                stage(self.workers, self.binary, self.pool, self.digest, name)
        stage(self.workers, self.binary, self.pool, self.digest, "keeper")
        stub = self.root / "node"
        stub.write_text("#!/bin/sh\nexit 42\n")
        stub.chmod(0o700)
        env = {"GATEWAY_MODE": "team", "III_URL": "ws://127.0.0.1:39869",
               "PATH": str(self.root) + os.pathsep + os.defpath}
        for backend, expected in (("", 1), ("wrong", 1), ("keeper", 42)):
            result = subprocess.run([self.pool / "gateway"], env=dict(env, POOL_SECRETS_BACKEND=backend))
            self.assertEqual(result.returncode, expected)
        (self.workers / "keeper/build/package.json").write_text('{"name":"other","type":"module"}')
        with self.assertRaisesRegex(ValueError, "Wrong bundle"):
            stage(self.workers, self.binary, self.root / "mismatch", self.digest, "keeper")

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
                stage(self.workers, self.binary, self.root / f"output-{index}", self.digest, "keeper")
            path.unlink()
            path.write_bytes(original)
        with self.assertRaises(ValueError):
            assemble(self.workers, self.binary, self.binary, self.pool, self.digest, "keeper")
        self.assertFalse(self.pool.exists())

    def test_wrong_digest_and_linked_build_parents_are_refused(self):
        with self.assertRaisesRegex(ValueError, "Unexpected Tailscale"):
            stage(self.workers, self.binary, self.root / "wrong-worker", "0" * 64, "keeper")
        nested = self.workers / "gateway/build/ui"
        nested.rename(self.root / "other")
        nested.symlink_to(self.root / "other", target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "Linked build"):
            stage(self.workers, self.binary, self.pool, self.digest, "keeper")

    def test_only_gateway_and_admin_events_receive_the_key_path(self):
        workers = yaml.safe_load((HERE / "worker-compose.yaml").read_text())["containers"]
        key = "EVENTS_ADMIN_KEY_FILE"
        state = Path("/run/pool/state")
        env = {key: "/wrong", "POOL_NAME": "test", "EVENTS_MODE": "wrong"}
        self.assertEqual(compose_env(env), {"POOL_NAME": "test"})
        gateway = gateway_env(env, state)
        self.assertEqual(gateway[key], str(state / "admin.key"))
        self.assertEqual(gateway["POOL_USAGE_HEALTH"], str(state / "usage.json"))
        self.assertEqual(gateway["POOL_AUDIT_HEALTH"], str(state / "audit.json"))
        self.assertEqual(workers["events"]["environment"], {
            key: str(state / "admin.key"),
            "EVENTS_MODE": "admin-only",
            "EVENTS_DATA_DIR": str(state / "events"),
        })
        for name, worker in workers.items():
            if name != "events":
                self.assertNotIn(key, worker.get("environment", {}))

    def test_general_event_recorder_and_unsigned_gateway_are_refused(self):
        for name in ("events", "gateway"):
            entry = self.workers / name / "build/dist/index.js"
            original = entry.read_bytes()
            entry.write_bytes(original.replace(b"EVENTS_ADMIN_KEY_FILE", b""))
            with self.assertRaisesRegex(ValueError, f"Missing private runtime settings in {name}"):
                stage(self.workers, self.binary, self.root / name, self.digest, "keeper")
            entry.write_bytes(original)

    def test_watch_must_support_the_supervisor_file(self):
        entry = self.workers / "watch/build/dist/index.js"
        entry.write_bytes(entry.read_bytes().replace(b"POOL_AVAILABILITY_FILE", b""))
        with self.assertRaisesRegex(ValueError, "Missing private runtime settings in watch"):
            stage(self.workers, self.binary, self.pool, self.digest, "keeper")

    def test_worker_paths_do_not_inherit_gateway_credentials(self):
        spec = yaml.safe_load((HERE / "worker-compose.yaml").read_text())["containers"]
        task = yaml.safe_load((HERE / "task.yaml").read_text())
        containers = task["Resources"]["Task"]["Properties"]["ContainerDefinitions"]
        engine = next(row for row in containers if row["Name"] == "engine")
        env = {entry["Name"]: entry["Value"] for entry in engine["Environment"]}
        inherited = compose_env(env)
        self.assertEqual(set(inherited), {"POOL_NAME", "III_DISABLE_TRACE_PAYLOADS"})
        self.assertEqual(env["POOL_SECRETS_BACKEND"], {"Ref": "SecretsBackend"})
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
        self.assertEqual(watch["POOL_AVAILABILITY_FILE"], "/run/pool/state/availability.json")
        for name, worker in spec.items():
            if name != "watch":
                self.assertNotIn("POOL_AVAILABILITY_FILE", worker.get("environment", {}))
        self.assertNotIn("POOL_AVAILABILITY_FILE", env)
        ledger = spec["ledger"]["environment"]
        self.assertEqual(ledger["LEDGER_PRICING"], "offline")
        self.assertEqual(ledger["LEDGER_MAINTENANCE"], "enabled")


if __name__ == "__main__":
    unittest.main()
