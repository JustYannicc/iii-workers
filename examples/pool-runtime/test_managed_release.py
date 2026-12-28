"""Exercise the release handoff with a fake registry and no running services."""
import argparse
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from managed import docker_task, installed, release
from managed.check_layout import BindLayoutError, LayoutError
from managed.task_files import UID, check_plan
import test_managed_task

RUNTIME = "example.invalid/runtime@sha256:" + "1" * 64
NAMES = installed.SERVICES


def context(path, *_):
    path.mkdir()
    (path / "Dockerfile").write_text("test fixture")


def commands(path):
    path.mkdir()
    for name in ("generation", "outbox", "database", "scope", "restore", "draft-inventory", "sampling-status"):
        (path / (name + ".mjs")).write_text("process.exit(2)")


def engine_files(root):
    root.mkdir(mode=0o700)
    for name in ("state", "config", "vault", "data"):
        (root / name).mkdir(mode=0o700)
    for name in ("vault/vault.json", "tailscale.yaml", "secrets.key", "bootstrap"):
        (root / name).write_bytes(b"fixture")
        (root / name).chmod(0o600)


def render(root, images, limits=None, **options):
    if limits is None:
        limits = {role: {"cpus": 0.5, "memoryMiB": 64} for role in NAMES}
    with patch.dict(UID, engine=os.geteuid()):
        return installed.base(images, "onepassword", root, "https://example.org", limits, **options)


