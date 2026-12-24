import assert from "node:assert/strict";

import { test } from "vitest";

import { SAMPLE_NOW } from "../ui/fixtures/sample.ts";
import {
  enoughRows,
  missingFiveHourText,
  missingWeeklyText,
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
    assert.equal(row.verdict?.chip, "Unavailable");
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
