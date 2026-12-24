import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { status } from "../src/contracts.ts";
import { statusLive } from "../src/status.ts";

type Fixture = {
  readonly packages: readonly unknown[];
  readonly checkedAt?: string;
  readonly message?: string;
  readonly internal?: string;
} | null;
const read = async (
  value: Fixture,
  onEvent: (event: WideEvent) => void = () => {}
) =>
  await Effect.runPromise(
    Effect.gen(function* checkReport() {
      yield* call(stateSet, { key: "packages", scope: "iii-update", value });
      return yield* call(status, {});
    }).pipe(
      Effect.provide(
        serve(statusLive).pipe(
          Layer.provideMerge(testLayer({ name: "package-updates", onEvent }))
        )
      )
    )
  );

test("a missing or malformed report cannot look current", async () => {
  assert.equal(await read(null), null);
  assert.equal(await read({ packages: [] }), null);
});

test("serves only release information from the fixed state slot", async () => {
  const checkedAt = "2026-06-05T08:00:00Z";
  const release = {
    current: "1.0.0",
    latest: "1.1.0",
    name: "sample",
    reason: "Needs review.",
  };
  const report = { checkedAt, message: "", packages: [release] };
  assert.deepEqual(
    await read({
      ...report,
      internal: "omit",
      packages: [{ ...release, privateField: 42 }],
    }),
    report
  );
});

const checkedAt = "2026-06-05T08:00:00+00:00";
const release = {
  current: "1.0.0",
  latest: "1.1.0",
  name: "sample",
  reason: "Needs review.",
};

test("a reason iii's page would refuse is cut, and its entry stays", async () => {
  const report = await read({
    checkedAt,
    message: "",
    packages: [
      { ...release, reason: "x".repeat(500) },
      { ...release, reason: "x".repeat(501) },
      // The cut falls inside the emoji, whose first half alone is no text.
      { ...release, reason: `${"x".repeat(498)}😀${"x".repeat(9)}` },
    ],
  });
  assert.deepEqual(
    report?.packages.map(({ reason }) => reason),
    ["x".repeat(500), `${"x".repeat(499)}…`, `${"x".repeat(498)}…`]
  );
});

test("an entry nobody can read costs only itself", async () => {
  const report = await read({
    checkedAt,
    message: "",
    packages: [
      { ...release, reason: "  " },
      { ...release, name: "" },
      "sample",
      release,
    ],
  });
  assert.deepEqual(report?.packages, [release]);
});

test("a report of which no entry can be read is none, never an empty one that says all is current", async () => {
  const updates: unknown[] = [];
  const { reason: why, ...renamed } = release;
  const unreadable = { ...renamed, why };
  const answered = await read(
    { checkedAt, message: "", packages: [unreadable, unreadable] },
    (event) => {
      if (event.action === status.id) {
        updates.push(event.updates);
      }
    }
  );
  assert.equal(answered, null);
  assert.deepEqual(updates, [{ available: false, count: 0, left_out: 2 }]);
  assert.deepEqual(await read({ checkedAt, message: "", packages: [] }), {
    checkedAt,
    message: "",
    packages: [],
  });
});

test("keeps the first 1,000 entries and logs how many it left out", async () => {
  const events: WideEvent[] = [];
  const report = await read(
    {
      checkedAt,
      message: "",
      packages: Array.from({ length: 1002 }, (_, index) => ({
        ...release,
        name: `sample-${index}`,
      })),
    },
    (event) => {
      events.push(event);
    }
  );
  assert.equal(report?.packages.length, 1000);
  assert.equal(report?.packages.at(-1)?.name, "sample-999");
  assert.partialDeepStrictEqual(events, [
    { updates: { available: true, count: 1000, left_out: 2 } },
  ]);
});

const checkedAtOf = async (time: string) => {
  const report = await read({ checkedAt: time, message: "", packages: [] });
  return report?.checkedAt;
};

test("a check time iii's page would refuse is no report", async () => {
  const precise = "2026-06-05T08:00:00.123Z";
  assert.equal(await checkedAtOf(precise), precise);
  assert.equal(await checkedAtOf("2026-06-05T08:00:00"), undefined);
  assert.equal(await checkedAtOf("2026-02-30T08:00:00Z"), undefined);
  assert.equal(await checkedAtOf("this morning"), undefined);
});