class Release(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.stage = self.root / "stage"
        self.archive = self.root / "release.tar.gz"
        self.engine = self.root / "engine"
        engine_files(self.engine)
        self.args = argparse.Namespace(output=self.stage, runtime=RUNTIME, backend="onepassword",
                                       vault="test", iii=None, tailscale=None, tailscale_sha256=None,
                                       archives=None, receipts=None, slack=None, proxy=None, console=None)
        with patch.object(release, "stage_engine", context), patch.object(release, "stage_proxy", context), \
                patch.object(release, "stage_worker", context), patch.object(release, "stage_commands", commands):
            self.checksum = release.stage(self.args)
        self.args = argparse.Namespace(output=self.archive, stage=self.stage, sha256=self.checksum,
                                       repository="example.invalid/private")

    def test_packaged_guide_links(self):
        host = self.stage / "host"
        team = (host / "guides/team.md").read_text()
        self.assertIn("(watch.md#sizing-watch-on-linux)", team)
        self.assertIn("(../recovery/examples/reader.sql)", (host / "managed/database.md").read_text())
        self.assertIn("matching source checkout: `workers/ledger/tool-week-grants.sql`",
                      (host / "guides/ledger.md").read_text())
        self.assertIn("(pools.md#identity-routes)", (host / "guides/access.md").read_text())
        for worker in ("watch", "pools"):
            self.assertIn("(../managed/release.md#5-rehearse-replacement-and-rollback)",
                          (host / "guides" / (worker + ".md")).read_text())
        for guide in host.rglob("*.md"):
            for link in re.findall(r"\]\(([^)#]+)", guide.read_text()):
                if "://" not in link:
                    target = (guide.parent / link).resolve()
                    self.assertTrue(target.is_relative_to(host) and target.is_file(), (guide, link))

    def publish(self, digit):
        def registry(args, **kwargs):
            self.assertEqual(args[:3], ["docker", "buildx", "build"])
            self.assertIn("RUNTIME=" + RUNTIME, args)
            self.assertIn("linux/arm64", args)
            self.assertIn("push-by-digest=true", args[args.index("--output") + 1])
            path = args[args.index("--metadata-file") + 1]
            self.assertEqual(path.name, args[-1].name)
            path.write_text(json.dumps({"containerimage.digest": "sha256:" + digit * 64}))

        with patch.object(subprocess, "run", side_effect=registry) as run:
            checksum = release.publish(self.args)
            self.assertEqual(run.call_count, len(NAMES))
            self.assertEqual(checksum, release.digest(self.args.output))
        return checksum

    def install(self, path, directory):
        with tarfile.open(path) as archive:
            for item in archive:
                self.assertTrue(item.isfile() or item.isdir())
                if item.isfile():
                    target = directory / item.name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(archive.extractfile(item).read())
        recovery = directory / "recovery"
        entry = recovery / "workers/pools/src/restore/command.mjs"
        self.assertTrue(entry.is_file())
        self.assertIn(entry.relative_to(recovery).as_posix(), (recovery / "restore.mjs").read_text())
        for name in ("access", "telemetry", "telemetry-with-tools", "restart"):
            sql = Path("packages/pool-restore/examples") / (name + ".sql")
            self.assertEqual((entry.parent / "../../../.." / sql).read_bytes(),
                             (release.HERE.parents[2] / sql).read_bytes())
        check = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--writer-health",
                                str(directory / "missing-health")], cwd=directory, capture_output=True)
        self.assertEqual((check.returncode, check.stderr), (1, b""))
        self.assertEqual(json.loads(check.stdout)["reason"], "missing_snapshot")
        host = subprocess.run([sys.executable, "-IBS", "managed/signals.py", "--operator-state",
                               str(directory / "alternate")], cwd=directory, capture_output=True)
        self.assertEqual((host.returncode, host.stderr), (1, b""))
        self.assertEqual(json.loads(host.stdout), {"status": "alarm", "reason": "invalid_directory"})
        supervisor = (directory / "managed/supervisor.md").read_text()
        for name in ("access", "pools", "proxy", "watch"):
            self.assertIn(f"../guides/{name}.md", supervisor)
            self.assertTrue((directory / "guides" / (name + ".md")).is_file())
        self.assertIn("(GEMINI.md)", (directory / "guides/proxy.md").read_text())
        self.assertIn("(proxy.md#metered-service-accounts)", (directory / "guides/GEMINI.md").read_text())
        guide = (directory / "recovery/README.md").read_text()
        for name in ("reader.sql", "enable-reader.sql"):
            self.assertTrue((directory / "recovery/examples" / name).is_file())
            self.assertIn("psql -X -v ON_ERROR_STOP=1 -f recovery/examples/" + name, guide)
        self.assertIn("node recovery/restore.mjs check", guide)
        self.assertFalse((directory / "commands/restore.mjs").exists())
        self.assertTrue((directory / "commands/database.mjs").is_file())
        for entry in ("draft-inventory", "sampling-status"):
            self.assertTrue((directory / f"commands/{entry}.mjs").is_file())
        self.assertFalse((directory / "engine").exists())
        self.assertFalse((directory / "workers").exists())
        result = subprocess.run([sys.executable, "-IBS", "managed/installed.py", "start", "--help"],
                                cwd=directory, capture_output=True, check=True)
        self.assertIn(b"--limits", result.stdout)
        self.assertIn(b"--snapshot-only", result.stdout)
        manifest = installed.read_json(directory / "release.json")
        self.assertEqual(json.dumps(manifest["managedSocketStatusProducer"]), "1")
        self.assertEqual(manifest["engineTracePolicy"], "off-v1")
        self.assertIs(manifest.get("managedGateway"), True)
        self.assertTrue((directory / "managed/trace_policy.py").is_file())
        self.assertTrue((directory / "managed/trace_admission.py").is_file())
        return manifest["images"]

    def test_installed_launcher_loads_its_own_serving_checks(self):
        self.publish("c")
        root = self.root / "detached"
        self.install(self.archive, root)
        module = root / "managed/serving.py"
        self.assertEqual(module.read_bytes(), (release.HERE / "serving.py").read_bytes())
        check = """
from pathlib import Path
import sys
sys.path.insert(0, str(Path.cwd()))
from managed import launch
print(Path(sys.modules[launch.Serving.__module__].__file__).resolve())
"""
        result = subprocess.run([sys.executable, "-IBS", "-c", check], cwd=root,
                                capture_output=True, text=True, check=True, timeout=10)
        self.assertEqual(result.stdout.strip(), str(module))

    def test_clean_install_and_select_previous_release(self):
        first = self.publish("a")
        self.args.output = self.root / "next.tar.gz"
        second = self.publish("b")
        self.assertNotEqual(first, second)
        for digit, path in (("b", self.args.output), ("a", self.archive)):
            images = self.install(path, self.root / digit)
            self.assertEqual(set(images), set(NAMES))
            for name in NAMES:
                self.assertEqual(images[name], f"example.invalid/private/{name}@sha256:" + digit * 64)
            base = render(self.engine, images)["services"]
            self.assertEqual(base["engine"]["image"], images["engine"])
            state = next(item for item in base["engine"]["volumes"]
                         if item["target"] == "/opt/pool/project/data")
            self.assertEqual(state["source"], str(self.engine / "data"))
            self.assertFalse(state["read_only"])
            self.assertNotIn("image", base["pools"])
            self.assertFalse(any("ports" in service for service in base.values()))
            self.assertFalse(any("volumes" in base[name] for name in NAMES if name != "engine"))

    def test_installed_start_uses_release_pins_and_forwards_supervisor_exit(self):
        self.publish("e")
        root = self.root / "installed"
        pins = self.install(self.archive, root)
        limits = self.root / "limits.json"
        limits.write_text(json.dumps({name: {"cpus": 1, "memoryMiB": 128} for name in NAMES}))
        args = ["installed.py", "start", "--limits", str(limits), "--engine", str(self.engine),
                "--origin", "https://example.org", "--pool", "example",
                "--task", str(self.root / "task"), "--inputs", str(self.root / "inputs")]

        def launch(argv, *, backend, trace_policy):
            self.assertEqual(trace_policy, installed.InstalledPolicy(self.engine))
            self.assertEqual(backend, "onepassword")
            self.assertEqual(argv[0], "--base")
            services = installed.read_json(Path(argv[1]))["services"]
            self.assertEqual(services["watch"]["image"], pins["watch"])
            self.assertEqual(services["pools"]["environment"]["POOL_SECRETS_BACKEND"], "onepassword")
            self.assertEqual(os.environ["POOLS_IMAGE"], pins["pools"])
            for flag in ("--snapshot-only", "--sampling-inputs"):
                self.assertEqual(flag in argv, flag in sys.argv)
            return 1

        with patch.object(sys, "argv", args), patch.object(installed, "HERE", root / "managed"), \
                patch.object(installed.launch, "main", launch), patch.dict(UID, engine=os.geteuid()), \
                patch.object(installed.office_lock, "version", return_value=4), \
                patch.dict(os.environ, POOLS_IMAGE="wrong"), \
                patch.object(subprocess, "check_output", return_value=b"v26.15.0"):
            for flags in ([], ["--snapshot-only"], ["--sampling-inputs"]):
                with patch.object(sys, "argv", args + flags):
                    self.assertEqual(installed.main(), 1)
            with patch.object(sys, "argv", args + ["--snapshot-only", "--sampling-inputs"]), \
                    patch("sys.stderr"), self.assertRaises(SystemExit) as refusal:
                installed.main()
            self.assertEqual(refusal.exception.code, 2)

    def test_only_a_single_matching_container_can_write_a_new_private_draft(self):
        self.publish("e")
        root = self.root / "installed"
        image = self.install(self.archive, root)["pools"].encode()
        output = self.root / "draft.json"
        args = ["installed.py", "draft-inventory", "--project", "managed-" + "a" * 24,
                "--valid-from", "1", "--valid-until", "2", "--output", str(output)]
        container = b"a" * 64
        data = b'{"schema":"pool-expected-inventory-v1","pool":"private-label"}'
        with patch.object(sys, "argv", args), patch.object(installed, "HERE", root / "managed"), \
                patch.object(subprocess, "check_output") as select, patch.object(subprocess, "run") as run, \
                patch("sys.stdout") as console:
            for replies in ([b""], [container + b"\n" + container], [container, b"wrong"]):
                select.side_effect = replies
                with self.assertRaises(SystemExit):
                    installed.main()
                run.assert_not_called()
            select.side_effect = [container, image] * 5
            with patch.object(sys, "argv", args[:-2] + ["--check"]):
                run.return_value.stdout = data
                self.assertEqual(installed.main(), 0)
                self.assertFalse(output.exists())
            run.side_effect = subprocess.CalledProcessError(
                1, "node", stderr=b"subscription_windows_missing count=2\n")
            with self.assertRaisesRegex(SystemExit, "^subscription_windows_missing count=2$"):
                installed.main()
            self.assertFalse(output.exists())
            run.side_effect = None
            run.return_value.stdout = b"malformed"
            with self.assertRaises(SystemExit):
                installed.main()
            self.assertFalse(output.exists())
            run.return_value.stdout = data
            self.assertEqual(installed.main(), 0)
            self.assertEqual(output.read_bytes(), data)
            self.assertEqual(output.stat().st_mode & 0o777, 0o600)
            self.assertEqual(run.call_args.args[0][-5:], ["node", "--input-type=module", "-", "1", "2"])
            self.assertEqual(run.call_args.kwargs["input"], (root / "commands/draft-inventory.mjs").read_bytes())
            self.assertNotIn("private-label", str(console.mock_calls))
            with self.assertRaises(SystemExit):
                installed.main()
            self.assertEqual(output.read_bytes(), data)

    @unittest.skipUnless(os.environ.get("LINUX_NODE"), "Linux peer CI has the pinned build tools")
    def test_host_commands_run_outside_the_checkout(self):
        path = self.root / "detached"
        release.stage_host(path)
        for name, status, refusal in (
            ("database", 2, "Choose init"),
            ("generation", 1, "No verified live generation"),
            ("scope", 1, "Check the pool name"),
            ("outbox", 1, "Audit outbox check failed"),
            ("restore", 2, "Choose capture"),
            ("sampling-status", 2, "Usage: node commands/sampling-status.mjs"),
            ("draft-inventory", 1, "Cannot draft expected inventory"),
        ):
            command = path / ("recovery" if name == "restore" else "commands") / (name + ".mjs")
            result = subprocess.run([os.environ["LINUX_NODE"], command],
                                    cwd=path, env={"PATH": os.defpath}, capture_output=True,
                                    text=True, timeout=10)
            self.assertEqual(result.returncode, status, name)
            self.assertIn(refusal, result.stderr, name)
            self.assertFalse(result.stdout)

    def test_refuse_changes_before_build(self):
        for path in (self.stage / "host/commands/database.mjs", self.stage / "proxy/Dockerfile"):
            original = path.read_bytes()
            path.write_bytes(b"changed")
            with patch.object(release, "build") as build, self.assertRaises(ValueError):
                release.publish(self.args)
            build.assert_not_called()
            path.write_bytes(original)
        (self.stage / "extra").symlink_to(self.engine)
        with self.assertRaises(ValueError):
            release.publish(self.args)
        self.assertFalse(self.archive.exists())

    def test_incomplete_image_set_never_releases(self):
        with self.assertRaises(ValueError):
            self.publish("x")
        with patch.object(release, "build", side_effect=[RUNTIME, RuntimeError]), self.assertRaises(RuntimeError):
            release.publish(self.args)
        self.assertFalse(self.archive.exists())

    def test_origin_matches_the_canonical_https_form(self):
        images = {name: RUNTIME for name in NAMES}
        sizes = {name: {"cpus": 1, "memoryMiB": 128} for name in NAMES}
        with patch.dict(UID, engine=os.geteuid()):
            for suffix in ("/", ":443", ":0", ":65536", "?query", "#fragment"):
                with self.assertRaises(ValueError):
                    installed.base(images, "onepassword", self.engine, "https://example.org" + suffix, sizes)

    def test_only_the_network_owner_reserves_fixed_listeners(self):
        plan = render(self.engine, {name: RUNTIME for name in NAMES})
        self.assertEqual({name: service["sysctls"] for name, service in plan["services"].items()
                          if "sysctls" in service}, {
            "engine": {"net.ipv4.ip_local_reserved_ports": "8317,39869,39871-39872,39874-39875"},
        })

    def test_require_limits_and_private_restored_engine_inputs(self):
        images = {name: RUNTIME for name in NAMES}
        with self.assertRaises(ValueError):
            render(self.engine, images, {})
        for name in ("vault/vault.json", "secrets.key", "bootstrap", "tailscale.yaml"):
            source = self.engine / name
            source.chmod(0o640)
            with self.assertRaises(ValueError):
                render(self.engine, images)
            source.chmod(0o600)
        (self.engine / "vault/vault.json").unlink()
        with self.assertRaises(FileNotFoundError):
            render(self.engine, images)

    @unittest.skipUnless(os.environ.get("LINUX_III"), "Linux peer CI renders the real Compose merge")
    def test_compose_merge_without_starting_services(self):
        fixture = test_managed_task.TaskFiles()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        with patch("os.fchown"), patch("os.chown"):
            additions = docker_task.prepare(fixture.inputs, fixture.task, "example", 90000, backend="onepassword")
        images = {name: RUNTIME for name in NAMES}
        fixture.base.write_text(json.dumps(render(self.engine, images)))
        fixture.driver.host["POOLS_IMAGE"] = images["pools"]
        config = json.loads(fixture.driver.dc("config", "--format", "json", timeout=docker_task.COMPOSE_CONFIG_SECONDS))
        self.assertEqual(check_plan(config, additions, fixture.task, "onepassword"), "onepassword")
        for name in NAMES:
            self.assertEqual(config["services"][name]["image"], images[name])
        fixture.base.write_text(json.dumps(render(self.engine, images, provisioning=True)))
        opened = json.loads(fixture.driver.dc("config", "--format", "json", timeout=docker_task.COMPOSE_CONFIG_SECONDS))
        self.assertEqual(check_plan(opened, additions, fixture.task, "onepassword", provisioning=True), "onepassword")
        for plan, provisioning in ((opened, False), (config, True)):
            with self.subTest(provisioning=provisioning), self.assertRaises(LayoutError):
                check_plan(plan, additions, fixture.task, "onepassword", provisioning=provisioning)
        engine = config["services"]["engine"]
        reserved = engine.pop("sysctls")
        with self.assertRaises(ValueError):
            check_plan(config, additions, fixture.task, "onepassword")
        engine["sysctls"] = reserved
        key = next(m for m in engine["volumes"] if m["target"] == "/private/secrets.key")
        for options in (None, {}, {"propagation": "rprivate", "create_host_path": True}):
            key["bind"] = options
            with self.subTest(options=options), self.assertRaises(BindLayoutError):
                check_plan(config, additions, fixture.task, "onepassword")
