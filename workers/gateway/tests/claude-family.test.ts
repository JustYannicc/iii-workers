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
] as const;

// Each bit says whether the corresponding reported window binds this ID.
test.each([
  ["claude-opus-4-20250514", "111011"],
  ["claude-opus-4-1-20250805", "111011"],
  ["claude-opus-4-5-20251101", "111011"],
  ["claude-opus-4-6", "111011"],
  ["claude-opus-4-7", "111011"],
  ["claude-opus-4-8", "111011"],
  ["claude-opus-5", "111011"],
  ["claude-opus-5-5", "111011"],
  ["claude-3-7-sonnet-20250219", "110111"],
  ["claude-sonnet-4-20250514", "110111"],
  ["claude-sonnet-4-5-20250929", "110111"],
  ["claude-sonnet-4-6", "110111"],
  ["claude-sonnet-5", "110111"],
  ["claude-sonnet-5-5", "110111"],
  ["claude-3-5-haiku-20241022", "110011"],
  ["claude-haiku-4-5-20251001", "110011"],
  ["claude-haiku-5-5", "110011"],
  ["claude-fable-5", "110011"],
  ["claude-fable-5-1", "110011"],
  ["claude-fable-5-2", "110011"],
  ["opus", "111111"],
  ["sonnet", "111111"],
  ["claude-sonnet-4-5", "111111"],
  ["CLAUDE-OPUS-5-5", "111111"],
  ["claude-opus-5-5-high", "111111"],
  ["claude-sonnet-5.5", "111111"],
  ["claude-fable-5-3", "111111"],
  ["claude-haiku-5-5-20261201", "111111"],
  ["claude-sonnet-5-opus", "111111"],
  ["placeholder", "111111"],
] as const)("%s keeps exactly the applicable limits", (model, mask) => {
  const actual = windows.map((name) =>
    Number(claudeWindowApplies(model, name))
  );
  assert.equal(actual.join(""), mask);
});
