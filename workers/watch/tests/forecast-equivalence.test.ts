import assert from "node:assert/strict";

import { Schema, Struct } from "effect";
import { test } from "vitest";

import { openCapture } from "../src/capture-format.ts";
import { decodeCapture, encodeCapture } from "../src/capture-layout.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { week } from "../src/claude-inventory.ts";
import { RecordedMinute } from "../src/contracts.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { alarmEvidence } from "../src/monitor-plan.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import { ranks } from "../src/reading-order.ts";
import { minute, route, start } from "./claude-data.ts";

// Keep the original element-by-element decoder as an independent reference.
const full = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      ...Struct.omit(RecordedMinute.fields, ["routes"]),
      v: Schema.Literal(2),
      layout: Schema.String,
      routes: Schema.Array(
        Schema.Struct({
          observedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        })
      ),
      values: Schema.Array(Schema.Finite),
    })
  )
);

const now = start + 4 * week;
const histories = () => {
  const reference: LayoutCache = new Map();
  const compact: LayoutCache = new Map();
  const before = [];
  const after = [];
  for (let at = start; at <= now; at += minute) {
    const i = (at - start) / minute;
    const elapsed = i % (week / minute);
    const spent = Math.floor(elapsed / 2);
    const amounts = [
      8 * (i % 300),
      spent,
      spent,
      Math.floor(elapsed * 0.75),
      Math.floor(elapsed / 3),
      0,
    ];
    const routes = ["opus", "sonnet"].map((model) =>
      route(at, amounts, "a", model)
    );
    const text = encodeCapture({ at, regular: true, routes });
    const order = ranks(routes);
    const options = { onExcessProperty: "error" } as const;
    const decoded = decodeCapture(text, options);
    assert.ok("v" in decoded);
    before.push(openCapture(full(text, options), order, reference));
    after.push(openCapture(decoded, order, compact));
  }
  return { before, after };
};

const answers = (history: Evidence["history"], enrolled: number) => {
  const evidence: Evidence = {
    now,
    history,
    roster: {
      since: start,
      intervals: [{ team: "team", from: start, to: null, enrolled }],
    },
    policy: {
      zone: "UTC",
      weekStartsOn: 1,
      annualLimit: null,
      failureRate: 0.05,
      otherMonthlyUsd: 0,
      reserve: 0.2,
      prices: [
        {
          provider: "claude",
          priceAsOf: now,
          monthlyUsdPerAccount: 25,
          fixedMonthlyUsd: 0,
          equivalentAccount: "a",
        },
      ],
    },
    counters: Array.from({ length: (now - start) / (15 * minute) }, (_, i) => ({
      bucket: start + i * 15 * minute,
      provider: "",
      requests: 0,
      failures: 0,
      blocked: 0,
      throttles: 0,
    })),
  };
  const gauges = gaugeView(prepareCapacity(evidence, [], true));
  assert.equal(gauges.providers[0]?.state, "ready");
  const { request, verify } = prepareCapacity(evidence, [], false);
  const projection = projectCapacity(request, verify);
  assert.equal(projection.stages[0]?.providers[0]?.quality, "ready");
  const breaches = new Set<string>();
  if (growthBreach(request, "claude", verify)?.breach === true) {
    breaches.add("claude");
  }
  const monitor = alarmEvidence(projection, breaches, 200);
  const forecasts = [[], [8], [12], [16], [20], [30], [8, 12]].map(
    (teamSizes) => projectCapacity({ ...request, teamSizes }, verify)
  );
  return [gauges, monitor, ...forecasts];
};

const { before, after } = histories();
for (const enrolled of [8, 12, 20]) {
  test(`compact and full validation give nine identical complete replies with ${enrolled} enrolled`, () => {
    const expected = answers(before, enrolled);
    assert.equal(expected.length, 9);
    assert.deepEqual(answers(after, enrolled), expected);
  });
}
