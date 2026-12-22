import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { planningText } from "health-contract/planning-status";
import { call, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { planningStatus } from "../src/contracts.ts";
import { WatchUnavailable } from "../src/failure.ts";
import { planningPressure } from "../src/planning-pressure.ts";
import { planningStatusLive } from "../src/planning-status.ts";

const now = 60_000;

test("a planning read expires from the published sample, even when a newer tick has started", () => {
  const pressure = planningPressure();
  assert.equal(pressure.status(now), undefined);
  pressure.begin(now);
  pressure.inventory(now, {
    capture: now,
    windows: 108,
    complete: true,
    storage: false,
  });
  assert.equal(pressure.status(now), undefined);
  pressure.published(now);
  const first = pressure.status(now);
  assert.ok(first);
  assert.equal(planningText(first), pressure.warning(now));
  assert.equal(first.timing, "size");
  pressure.record(now, { elapsed: 18_300, ready: true, deadline: false });
  const result = pressure.status(now + 19_000);
  assert.ok(result);
  assert.deepEqual(result, {
    expiresAt: now + 120_000,
    timing: 18,
    storage: false,
  });
  assert.equal(planningText(result), pressure.warning(now));
  pressure.begin(now + 60_000);
  assert.deepEqual(pressure.status(now + 119_999), result);
  assert.equal(pressure.status(now + 120_000), undefined);
  assert.equal(pressure.status(now - 1), undefined);
  pressure.off(now + 60_000);
  pressure.published(now + 60_000);
  assert.deepEqual(pressure.status(now + 60_000), {
    expiresAt: now + 180_000,
    timing: "clear",
    storage: false,
  });
  assert.equal(planningPressure().status(now), undefined);
});

test.each(["browser:tab", "mcp-apps", "harness", "another", "", "gateway"])(
  "only Gateway reads planning advice, checking %s before the source",
  async (worker) => {
    const events: WideEvent[] = [];
    let calls = 0;
    const result = await Effect.runPromise(
      call(planningStatus, {}).pipe(
        Effect.result,
        Effect.provide(
          serve(
            planningStatusLive(
              Effect.sync(() => {
                calls += 1;
                return {
                  expiresAt: Date.now() + 60_000,
                  timing: 21,
                  storage: true,
                };
              })
            )
          ).pipe(
            Layer.provideMerge(
              testLayer({
                name: "watch",
                caller: { worker },
                onEvent: (event) => {
                  events.push(event);
                },
              })
            )
          )
        )
      )
    );
    assert.equal(calls, Number(worker === "gateway"));
    assert.equal(result._tag, worker === "gateway" ? "Success" : "Failure");
    assert.equal(planningStatus.observable, false);
    assert.doesNotMatch(
      eventText(events),
      /expiresAt|timing|storage|budget on this machine/u
    );
  }
);

test("an offline or replaced monitor cannot report a current result", async () => {
  const sources = [
    undefined,
    Effect.succeed(undefined),
    Effect.fail(new WatchUnavailable({ message: "private marker" })),
  ];
  const refusals = await Promise.all(
    sources.map(
      async (read) =>
        await Effect.runPromise(
          call(planningStatus, {}).pipe(
            Effect.flip,
            Effect.provide(
              serve(planningStatusLive(read)).pipe(
                Layer.provideMerge(
                  testLayer({ name: "watch", caller: { worker: "gateway" } })
                )
              )
            )
          )
        )
    )
  );
  for (const refusal of refusals) {
    assert.equal(refusal._tag, "PlanningStatusFailure");
    assert.doesNotMatch(JSON.stringify(refusal), /private marker/u);
  }
});
