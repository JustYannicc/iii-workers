"""Count the rehearsal's journal queries on a made-up clock, without a pool or a database."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from managed.tests.release_linux import check

observe, renewals = check.observe, check.renewals
MINUTE = 60


class Clock:
    """Seconds since a full minute, which only sleeping moves."""

    def __init__(self, second):
        self.now = 1_000 * MINUTE + second

    def time(self):
        return self.now

    monotonic = time

    def time_ns(self):
        return int(self.now * 1_000_000_000)

    def sleep(self, seconds):
        self.now += seconds


class ReleaseRenewals(unittest.TestCase):
    def reports_lost(self, revision, rules):
        with tempfile.TemporaryDirectory() as folder:
            release = Path(folder)
            (release / "managed").mkdir()
            if rules is not None:
                (release / "managed/reader_rules.py").write_text(rules, encoding="utf-8")
            return renewals.reports_lost(release, revision)

    def test_only_an_earlier_release_may_lack_the_report(self):
        self.assertTrue(self.reports_lost(1, "UNLISTED_MS = 1\n"))
        self.assertTrue(self.reports_lost(2, "UNLISTED_MS = 1\n"))
        # One from before the list, and one from before the outside reader.
        for rules in ("", None):
            with self.subTest(rules=rules):
                self.assertFalse(self.reports_lost(1, rules))
                with self.assertRaisesRegex(AssertionError, "must report lost accounts"):
                    self.reports_lost(2, rules)

    def begin(self, ready, finished):
        """Begin at second `ready` with a writer whose first inventory ends at second `finished`."""
        clock = Clock(ready)

        def snapshot(*_):
            # The writer names every state it was in, the failed inventory at its start too.
            rows = [{"code": "scheduled_inventory_unavailable", "observedAt": (1_000 * MINUTE + ready) * 1_000}]
            if clock.now >= 1_000 * MINUTE + finished:
                rows.append({"code": "scheduled_inventory_available",
                             "observedAt": (1_000 * MINUTE + finished) * 1_000})
            return {"rows": rows}

        with patch.object(renewals, "time", clock), patch.object(observe, "writer_snapshot", snapshot), \
                patch.object(renewals, "counts", lambda _: (1, 1, 7, 3)):
            before, since = renewals.begin_pair(None, (0, 0, 0, 0), lambda: observe.inventories(None, None, 1))
        return before, since / 1_000 - 1_000 * MINUTE

    def test_the_count_waits_for_the_first_inventory(self):
        # Ready before second 35, just after it, late in the count's own window and after it.
        for ready, finished, begins in ((20, 36, 40), (36, 96, 100), (50, 96, 100), (58, 115, 160)):
            with self.subTest(ready=ready):
                before, since = self.begin(ready, finished)
                self.assertEqual(before, (0, 0, 7, 3, 1_000 + (finished - 35) // MINUTE))
                self.assertEqual(since, begins)

    def test_a_writer_without_an_inventory_ends_the_rehearsal(self):
        with self.assertRaisesRegex(TimeoutError, "finished no inventory"):
            self.begin(36, 10 * MINUTE)


if __name__ == "__main__":
    unittest.main()
