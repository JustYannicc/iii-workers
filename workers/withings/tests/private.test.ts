// Health data is as private as data gets: it stays out of the engine's traces, and a wide event
// carries counts, endpoints and statuses, never a value, a day measured, a device or a zone.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { request } from "connect/contracts";
import { Effect, Layer, Schema } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";

import {
  intraday,
  listActivity,
  listMeasures,
  listSleep,
  pull,
  sleepSeries,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";
import { fake, ok, withings } from "./fixtures.ts";

await test("no wide event carries a measured value, a day measured, a device id or a time zone", async () => {
  const events: unknown[] = [];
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
  const defaults = Schema.decodeUnknownSync(settings.schema)({});
  const layer = Layer.mergeAll(
    functions.pipe(Layer.provide(settings.of(defaults))),
    connect
  ).pipe(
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
  ]);
  const results = await Effect.runPromise(
    Effect.result(calls).pipe(Effect.provide(layer))
  );
  assert.ok(results._tag === "Success", JSON.stringify(results));

  const pulled = events.find(
    (event) => typeof event === "object" && event !== null && "pull" in event
  );
  assert.ok(pulled, "the pull's wide event says what it did");
  const written = JSON.stringify(events);
  for (const secret of [
    "65.75",
    "6000.5",
    "2300.25",
    "Europe/",
    "2021-04-1",
    "2025-12-1",
    "dev-secret",
    "hash-secret",
    "201d0b9a",
    "GoogleFit",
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

await test("the worker keeps function payloads out of traces before it serves anything", async () => {
  const entry = await readFile(
    new URL("../src/index.ts", import.meta.url),
    "utf-8"
  );
  const off = entry.indexOf('process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";');
  assert.ok(off !== -1, "src/index.ts turns trace payloads off");
  assert.ok(off < entry.indexOf("runMain("), "before it serves anything");
});
