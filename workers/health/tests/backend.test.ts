// What sits around the store: the start check that the database worker keeps values out of the
// engine's traces, and `health/testing`'s drainPull, which sources test their pull with.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { pullContract } from "../src/backend.ts";
import type { HealthRecord, SampleRecord } from "../src/backend.ts";
import {
  databaseQuery,
  probeTraces,
  TracesHoldValues,
  traceTree,
} from "../src/private-traces.ts";
import type { Building } from "../src/read.ts";
import { drainPull } from "../src/testing.ts";

const run = async <A, E>(
  functions: Layer.Layer<never, never, IIIWorker>,
  effect: Effect.Effect<A, E, IIIWorker>
) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        functions.pipe(Layer.provideMerge(testLayer({ name: "health" })))
      )
    )
  );

/** The database worker and the engine's traces, with the database worker copying payloads or not. */
const engine = (copies: "payloads" | "nothing" | "no span") => {
  let seen: unknown;
  return serve(
    implement(databaseQuery, (input) =>
      Effect.sync(() => {
        seen = input;
        return {};
      })
    ),
    implement(traceTree, () =>
      Effect.succeed(
        copies === "no span"
          ? { spans: [] }
          : {
              spans: [
                {
                  events:
                    copies === "payloads"
                      ? [
                          {
                            attributes: [
                              ["iii.payload.json", JSON.stringify(seen)],
                            ],
                          },
                        ]
                      : [],
                  name: "execute database::query",
                },
              ],
            }
      )
    )
  );
};

await test("health refuses to start while the database worker copies payloads into traces", async () => {
  const result = await run(
    engine("payloads"),
    probeTraces({ settle: "10 millis", wait: "1 second" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof TracesHoldValues
  );
  assert.match(result.failure.message, /III_DISABLE_TRACE_PAYLOADS=1/u);
});

await test("health starts when the probe's trace holds no value", async () => {
  const result = await run(
    engine("nothing"),
    probeTraces({ settle: "10 millis", wait: "1 second" })
  );
  assert.deepEqual(result._tag === "Success" ? result.success : result, {
    kind: "private",
  });
});

await test("when the engine keeps no span of the probe, health says it could not tell", async () => {
  const result = await run(
    engine("no span"),
    probeTraces({ settle: "10 millis", wait: "500 millis" })
  );
  assert.ok(result._tag === "Success" && result.success.kind === "unchecked");
});

const sample = (key: string, unit?: string): HealthRecord => {
  const record: Building<SampleRecord> = {
    key,
    kind: "weight",
    start: "2026-12-01T06:30:00Z",
    type: "sample",
    value: 70,
  };
  if (unit !== undefined) {
    record.unit = unit;
  }
  return record;
};

await test("drainPull follows a source's cursor to the end and names what the layer would refuse", async () => {
  const source = serve(
    implement(pullContract("example"), ({ cursor }) =>
      Effect.succeed({
        account: "",
        cursor: String(Number(cursor ?? "0") + 1),
        more: cursor === undefined,
        records:
          cursor === undefined ? [sample("a")] : [sample("b", "furlong")],
      })
    )
  );
  const result = await run(source, drainPull("example"));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.answers.length, 2);
  assert.deepEqual(
    result.success.records.map((record) => "key" in record && record.key),
    ["a", "b"]
  );
  assert.equal(result.success.cursor, "2");
  assert.match(result.success.refused[0]?.reason ?? "", /furlong/u);
});

await test("drainPull fails a source that never stops saying there is more", async () => {
  const source = serve(
    implement(pullContract("endless"), () =>
      Effect.succeed({ account: "", cursor: "x", more: true, records: [] })
    )
  );
  await assert.rejects(
    run(source, drainPull("endless", { pages: 3 })),
    /still had more/u
  );
});
