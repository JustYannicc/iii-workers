import assert from "node:assert/strict";

import { test } from "vitest";

import { SAMPLE_NOW } from "../ui/fixtures/sample.ts";
import {
  enoughRows,
  missingFiveHourText,
  missingWeeklyText,
  uncountedText,
} from "../ui/src/pool/enough-accounts.ts";
import { account } from "./ui-enough-fixtures.ts";

const rowsOf = (kind: string, enabled = true) =>
  enoughRows(
    {
      accounts: [
        {
          ...account("xai-key"),
          available: enabled,
          enabled,
          kind,
          status: enabled ? "active" : "disabled",
        },
      ],
      providers: [],
    },
    { ok: true, value: { forecasts: [], to: SAMPLE_NOW, windows: [] } },
    undefined,
    SAMPLE_NOW
  );

test.each(["xai", "antigravity"])(
  "%s's row never waits for a limit reading, since none is ever read",
  (kind) => {
    const [row] = rowsOf(kind);
    assert.ok(row);
    assert.equal(missingWeeklyText(row), "Limits not tracked");
    assert.equal(missingFiveHourText(row), "—");
    assert.equal(row.verdict?.chip, "Not tracked");
    assert.doesNotMatch(row.verdict?.text ?? "", /Waiting|forecast starts/u);
    assert.match(
      row.verdict?.text ?? "",
      /Limits aren't tracked for this lab\./u
    );
  }
);

test("a lab that is turned off says that first", () => {
  const [row] = rowsOf("xai", false);
  assert.ok(row);
  assert.equal(missingWeeklyText(row), "It isn't serving");
});

test("a lab whose limits are read still says which reading is missing", () => {
  const [row] = rowsOf("codex");
  assert.ok(row);
  assert.equal(missingWeeklyText(row), "No weekly reading");
  assert.equal(missingFiveHourText(row), "no 5-hour window");
  assert.match(row.verdict?.text ?? "", /Waiting for limit readings/u);
});

test("a lab whose limits are not read still warns when its accounts are cooling down", () => {
  const [row] = enoughRows(
    {
      accounts: [
        {
          ...account("xai-key"),
          available: false,
          enabled: true,
          nextRetryAt: new Date(SAMPLE_NOW + 3_600_000).toISOString(),
          status: "active",
        },
      ],
      providers: [],
    },
    { ok: true, value: null },
    undefined,
    SAMPLE_NOW,
    false,
    false,
    { locale: "en-US", timeZone: "UTC" }
  );
  assert.equal(row?.verdict?.chip, "Running low");
  assert.equal(
    row.verdict.text,
    "1 of 1 account cooling down. First back 14.03.2026, 13:00."
  );
});

test("a gateway that has no forecast to give says so, not that one failed", () => {
  const [row] = enoughRows(
    { accounts: [account("claude-work")], providers: [] },
    { ok: true, value: null },
    undefined,
    SAMPLE_NOW
  );
  assert.equal(row?.verdict?.chip, "No forecast");
  assert.equal(row.verdict.title, "51% of the weekly limit left.");
  assert.equal(row.verdict.text, "");
});

test("without a forecast the row names an unread account, and an unreadable one hides the lab's share", () => {
  const read = account("claude-work");
  const rowWith = (limits: typeof read.limits) => {
    const [row] = enoughRows(
      { accounts: [read, { ...read, index: "other", limits }], providers: [] },
      { ok: true, value: null },
      undefined,
      SAMPLE_NOW
    );
    assert.ok(row);
    return row;
  };
  const unread = rowWith({ signals: {}, windows: [] });
  assert.equal(unread.verdict?.chip, "No forecast");
  assert.equal(uncountedText(unread), "1 has no weekly reading");
  const unreadable = rowWith({ signals: {}, status: "error", windows: [] });
  assert.equal(unreadable.verdict?.title, null);
  assert.match(unreadable.verdict.text, /1 account couldn't be read/u);
});
