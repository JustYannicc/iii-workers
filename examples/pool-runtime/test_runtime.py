"""Offline contract tests for the supervisor and task. No AWS client."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid

import yaml

from supervise import Availability, audit_healthy, flags, metrics, prepare, require_restored_vault, snapshot, vault_workers_registered


class AvailabilityTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.owner = str(uuid.uuid4())
        self.writer = Availability(self.root, self.owner)
        self.path = self.root / "availability.json"

    def test_last_second_failure_survives_success_and_hour_rollover(self):
        end = 3_600_000
        self.writer.observe(True, end - 60_000)
        self.writer.observe(False, end - 999)
        self.writer.observe(True, end - 1)
        self.writer.observe(True, end)
        self.writer.observe(True, end + 119_999)
        self.assertEqual(json.loads(self.path.read_bytes()), {
            "owner": self.owner, "checkedAt": end + 119_999,
            "minutes": [
                {"at": end - 60_000, "failed": True},
                {"at": end, "failed": False},
                {"at": end + 60_000, "failed": False},
            ],
        })
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.writer.observe(True, end + 120_000)
        self.assertEqual(json.loads(self.path.read_bytes())["minutes"][0]["at"], end)

    def test_no_backfill_clock_rewind_or_previous_owner(self):
        self.writer.observe(False, 60_000)
        self.writer.observe(True, 180_000)
        previous = self.path.read_bytes()
        self.writer.observe(False, 120_000)
        self.assertEqual(self.path.read_bytes(), previous)
        self.assertEqual([m["at"] for m in json.loads(previous)["minutes"]], [60_000, 180_000])
        self.writer.observe(False, 360_000)
        self.assertEqual(json.loads(self.path.read_bytes())["minutes"], [{"at": 360_000, "failed": True}])
        replacement = str(uuid.uuid4())
        Availability(self.root, replacement).observe(True, 361_000)
        self.assertEqual(json.loads(self.path.read_bytes()), {
            "owner": replacement, "checkedAt": 361_000, "minutes": [{"at": 360_000, "failed": False}],
        })

    def test_failed_publication_retains_observations_without_leaving_temporary_files(self):
        self.path.mkdir()
        self.writer.observe(False, 119_999)
        self.path.rmdir()
        self.assertEqual(list(self.root.iterdir()), [])
        self.writer.observe(True, 120_000)
        self.assertEqual(json.loads(self.path.read_bytes())["minutes"], [
            {"at": 60_000, "failed": True}, {"at": 120_000, "failed": False},
        ])
        with self.path.open("rb") as old:
            self.writer.observe(False, 120_001)
            self.assertFalse(json.load(old)["minutes"][-1]["failed"])
        self.assertTrue(json.loads(self.path.read_bytes())["minutes"][-1]["failed"])


class Supervisor(unittest.TestCase):
    @patch("supervise.subprocess.run")
    def test_registration_waits_for_both_vault_workers(self, run):
        for names, expected in (([], False), (["secrets"], False), (["keeper"], False),
                                (["other", "secrets"], False), (["keeper", "secrets"], True)):
            run.return_value.stdout = json.dumps({"workers": [{"name": n} for n in names]})
            self.assertEqual(vault_workers_registered("keeper", Path(".")), expected)
        run.return_value.stdout = b"malformed"
        self.assertFalse(vault_workers_registered("keeper", Path(".")))
        run.side_effect = OSError()
        self.assertFalse(vault_workers_registered("keeper", Path(".")))

    def test_require_existing_private_vault_and_separate_key(self):
        with tempfile.TemporaryDirectory() as root:
            vault = Path(root) / "vault"
            vault.mkdir(mode=0o700)
            key = Path(root) / "key"
            metadata = vault / "vault.json"
            for path in (key, metadata):
                with self.assertRaises(FileNotFoundError):
                    require_restored_vault(vault, key)
                path.touch(mode=0o600)
                with self.assertRaises((ValueError, FileNotFoundError)):
                    require_restored_vault(vault, key)
                path.write_bytes(b"fixture")
            key.chmod(0o400)
            require_restored_vault(vault, key)
            for path in (key, metadata, vault):
                mode = path.stat().st_mode & 0o777
                path.chmod(mode | 0o040)
                with self.assertRaises(ValueError):
                    require_restored_vault(vault, key)
                path.chmod(mode)
                other = path.with_name("other")
                path.rename(other)
                path.symlink_to(other)
                with self.assertRaises(ValueError):
                    require_restored_vault(vault, key)
                path.unlink()
                other.rename(path)

    def test_ephemeral_material_is_fresh_and_never_replaced(self):
        original = os.umask(0o077)
        self.addCleanup(os.umask, original)
        with tempfile.TemporaryDirectory() as root:
            private = Path(root)
            (private / "accounts.json").write_text('[{"provider":"codex","account":"test"}]')
            (private / "egress.json").write_text('{"hosts":["auth.openai.com","chatgpt.com"]}')
            owners, keys = set(), set()
            for name in ("first", "second"):
                state, outbound = Path(root) / name, Path(root) / (name + "-out")
                state.mkdir()
                outbound.mkdir()
                prepare(state, outbound, private)
                owner, key = state / "owner", outbound / "proxy.key"
                owners.add(uuid.UUID(owner.read_text()))
                keys.add(key.read_bytes())
                audit = state / "admin.key"
                self.assertEqual(audit.stat().st_mode & 0o777, 0o600)
                self.assertRegex(audit.read_text(), r"^[0-9a-f]{64}\Z")
                keys.add(audit.read_bytes())
                self.assertEqual((state / "events").stat().st_mode & 0o777, 0o700)
                self.assertEqual(list((state / "events").iterdir()), [])
                self.assertEqual({p.name for p in outbound.iterdir()}, {"proxy.key", "accounts.json"})
                self.assertEqual(key.stat().st_mode & 0o777, 0o600)
                self.assertEqual(len(key.read_text()), 64)
                self.assertEqual(owner.stat().st_mode & 0o777, 0o600)
                with self.assertRaises(FileExistsError):
                    prepare(state, outbound, private)
                self.assertIn(key.read_bytes(), keys)
            self.assertEqual(len(owners), 2)
            self.assertEqual(len(keys), 4)

    def test_never_adopts_an_existing_index_or_signing_key(self):
        original = os.umask(0o077)
        self.addCleanup(os.umask, original)
        for name in ("events", "admin.key", "audit.json", "usage.json"):
            with tempfile.TemporaryDirectory() as root:
                state = Path(root)
                outbound = state / "out"
                outbound.mkdir()
                (state / name).write_text("old")
                with self.assertRaises(FileExistsError):
                    prepare(state, outbound, state)
                self.assertEqual((state / name).read_text(), "old")
                self.assertEqual(list(outbound.iterdir()), [])

    def test_inactive_inventory_is_retained_with_no_extra_destination(self):
        with tempfile.TemporaryDirectory() as root:
            private = Path(root)
            state, outbound = private / "state", private / "out"
            state.mkdir()
            outbound.mkdir()
            accounts = private / "accounts.json"
            route = private / "egress.json"
            provider = {"provider": "gemini-api", "account": "retired", "service": True,
                        "inactive": True, "bucket": "existing"}
            slots = [{"account": "enabled", "provider": "codex"}, provider]
            hosts = ["auth.openai.com", "chatgpt.com"]
            route.write_text(json.dumps({"hosts": hosts}))
            for changes in ({"inactive": False}, {"inactive": "yes"}, {"service": False},
                            {"account": "enabled"}, {"provider": "claude", "service": False}):
                accounts.write_text(json.dumps([slots[0], dict(provider, **changes)]))
                with self.assertRaises(ValueError):
                    snapshot(private, state, outbound)
            accounts.write_text(json.dumps(slots))
            route.write_text(json.dumps({"hosts": hosts + ["generativelanguage.googleapis.com"]}))
            with self.assertRaises(ValueError):
                snapshot(private, state, outbound)
            route.write_text(json.dumps({"hosts": hosts}))
            snapshot(private, state, outbound)
            accounts.write_text("[]")
            result = outbound / "accounts.json"
            self.assertEqual(json.loads(result.read_bytes()), slots)
            self.assertEqual(result.stat().st_mode & 0o777, 0o400)

    def test_audit_health_requires_a_private_current_sample(self):
        now = 1_000_000
        with tempfile.TemporaryDirectory() as root:
            file = Path(root) / "audit.json"
            watch = Path(root) / "watch.json"
            watch.write_text(json.dumps({"checkedAt": now, "healthy": True, "deliveryFailed": False}))
            good = {"checkedAt": now, "healthy": True}
            self.assertFalse(audit_healthy(file, now))
            for value in (None, [], {}, dict(good, healthy=1), dict(good, healthy=False),
                          dict(good, checkedAt=True), dict(good, checkedAt=now+1),
                          dict(good, checkedAt=now-90_001), dict(good, operation="private-marker")):
                file.write_text(json.dumps(value))
                file.chmod(0o600)
                event = metrics("test", True, watch, now)
                self.assertEqual(event["AuditDelivery"], 0)
                self.assertEqual((event["Ready"], event["Capacity"], event["Delivery"]), (1, 1, 1))
                self.assertNotIn("private-marker", json.dumps(event))
            for raw in (b"bad", b"\xff", b" " * 257, b'{"checkedAt":1000000,"healthy":false,"healthy":true}'):
                file.write_bytes(raw)
                self.assertFalse(audit_healthy(file, now))
            file.write_text(json.dumps(good))
            self.assertTrue(audit_healthy(file, now + 90_000))
            self.assertEqual(metrics("test", False, watch, now)["AuditDelivery"], 1)
            for mode in (0o644, 0o000):
                file.chmod(mode)
                self.assertFalse(audit_healthy(file, now))
            file.chmod(0o600)
            link = Path(root) / "link"
            link.symlink_to(file)
            self.assertFalse(audit_healthy(link, now))
            self.assertFalse(audit_healthy(Path(root), now))
            fifo = Path(root) / "fifo"
            os.mkfifo(fifo, 0o600)
            self.assertFalse(audit_healthy(fifo, now))

    def test_usage_requires_an_explicit_fresh_negative(self):
        now = 1_000_000
        with tempfile.TemporaryDirectory() as root:
            watch = Path(root) / "watch.json"
            audit = Path(root) / "audit.json"
            audit.write_text(json.dumps({"checkedAt": now, "healthy": True}))
            audit.chmod(0o600)
            usage = Path(root) / "usage.json"
            self.assertEqual(metrics("test", True, watch, now)["UsageRetention"], 0)
            good = {"checkedAt": now, "expiredPending": False}
            for sample in (dict(good, expiredPending=True), dict(good, expiredPending=0),
                           dict(good, checkedAt=now+1), dict(good, checkedAt=now-90_001),
                           {"checkedAt": now, "healthy": True}, dict(good, private="test-marker")):
                usage.write_text(json.dumps(sample))
                usage.chmod(0o600)
                event = metrics("test", True, watch, now)
                self.assertEqual((event["UsageRetention"], event["AuditDelivery"], event["Ready"]), (0, 1, 1))
                self.assertNotIn("test-marker", json.dumps(event))
            usage.write_text(json.dumps(good))
            self.assertEqual(metrics("test", False, watch, now+90_000)["UsageRetention"], 1)
            usage.chmod(0o644)
            self.assertEqual(metrics("test", True, watch, now)["UsageRetention"], 0)

    def test_alarm_is_independent_and_whitelisted(self):
        now = 1_000_000
        with tempfile.TemporaryDirectory() as root:
            watch = Path(root) / "watch.json"
            self.assertEqual(flags(watch, now), (False, False))
            good = {"checkedAt": now, "deliveryFailed": False, "healthy": True}
            for value in (None, [], {}, dict(good, healthy=1), dict(good, checkedAt=now+1),
                          dict(good, checkedAt=now-120_001)):
                watch.write_text(json.dumps(value))
                self.assertEqual(flags(watch, now), (False, False))
            watch.write_text("{" + " " * 1200)
            self.assertEqual(flags(watch, now), (False, False))
            watch.write_text(json.dumps(dict(good, planningWarning="private-marker", unexpected="other")))
            self.assertEqual(flags(watch, now), (True, True))
            record = metrics("test", False, watch, now)
            self.assertNotIn("private-marker", json.dumps(record))
            self.assertEqual((record["Ready"], record["Capacity"], record["Delivery"]), (0, 1, 1))
            watch.write_text(json.dumps(dict(good, deliveryFailed=True)))
            self.assertEqual(flags(watch, now), (True, False))


class Task(unittest.TestCase):
    def setUp(self):
        template = yaml.safe_load(Path(__file__).with_name("task.yaml").read_text())
        self.resources = template["Resources"]
        self.service = self.resources["Service"]["Properties"]
        self.task = self.resources["Task"]["Properties"]
        self.containers = {c["Name"]: c for c in self.task["ContainerDefinitions"]}

    def test_network_and_mounts(self):
        self.assertEqual(self.task["NetworkMode"], "awsvpc")
        self.assertNotIn("PidMode", self.task)
        self.assertEqual(set(self.containers), {"engine", "proxy"})
        proxy = self.containers["proxy"]
        self.assertNotIn("PortMappings", proxy)
        self.assertEqual(proxy["EntryPoint"][0], "/bin/restrict")
        self.assertEqual(proxy["HealthCheck"]["Command"][1], "/bin/restrict")
        self.assertTrue(proxy["ReadonlyRootFilesystem"])
        mounts = {p["SourceVolume"]: p["ReadOnly"] for p in proxy["MountPoints"]}
        self.assertEqual(mounts, {"inbound": False, "outbound": True, "proxy-config": True})
        engine = self.containers["engine"]
        mounts = {p["SourceVolume"]: p for p in engine["MountPoints"]}
        self.assertEqual(mounts["vault"]["ContainerPath"], "/run/pool/vault")
        self.assertFalse(mounts["vault"]["ReadOnly"])
        self.assertTrue(mounts["engine-config"]["ReadOnly"])
        vault = next(v for v in self.task["Volumes"] if v["Name"] == "vault")["EFSVolumeConfiguration"]
        self.assertEqual(vault["TransitEncryption"], "ENABLED")
        self.assertEqual(vault["AuthorizationConfig"], {"IAM": "ENABLED", "AccessPointId": {"Ref": "VaultAccessPoint"}})
        self.assertEqual(engine["PortMappings"], [{"ContainerPort": 39870, "Protocol": "tcp"}])
        self.assertEqual(engine["DependsOn"], [{"ContainerName": "proxy", "Condition": "START"}])
        for container in self.containers.values():
            self.assertTrue(container["Essential"])
            self.assertEqual(container["LinuxParameters"]["Capabilities"]["Drop"], ["ALL"])
            self.assertTrue(container["HealthCheck"]["Command"])
            self.assertNotIn("Secrets", container)
        self.assertEqual(self.service["DesiredCount"], 1)
        deploy = self.service["DeploymentConfiguration"]
        self.assertEqual((deploy["MaximumPercent"], deploy["MinimumHealthyPercent"]), (100, 0))
        config = self.service["NetworkConfiguration"]["AwsvpcConfiguration"]
        self.assertEqual(config["AssignPublicIp"], "DISABLED")

    def test_missing_metric_alarms_match_published_dimensions(self):
        with tempfile.TemporaryDirectory() as root:
            event = metrics("test", True, Path(root) / "absent", 1)
        spec, = event["_aws"]["CloudWatchMetrics"]
        for metric in spec["Metrics"]:
            alarm = self.resources[metric["Name"] + "Alarm"]["Properties"]
            self.assertEqual(alarm["MetricName"], metric["Name"])
            self.assertEqual(alarm["Namespace"], spec["Namespace"])
            self.assertEqual(alarm["TreatMissingData"], "breaching")
            self.assertEqual([d["Name"] for d in alarm["Dimensions"]], spec["Dimensions"][0])


if __name__ == "__main__":
    unittest.main()
