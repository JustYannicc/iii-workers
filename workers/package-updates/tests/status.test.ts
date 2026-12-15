import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { status } from "../src/contracts.ts";
import { statusLive } from "../src/status.ts";

type Fixture = {
  readonly packages: readonly object[];
  readonly checkedAt?: string;
  readonly message?: string;
  readonly internal?: string;
} | null;
const read = async (value: Fixture) =>
  await Effect.runPromise(
    Effect.gen(function* checkReport() {
      yield* call(stateSet, { key: "packages", scope: "iii-update", value });
      return yield* call(status, {});
    }).pipe(
      Effect.provide(
        serve(statusLive).pipe(
          Layer.provideMerge(testLayer({ name: "package-updates" }))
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
