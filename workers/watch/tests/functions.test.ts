import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { runway } from "../src/contracts.ts";
import { runwayLive } from "../src/functions.ts";
import { ProjectInput } from "../src/report.ts";

test("an empty simulation withholds estimates and keeps labels off the wide event", async () => {
  const events: WideEvent[] = [];
  const worker = serve(runwayLive).pipe(
    Layer.provideMerge(
      testLayer({
        name: "watch",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    call(runway, {
      history: [],
      now: 3_600_000,
      provider: "opaque-canary",
    }).pipe(Effect.provide(worker))
  );
  assert.equal(result.exhaustionAt, null);
  assert.equal(result.deficit, null);
  assert.equal(events.length, 1);
  assert.ok(!JSON.stringify(events).includes("opaque-canary"));
});

test("team additions are bounded positive counts", () => {
  const accepts = Schema.is(ProjectInput);
  assert.ok(accepts({ teamSizes: [] }));
  assert.ok(accepts({ teamSizes: [1, 10] }));
  for (const teamSizes of [
    [0],
    [-1],
    [1.5],
    [Number.NaN],
    Array.from({ length: 25 }, () => 1),
  ]) {
    assert.ok(!accepts({ teamSizes }));
  }
});
