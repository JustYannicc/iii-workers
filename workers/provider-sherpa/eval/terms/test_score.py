"""Checks that need neither models nor third-party packages."""

import unittest
from collections import Counter

from corpus import LONG, TERMS, cases
from score import passes, report, rest_errors, score


class Scoring(unittest.TestCase):
    def test_design_and_perfect_reading(self):
        rows = list(cases())
        self.assertEqual(len(rows), 80)
        self.assertEqual(set(Counter((r["language"], r["sid"], bool(r["target"])) for r in rows).values()), {10})
        self.assertEqual(len(set(LONG)), 100)
        self.assertEqual({r["target"] for r in rows if r["target"]}, set(TERMS))
        texts = [r["text"] for r in rows]
        result = score(rows, texts, texts)
        self.assertEqual((result["projects"], result["skills"]), (32, 8))
        self.assertEqual((result["invented"], result["changed"], result["wer"]), (0, 0, 0))

    def test_case_boundaries_and_controls(self):
        rows = list(cases())
        plain = [r["text"] for r in rows]
        texts = plain.copy()
        texts[0] = texts[0].lower()
        texts[1] = "Visit harbor."
        texts[3] = "A harbormaster."
        texts[5] = texts[5].rstrip(".")
        result = score(rows, texts, plain)
        self.assertEqual((result["right"], result["invented"], result["changed"]), (39, 1, 3))
        row = dict(text="Open Brisk Thimble again.", target="Brisk Thimble")
        self.assertEqual(rest_errors(row, "Open this again."), (0, 2))
        self.assertEqual(rest_errors(row, "Close Brisk Thimble."), (2, 2))

    def test_thresholds_and_summary(self):
        plain = dict(right=20, seconds_per_minute=3)
        result = dict(right=24, changed=1, seconds_per_minute=6)
        self.assertTrue(passes(result, plain))
        for fail in [dict(right=23), dict(changed=2), dict(seconds_per_minute=6.01)]:
            self.assertFalse(passes(result | fail, plain))
        rows = list(cases())
        good = [r["text"] for r in rows]
        bad = ["" if r["target"] else r["text"] for r in rows]
        stats = dict(cold=2, peak_mib=900, seconds_per_minute=5, switch_seconds=2, switch_peak_mib=910)
        results = [dict(stats, count=n, texts=bad if n == 0 else good) for n in (0, 18, 100)]
        self.assertEqual(report(rows, results).splitlines()[-1], "PASS")
        results[-1]["texts"] = bad
        self.assertEqual(report(rows, results).splitlines()[-1], "FAIL")


if __name__ == "__main__":
    unittest.main()
