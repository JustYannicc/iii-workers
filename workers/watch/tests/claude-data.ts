import assert from "node:assert/strict";

import { openCapture } from "../src/capture-format.ts";
import { decodeCapture, encodeCapture } from "../src/capture-layout.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { inventory, limit, session, week } from "../src/claude-inventory.ts";
import { measureUsage } from "../src/claude-usage.ts";
import type { ClaudeWindow, RecordedMinute } from "../src/contracts.ts";
import { ranks } from "../src/reading-order.ts";

export const minute = 60_000;
export const start = Date.parse("2026-11-02T00:00:00Z");
export const names: readonly (typeof ClaudeWindow.Type)[] = [
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
  "seven_day_fable",
];
export type Route = (typeof RecordedMinute.Type)["routes"][number];
export const route = (
  at: number,
  used: readonly number[],
  account = "a",
  model = "opus",
  origin = start
): Route => ({
  provider: "claude",
  account,
  model,
  observedAt: at,
  maxStreams: 1,
  streams: 0,
  billing: "quota",
  healthy: true,
  connected: true,
  windows: names.slice(0, used.length).map((claudeWindow, i) => {
    const periodMs = i ? week : session;
    return {
      bucket: `${account}-${claudeWindow}`,
      claudeWindow,
      cadence: "fixed",
      kind: "quota",
      limit,
      remaining: limit - (used[i] ?? 0),
      reserved: 0,
      observedAt: at,
      periodMs,
      resetAt: at + periodMs - ((at - origin) % periodMs),
      shared: false,
      unit: "basis_points",
    };
  }),
});
export const sample = (
  at: number,
  routes: readonly Route[],
  cache?: LayoutCache
) => {
  const raw = decodeCapture(encodeCapture({ at, regular: true, routes }));
  assert.ok("v" in raw);
  return openCapture(raw, ranks(routes), cache);
};
export const minutes = (
  count: number,
  rows: (at: number, i: number) => readonly Route[]
) => {
  const cache: LayoutCache = new Map();
  const history = Array.from({ length: count }, (_, i) => {
    const at = start + i * minute;
    return sample(at, rows(at, i), cache);
  });
  const [first] = history;
  assert.ok(first);
  const inspect = inventory(first);
  assert.ok(!("reason" in inspect));
  const frames = history.map((r) => {
    const frame = inspect(r, 1);
    assert.ok(!("reason" in frame));
    return frame;
  });
  return measureUsage(
    frames,
    // These short selector fixtures end at the last observed balance.
    [{ from: start, to: start + (count - 1) * minute + 1 }],
    () => 1
  );
};
