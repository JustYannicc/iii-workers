import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import filePath from "node:path";

import { Effect } from "effect";
import { test } from "vitest";

import {
  alerts,
  heartbeat,
  pausedRecoveries,
  timeAlerts,
} from "../src/alarms.ts";
import type { Status } from "../src/report.ts";

const status: Status = {
  asOf: 1000,
  incidents: [],
  providers: [
    {
      provider: "alpha",
      state: "exhausted",
      paid: 1,
      healthy: 0,
      deficit: 10,
      unit: "tokens",
      exhaustionAt: 1000,
      nextResetAt: 5000,
    },
  ],
};
test("the alarm channel receives only flags and an independent heartbeat", async () => {
  const folder = await mkdtemp(filePath.join(tmpdir(), "watch-"));
  try {
    const path = filePath.join(folder, "health");
    const flags = { checkedAt: 1234, healthy: false, deliveryFailed: true };
    const extra = { ...flags, private: "canary" };
    await Effect.runPromise(heartbeat(path, extra));
    assert.deepEqual(JSON.parse(await readFile(path, "utf-8")), flags);
    const file = await stat(path);
    assert.equal(file.mode % 64, 0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("an expansion estimate cannot trigger a budget alert", () => {
  const stage = {
    headcount: 1,
    providers: [],
    annualUsd: 10,
    incrementalMonthlyUsd: 0,
    monthEndUsd: 1,
  };
  const actual = alerts({
    status,
    breaches: new Set(),
    annualLimit: 20,
    failures: new Map(),
    missing: false,
    projection: {
      asOf: 1000,
      enrolled: 1,
      stages: [stage, { ...stage, annualUsd: 200 }],
    },
  });
  assert.deepEqual(
    actual.map((row) => [row.kind, row.severity]),
    [["capacity", "critical"]]
  );
});

test("only a verdict for the observed provider advances failure recovery", () => {
  const evidence = {
    status,
    breaches: new Set<string>(),
    annualLimit: null,
    missing: false,
    projection: { asOf: null, enrolled: null, stages: [] },
  };
  for (const failures of [
    null,
    new Map<string, boolean>(),
    new Map([["other", false]]),
  ]) {
    assert.equal(
      pausedRecoveries({ ...evidence, failures })
        .get("alpha")
        ?.has("failures"),
      true
    );
  }
  assert.equal(
    pausedRecoveries({ ...evidence, failures: new Map([["alpha", false]]) })
      .get("alpha")
      ?.has("failures"),
    false
  );
});

test("elapsed time can raise stale readings without replaying other warnings", () => {
  const signals = alerts({
    status: {
      ...status,
      providers: [
        ...status.providers,
        ...status.providers.map((row) => ({
          ...row,
          provider: "beta",
          state: "stale" as const,
        })),
      ],
    },
    breaches: new Set(),
    annualLimit: null,
    failures: new Map([["beta", true]]),
    missing: true,
    projection: { asOf: null, enrolled: null, stages: [] },
  });
  assert.deepEqual(
    timeAlerts(signals).map(({ provider, kind, state }) => [
      provider,
      kind,
      state,
    ]),
    [
      ["pool", "heartbeat", undefined],
      ["beta", "unknown", "unknown"],
      ["beta", "readings", undefined],
    ]
  );
});

test("inventory and capacity alerts omit sample times and usage estimates", () => {
  const signals = alerts({
    status,
    breaches: new Set(),
    annualLimit: null,
    failures: null,
    missing: true,
    projection: { asOf: null, enrolled: null, stages: [] },
  });
  assert.deepEqual(
    signals.map((row) => row.details),
    ["No recent provider inventory.", "Capacity needs attention."]
  );
});

test("the private heartbeat carries both planning notes within the reader limit", async () => {
  const folder = await mkdtemp(filePath.join(tmpdir(), "watch-"));
  try {
    const path = filePath.join(folder, "health");
    const flags = {
      checkedAt: 1_800_000_000_000,
      healthy: false,
      deliveryFailed: true,
      planningWarning:
        "Planning this pool took 23 s of Watch’s 25 s budget on this machine. Gauges and forecasts may time out. Give Watch more CPU or reduce the number of accounts. At this size, the pool’s history may stop fitting in Watch. Reduce accounts or quota windows.",
    };
    await Effect.runPromise(heartbeat(path, flags));
    const contents = await readFile(path);
    assert.ok(contents.length < 1024);
    assert.deepEqual(JSON.parse(contents.toString()), flags);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
