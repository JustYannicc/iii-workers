"""Count the rehearsal's journal queries on a made-up clock, without a pool or a database."""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from managed.tests.release_linux import check, snapshot

observe, renewals, sampling = check.observe, check.renewals, check.sampling
MINUTE = 60


class Clock:
    """Seconds since a full minute, which only sleeping moves."""

    strftime = staticmethod(time.strftime)
    gmtime = staticmethod(time.gmtime)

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

    def begin(self, ready, ends, reading=True, takes=0):
        """Begin at second `ready`. `ends` has each inventory's end, in seconds, and the writer's word for it.
        Each look at the writer's report `takes` so many seconds."""
        clock = Clock(ready)

        def snapshot(*_):
            clock.sleep(takes)
            rows, current = {}, None
            for second, word in ends:
                if clock.now >= 1_000 * MINUTE + second:
                    row = rows.setdefault(word, {"code": "scheduled_inventory_" + word, "count": 0})
                    row["count"] += word != current
                    row["observedAt"], current = (1_000 * MINUTE + second) * 1_000, word
            return {"rows": list(rows.values())}

        look = Mock(side_effect=None if reading else AssertionError("no reading"))
        with patch.object(renewals, "time", clock), patch.object(observe, "writer_snapshot", snapshot), \
                patch.object(renewals, "counts", lambda _: (1, 1, 7, 3)), patch.object(renewals, "missed", set()), \
                contextlib.redirect_stdout(io.StringIO()):
            before, since = renewals.begin_pair(
                None, (0, 0, 0, 0), lambda: observe.inventories(None, None, 1), look)
        self.assertEqual(before[:-1], (0, 0, 7, 3))
        self.assertEqual(before[-1].good, since // 60_000)
        return look, since / 1_000 - 1_000 * MINUTE

    def test_the_count_waits_for_the_first_inventory(self):
        good = [(minute * MINUTE + 36, "available") for minute in range(5)]
        # Ready before second 35, just after it, late in the count's own window and after it.
        # The inventory at the writer's start fails while the proxy isn't up yet.
        for ready, begins in ((20, 40), (37, 100), (50, 100), (58, 100)):
            with self.subTest(ready=ready):
                ends = [(ready, "unavailable"), *(end for end in good if end[0] > ready)]
                look, since = self.begin(ready, ends)
                self.assertEqual(since, begins)
                look.assert_not_called()

    def test_a_healthy_pool_can_begin_at_any_moment(self):
        good = [(minute * MINUTE + 36, "available") for minute in range(-1, 5)]
        for takes in (0.03, 0.1, 0.5):
            for tenth in range(600):
                with self.subTest(takes=takes, ready=tenth / 10):
                    look, _ = self.begin(tenth / 10, good, takes=takes)
                    look.assert_not_called()

    def test_a_slow_inventory_puts_the_count_off(self):
        look, since = self.begin(10, [(11, "available"), (56, "available"), (96, "available")])
        self.assertEqual(since, 100)
        look.assert_not_called()
        # One that ends within the count's own window only moves its beginning.
        look, since = self.begin(10, [(11, "available"), (45, "available")])
        self.assertEqual(since, 45)
        look.assert_not_called()
        # And a pool that is always too slow says so.
        with self.assertRaisesRegex(TimeoutError, "in time to begin"):
            self.begin(10, [(11, "available"), *((minute * MINUTE + 56, "available") for minute in range(9))])

    def test_a_missed_inventory_right_before_the_count_is_not_overlooked(self):
        # Over at once, or only after the 21 seconds an inventory has.
        for end in (35, 56):
            with self.subTest(end=end):
                look, since = self.begin(10, [(11, "available"), (end, "unavailable"), (96, "available")])
                self.assertEqual(since, 100)
                start = 1_000 * 60_000 + 35_000
                look.assert_called_once_with(since=start, aged=True)
        with self.assertRaisesRegex(AssertionError, "no reading"):
            self.begin(10, [(11, "available"), (35, "skipped"), (96, "available")], reading=False)
        for word in ("skipped", "unavailable"):
            with self.subTest(word=word), self.assertRaisesRegex(AssertionError, "A second"):
                self.begin(10, [(11, "available"), (35, "skipped"), (95, word), (156, "available")])

    def test_a_writer_without_an_inventory_ends_the_rehearsal(self):
        with self.assertRaisesRegex(TimeoutError, "finished no inventory"):
            self.begin(36, [(10 * MINUTE, "available")])
        with self.assertRaisesRegex(AssertionError, "made no inventory"):
            self.begin(10, [(11, "available"), (96, "available")])

    def confirm(self, minutes, ticks=2, reports=None, reading=True, reporting=True):
        """Confirm after these minutes, each with an inventory that was good, skipped, unavailable or never made."""
        count, rows, current = {"available": 1}, {"available": 1_000}, "available"
        for slot, word in enumerate(minutes, 1_001):
            if word:
                count[word] = count.get(word, 0) + (word != current)
                rows[word], current = slot, word
        snapshot = {"rows": [{"code": "scheduled_inventory_" + word, "count": count[word],
                              "observedAt": slot * 60_000 + 36_000} for word, slot in rows.items()]}
        reports = minutes.count("available") if reports is None else reports
        before = (0, 0, 7, 3, observe.Inventories(1_000, None, 0, None))
        look = Mock(side_effect=None if reading else AssertionError("no reading"))
        with patch.object(observe, "writer_snapshot", lambda *_: snapshot), \
                patch.object(renewals, "counts", lambda _: (1, 1, 7 + ticks, 3 + reports)), \
                contextlib.redirect_stdout(io.StringIO()) as said:
            renewals.confirm(None, before, ticks, lambda: observe.inventories(None, None, 1), reporting, look)
        return look, said.getvalue()

    def test_every_inventory_was_good(self):
        with patch.object(renewals, "missed", set()):
            for minutes, ticks in ((["available"], 2), (["available"] * 2, 3), (["available"] * 2, 2)):
                look, said = self.confirm(minutes, ticks)
                look.assert_not_called()
                self.assertNotIn("missed", said)

    def test_one_missed_inventory_passes_and_is_named(self):
        for word in ("skipped", "unavailable"):
            for minutes, ticks in (([word], 2), (["available", word], 3)):
                for reporting in (True, False):
                    with self.subTest(minutes=minutes, reporting=reporting), patch.object(renewals, "missed", set()):
                        look, said = self.confirm(minutes, ticks, None if reporting else 0, reporting=reporting)
                        start = (1_000 + len(minutes)) * 60_000 + 35_000
                        look.assert_called_once_with(since=start, aged=True)
                        self.assertIn(f"::warning title=Scheduled inventory missed::The scheduled inventory of "
                                      f"16:{40 + len(minutes)}:35 UTC gave nothing ({word}).", said)
        # The longer count over the same minutes says it once.
        with patch.object(renewals, "missed", set()):
            self.confirm(["skipped"])
            look, said = self.confirm(["skipped", "available"], 3)
            look.assert_not_called()
            self.assertNotIn("::warning", said)

    def test_a_missed_inventory_is_named_when_the_writer_was_at_that_word_before(self):
        # The one at the writer's start was good and spanned second 35, so that slot was skipped too.
        state = observe.Inventories(1_000, 1_000, 1, "skipped")
        look = Mock()
        with patch.object(renewals, "missed", set()), patch.object(renewals, "counts", lambda _: (1, 1, 9, 3)), \
                contextlib.redirect_stdout(io.StringIO()) as said:
            renewals.confirm(None, (0, 0, 7, 3, state), 2, lambda: state._replace(missed=1_001), True, look)
        look.assert_called_once()
        self.assertIn("::warning", said.getvalue())

    def test_the_reading_of_an_account_on_hold_from_the_start_is_left_out(self):
        now = time.time_ns() // 1_000_000

        def reply(status, observed):
            healthy = status == "connected"
            return json.dumps({
                "inventory": [{"account": "a1", "connected": True, "healthy": True, "windows": [1, 2]},
                              {"account": "a2", "connected": healthy, "healthy": healthy, "windows": [1, 2] * healthy}],
                "capabilities": [{"account": "a1", "status": "connected", "observedAt": observed},
                                 {"account": "a2", "status": status, "observedAt": now}]}).encode()

        with tempfile.NamedTemporaryFile("w") as key, patch.object(snapshot.socket, "socket"), \
                patch.dict(snapshot.os.environ, POOL_PROXY_SOCKET="unused", POOL_PROXY_KEY_FILE=key.name), \
                patch.object(snapshot.http.client, "HTTPConnection") as client:
            response = client.return_value.getresponse.return_value
            response.status = 200
            for status, observed, expected, found in (
                    ("connected", now, "complete", True), ("unavailable", now, "complete", False),
                    ("unavailable", now, "held", True), ("unavailable", now - 60_000, "held", False)):
                with self.subTest(status=status, observed=observed - now, expected=expected):
                    response.read.return_value = reply(status, observed)
                    self.assertIs(snapshot.published(expected, now - 20_000, now), found)

    def test_the_reading_after_a_missed_inventory_may_wait_until_the_last_one_is_old(self):
        # The proxy's own reader reads 75 seconds after the last reading, wherever that was. The slot is second 35.
        slot = (1_000 * MINUTE + 35) * 1_000
        for last, reads, held, passes in (
                (-60, 15, False, True),  # after an ordinary inventory
                (-47, 28, False, True),  # after the one at the pool's start
                (-28, 32, False, True),  # after a reading of its own, which it repeats each minute
                (-60, 21, False, False), (-60, None, False, False), (-47, 34, False, False),
                (-60, 15, True, True), (-60, None, True, False)):
            clock = Clock(38)

            def reply():
                newest = slot + (reads if reads is not None and clock.time() * 1_000 >= slot + reads * 1_000 else last) * 1_000
                return {"inventory": [{"account": "a1", "connected": True, "healthy": True, "windows": [1, 2]},
                                      {"account": "a2", "connected": not held, "healthy": not held,
                                       "windows": [] if held else [1, 2]}],
                        "capabilities": [{"account": "a1", "status": "connected", "observedAt": newest},
                                         {"account": "a2", "status": "unavailable" if held else "connected",
                                          "observedAt": slot - 170_000 if held else newest}]}

            command = ["-", "held" if held else "complete", str(slot), "0", "aged"]
            with self.subTest(last=last, reads=reads, held=held), patch.object(snapshot, "time", clock), \
                    patch.object(snapshot, "fetch", reply), patch.object(snapshot.sys, "argv", command), \
                    contextlib.redirect_stdout(io.StringIO()), \
                    contextlib.nullcontext() if passes else self.assertRaises(AssertionError):
                snapshot.main()

    def after_partial(self, second, takes, ends, missed=(), fails=False):
        """Wait from this second for a complete reading that takes so long. `ends` are the inventories, as in `begin`,
        with the writer's reason for the last one missed."""
        clock = Clock(second)

        def report(*_):
            rows, reason = {}, None
            for end, word, why in ends:
                if clock.now >= 1_000 * MINUTE + end:
                    rows[word] = {"code": "scheduled_inventory_" + word, "count": 1,
                                  "observedAt": (1_000 * MINUTE + end) * 1_000}
                    reason = {"reason": why} if why else reason
            return {"rows": list(rows.values()), "missedInventory": reason}

        def wait(container, expected, *, after_partial):
            self.assertEqual((container, expected, after_partial), ("pools", "complete", True))
            clock.sleep(takes)
            if fails:
                raise RuntimeError("no complete reading")

        counted = {1_000 + slot for slot in missed}
        with patch.object(sampling, "time", clock), patch.object(renewals, "time", clock), \
                patch.object(sampling, "observations", wait), patch.object(observe, "writer_snapshot", report), \
                patch.object(renewals, "missed", counted), contextlib.redirect_stdout(io.StringIO()) as said:
            try:
                sampling.complete_after_partial("pools", lambda: observe.inventories(None, None, 1))
            finally:
                self.said = said.getvalue()
        return counted

    def test_a_good_inventory_ends_the_wait_after_a_partial_reading(self):
        # Its word can come a moment after the reading itself.
        for word_at in (35.2, 37, 55):
            with self.subTest(word_at=word_at):
                self.assertEqual(self.after_partial(10, 25.5, [(1, "available", None), (word_at, "available", None)]), set())
                self.assertNotIn("::warning", self.said)

    def test_the_wait_may_begin_before_the_writer_has_finished_any_inventory(self):
        self.assertEqual(self.after_partial(10, 25.1, [(36, "available", None)]), set())
        self.assertNotIn("::warning", self.said)

    def test_a_wait_that_begins_or_ends_at_second_35_includes_that_inventory(self):
        ends = [(1, "available", None), (35.1, "skipped", "lease")]
        for second, takes in ((35, 50), (10, 25)):
            with self.subTest(second=second):
                self.assertEqual(self.after_partial(second, takes, ends), {1_000})

    def test_an_inventory_missed_during_that_wait_is_named_with_its_reason(self):
        for word, why, named in (("skipped", "lease", "skipped, lease"), ("unavailable", None, "unavailable")):
            # The next one brings the reading, or the proxy's own reader after its pause.
            for ends, takes in (([(95.2, "available", None)], 85.5), ([], 55)):
                with self.subTest(word=word, takes=takes):
                    ends = [(1, "available", None), (35.1, word, why), *ends]
                    self.assertEqual(self.after_partial(10, takes, ends), {1_000})
                    self.assertIn(f"The scheduled inventory of 16:40:35 UTC gave nothing ({named}).", self.said)
        # Also when the reading never comes.
        with self.assertRaisesRegex(RuntimeError, "no complete reading"):
            self.after_partial(37, 60, [(1, "available", None), (95.1, "skipped", "lease")], fails=True)
        self.assertIn("16:41:35 UTC gave nothing (skipped, lease)", self.said)

    def test_an_inventory_outside_that_wait_is_not_counted(self):
        ends = [(1, "available", None), (35.1, "skipped", "lease")]
        # The wait began just after second 35, or ended just before it.
        self.assertEqual(self.after_partial(36, 50, ends), set())
        self.assertNotIn("::warning", self.said)
        self.assertEqual(self.after_partial(10, 24, ends), set())
        self.assertNotIn("::warning", self.said)
        self.assertEqual(self.after_partial(36, 59.5, [*ends, (95.2, "available", None)]), set())
        self.assertNotIn("::warning", self.said)

    def test_a_second_inventory_missed_around_that_wait_fails(self):
        both = [(1, "available", None), (35.1, "skipped", "lease"), (95.1, "skipped", "lease")]
        with self.assertRaisesRegex(AssertionError, "A second"):
            self.after_partial(10, 110, both)
        self.assertIn("16:40:35 UTC gave nothing (reason no longer known)", self.said)
        self.assertIn("16:41:35 UTC gave nothing (skipped, lease)", self.said)
        # Three fit into the wait. The first was good, but had asked before the answer was complete.
        with self.assertRaisesRegex(AssertionError, "A second"):
            self.after_partial(30, 130, [(35.1, "available", None), (95.1, "skipped", None), (155.1, "skipped", None)])
        # Or one from another part of the rehearsal.
        with self.assertRaisesRegex(AssertionError, "A second"):
            self.after_partial(10, 55, both[:2], missed=[-9])
        with self.assertRaisesRegex(AssertionError, "made no inventory"):
            self.after_partial(10, 55, both[:1])

    def test_only_the_wait_after_a_partial_reading_outlasts_the_pause(self):
        for options, mode, limit in (({}, "wait", 105), ({"once": True}, "once", 105), ({"aged": True}, "aged", 105),
                                     ({"after_partial": True}, "after-partial", 160)):
            with self.subTest(mode=mode), patch.object(sampling.subprocess, "run") as run:
                run.return_value.stdout = b"Snapshot verified\n"
                sampling.observations("pools", "complete", **options)
                self.assertEqual((run.call_args.args[0][-1], run.call_args.kwargs["timeout"]), (mode, limit))
        for mode, comes, passes in (("after-partial", 121, True), ("after-partial", 151, False),
                                    ("wait", 94, True), ("wait", 96, False)):
            clock = Clock(0)
            with self.subTest(mode=mode, comes=comes), patch.object(snapshot, "time", clock), \
                    patch.object(snapshot, "published", lambda *_: clock.now >= 1_000 * MINUTE + comes), \
                    patch.object(snapshot.sys, "argv", ["-", "complete", "0", "0", mode]), \
                    contextlib.redirect_stdout(io.StringIO()), \
                    contextlib.nullcontext() if passes else self.assertRaises(AssertionError):
                snapshot.main()

    def test_a_second_missed_inventory_fails(self):
        for first, second in ((["skipped"], ["skipped", "skipped"]), (["skipped"], ["skipped", "unavailable"]),
                              (["skipped"], ["available", "skipped"])):
            for reporting in (True, False):
                with self.subTest(second=second, reporting=reporting), patch.object(renewals, "missed", set()):
                    self.confirm(first, reports=None if reporting else 0, reporting=reporting)
                    with self.assertRaises(AssertionError):
                        self.confirm(second, 3, None if reporting else 0, reporting=reporting)

    def test_two_missed_in_a_row_fail_without_the_report_to_compare(self):
        with patch.object(renewals, "missed", set()), self.assertRaisesRegex(AssertionError, "more than once"):
            self.confirm(["unavailable", "unavailable"], 3, 0, reporting=False)

    def test_a_missed_inventory_without_a_reading_fails(self):
        with patch.object(renewals, "missed", set()), self.assertRaisesRegex(AssertionError, "no reading"):
            self.confirm(["skipped"], reading=False)
        # Nor may one hide behind a good one, where nobody can look any more.
        with patch.object(renewals, "missed", set()), self.assertRaisesRegex(AssertionError, "went unchecked"):
            self.confirm(["skipped", "available"], 3)

    def test_a_writer_that_makes_no_inventory_fails(self):
        for minutes, ticks in (([None], 2), (["available", None], 3), (["skipped", None], 3)):
            with self.subTest(minutes=minutes), patch.object(renewals, "missed", set()), \
                    self.assertRaises(AssertionError):
                self.confirm(minutes, ticks)

    def test_the_report_is_asked_for_once_with_each_good_inventory(self):
        for minutes, reports in ((["available"], 0), (["available"], 2), (["skipped"], 1)):
            with self.subTest(minutes=minutes), patch.object(renewals, "missed", set()), \
                    self.assertRaises(AssertionError):
                self.confirm(minutes, reports=reports)


if __name__ == "__main__":
    unittest.main()
