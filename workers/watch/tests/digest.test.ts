import assert from "node:assert/strict";

import { test } from "vitest";

import { closedWeek, serviceWeek } from "../src/digest.ts";

test("the local Monday schedule crosses both clock changes", () => {
  const zone = "Europe/Paris";
  for (const [date, hours] of [
    ["2026-03-30T07:00Z", 167],
    ["2026-10-26T08:00Z", 169],
  ] as const) {
    const now = Date.parse(date);
    assert.equal(closedWeek(now - 1, zone), undefined);
    const range = closedWeek(now, zone);
    assert.ok(range);
    assert.equal(range.to - range.from, hours * 3_600_000);
    assert.deepEqual(closedWeek(now + 86_400_000, zone), range);
  }
});

const compare = (busy: boolean) => {
  const summary = serviceWeek(["example", "missing"]);
  const route = {
    provider: "example",
    model: "private-marker",
    account: "slot-a",
    observedAt: 0,
    connected: true,
    healthy: !busy,
    streams: Number(busy),
    maxStreams: 1,
    billing: "quota" as const,
    windows: [],
  };
  summary.observe({ at: 0, regular: true, routes: [route] });
  summary.observe({
    at: 1,
    regular: false,
    routes: [{ ...route, connected: false }],
  });
  return summary.report(1);
};
test("only regular connection evidence contributes to weekly verdicts", () => {
  assert.deepEqual(compare(true), compare(false));
  assert.deepEqual(compare(true), [
    { provider: "example", coverage: "complete", disconnected: false },
    { provider: "missing", coverage: "unknown", disconnected: false },
  ]);
});
