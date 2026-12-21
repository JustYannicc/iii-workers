"""Test the private managed operator reader without running any services."""
import json
import os
from pathlib import Path
import re
import tempfile
from typing import Any
import unittest

from managed import signals
from managed import release
from managed import task_files


NOW = 1_000_000


def sample(**changes) -> dict[str, Any]:
    value = {
        "version": 1,
        "source": "writer",
        "runSequence": 4,
        "launchOrdinal": 0,
        "generation": 7,
        "startedAt": NOW - 600_000,
        "checkedAt": NOW,
        "sequence": 19,
        "firstFault": None,
        "stopRequested": False,
        "rows": [
            {
                "code": "scheduled_inventory_available",
                "lastAt": NOW - 10_000,
                "observedAt": NOW - 1_000,
                "count": 1,
                "current": True,
            },
            {
                "code": "tool_week_conflict",
                "lastAt": NOW - 20_000,
                "observedAt": NOW - 20_000,
                "count": 2,
                "current": False,
            },
        ],
    }
    value.update(changes)
    return value


class ManagedSignals(unittest.TestCase):
    def __init__(self, methodName="runTest"):
        super().__init__(methodName)
        self.root = Path()
        self.health = Path()

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.health = self.root / "pools-health"
        self.health.mkdir(mode=0o700)
        self.health.chmod(0o700)

    def write(self, value):
        path = self.health / "operator.json"
        path.write_text(json.dumps(value), encoding="utf-8")
        path.chmod(0o600)
        return path

    def check(self, *, now_ms: int = NOW) -> tuple[dict[str, Any], int]:
        return signals.check_writer(
            self.health,
            expected_uid=os.geteuid(),
            now_ms=now_ms,
        )

    def test_fresh_snapshot_is_canonical_and_does_not_claim_health(self):
        self.write(sample())
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(value["status"], "fresh_snapshot")
        self.assertEqual(value["firstFault"], "first_fault_unknown")
        self.assertEqual(
            value["firstFaultStatus"],
            "unknown_publication_may_have_been_interrupted",
        )
        self.assertEqual(value["inventoryEvidence"], {
            "state": "available", "ageMs": 1000, "overdue": False,
        })
        rows = value["rows"]
        self.assertIsInstance(rows, list)
        self.assertEqual(rows[0]["code"], "scheduled_inventory_available")
        self.assertNotIn("healthy", value)

    def test_stale_file_and_overdue_inventory_are_separate(self):
        self.write(sample(
            checkedAt=NOW - 30_001,
            rows=[{
                "code": "scheduled_inventory_available",
                "lastAt": NOW - 31_002,
                "observedAt": NOW - 31_002,
                "count": 1,
                "current": True,
            }],
        ))
        value, code = self.check()
        self.assertEqual(code, 1)
        self.assertEqual(value["status"], "stale_snapshot")
        rows = value["rows"]
        self.assertIsInstance(rows, list)
        self.assertEqual(rows[0]["code"], "scheduled_inventory_available")

        self.write(sample(checkedAt=NOW, rows=[{
            "code": "scheduled_inventory_unavailable",
            "lastAt": NOW - 121_000,
            "observedAt": NOW - 121_000,
            "count": 3,
            "current": True,
        }]))
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(value["status"], "fresh_snapshot")
        self.assertEqual(value["inventoryEvidence"], {
            "state": "unavailable", "ageMs": 121_000, "overdue": True,
        })

    def test_skipped_and_missing_inventory_are_not_reported_as_available(self):
        self.write(sample(rows=[{
            "code": "scheduled_inventory_skipped",
            "lastAt": NOW - 500,
            "observedAt": NOW - 500,
            "count": 1,
            "current": True,
        }]))
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(value["inventoryEvidence"]["state"], "skipped")
        self.assertTrue(value["inventoryEvidence"]["overdue"])

        skipped = value["rows"][0]
        for age in (120_000, 120_001):
            completed = dict(sample()["rows"][0], current=False, lastAt=NOW-age, observedAt=NOW-age)
            self.write(sample(rows=[completed, skipped]))
            value, code = self.check()
            self.assertEqual(code, 0)
            self.assertEqual(value["inventoryEvidence"]["overdue"], age > 120_000)
            self.assertEqual(value["inventoryEvidence"]["state"], "skipped")

        for rows in ([completed], [dict(completed, observedAt=NOW), skipped]):
            self.write(sample(rows=rows))
            self.assertEqual(self.check()[0]["reason"], "invalid_snapshot")

        self.write(sample(rows=[]))
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(value["inventoryEvidence"], {
            "state": "missing", "ageMs": None, "overdue": True,
        })

    def test_first_fault_and_supervision_identity_are_strict(self):
        first_fault = {"code": "settlement_deadline", "at": NOW - 2_000}
        value, code = signals.decode_snapshot(json.dumps(sample(
            firstFault=first_fault,
            stopRequested=True,
        )).encode()), 0
        view = signals.describe_snapshot(value, now_ms=NOW)
        self.assertEqual(code, 0)
        self.assertEqual(view["firstFault"], first_fault)
        self.assertTrue(view["stopRequested"])

        for changes in (
            {"runSequence": None},
            {"launchOrdinal": None},
            {"launchOrdinal": -1},
            {"firstFault": {"code": "writer_fault", "at": NOW}},
            {"firstFault": {"code": "settlement_deadline", "at": NOW + 1}},
            {"generation": True},
        ):
            with self.subTest(changes=changes), self.assertRaises(signals.InvalidSnapshot):
                signals.decode_snapshot(json.dumps(sample(**changes)).encode())

        unknown_supervision, code = signals.decode_snapshot(json.dumps(sample(
            runSequence=None,
            launchOrdinal=None,
            generation=None,
        )).encode()), 0
        self.assertEqual(code, 0)
        self.assertIsNone(unknown_supervision["runSequence"])
        self.assertIsNone(unknown_supervision["launchOrdinal"])
        self.assertIsNone(unknown_supervision["generation"])

    def test_rejects_unknown_fields_duplicates_and_bad_row_combinations(self):
        unknown = sample(untrusted="path or account")
        duplicate = json.dumps(sample()).replace('"version": 1', '"version": 1, "version": 1')
        combinations = [
            sample(rows=sample()["rows"] + [sample()["rows"][0]]),
            sample(rows=[{
                "code": "tool_week_conflict", "lastAt": NOW - 2,
                "observedAt": NOW - 1, "count": 1, "current": False,
            }]),
            sample(rows=[{
                "code": "scheduled_inventory_unavailable", "lastAt": NOW - 2,
                "observedAt": NOW - 1, "count": 1, "current": True,
            }, {
                "code": "scheduled_inventory_skipped", "lastAt": NOW - 2,
                "observedAt": NOW - 1, "count": 1, "current": True,
            }]),
            sample(rows=[{
                "code": "scheduled_inventory_available", "lastAt": NOW + 1,
                "observedAt": NOW + 1, "count": 1, "current": True,
            }]),
            sample(rows=[{
                "code": "reconciliation_required_codex", "lastAt": NOW - 2,
                "observedAt": NOW - 1, "count": 1, "current": False,
            }]),
        ]
        for label, data in (
            ("unknown", json.dumps(unknown).encode()),
            ("duplicate-key", duplicate.encode()),
            *(("bad-combination", json.dumps(value).encode()) for value in combinations),
        ):
            with self.subTest(label=label), self.assertRaises(signals.InvalidSnapshot):
                signals.decode_snapshot(data)

    def test_alarm_on_missing_invalid_permission_and_future_snapshot(self):
        value, code = self.check()
        self.assertEqual((value["reason"], code), ("missing_snapshot", 1))

        path = self.write(sample())
        path.chmod(0o640)
        value, code = self.check()
        self.assertEqual((value["reason"], code), ("invalid_snapshot", 1))

        path.chmod(0o600)
        self.write(sample(checkedAt=NOW + 1))
        value, code = self.check(now_ms=NOW)
        self.assertEqual((value["status"], code), ("future_snapshot", 1))

        self.write(sample())
        value, code = signals.check_writer(
            self.health,
            expected_uid=os.geteuid() + 1,
            now_ms=NOW,
        )
        self.assertEqual((value["reason"], code), ("invalid_snapshot", 1))

    def test_malformed_utf8_and_deep_json_alarm_without_echoing_data(self):
        path = self.health / "operator.json"
        path.write_bytes(b"\xff")
        path.chmod(0o600)
        value, code = self.check()
        self.assertEqual((value["reason"], code), ("invalid_snapshot", 1))

        path.write_bytes(b"[" * 20_000 + b"0" + b"]" * 20_000)
        path.chmod(0o600)
        value, code = self.check()
        self.assertEqual((value["reason"], code), ("invalid_snapshot", 1))

    def test_rejects_symlink_health_directory_and_file(self):
        other = self.root / "actual"
        other.mkdir(mode=0o700)
        other.chmod(0o700)
        (other / "operator.json").write_text(json.dumps(sample()), encoding="utf-8")
        (other / "operator.json").chmod(0o600)
        link = self.root / "linked-health"
        link.symlink_to(other, target_is_directory=True)
        value, code = signals.check_writer(link, expected_uid=os.geteuid(), now_ms=NOW)
        self.assertEqual((value["reason"], code), ("invalid_snapshot", 1))

        self.write(sample())
        path = self.health / "operator.json"
        path.unlink()
        path.symlink_to(other / "operator.json")
        value, code = self.check()
        self.assertEqual((value["reason"], code), ("invalid_snapshot", 1))

        path.unlink()
        self.write(sample())
        os.link(path, self.root / "operator-link")
        value, code = self.check()
        self.assertEqual((value["reason"], code), ("invalid_snapshot", 1))

    def test_cli_usage_has_no_path_echo(self):
        from contextlib import redirect_stdout
        from io import StringIO

        output = StringIO()
        with redirect_stdout(output):
            code = signals.main(["--writer-health", "relative-secret-path"])
        self.assertEqual(code, 2)
        self.assertNotIn("relative-secret-path", output.getvalue())
        self.assertEqual(json.loads(output.getvalue())["status"], "usage")

    def test_release_stages_the_checker(self):
        self.assertIn("signals.py", release.HOST_FILES)
        self.assertEqual(signals.WRITER_UID, task_files.UID["pools"])

    def test_schema_codes_match_the_writer_module(self):
        source_path = (
            Path(__file__).resolve().parents[2]
            / "workers/gateway/src/team/writer-signals.ts"
        )
        source = source_path.read_text(encoding="utf-8")

        def values(name):
            match = re.search(
                rf"export const {name} = \[(.*?)\] as const;",
                source,
                re.DOTALL,
            )
            assert match is not None
            # Read the whole literal list so a new spelling cannot be skipped.
            return json.loads("[" + match.group(1).strip().removesuffix(",") + "]")

        self.assertCountEqual(signals.FAULT_CODES, values("writerFaults"))
        self.assertCountEqual(signals.ROW_CODES, values("writerConditions"))


if __name__ == "__main__":
    unittest.main()
