// Health data is as private as data gets: it stays out of the engine's traces, and a wide event
// carries counts, endpoints and statuses, never a value, a day measured, a device, a zone, or
// which measurement a person said was theirs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { request } from "connect/contracts";
import { Effect, Layer, Predicate } from "effect";
import type { WideEvent } from "evlog";
import { drainPull } from "health/testing";
import { call, eventText, implement, serve, testLayer } from "iii-effect";

import {
  confirmMeasures,
  getGoals,
  getHeart,
  intraday,
  listActivity,
  listHeart,
  listMeasures,
  listSleep,
  pull,
  sleepSeries,
} from "../src/contracts.ts";
import { fake, ok, withings, workerLayer } from "./fixtures.ts";

// An environment that turns payload capture back on, before the module that turns it off loads.
process.env.III_DISABLE_TRACE_PAYLOADS = "0";
const { payloadsOffTraces } = await import("iii-effect/private");

await test("no wide event carries a measured value, a day measured, a device id or a time zone", async () => {
  const events: WideEvent[] = [];
  const answer = fake();
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        const reply = answer(input);
        return {
          account: "work",
          body: reply.body,
          content_type: null,
          headers: {},
          labels: [],
          status: reply.status,
        };
      })
    )
  );
  const layer = Layer.mergeAll(workerLayer(), connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const calls = Effect.all([
    call(pull, {}),
    call(listMeasures, {}),
    call(listActivity, { from: "2025-12-01", to: "2025-12-10" }),
    call(listSleep, { from: "2021-04-18", to: "2021-04-19" }),
    call(sleepSeries, {
      end: "2021-04-17T21:54:13Z",
      start: "2021-04-17T20:30:53Z",
    }),
    call(intraday, {
      end: "2025-12-11T00:00:00Z",
      start: "2025-12-10T00:00:00Z",
    }),
    call(listHeart, {}),
    call(getHeart, { signal: 4001 }),
    call(getGoals, {}),
    call(confirmMeasures, { group: 102, theirs: false }),
  ]);
  const results = await Effect.runPromise(
    Effect.result(calls).pipe(Effect.provide(layer))
  );
  assert.ok(results._tag === "Success", JSON.stringify(results));

  const pulled = events.find((event) => Predicate.hasProperty(event, "pull"));
  assert.ok(pulled, "the pull's wide event says what it did");
  const written = eventText(events);
  for (const secret of [
    "65.75",
    "6000.5",
    "2300.25",
    "Europe/",
    "America/",
    "2021-04-1",
    "2025-12-1",
    "made-up-device",
    "made-up-hash",
    "GoogleFit",
    "ScanWatch",
    "61.234",
    "98765",
  ]) {
    assert.equal(
      written.includes(secret),
      false,
      `a wide event carries ${secret}`
    );
  }
});

await test("an answer Withings shapes differently names where, never the moment measured", async () => {
  const stand = withings(
    ok({
      series: [
        {
          enddate: 1_618_692_053,
          hr: { "1618691453": "seventy" },
          startdate: 1_618_691_453,
          state: 0,
        },
      ],
    })
  );
  const result = await stand.run(
    call(sleepSeries, {
      end: "2021-04-17T21:54:13Z",
      start: "2021-04-17T20:30:53Z",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "UnexpectedAnswer"
  );
  assert.equal(result.failure.message.includes("1618691453"), false);
  assert.match(result.failure.message, /hr\.\*/u);
});

await test("the worker keeps function payloads out of traces, whatever the environment says", async () => {
  assert.equal(payloadsOffTraces(), true);
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
  const entry = await readFile(
    new URL("../src/index.ts", import.meta.url),
    "utf-8"
  );
  const first = entry.indexOf('import "iii-effect/private";');
  assert.equal(
    first,
    0,
    "src/index.ts imports iii-effect/private before anything else"
  );
  assert.ok(first < entry.indexOf("runMain("), "before it serves anything");
});

await test("what a pull leaves out of the layer is counted by why on its wide event, as codes and counts", async () => {
  const events: WideEvent[] = [];
  const answer = fake({
    // A night with a state the layer has no stage for, and a segment that ends where it starts.
    "/v2/sleep get": (sent) => {
      const start = Number(sent.query?.startdate);
      return ok({
        series: [
          { enddate: start + 600, startdate: start, state: 1 },
          { enddate: start + 1200, startdate: start + 600, state: 9 },
          { enddate: start + 1200, startdate: start + 1200, state: 2 },
        ],
      });
    },
  });
  const connect = serve(
    implement(request, (input) =>
      Effect.sync(() => {
        const reply = answer(input);
        return {
          account: "work",
          body: reply.body,
          content_type: null,
          headers: {},
          labels: [],
          status: reply.status,
        };
      })
    )
  );
  const layer = Layer.mergeAll(workerLayer(), connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const drained = await Effect.runPromise(
    Effect.result(drainPull("withings")).pipe(Effect.provide(layer))
  );
  assert.ok(drained._tag === "Success", JSON.stringify(drained));

  const dropped = new Map<string, number>();
  for (const event of events) {
    if (
      Predicate.hasProperty(event, "pull") &&
      Predicate.hasProperty(event.pull, "dropped") &&
      Predicate.isObject(event.pull.dropped)
    ) {
      for (const [code, count] of Object.entries(event.pull.dropped)) {
        dropped.set(code, (dropped.get(code) ?? 0) + Number(count));
      }
    }
  }
  // Someone else on the scale, vascular age (no kind in the layer), a state with no stage, and a
  // segment with no length: each counted, none dropped silently.
  for (const code of [
    "meas_unattributed",
    "meas_type_155",
    "sleep_state_9",
    "sleep_span_empty",
  ]) {
    assert.ok((dropped.get(code) ?? 0) > 0, `${code} is counted`);
  }
});
