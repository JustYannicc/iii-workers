// How the page reads limit windows and words them.
import assert from "node:assert/strict";

import { test } from "vitest";

import { SAMPLE_NOW, sampleList } from "../ui/fixtures/sample.ts";
import {
  agoText,
  labName,
  leftText,
  percentText,
  planName,
  providerName,
  whenText,
} from "../ui/src/format.ts";
import {
  isHeld,
  isUsedUp,
  leftShare,
  meterLevel,
  poolWindows,
  readAgeText,
  windowKind,
  windowLabel,
} from "../ui/src/limits.ts";

test("a window's kind comes from Claude's name or Codex's minutes", () => {
  assert.equal(windowKind({ name: "7d" }), "weekly");
  assert.equal(windowKind({ name: "5h" }), "five-hour");
  assert.equal(
    windowKind({ name: "primary", windowMinutes: 300 }),
    "five-hour"
  );
  assert.equal(
    windowKind({ name: "secondary", windowMinutes: 10_080 }),
    "weekly"
  );
  assert.equal(windowKind({ name: "primary" }), "other");
  assert.equal(windowKind({ name: "7d_oi" }), "other");
  // A named additional Codex limit is one model's, even when it is a week long.
  assert.equal(
    windowKind({ name: "codex_spark", windowMinutes: 10_080 }),
    "other"
  );
});

test("window labels say the length, and which model a scoped one is for", () => {
  assert.equal(windowLabel({ name: "7d" }), "Weekly");
  assert.equal(windowLabel({ name: "primary", windowMinutes: 300 }), "5-hour");
  assert.equal(windowLabel({ name: "7d_oi" }), "Weekly (oi)");
  assert.equal(
    windowLabel({ name: "secondary", windowMinutes: 1440 }),
    "Daily"
  );
  assert.equal(windowLabel({ name: "codex_spark" }), "codex_spark");
});

test("what is left comes from left, else used, else the limit flag", () => {
  assert.equal(leftShare({ leftPercent: 40, name: "7d" }), 0.4);
  assert.equal(leftShare({ name: "7d", usedPercent: 85 }), 0.15);
  assert.equal(leftShare({ limitReached: true, name: "7d" }), 0);
  assert.equal(leftShare({ name: "7d" }), null);
  assert.equal(leftShare({ leftPercent: 140, name: "7d" }), 1);
  assert.equal(
    isUsedUp({ leftPercent: 3, name: "7d", status: "rejected" }),
    false,
    "a refusal with figures left is not used up"
  );
  assert.equal(isUsedUp({ name: "7d", status: "rejected" }), true);
  assert.equal(isUsedUp({ leftPercent: 3, name: "7d" }), false);
});

test("the meter is green from 70%, amber from 30%, red below", () => {
  assert.equal(meterLevel(0.7), "ok");
  assert.equal(meterLevel(0.69), "warn");
  assert.equal(meterLevel(0.3), "warn");
  assert.equal(meterLevel(0.29), "alert");
});

test("times, ages, shares, plans and names read the way the page writes them", () => {
  assert.equal(
    whenText("2026-03-16T08:00:00Z", { locale: "en-GB", timeZone: "UTC" }),
    "Mon 08:00"
  );
  assert.equal(
    whenText("2026-03-16T08:00:00Z", {
      locale: "en-GB",
      timeZone: "Asia/Tokyo",
    }),
    "Mon 17:00"
  );
  const now = Date.parse("2026-03-14T12:00:00Z");
  assert.equal(agoText(now - 20_000, now), "just now");
  assert.equal(agoText(now - 5 * 60_000, now), "5 min ago");
  assert.equal(agoText(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(agoText(now - 2 * 86_400_000, now), "2 days ago");
  assert.equal(percentText(0.635), "64%");
  assert.equal(planName("default_claude_max_20x"), "Max 20x");
  assert.equal(planName("pro"), "Pro");
  assert.equal(labName("codex"), "OpenAI");
  assert.equal(labName("kimi"), "Kimi");
  assert.equal(providerName("xai"), "xAI");
});

test("a refused window without figures counts as nothing left, not as unread", () => {
  assert.equal(leftShare({ name: "7d", status: "rejected" }), 0);
  const [first] = sampleList.accounts;
  assert.ok(first);
  const refused = {
    ...first,
    limits: { signals: {}, windows: [{ name: "7d", status: "rejected" }] },
  };
  const pooled = poolWindows([refused], "weekly", SAMPLE_NOW);
  assert.equal(pooled?.of, 1);
  assert.equal(pooled?.usedUp, 1);
  assert.equal(pooled?.left, 0);
});

test("a reading holds until its reset, and never longer than its window lasts", () => {
  const hour = 3_600_000;
  const read = (hours: number) =>
    new Date(SAMPLE_NOW - hours * hour).toISOString();
  const later = new Date(SAMPLE_NOW + hour).toISOString();
  const five = { leftPercent: 40, name: "5h", resetsAt: later };
  assert.equal(isHeld(five, SAMPLE_NOW, read(4.99)), true);
  assert.equal(isHeld(five, SAMPLE_NOW, read(5)), false);
  assert.equal(isHeld(five, SAMPLE_NOW), true);
  assert.equal(isHeld(five, SAMPLE_NOW, "no date"), true);
  assert.equal(isHeld({ name: "5h" }, SAMPLE_NOW, read(26)), false);
  const primary = { name: "primary", resetsAt: later, windowMinutes: 10_080 };
  assert.equal(isHeld(primary, SAMPLE_NOW, read(26)), true);
  assert.equal(isHeld(primary, SAMPLE_NOW, read(169)), false);
  assert.equal(isHeld({ name: "extra" }, SAMPLE_NOW, read(900)), true);
  assert.equal(
    isHeld({ ...five, resetsAt: read(0.1) }, SAMPLE_NOW, read(1)),
    false
  );
});

test("what is left is rounded down, also where a sum is a hair off", () => {
  assert.equal(leftText(39.5), "39%");
  assert.equal(leftText(((0.58 + 0.21) / 2) * 100), "39%");
  assert.equal(leftText(39.999999999999), "40%");
  assert.equal(leftText(99.6), "99%");
  assert.equal(leftText(0.2), "<1%");
  assert.equal(leftText(0), "0%");
});

test("a reading says its age once it is an hour old", () => {
  const now = SAMPLE_NOW;
  assert.equal(readAgeText(null, now), null);
  assert.equal(readAgeText(now - 59 * 60_000, now), null);
  assert.equal(readAgeText(now - 2 * 3_600_000, now), "read 2h ago");
  assert.equal(
    readAgeText(now - (26 * 3_600_000 + 5 * 60_000), now),
    "read 1d 2h ago"
  );
});
