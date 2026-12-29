"""Test the private managed operator reader without running any services."""
import json
import os
from pathlib import Path
import re
import tempfile
from typing import Any
import unittest
from unittest.mock import patch

from managed import host_schema, signals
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

    def test_usage_shape_requires_a_closed_matching_live_companion(self):
        writer = sample(freshnessDeadlineAt=NOW + 25_000)
        self.write(writer)
        companion = self.health / "operator.json.usage-shape"
        fields = "version runSequence launchOrdinal generation startedAt sequence checkedAt".split()
        binding = {key: writer[key] for key in fields}
        shape = {"checked": ["claude"], "codes": ["claude_unknown_field"],
                 "counts": {"claude_unknown_field": 2, "invalid_header": 1}}
        empty = {"checked": [], "codes": [], "counts": {}}

        def read():
            report, code = self.check()
            self.assertEqual(code, 0)
            self.assertEqual(report["inventoryEvidence"]["state"], "available")
            return report["usageShape"]

        self.assertEqual(read(), empty)
        companion.write_bytes(b'{')
        companion.chmod(0o600)
        self.assertEqual(read(), empty)
        for change in [*({key: binding[key] + 1} for key in fields),
                       {"observedAt": NOW}, {"checked": ["claude", "claude"]},
                       {"codes": ["invalid_header"]}, {"codes": [{}]}, {"codes": ["private"]},
                       {"counts": {"claude_unknown_field": True}}, {"counts": {"private": 1}},
                       {"checked": ["private"]}, {"extra": "private"}, {}]:
            companion.write_text(json.dumps({**binding, "observedAt": NOW - 1000, **shape, **change}))
            self.assertEqual(read(), empty if change else shape)
        self.write({**writer, "stopRequested": True})
        self.assertEqual(read(), empty)

    def test_renewals_are_closed_and_join_only_their_own_inventory(self):
        writer = sample(freshnessDeadlineAt=NOW + 25_000)
        self.write(writer)
        self.assertIsNone(self.check()[0]["renewals"])
        companion = self.health / "operator.json.renewals"
        fields = "version runSequence launchOrdinal generation startedAt sequence checkedAt".split()
        binding = {**{key: writer[key] for key in fields}, "observedAt": NOW - 1000}
        late = {"position": 2, "provider": "claude", "reason": "provider_busy", "until": NOW + 9_000_000}
        soon = {"position": 1, "provider": "codex", "reason": "route_closed", "until": NOW - 5_000}

        def read(rows, **changes):
            companion.write_text(json.dumps({**binding, "accounts": rows, **changes}))
            companion.chmod(0o600)
            return self.check()[0]["renewals"]

        self.assertEqual(read([]), [])
        self.assertEqual(read([late, soon]), [soon, late])
        for change in ({"position": 0}, {"position": True}, {"until": "soon"}, {"provider": "private"},
                       {"reason": "private words"}, {"reason": []}, {"account": "private"}):
            self.assertIsNone(read([{**late, **change}]))
        for change in ({"sequence": 18}, {"generation": 8}, {"observedAt": NOW}, {"accounts": {}}, {"accounts": None},
                       {"extra": 1}):
            self.assertIsNone(read([late], **change))

    def test_accounts_left_out_are_closed_and_join_only_their_own_inventory(self):
        writer = sample(freshnessDeadlineAt=NOW + 25_000)
        self.write(writer)
        self.assertIsNone(self.check()[0]["leftOut"])
        companion = self.health / "operator.json.left-out"
        fields = "version runSequence launchOrdinal generation startedAt sequence checkedAt".split()
        binding = {**{key: writer[key] for key in fields}, "observedAt": NOW - 1000}
        claude = {"position": 2, "provider": "claude", "reason": "extra_usage_enabled"}
        codex = {"position": 1, "provider": "codex", "reason": "credits_available"}

        other = {"position": 3, "provider": "codex", "left": True}

        order = "0123456789abcdef"

        def read(rows, seen=(other,), **changes):
            companion.write_text(json.dumps({**binding, "accounts": rows, "read": seen, "withoutWeek": [], "order": order,
                                             **changes}))
            companion.chmod(0o600)
            return self.check()[0]["leftOut"]

        self.assertEqual(read([]), {"accounts": [], "read": [other], "unserved": [], "withoutWeek": [],
                                    "order": order})
        self.assertEqual(read([], withoutWeek=[4, 2])["withoutWeek"], [2, 4])
        unclear = {**claude, "reason": "extra_usage_unclear"}
        self.assertEqual(read([unclear])["accounts"], [unclear])
        self.assertEqual(read([claude, codex]), {"accounts": [codex, claude], "read": [other], "unserved": ["claude"],
                                                "withoutWeek": [], "order": order})
        for change in ({"position": 0}, {"position": True}, {"provider": "private"}, {"provider": []},
                       {"reason": "credits_available"}, {"reason": []}, {"account": "private"}):
            self.assertIsNone(read([{**claude, **change}]))
        for change in ({"position": 0}, {"provider": "private"}, {"provider": []}, {"left": 1}, {"account": "private"}):
            self.assertIsNone(read([claude], [{**other, **change}]))
        for change in ({"sequence": 18}, {"generation": 8}, {"observedAt": NOW}, {"accounts": None}, {"read": {}}, {"order": "private"},
                       {"order": None}, {"withoutWeek": None}, {"withoutWeek": [0]}, {"withoutWeek": ["private"]},
                       {"extra": 1}):
            self.assertIsNone(read([claude], **change))

    def test_silent_usage_pages_are_closed_and_join_only_their_own_inventory(self):
        writer = sample(freshnessDeadlineAt=NOW + 25_000)
        self.write(writer)
        self.assertIsNone(self.check()[0]["usagePages"])
        companion = self.health / "operator.json.usage-pages"
        fields = "version runSequence launchOrdinal generation startedAt sequence checkedAt".split()
        binding = {**{key: writer[key] for key in fields}, "observedAt": NOW - 1000}
        long = {"position": 2, "provider": "claude", "since": NOW - 900, "answered": True, "counted": True}
        short = {"position": 1, "provider": "claude", "since": NOW - 5, "answered": False, "counted": False}

        def read(rows, **changes):
            companion.write_text(json.dumps({**binding, "accounts": rows, **changes}))
            companion.chmod(0o600)
            return self.check()[0]["usagePages"]

        self.assertEqual(read([]), [])
        self.assertEqual(read([short, long]), [long, short])
        for change in ({"position": 0}, {"position": True}, {"provider": "codex"}, {"provider": []}, {"since": "soon"},
                       {"answered": 1}, {"counted": None}, {"account": "private"}):
            self.assertIsNone(read([{**long, **change}]), change)
        for change in ({"sequence": 18}, {"generation": 8}, {"observedAt": NOW}, {"accounts": None}, {"extra": 1}):
            self.assertIsNone(read([long], **change))

    def test_answers_say_one_word_for_each_account_and_nothing_else(self):
        writer = sample(freshnessDeadlineAt=NOW + 25_000)
        self.write(writer)
        self.assertIsNone(self.check()[0]["answers"])
        companion = self.health / "operator.json.answers"
        fields = "version runSequence launchOrdinal generation startedAt sequence checkedAt".split()
        binding = {**{key: writer[key] for key in fields}, "observedAt": NOW - 1000}

        def read(rows, **changes):
            companion.write_text(json.dumps({**binding, "accounts": rows, **changes}))
            companion.chmod(0o600)
            return self.check()[0]["answers"]

        rows = [{"position": n, "provider": "codex", "word": word}
                for n, word in enumerate(sorted(signals.ANSWERS_WORDS), 1)]
        self.assertEqual(read([]), [])
        self.assertEqual(read(rows[::-1]), rows)
        silent = {**rows[0], "since": NOW - 900, "answered": True}
        self.assertEqual(read([silent]), [silent])
        for change in ({"position": 0}, {"provider": "claude"}, {"word": "plus"}, {"word": None}, {"plan": "plus"},
                       {"since": 7}, {"answered": True}, {"since": 0, "answered": True}, {"since": 7, "answered": 1}):
            self.assertIsNone(read([{**rows[0], **change}]), change)
        for change in ({"sequence": 18}, {"observedAt": NOW}, {"accounts": None}, {"extra": 1}):
            self.assertIsNone(read(rows, **change))
        source = (Path(signals.__file__).parents[3] / "workers/gateway/src/proxy/answers.ts").read_text()
        words = re.findall(r'"(\w+)"', source.split("const words = [")[1].split("]")[0])
        self.assertEqual({*words, "other"}, signals.ANSWERS_WORDS)

    def test_accounts_out_keep_later_words_and_join_only_their_own_inventory(self):
        writer = sample(freshnessDeadlineAt=NOW + 25_000)
        self.write(writer)
        self.assertIsNone(self.check()[0]["accountsOut"])
        companion = self.health / "operator.json.accounts-out"
        fields = "version runSequence launchOrdinal generation startedAt sequence checkedAt".split()
        binding = {**{key: writer[key] for key in fields}, "observedAt": NOW - 1000}
        late = {"position": 2, "provider": "claude", "reason": "empty_limit", "until": NOW + 9_000_000}
        soon = {"position": 3, "provider": "codex", "reason": "empty_limit", "until": NOW + 5_000,
                "estimated": True, "partly": True}
        undated = {"position": 1, "provider": "claude", "reason": "empty_limit"}

        def read(rows, **changes):
            companion.write_text(json.dumps({**binding, "accounts": rows, **changes}))
            companion.chmod(0o600)
            return self.check()[0]["accountsOut"]

        self.assertEqual(read([]), [])
        self.assertEqual(read([undated, late, soon]), [soon, late, undated])
        source = (Path(signals.__file__).parents[3] / "workers/gateway/src/proxy/accounts-out.ts").read_text()
        words = re.findall(r'"(\w+)"', source.split("const outReasons = [")[1].split("]")[0])
        self.assertEqual(set(words), signals.OUT_REASONS)
        # A later writer's words, and the ones this writer did not know itself.
        for reason in ("reason_from_later", "other"):
            self.assertEqual(read([{**late, "reason": reason}]), [{**late, "reason": "other"}])
        self.assertEqual(read([{**late, "fromLater": {"private": "words"}}], fromLater=1), [late])
        self.assertEqual(read([{**late, "provider": "provider_from_later"}]), [{**late, "provider": "other"}])
        for change in ({"position": 0}, {"position": True}, {"until": "soon"}, {"until": None}, {"reason": []},
                       {"provider": None}, {"estimated": False}, {"partly": 1}):
            self.assertIsNone(read([{**late, **change}]), change)
        for rows in ([late, late], ["private"], {}, None):
            self.assertIsNone(read(rows))
        for change in ({"sequence": 18}, {"generation": 8}, {"observedAt": NOW}):
            self.assertIsNone(read([late], **change))

    def test_own_refusals_name_a_key_only_in_exactly_this_report(self):
        writer = sample()
        self.write(writer)
        self.assertIsNone(self.check()[0]["ownRefusals"])
        companion = self.health / "operator.json.own-refusals"
        binding = {key: writer[key] for key in (
            "version", "runSequence", "launchOrdinal", "generation", "startedAt", "sequence", "checkedAt")}
        at = writer["checkedAt"]
        row = {"credential": "0f8fad5b-d9cb-469f-a165-70867728950e", "count": 3, "since": at - 5, "at": at}

        def read(rows, **changes):
            companion.write_text(json.dumps({**binding, "keys": rows, **changes}))
            companion.chmod(0o600)
            return self.check()[0]["ownRefusals"]

        self.assertEqual(read([]), [])
        self.assertEqual(read([row]), [row])
        for change in ({"credential": "somebody"}, {"credential": None}, {"count": 0}, {"count": True}, {"since": at + 1},
                       {"at": at + 1}, {"caller": "private"}):
            self.assertIsNone(read([{**row, **change}]), change)
        for rows in ([row] * 65, ["private"], {}, None):
            self.assertIsNone(read(rows))
        for change in ({"sequence": 18}, {"generation": 8}, {"extra": 1}):
            self.assertIsNone(read([row], **change))

    def test_secret_store_state_is_closed_and_joins_only_its_own_snapshot(self):
        value = sample()
        self.write(value)
        unknown = {"state": "unknown", "since": None}
        self.assertEqual(self.check()[0]["secretStore"], unknown)
        companion = self.health / "operator.json.secret-store"
        binding = {key: value[key] for key in (
            "version", "runSequence", "launchOrdinal", "generation", "startedAt", "sequence", "checkedAt")}

        def report(now_ms=NOW, **changes):
            companion.write_text(json.dumps({**binding, "state": "limited", "since": NOW - 5_000, **changes}))
            companion.chmod(0o600)
            return self.check(now_ms=now_ms)

        result, code = report()
        self.assertEqual((result["secretStore"], code), ({"state": "limited", "since": NOW - 5_000}, 0))
        for state in ("ok", "read_only", "unreachable", "not_understood", "not_understood_limited", "refused"):
            self.assertEqual(report(state=state)[0]["secretStore"]["state"], state)
        for change in ({"sequence": 18}, {"generation": 8}, {"state": "other"}, {"state": None},
                       {"since": NOW + 1}, {"since": True}, {"since": 1}, {"account": "one"}):
            self.assertEqual(report(**change)[0]["secretStore"], unknown)
        self.assertEqual(report(now_ms=NOW + 30_001)[0]["secretStore"], unknown)

    def test_the_reason_of_a_missed_inventory_is_closed_and_bound_to_its_snapshot(self):
        value = sample()
        self.write(value)
        self.assertIsNone(self.check()[0]["missedInventory"])
        companion = self.health / "operator.json.missed"
        binding = {key: value[key] for key in (
            "version", "runSequence", "launchOrdinal", "generation", "startedAt", "sequence", "checkedAt")}

        def report(now_ms=NOW, **changes):
            companion.write_text(json.dumps({**binding, "reason": "route", "at": NOW - 5_000, **changes}))
            companion.chmod(0o600)
            return self.check(now_ms=now_ms)

        result, code = report()
        self.assertEqual((result["missedInventory"], code), ({"reason": "route", "at": NOW - 5_000}, 0))
        source = (Path(signals.__file__).parents[3] / "workers/gateway/src/team/writer-signals.ts").read_text()
        words = re.findall(r'"(\w+)"', source.split("export const missedReasons = [")[1].split("]")[0])
        self.assertEqual(set(words), signals.MISSED_REASONS)
        for reason in words:
            self.assertEqual(report(reason=reason)[0]["missedInventory"]["reason"], reason)
        for change in ({"sequence": 18}, {"generation": 8}, {"reason": "other"}, {"reason": None},
                       {"at": NOW + 1}, {"at": True}, {"at": 1}, {"account": "one"}):
            self.assertIsNone(report(**change)[0]["missedInventory"], change)
        self.assertIsNone(report(now_ms=NOW + 30_001)[0]["missedInventory"])

    def test_what_is_away_is_closed_and_belongs_to_one_launch(self):
        value = sample()
        self.write(value)
        unknown = {"state": "unknown", "since": None}
        self.assertEqual(self.check()[0]["outside"], unknown)
        companion = self.health / "operator.json.outside"
        binding = {key: value[key] for key in ("runSequence", "launchOrdinal", "generation")}
        at = 50_000

        def report(age=0, **changes):
            companion.write_text(json.dumps({"version": 1, **binding, "state": "office_route", "since": NOW - 5_000,
                                             "at": at, **changes}))
            companion.chmod(0o600)
            with patch.object(signals.time, "monotonic_ns", return_value=(at + age) * 1_000_000):
                return self.check()[0]["outside"]

        self.assertEqual(report(), {"state": "office_route", "since": NOW - 5_000})
        self.assertEqual(report(age=12_000)["state"], "office_route")
        self.assertEqual(signals.OUTSIDE_STATES, {*host_schema.WAITS, "checking"})
        for state in signals.OUTSIDE_STATES:
            self.assertEqual(report(state=state)["state"], state)
        for change in ({"generation": 8}, {"runSequence": 1}, {"launchOrdinal": 9}, {"version": 2}, {"state": "ok"},
                       {"state": "clear"}, {"state": None}, {"since": 0}, {"since": True}, {"at": True},
                       {"account": "one"}, {"age": 12_001}, {"age": -1}):
            self.assertEqual(report(**change), unknown, change)
        report()
        companion.chmod(0o644)
        with patch.object(signals.time, "monotonic_ns", return_value=at * 1_000_000):
            self.assertEqual(self.check()[0]["outside"], unknown)

    def test_availability_joins_only_the_same_live_observation(self):
        writer = sample(freshnessDeadlineAt=NOW + 25_000)
        self.write(writer)
        companion = self.health / "operator.json.availability"
        fields = ("version", "runSequence", "launchOrdinal", "generation",
                  "startedAt", "sequence", "checkedAt")
        evidence = {key: writer[key] for key in fields}
        evidence.update(observedAt=NOW - 1000, until=NOW + 10_000, reason="limits")

        def read():
            report, code = self.check()
            self.assertEqual(code, 0)
            self.assertEqual(report["inventoryEvidence"]["state"], "available")
            return report["teamAvailability"]

        # A previous writer has no companion.
        self.assertEqual(read()["verdict"], "Unknown")
        companion.write_bytes(b'{"version":')
        companion.chmod(0o600)
        self.assertEqual(read()["verdict"], "Unknown")
        for key, value in [
            *((key, evidence[key] + 1) for key in fields),
            ("runSequence", True), ("observedAt", NOW), ("until", NOW),
            ("reason", "private"), ("extra", "private"),
        ]:
            companion.write_text(json.dumps({**evidence, key: value}))
            self.assertEqual(read()["verdict"], "Unknown", key)
            self.assertNotIn("private", json.dumps(read()))
        companion.write_text(json.dumps(evidence))
        self.assertEqual(read(), {"verdict": "No usable team account observed",
                                  "ageMs": 1000, "reason": "limits"})
        # The original, closed version-one payload is still independently readable.
        self.assertEqual(json.loads(signals.read_private_snapshot(
            self.health, expected_uid=os.geteuid())), writer)
        for reason in ("blocked", "no_reading", "no_route", "restricted", "candidate"):
            companion.write_text(json.dumps(dict(evidence, reason=reason)))
            self.assertEqual(read()["reason"], reason)
        self.assertEqual(read()["verdict"], "Team account observed")
        self.assertEqual(self.check(now_ms=NOW + 10_000)[0]["teamAvailability"]["verdict"], "Unknown")
        self.assertEqual(self.check(now_ms=NOW + 30_001)[0]["teamAvailability"]["verdict"], "Unknown")
        for change in (dict(stopRequested=True), dict(freshnessDeadlineAt=NOW),
                       dict(firstFault=dict(code="lease_lost", at=NOW))):
            self.write({**writer, **change})
            self.assertEqual(read()["verdict"], "Unknown")
        self.write(sample())
        self.assertEqual(read()["verdict"], "Unknown")
        self.write(writer)
        companion.chmod(0o644)
        self.assertEqual(read()["verdict"], "Unknown")

    def test_missing_or_invalid_deadline_does_not_supply_a_restart_cause(self):
        self.write(sample())
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertIsNone(value["freshnessDeadlineAt"])
        for invalid in (None, True, 0, -1, 5.0, 2**53, "private", ["private"], {"field": "private"}):
            self.write(sample(freshnessDeadlineAt=invalid))
            value, code = self.check()
            self.assertEqual(code, 0)
            self.assertIsNone(value["freshnessDeadlineAt"])
            self.assertNotIn("private", json.dumps(value))
            self.assertEqual(value["firstFault"], "first_fault_unknown")
        self.write(sample(freshnessDeadlineAt=NOW + 25_000))
        value, code = self.check()
        self.assertEqual(code, 0)
        self.assertEqual(value["freshnessDeadlineAt"], NOW + 25_000)
        self.assertEqual(value["firstFault"], "first_fault_unknown")

    def test_task_stop_is_independent_of_writer_stop_and_gated_by_run(self):
        self.write(sample())
        path = self.health / "stop.json"
        self.assertFalse(self.check()[0]["taskStopRequested"])
        for run, expected in ((3, False), (4, True), (5, True)):
            path.write_text(json.dumps(dict(version=1, runSequence=run, launchOrdinal=0, stopRequested=True)))
            path.chmod(0o600)
            value, code = self.check()
            self.assertEqual(code, 0)
            self.assertEqual(value["taskStopRequested"], expected)
            self.assertFalse(value["stopRequested"])
        path.write_text('{"stopRequested":"private"}')
        value, code = self.check()
        self.assertEqual((value["reason"], code), ("invalid_stop_marker", 1))
        self.assertNotIn("private", json.dumps(value))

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

    def test_sampler_state_groups_keep_diagnoses_and_events_separate(self):
        def row(code, age, current=True):
            return dict(code=code, lastAt=NOW-age, observedAt=NOW-age,
                        count=1, current=current)

        def current(rows):
            decoded = signals.decode_snapshot(json.dumps(sample(rows=rows)).encode())
            return {item["code"] for item in decoded["rows"] if item["current"]}

        rows = [
            sample()["rows"][0],
            row("sampling_expected", 5, False),
            row("sampling_mode_unconfirmed", 4),
            row("sampler_starting", 4, False),
            row("sampler_waiting", 3),
            row("recorded", 5),
            row("sampler_tick_timeout", 4, False),
            row("expired", 1),
            row("lease_short", 1, False),
            row("quota_policy_permission_denied", 1),
        ]
        active = current(rows)
        self.assertEqual(active, {
            "scheduled_inventory_available", "sampling_mode_unconfirmed",
            "sampler_waiting", "recorded", "quota_policy_permission_denied", "expired",
        })
        with self.assertRaises(signals.InvalidSnapshot):
            current(rows + [row("sampler_sampling", 0)])
        replaced = {"quota_policy_permission_denied", "recorded"}
        for item in rows:
            if item["code"] in replaced:
                item["current"] = False
        incoming = {"quota_policy_authorized", "inventory_unavailable"}
        self.assertEqual(current(rows + [row(code, 0) for code in incoming]),
                         (active - replaced) | incoming)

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

    def test_schema_codes_and_state_groups_match_the_writer_module(self):
        root = Path(__file__).resolve().parents[2]
        source_path = root / "workers/gateway/src/team/writer-signals.ts"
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

        recorder_source = (root / "workers/pools/src/signals.ts").read_text(
            encoding="utf-8"
        )
        match = re.search(
            r"const stateGroups = (\[.*?\]) as const satisfies",
            recorder_source,
            re.DOTALL,
        )
        assert match is not None, "missing TypeScript writer state groups"
        group_json = re.sub(r",\s*(?=\])", "", match.group(1))
        self.assertCountEqual(
            signals.STATE_GROUPS,
            tuple(frozenset(group) for group in json.loads(group_json)),
        )


if __name__ == "__main__":
    unittest.main()
