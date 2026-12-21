"""Check the frozen project and the files admitted to the build context."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import yaml

from assemble import HERE, ONEPASSWORD_WASM_SHA256, WORKERS, assemble, main, stage
from check_parameters import check_parameters
from supervise import compose_env, gateway_env


class AssemblyFixture(unittest.TestCase):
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


class Assembly(AssemblyFixture):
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
        self.assertEqual(compose_env({key: "unused"}), {"III_TELEMETRY_ENABLED": "false"})
        line = f"export {key}={mount}\n".encode()
        self.assertEqual(selected["gateway"].count(line), 1)
        self.assertEqual(selected["gateway"].replace(line, b""), baseline["gateway"])

    def test_calendar_and_retention_are_independent(self):
        from supervise import check_report_zone

        def build(label, **options):
            out = self.root / label
            stage(self.workers, self.binary, out, self.digest, "keeper", **options)
            spec = yaml.safe_load((out / "project/worker-compose.yaml").read_text())
            return spec, (out / "gateway").read_text()

        default, launcher = build("default")
        self.assertNotIn("LEDGER_ZONE", launcher)
        self.assertFalse((self.root / "default/project/report-zone").exists())
        policy = self.root / "watch.json"
        policy.write_text('{"policy":{"zone":"UTC"}}')
        check_report_zone(self.root / "default/project", self.root)
        policy.write_text('{"policy":{"zone":"Europe/Paris"}}')
        with self.assertRaisesRegex(ValueError, "must match"):
            check_report_zone(self.root / "default/project", self.root)
        for name, key in (("gateway", "LEDGER_ZONE"), ("watch", "LEDGER_ZONE"),
                          ("ledger", "LEDGER_INTERVAL_DAYS")):
            with self.assertRaisesRegex(ValueError, "Missing private runtime settings in " + name):
                build("stale-" + name, ledger_zone="Europe/Paris",
                      ledger_interval_days=182 if name == "ledger" else None)
            entry = self.workers / name / "build/dist/index.js"
            entry.write_bytes(entry.read_bytes() + b" " + key.encode())

        for zone in ("Europe/Paris", "UTC"):
            for days in (None, 30, 90, 181, 182, 366):
                label = f"{zone.split('/')[-1]}-{days}"
                spec, script = build(label, ledger_zone=zone, ledger_interval_days=days)
                containers = spec["containers"]
                self.assertEqual(containers["watch"]["environment"].pop("LEDGER_ZONE"), zone)
                if days is not None:
                    self.assertEqual(containers["ledger"]["environment"].pop("LEDGER_INTERVAL_DAYS"), str(days))
                self.assertEqual(spec, default)
                self.assertIn(f"export LEDGER_ZONE={zone}\n", script)
                self.assertEqual(script.replace(f"export LEDGER_ZONE={zone}\n", ""), launcher)
                project = self.root / label / "project"
                self.assertEqual((project / "report-zone").read_text(), zone)
                policy.write_text(json.dumps({"policy": {"zone": zone}}))
                check_report_zone(project, self.root)
                for bad in ['{"policy":{"zone":"Other"}}', '{"policy":{"zone":"Other","zone":"UTC"}}']:
                    policy.write_text(bad)
                    with self.assertRaises(ValueError):
                        check_report_zone(project, self.root)

        spec, script = build("short", ledger_interval_days=30)
        self.assertEqual(spec["containers"]["ledger"]["environment"].pop("LEDGER_INTERVAL_DAYS"), "30")
        self.assertEqual((spec, script), (default, launcher))
        self.assertFalse((self.root / "short/project/report-zone").exists())
        for days in (True, 29, 367, 182.0, "182", "181\n"):
            with self.assertRaises(ValueError):
                build("bad", ledger_interval_days=days)
        for zone in ("", "Invalid", "Europe/Paris\n", "';exit", "${HOME}"):
            with self.assertRaises(ValueError):
                build("bad", ledger_zone=zone)
        inherited = {"LEDGER_ZONE": "Other", "LEDGER_INTERVAL_DAYS": "200"}
        for env in (compose_env(inherited), gateway_env(inherited, self.root)):
            self.assertFalse(inherited.keys() & env.keys())

    def test_watch_policy_preserves_legacy_utf8_and_large_price_lists(self):
        from supervise import check_report_zone

        policy = self.root / "watch.json"
        price = {"provider": "example", "priceAsOf": None, "monthlyUsdPerAccount": 1, "fixedMonthlyUsd": 0}
        for prices in ([], [price] * 15000):
            data = {"delivery": None, "policy": {"annualLimit": None, "otherMonthlyUsd": 0,
                    "prices": prices, "weekStartsOn": 1, "zone": "UTC"}}
            text = json.dumps(data)
            if prices:
                self.assertGreater(len(text), 1_048_576)
            for prefix in ("", "\ufeff", " \ufeff\u00a0\ufeff"):
                policy.write_text(prefix + text, encoding="utf-8")
                policy.chmod(0o600)
                check_report_zone(self.root, self.root)
                self.assertEqual(policy.read_text(encoding="utf-8"), prefix + text)

    def test_inherited_gateway_calendar_cannot_change_silently(self):
        from unittest.mock import patch

        from supervise import check_report_zone, supervise

        policy = self.root / "watch.json"
        policy.write_text('{"policy":{"zone":"UTC"}}')
        policy.chmod(0o600)
        check_report_zone(self.root, self.root, "UTC")
        for inherited in ("America/New_York", "Etc/UTC", ""):
            with patch.dict(os.environ, LEDGER_ZONE=inherited):
                with self.assertRaisesRegex(ValueError, "Inherited"):
                    supervise("test", self.root, self.root, self.root, [], None, self.root)
            self.assertFalse((self.root / "owner").exists())
        self.assertEqual(policy.read_text(), '{"policy":{"zone":"UTC"}}')

    def test_named_zones_must_have_unique_aligned_midnights(self):
        from supervise import check_report_zone

        for name in ("gateway", "watch"):
            entry = self.workers / name / "build/dist/index.js"
            entry.write_bytes(entry.read_bytes() + b" LEDGER_ZONE")
        policy = self.root / "watch.json"
        for index, zone in enumerate(("America/New_York", "Asia/Kathmandu", "Australia/Lord_Howe",
                                      "Etc/GMT+5", "America/Argentina/Buenos_Aires", "GMT", "CET", "Etc/UTC")):
            out = self.root / f"zone-{index}"
            stage(self.workers, self.binary, out, self.digest, "keeper", ledger_zone=zone)
            project = out / "project"
            policy.write_text(json.dumps({"policy": {"zone": zone}}))
            check_report_zone(project, self.root)
            check_report_zone(project, self.root, zone)
            with self.assertRaisesRegex(ValueError, "Inherited"):
                check_report_zone(project, self.root, "UTC")
            spec = yaml.safe_load((project / "worker-compose.yaml").read_text())
            self.assertEqual(spec["containers"]["watch"]["environment"]["LEDGER_ZONE"], zone)
            self.assertIn(f"export LEDGER_ZONE={zone}\n", (out / "gateway").read_text())
            self.assertNotIn("LEDGER_ZONE", spec["containers"]["ledger"]["environment"])
            self.assertNotIn("LEDGER_INTERVAL_DAYS", spec["containers"]["ledger"]["environment"])
            policy.write_text('{"policy":{"zone":"UTC"}}')
            with self.assertRaisesRegex(ValueError, "must match"):
                check_report_zone(project, self.root)

        for bad in ("America/Not_A_Zone", "Etc/Unknown", "etc/utc", "PDT", "gmt", "America//New_York", "UTC ",
                    "Europe/Paris\r", "/etc/passwd", "../UTC", "Z", "+05:45", "-02:03", "GMT+5",
                    "Europe/Paris;false", "Europe/Paris#x", "UTC\x00", 1, ["UTC"], "X/" + "a" * 129):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                stage(self.workers, self.binary, self.pool, self.digest, "keeper", ledger_zone=bad)
            self.assertFalse(self.pool.exists())

    def test_zone_validation_uses_real_transitions_and_offsets(self):
        # Keep these cases reproducible when the current year changes.
        for zone, date, accepted in (("Asia/Kathmandu", "2026-02-01", True),
                                     ("America/New_York", "2026-02-01", True),
                                     ("America/Santiago", "2026-09-06", False),
                                     ("America/Havana", "2026-11-01", False),
                                     ("Africa/Monrovia", "1970-01-01", False)):
            code = ("Temporal.Now.plainDateISO = () => Temporal.PlainDate.from(process.argv[1]);"
                    "await import('./check-zone.mjs');")
            result = subprocess.run(["node", "--input-type=module", "-e", code, date, zone],
                                    cwd=HERE, capture_output=True, timeout=10)
            self.assertEqual(result.returncode == 0, accepted, zone)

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
        self.assertEqual(
            compose_env({"LEDGER_PRICING": "online", "LEDGER_RATE_PROVIDERS": "[]"}),
            {"III_TELEMETRY_ENABLED": "false"},
        )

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

    def test_missing_pyyaml_is_reported_before_parsing_arguments(self):
        result = subprocess.run([sys.executable, "-IBS", HERE / "check_parameters.py"],
                                capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "Install PyYAML to check task parameters (tested with 6.0 and 6.0.3).\n")

    def test_console_host_must_round_trip_as_the_task_origin(self):
        for host in ("console", "example.org", "example.org.", "127.0.0.1",
                     "example.org:80", "example.org:8443", "example.org:65535"):
            with self.subTest(host=host):
                check_parameters(host, "keeper")
        for host in ("example.org:443", "example.org:0443", "example.org:080",
                     "example.org:65536", "127.1", "console.123"):
            with self.subTest(host=host), self.assertRaisesRegex(ValueError, "canonical HTTPS"):
                check_parameters(host, "keeper")
        for host in ("", "https://example.org", "Example.org", "example.org/",
                     "example.org:", "example.org\n", "user@example.org"):
            with self.subTest(host=host), self.assertRaisesRegex(ValueError, "ConsoleHost does not match"):
                check_parameters(host, "keeper")

    def test_backend_parameters_match_assembly_and_launcher(self):
        for name in ("gateway", "access", "ledger", "watch", "events", "secrets", "tailscale",
                     "state", "cron", "configuration", "engine"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "distinct secrets backend"):
                check_parameters("example.org", name)
            with self.assertRaisesRegex(ValueError, "distinct secrets backend"):
                stage(self.workers, self.binary, self.pool, self.digest, name)
        for name in ("", "2worker", "Keeper", "other_name", "k" * 49, "keeper\n"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "SecretsBackend does not match"):
                check_parameters("example.org", name)
        for name in ("x", "k" * 48, "watch-1", "onepassword", "on"):
            check_parameters("example.org", name)

        stage(self.workers, self.binary, self.pool, self.digest, "keeper")
        check_parameters("example.org", "keeper", self.pool)
        with self.assertRaisesRegex(ValueError, "assembled"):
            check_parameters("example.org", "another", self.pool)
        project = self.pool / "project/worker-compose.yaml"
        rendered = project.read_text()
        for field in ('worker: "keeper"', "path://./workers/keeper"):
            project.unlink()
            project.write_text(rendered.replace(field, field.replace("keeper", "another")))
            with self.assertRaisesRegex(ValueError, "assembled"):
                check_parameters("example.org", "keeper", self.pool)
        project.write_text(rendered)
        launcher = self.pool / "gateway"
        launcher.unlink()
        launcher.write_text("#!/bin/sh\nexit 0\n")
        with self.assertRaisesRegex(ValueError, "assembled"):
            check_parameters("example.org", "keeper", self.pool)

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

    def onepassword_build(self):
        build = self.workers / "onepassword/build"
        (build / "dist").mkdir(parents=True)
        (build / "package.json").write_text('{"name":"onepassword","type":"module"}')
        (build / "dist/index.js").write_text('readFileSync(join(__dirname, "core_bg.wasm"))')
        return build

    def test_onepassword_vault_only_changes_the_backend(self):
        build = self.onepassword_build()
        module = b"\0asm\x01\0\0\0"
        (build / "dist/core_bg.wasm").write_bytes(module)
        compose = "project/worker-compose.yaml"

        def package(name, backend="onepassword", **options):
            out = self.root / name
            with patch("assemble.ONEPASSWORD_WASM_SHA256", hashlib.sha256(module).hexdigest()):
                stage(self.workers, self.binary, out, self.digest, backend, **options)
            return {str(f.relative_to(out)): (f.read_bytes(), f.stat().st_mode) for f in out.rglob("*") if f.is_file()}

        template = (HERE / "worker-compose.yaml").read_bytes()
        for backend in ("keeper", "onepassword"):
            plain = package(backend, backend)
            self.assertEqual(plain[compose][0], template.replace(b"__BACKEND__", backend.encode()))
            self.assertEqual(package(backend + "-unset", backend, onepassword_vault=None), plain)

        for worker in ("gateway", "watch"):
            entry = self.workers / worker / "build/dist/index.js"
            entry.write_bytes(entry.read_bytes() + b" POOL_WATCH_ALIAS_FILE watch_alias_scope scope-v2 order-v2 LEDGER_ZONE")
        ledger = self.workers / "ledger/build/dist/index.js"
        ledger.write_bytes(ledger.read_bytes() + b" LEDGER_INTERVAL_DAYS")
        options = dict(watch_alias=True, ledger_zone="UTC", ledger_interval_days=182)
        baseline = package("baseline", **options)
        expected = yaml.safe_load(baseline[compose][0])
        # These names are also markers used to check the unmodified template.
        collision = "demo-LEDGER_RATE_PROVIDERS-POOL_WATCH_ALIAS_FILE-LEDGER_ZONE-LEDGER_INTERVAL_DAYS"
        for i, label in enumerate(("123", "false", "null", "a" * 128, collision)):
            with self.subTest(label=label):
                selected = package(f"selected-{i}", onepassword_vault=label, **options)
                text, mode = selected.pop(compose)
                self.assertEqual(mode, baseline[compose][1])
                self.assertEqual(selected, {k: v for k, v in baseline.items() if k != compose})
                project = yaml.safe_load(text)
                worker = project["containers"]["onepassword"]
                self.assertEqual(worker.pop("environment"), {
                    "OP_SERVICE_ACCOUNT_TOKEN_FILE": "/private/onepassword/bootstrap",
                })
                self.assertEqual(worker.pop("config_override"), {"vault": label})
                self.assertEqual(project, expected)
        self.assertEqual(package("omitted", **options), baseline)

    def test_onepassword_vault_refuses_other_backends_and_invalid_labels(self):
        for backend, value in [("keeper", "example-vault")] + [
            ("onepassword", label) for label in ("", "x" * 129, True, "a'b", "a\nb", "a/b", "${HOME}", "a:b")
        ]:
            with self.subTest(backend=backend, value=value):
                with self.assertRaisesRegex(ValueError, "public vault label"):
                    stage(self.workers, self.binary, self.pool, self.digest, backend, onepassword_vault=value)
                self.assertFalse(self.pool.exists())

    def test_onepassword_vault_cli_reaches_the_staged_project(self):
        build = self.onepassword_build()
        module = b"\0asm\x01\0\0\0"
        (build / "dist/core_bg.wasm").write_bytes(module)
        for worker in ("gateway", "watch"):
            entry = self.workers / worker / "build/dist/index.js"
            entry.write_bytes(entry.read_bytes() + b" POOL_WATCH_ALIAS_FILE watch_alias_scope scope-v2 order-v2")
        # A fixture release pin lets the real assembler validate an inert executable.
        example = self.root / "examples/pool-runtime"
        example.mkdir(parents=True)
        for name in ("Base.Dockerfile", "wait.py", "worker-compose.yaml", "worker-compose.lock"):
            (example / name).write_bytes((HERE / name).read_bytes())
        scripts = self.root / "scripts"
        scripts.mkdir()
        (scripts / "iii-release.json").write_text(json.dumps({
            "0.28.0": {"platforms": {"linux-arm64": {"binarySha256": self.digest}}},
        }))
        with patch("assemble.HERE", example), patch("assemble.platform") as platform, \
                patch("assemble.ONEPASSWORD_WASM_SHA256", hashlib.sha256(module).hexdigest()), \
                patch("assemble.subprocess.run") as run:
            platform.system.return_value = "Linux"
            platform.machine.return_value = "aarch64"
            main([str(self.workers), str(self.binary), str(self.binary), str(self.pool),
                  "--tailscale-sha256", self.digest, "--secrets-backend", "onepassword",
                  "--watch-alias", "--onepassword-vault", "example-vault"])
        run.assert_called_once()
        self.assertEqual(run.call_args.args[0][1:], ["--no-update-check", "compose", "build", "--frozen"])
        workers = yaml.safe_load((self.pool / "pool/project/worker-compose.yaml").read_bytes())["containers"]
        self.assertEqual(workers["onepassword"]["config_override"], {"vault": "example-vault"})
        self.assertEqual(workers["onepassword"]["environment"], {
            "OP_SERVICE_ACCOUNT_TOKEN_FILE": "/private/onepassword/bootstrap",
        })
        self.assertEqual(workers["watch"]["environment"]["POOL_WATCH_ALIAS_FILE"], "/private/watch-alias.key")
        self.assertEqual(workers["ledger"]["environment"]["LEDGER_PRICING"], "offline")

    def test_only_the_pinned_backend_asset_is_staged(self):
        build = self.onepassword_build()
        module = b"\0asm\x01\0\0\0"
        (build / "dist/core_bg.wasm").write_bytes(module)
        (build / "dist/other.wasm").write_bytes(module)
        (build / "dist/debug.log").write_text("private")
        (self.workers / "keeper/build/dist/core_bg.wasm").write_bytes(module)
        with patch("assemble.ONEPASSWORD_WASM_SHA256", hashlib.sha256(module).hexdigest()):
            stage(self.workers, self.binary, self.pool, self.digest, "onepassword")
        dist = self.pool / "project/workers/onepassword/dist"
        self.assertEqual({p.name for p in dist.iterdir()}, {"index.js", "core_bg.wasm"})
        self.assertEqual((dist / "core_bg.wasm").read_bytes(), module)
        self.assertEqual((dist / "core_bg.wasm").stat().st_mode & 0o777, 0o444)
        other = self.root / "other"
        stage(self.workers, self.binary, other, self.digest, "keeper")
        self.assertFalse(list(other.rglob("*.wasm")))

    def test_missing_linked_or_unexpected_backend_asset_is_refused(self):
        build = self.onepassword_build()
        asset = build / "dist/core_bg.wasm"
        module = build / asset.name
        module.write_bytes(b"\0asm\x01\0\0\0")
        for case in ("missing", "empty", "corrupt", "different", "symlink", "hardlink", "directory", "fifo"):
            with self.subTest(case=case):
                if asset.is_dir():
                    asset.rmdir()
                else:
                    asset.unlink(missing_ok=True)
                if case == "symlink":
                    asset.symlink_to(module)
                elif case == "hardlink":
                    os.link(module, asset)
                elif case == "directory":
                    asset.mkdir()
                elif case == "fifo":
                    os.mkfifo(asset)
                elif case != "missing":
                    asset.write_bytes({"empty": b"", "corrupt": b"private", "different": b"\0asm\x01\0\0\0"}[case])
                out = self.root / case
                expected = hashlib.sha256(module.read_bytes()).hexdigest() if case in ("symlink", "hardlink") else None
                with patch("assemble.ONEPASSWORD_WASM_SHA256", expected or ONEPASSWORD_WASM_SHA256):
                    with self.assertRaisesRegex(ValueError, "core_bg.wasm"):
                        stage(self.workers, self.binary, out, self.digest, "onepassword")
                self.assertFalse((out / "project/workers/onepassword/dist/core_bg.wasm").exists())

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
        self.assertEqual(compose_env(env), {"POOL_NAME": "test", "III_TELEMETRY_ENABLED": "false"})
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

    def test_children_disable_telemetry_regardless_of_parent_environment(self):
        key = "III_TELEMETRY_ENABLED"
        for parent in ({}, {key: "true"}, {key: "false"}):
            with self.subTest(parent=parent.copy()):
                original = parent.copy()
                self.assertEqual(compose_env(parent).get(key), "false")
                self.assertEqual(gateway_env(parent, self.root).get(key), "false")
                self.assertEqual(parent, original)

    def test_worker_paths_do_not_inherit_gateway_credentials(self):
        spec = yaml.safe_load((HERE / "worker-compose.yaml").read_text())["containers"]
        task = yaml.safe_load((HERE / "task.yaml").read_text())
        containers = task["Resources"]["Task"]["Properties"]["ContainerDefinitions"]
        engine = next(row for row in containers if row["Name"] == "engine")
        env = {entry["Name"]: entry["Value"] for entry in engine["Environment"]}
        inherited = compose_env(env)
        self.assertEqual(set(inherited), {"POOL_NAME", "III_DISABLE_TRACE_PAYLOADS", "III_TELEMETRY_ENABLED"})
        self.assertEqual(env["POOL_SECRETS_BACKEND"], {"Ref": "SecretsBackend"})
        self.assertEqual(env["POOL_CONSOLE_ORIGIN"], {"Fn::Sub": "https://${ConsoleHost}"})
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
