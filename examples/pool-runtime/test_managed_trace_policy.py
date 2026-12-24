"""The installed launcher must prove the policy before lending the task its first request."""
from copy import deepcopy
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch

from managed import host_schema, installed, trace_policy as policy
from managed.supervision import Attempt

FIRST = Attempt(1, 0)
COLD = Attempt(2, 0)
REPLACEMENT = Attempt(2, 1, "187ac740-7fd0-42c1-b902-4d4aee286c1f", 7)


class TracePolicy(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.directory = self.root / "config"
        self.directory.mkdir(mode=0o700)
        (self.root / "state").mkdir()
        self.file = self.directory / policy.FILE
        self.observer = Mock(failed=False)
        self.launch = policy.InstalledPolicy(self.root)
        uid = patch.dict(policy.UID, engine=os.geteuid())
        uid.start()
        self.addCleanup(uid.stop)
        # Only the first run finds the host's proof that no engine has started.
        proof = patch.object(policy.host_control, "engine_unused", side_effect=lambda sequence: sequence == 1)
        proof.start()
        self.addCleanup(proof.stop)

    def document(self, **updates):
        value = {**deepcopy(policy.DEFAULTS), **updates}
        return {"id": policy.ENTRY, "name": "Observability", "description": "fixture", "value": value}

    def write(self, document):
        self.file.write_text(json.dumps(document))
        self.file.chmod(0o600)
        return self.file.read_bytes()

    def test_seed_and_rewrite_canonical_bytes_before_every_launch(self):
        self.launch.prepare(FIRST, self.observer)
        meta = self.file.lstat()
        self.assertEqual((stat.S_IMODE(meta.st_mode), meta.st_nlink, meta.st_uid), (0o600, 1, os.geteuid()))
        self.assertTrue(policy.matches(json.loads(self.file.read_bytes())["value"]))
        canonical = self.file.read_bytes()
        self.assertEqual(canonical, (json.dumps(json.loads(canonical), sort_keys=True) + "\n").encode())
        for attempt in (COLD, REPLACEMENT):
            previous = self.file.stat()
            self.assertEqual(self.launch.prepare(attempt, self.observer), policy.DEFAULTS)
            self.assertNotEqual(self.file.stat().st_ino, previous.st_ino)
            self.assertEqual(self.file.read_bytes(), canonical)
        self.assertEqual(list(self.directory.iterdir()), [self.file])
        self.observer.record.assert_not_called()

    def test_registered_yaml_becomes_literal_json_before_boot(self):
        value = json.dumps(policy.DEFAULTS)
        raw = "id: iii-observability\nname: Observability\ndescription: fixture\nvalue: " + value + "\n"
        self.file.write_text(raw)
        self.file.chmod(0o640)
        for previous in (None, lambda: False):
            installed = policy.InstalledPolicy(self.root, previous)
            self.assertEqual(installed.prepare(COLD, self.observer), policy.DEFAULTS)
            self.assertEqual(self.file.read_text(), json.dumps(self.document(), sort_keys=True) + "\n")
            self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o640)

    def test_refuse_unknown_fields_templates_anchors_and_duplicate_keys(self):
        entry = self.document()
        valid = json.dumps(entry)
        for raw in (json.dumps({**entry, "metadata": {}}), json.dumps(self.document(unknown=False)),
                    json.dumps(self.document(service_version=policy.STOCK_VERSION)),
                    json.dumps(self.document(alerts=[{"metric": "x", "name": "y", "threshold": 1,
                                                      "action": {"type": "log", "extra": 1}}])),
                    valid.replace('"fixture"', '&name "fixture"'),
                    valid.replace('"fixture"', '"fixture", "description": "another"')):
            self.file.write_text(raw)
            self.file.chmod(0o600)
            with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                self.launch.prepare(COLD, self.observer)
            self.assertEqual(self.file.read_text(), raw)

    def test_never_seed_missing_or_displaced_existing_configuration(self):
        for attempt in (COLD, REPLACEMENT):
            with self.assertRaises(ValueError):
                self.launch.prepare(attempt, self.observer)
        used = self.root / policy.USED
        used.touch()
        with self.assertRaises(policy.SettingsMissing):
            self.launch.prepare(FIRST, self.observer)
        used.unlink()
        (self.root / "state/worker-state").mkdir()
        with self.assertRaises(ValueError):
            self.launch.prepare(FIRST, self.observer)
        self.assertFalse(self.file.exists())
        (self.root / "state/worker-state").rmdir()
        (self.directory / "other.yaml").write_text("id: other")
        with self.assertRaises(ValueError):
            self.launch.prepare(FIRST, self.observer)
        self.assertFalse(self.file.exists())

    def test_reject_ambiguous_files_and_leave_original_untouched(self):
        original = self.write(self.document())
        alias = self.directory / "shadow.yaml"
        alias.write_bytes(original)
        with self.assertRaises(subprocess.CalledProcessError):
            self.launch.prepare(COLD, self.observer)
        alias.unlink()
        self.file.rename(alias)
        self.file.symlink_to(alias)
        with self.assertRaises(OSError):
            self.launch.prepare(COLD, self.observer)
        self.file.unlink()
        os.link(alias, self.file)
        with self.assertRaises(ValueError):
            self.launch.prepare(COLD, self.observer)
        self.assertEqual(alias.read_bytes(), original)

    def test_legacy_upgrade_preserves_unrelated_settings_and_reports_only_once(self):
        read = Mock(return_value=True)
        upgrade = policy.InstalledPolicy(self.root, read)
        entry = self.document(sampling_ratio=1, live_spans=True, service_version=policy.STOCK_VERSION,
                              trace_storage={"enabled": True, "retention_seconds": 300},
                              logs_max_count=1700, logs_retention_seconds=170, service_name="local")
        self.write(entry)
        self.file.chmod(0o644)
        old = self.file.stat()
        archive = self.root / "data/observability/traces/traces.sqlite3"
        archive.parent.mkdir(parents=True)
        archive.write_bytes(b"preserve")
        upgrade.prepare(COLD, self.observer)
        expected = self.document(trace_storage={"enabled": False, "retention_seconds": 300},
                                 logs_max_count=1700, logs_retention_seconds=170, service_name="local")
        self.assertEqual(json.loads(self.file.read_bytes()), expected)
        self.assertNotEqual(old.st_ino, self.file.stat().st_ino)
        self.assertEqual((old.st_uid, old.st_mode), (self.file.stat().st_uid, self.file.stat().st_mode))
        upgrade.prepare(REPLACEMENT, self.observer)
        read.assert_called_once()
        self.assertEqual(archive.read_bytes(), b"preserve")
        warning = ("stage", "checking", "preflight", "engine")
        self.assertEqual([call.args for call in self.observer.record.call_args_list],
                         [warning, host_schema.MIGRATION_INTENT, host_schema.MIGRATION_DONE, warning])

    def test_upgrade_requires_durable_intent_before_replacing_the_entry(self):
        original = self.write(self.document(sampling_ratio=1))
        upgrade = policy.InstalledPolicy(self.root, lambda: True)

        def unavailable():
            self.assertEqual(self.file.read_bytes(), original)
            self.observer.failed = True

        self.observer.publish.side_effect = unavailable
        with self.assertRaises(ValueError):
            upgrade.prepare(COLD, self.observer)
        self.assertEqual(self.file.read_bytes(), original)
        self.observer.record.assert_called_once_with(*host_schema.MIGRATION_INTENT)
        with self.assertRaises(ValueError):
            upgrade.prepare(COLD, self.observer)
        self.observer.publish.assert_called_once()

    def test_deep_metadata_can_invalidate_the_entire_boot_entry(self):
        entry = self.document()
        original = self.write({**entry, "metadata": "replace-me"})
        raw = original.replace(b'"replace-me"', b"[" * 130 + b"null" + b"]" * 130)
        self.file.write_bytes(raw)
        for previous in (None, lambda: True):
            with self.assertRaises(subprocess.CalledProcessError):
                policy.InstalledPolicy(self.root, previous).prepare(COLD, self.observer)
            self.assertEqual(self.file.read_bytes(), raw)

    def test_refuse_ambiguous_keys_and_metadata_items_before_boot_or_migration(self):
        entry = self.document()
        plain = json.dumps(entry)
        metadata = json.dumps({**entry, "metadata": ["replace-me"]})
        for raw in (plain.replace('"sampling_ratio":', '"sampling_ratio"\n  :'),
                    plain.replace('"sampling_ratio":', '"sampling_ratio"' + " " * 1024 + ":"),
                    json.dumps({**entry, "metadata": {"a" * 1024: True}}),
                    metadata.replace('"replace-me"', "0b10"),
                    metadata.replace('"replace-me"', "01"),
                    metadata.replace('"replace-me"', "{0b10: true}")):
            self.file.write_text(raw)
            self.file.chmod(0o600)
            for previous in (None, lambda: True):
                with self.assertRaises(subprocess.CalledProcessError):
                    policy.InstalledPolicy(self.root, previous).prepare(COLD, self.observer)
                self.assertEqual(self.file.read_text(), raw)

    def test_declared_upgrade_cold_start_and_replacement_cannot_migrate_drift(self):
        original = self.write(self.document(sampling_ratio=1))
        for previous, attempt in ((None, COLD), (lambda: False, COLD), (lambda: True, REPLACEMENT)):
            with self.assertRaises(ValueError):
                policy.InstalledPolicy(self.root, previous).prepare(attempt, self.observer)
            self.assertEqual(self.file.read_bytes(), original)

    def test_no_migration_for_overrides_invalid_or_sampled_logs(self):
        upgrade = policy.InstalledPolicy(self.root, lambda: True)
        for invalid in ({"sampling": {}}, {"sampling": None}, {"logs_enabled": False},
                        {"logs_exporter": "both"}, {"logs_sampling_ratio": 0.99},
                        {"metrics_enabled": False}, {"logs_max_count": "invalid"}):
            original = self.write(self.document(**invalid))
            with self.subTest(invalid=invalid), self.assertRaises((ValueError, subprocess.CalledProcessError)):
                upgrade.prepare(COLD, self.observer)
            self.assertEqual(self.file.read_bytes(), original)

    def test_reject_out_of_schema_limits_before_writing(self):
        alert = {"name": "check", "metric": "test", "threshold": 1}
        limits = {"enabled": False, "max_disk_bytes": 64 << 20, "memory_max_bytes": 16 << 20}
        policy.valid_settings(dict(policy.DEFAULTS, trace_storage=limits, logs_batch_size=10_000,
                                   logs_flush_interval_ms=100, alerts=[alert]))
        for invalid in ({"logs_batch_size": 10_001}, {"logs_flush_interval_ms": 99},
                        {"logs_flush_interval_ms": 3_600_001}, {"alerts": [{**alert, "window_seconds": 0}]},
                        {"alerts": [{**alert, "cooldown_seconds": 0}]},
                        {"trace_storage": {**limits, "memory_max_bytes": (16 << 20) - 1}},
                        {"trace_storage": {**limits, "max_disk_bytes": (64 << 20) - 1}}):
            original = self.write(self.document(**invalid))
            for previous in (None, lambda: True):
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    policy.InstalledPolicy(self.root, previous).prepare(COLD, self.observer)
                self.assertEqual(self.file.read_bytes(), original)
        self.observer.record.assert_not_called()

    def test_invalid_boot_values_are_refused_before_iii_can_fall_back_to_defaults(self):
        for wrong in ({"collapse_spans": [{"name": "${UNSET_NAME}"}]},
                      {"alerts": [{"name": "check", "metric": "test", "threshold": 1,
                                   "action": {"type": "function", "path": "${UNSET_PATH}"}}]}):
            original = self.write(self.document(**wrong))
            with self.assertRaises(ValueError):
                self.launch.prepare(COLD, self.observer)
            self.assertEqual(self.file.read_bytes(), original)
        for wrong in ({"logs_max_count": 1000.0}, {"trace_storage": {"enabled": False, "retention_seconds": 3.0}}):
            original = self.write(self.document(**wrong))
            with self.assertRaises(subprocess.CalledProcessError):
                self.launch.prepare(COLD, self.observer)
            self.assertEqual(self.file.read_bytes(), original)

    def test_refuse_yaml_with_different_numeric_types_at_engine_boot(self):
        original = self.write(self.document(service_name="0b10"))
        self.launch.prepare(COLD, self.observer)
        for field, raw in (("sampling_ratio", "00"), ("logs_sampling_ratio", "01"),
                           ("sampling_ratio", "1e-999"), ("logs_sampling_ratio", "0.99999999999999999"),
                           ("service_name", "0b10"), ("service_name", "-0xA")):
            entry = self.document(**{field: "replace-me"})
            text = json.dumps(entry).replace('"replace-me"', raw)
            self.file.write_text(text)
            with self.subTest(field=field, raw=raw), self.assertRaises(subprocess.CalledProcessError):
                self.launch.prepare(COLD, self.observer)
            self.assertEqual(self.file.read_text(), text)
        self.file.write_bytes(b"%YAML 1.1\n---\n" + original)
        with self.assertRaises(subprocess.CalledProcessError):
            self.launch.prepare(COLD, self.observer)

    def test_reject_incompatible_yaml_escapes_and_preserve_unicode_on_upgrade(self):
        for invalid in (r"\ud83d\ude80", r"\U0000D800", "\x7f", "\x85", "\uffff"):
            text = json.dumps(self.document(service_name="replace-me")).replace("replace-me", invalid)
            self.file.write_text(text)
            self.file.chmod(0o600)
            with self.subTest(invalid=repr(invalid)), self.assertRaises(ValueError):
                self.launch.prepare(COLD, self.observer)
            self.assertEqual(self.file.read_text(), text)

        name = "\U0001f680\x7f\u2028"
        entry = self.document(service_name=name, sampling_ratio=1)
        text = json.dumps(entry).replace(r"\ud83d\ude80", "\U0001f680")
        self.file.write_text(text)
        policy.InstalledPolicy(self.root, lambda: True).prepare(COLD, self.observer)
        data = self.file.read_bytes()
        self.assertIn(b"\\u007f\\u2028", data)
        self.assertEqual(json.loads(data)["value"]["service_name"], name)
        self.launch.prepare(COLD, self.observer)

    def test_only_verified_legacy_archive_enables_migration(self):
        path = self.root / "release.tar.gz"
        images = dict.fromkeys(installed.SERVICES, "example.invalid/test@sha256:" + "1" * 64)
        for fields in ({}, {"engineTracePolicy": "off-v1"}, {"engineTracePolicy": None}):
            raw = json.dumps({"stage": "a" * 64, "images": images, **fields}).encode()
            with tarfile.open(path, "w:gz") as archive:
                item = tarfile.TarInfo("release.json")
                item.size = len(raw)
                archive.addfile(item, io.BytesIO(raw))
            approved = hashlib.sha256(path.read_bytes()).hexdigest()
            with self.assertRaises(ValueError):
                installed.legacy_archive(path, "b" * 64)
            if fields and fields["engineTracePolicy"] is None:
                with self.assertRaises(ValueError):
                    installed.legacy_archive(path, approved)
            else:
                self.assertIs(installed.legacy_archive(path, approved), not fields)
