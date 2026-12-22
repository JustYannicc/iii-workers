import assert from "node:assert/strict";

import { test } from "vitest";

import { claudeWindowApplies } from "../src/routing/claude-fallback.ts";

const windows = [
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
  "seven_day_fable",
] as const;

// Each bit says whether the corresponding reported window binds this ID.
test.each([
  ["claude-opus-4-20250514", "1110110"],
  ["claude-opus-4-1-20250805", "1110110"],
  ["claude-opus-4-5-20251101", "1110110"],
  ["claude-opus-4-6", "1110110"],
  ["claude-opus-4-7", "1110110"],
  ["claude-opus-4-8", "1110110"],
  ["claude-opus-5", "1110110"],
  ["claude-opus-5-5", "1110110"],
  ["claude-3-7-sonnet-20250219", "1101110"],
  ["claude-sonnet-4-20250514", "1101110"],
  ["claude-sonnet-4-5-20250929", "1101110"],
  ["claude-sonnet-4-6", "1101110"],
  ["claude-sonnet-5", "1101110"],
  ["claude-sonnet-5-5", "1101110"],
  ["claude-3-5-haiku-20241022", "1100110"],
  ["claude-haiku-4-5-20251001", "1100110"],
  ["claude-haiku-5-5", "1100110"],
  ["claude-fable-5", "1100111"],
  ["claude-fable-5-1", "1100111"],
  ["claude-fable-5-2", "1100111"],
  ["opus", "1111111"],
  ["sonnet", "1111111"],
  ["claude-sonnet-4-5", "1111111"],
  ["CLAUDE-OPUS-5-5", "1111111"],
  ["claude-opus-5-5-high", "1111111"],
  ["claude-sonnet-5.5", "1111111"],
  ["claude-fable-5-3", "1111111"],
  ["claude-haiku-5-5-20261201", "1111111"],
  ["claude-sonnet-5-opus", "1111111"],
  ["placeholder", "1111111"],
] as const)("%s keeps exactly the applicable limits", (model, mask) => {
  const actual = windows.map((name) =>
    Number(claudeWindowApplies(model, name))
  );
  assert.equal(actual.join(""), mask);
});
