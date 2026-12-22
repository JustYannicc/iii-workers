import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";

import { Deferred, Effect, Fiber, Layer, Redacted, Schema } from "effect";
import type { WideEvent } from "evlog";
import type { Gauges } from "health-contract/gauges";
import { call, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { gauges } from "../src/contracts.ts";
import { WatchUnavailable } from "../src/failure.ts";
import { gaugeThread } from "../src/forecast-thread.ts";
import { gaugesLive } from "../src/gauges.ts";

const marker = "planted-private-field";
const view: Gauges = {
  providers: [{ provider: "synthetic", state: "waiting", observedAt: null }],
};

const ask = (
  read: Parameters<typeof gaugesLive>[0],
  worker = "gateway",
  events: WideEvent[] = [],
  deadline?: Parameters<typeof gaugesLive>[1]
) =>
  call(gauges, {}).pipe(
    Effect.provide(
      serve(gaugesLive(read, deadline)).pipe(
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
  );

test("the engine's caller metadata decodes without selecting a gauge or a period", () => {
  const decode = Schema.decodeUnknownSync(gauges.json.input);
  const enriched = { _caller_worker_id: "gateway" };
  assert.deepEqual(decode({}), {});
  assert.deepEqual(decode(enriched), {});
  assert.deepEqual(decode({ ...enriched, speed: true }), { speed: true });
  assert.throws(() => decode({ speed: false }));
  assert.throws(() => decode({ speed: true, provider: "other" }));
  assert.throws(() => decode({ _caller_worker_id: 1 }));
  assert.throws(() => decode({ ...enriched, provider: "other" }));
  assert.throws(() => decode({ ...enriched, teamSizes: [100] }));
});

test("only the gateway reads gauges and agents are denied", async () => {
  let reads = 0;
  const read = Effect.sync(() => {
    reads += 1;
    return view;
  });
  const failures = await Effect.runPromise(
    Effect.all(
      ["harness", "browser:console", "other"].map((worker) =>
        Effect.flip(ask(read, worker))
      )
    )
  );
  for (const failure of failures) {
    assert.ok(failure._tag === "GaugeFailure" && failure.reason === "refused");
  }
  assert.equal(reads, 0);
  const events: WideEvent[] = [];
  assert.deepEqual(await Effect.runPromise(ask(read, "gateway", events)), view);
  assert.equal(reads, 1);
  assert.doesNotMatch(eventText(events), /synthetic|observedAt/u);
  const rules = readFileSync(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  assert.match(rules, /^\s*- "!watch::gauges"$/mu);
});

test("offline, defects and typed failures carry no source details", async () => {
  const events: WideEvent[] = [];
  const failures = await Effect.runPromise(
    Effect.all(
      [
        undefined,
        Effect.die(new Error(marker)),
        Effect.fail(new WatchUnavailable({ message: marker })),
      ].map((read) => Effect.flip(ask(read, "gateway", events)))
    )
  );
  for (const failure of failures) {
    assert.ok(
      failure._tag === "GaugeFailure" && failure.reason === "unavailable"
    );
    assert.ok(!JSON.stringify(failure).includes(marker));
  }
  assert.ok(!eventText(events).includes(marker));
});

test("an overlapping read is refused and cancellation frees the slot", async () => {
  await Effect.runPromise(
    Effect.gen(function* overlap() {
      const started = yield* Deferred.make<undefined>();
      let reads = 0;
      const request = ask(
        Effect.gen(function* held() {
          reads += 1;
          if (reads === 1) {
            yield* Deferred.succeed(started, undefined);
            return yield* Effect.never;
          }
          return view;
        })
      );
      const first = yield* Effect.forkChild(request);
      yield* Deferred.await(started);
      const failure = yield* Effect.flip(request);
      assert.ok(failure._tag === "GaugeFailure" && failure.reason === "busy");
      yield* Fiber.interrupt(first);
      assert.deepEqual(yield* request, view);
      assert.equal(reads, 2);
    })
  );
});

const reply = (
  value: Gauges | { asOf: null; enrolled: null; stages: readonly never[] }
) =>
  gaugeThread(Redacted.make(marker), (data) => {
    assert.equal(data.role, "watch-gauges");
    return new Worker(
      `const {parentPort} = require("node:worker_threads");
      parentPort.postMessage(${JSON.stringify({ ok: true, value })});
      setInterval(() => {}, 1000);`,
      { eval: true }
    );
  });

test("the gauge thread accepts only the closed view and ends on reply", async () => {
  assert.deepEqual(await Effect.runPromise(reply(view)), view);
  const failures = await Effect.runPromise(
    Effect.all(
      [
        {
          providers: view.providers.map((row) => ({ ...row, account: marker })),
        },
        { asOf: null, enrolled: null, stages: [] },
      ].map((value) => Effect.flip(reply(value)))
    )
  );
  for (const failure of failures) {
    assert.equal(failure._tag, "WatchUnavailable");
    assert.ok(!JSON.stringify(failure).includes(marker));
  }
});

test("a gauge deadline returns only the timeout reason, including a deadline inside the thread", async () => {
  const inner = gaugeThread(
    Redacted.make(marker),
    () =>
      new Worker(
        `const {parentPort} = require("node:worker_threads");
    parentPort.postMessage({ok:false, reason:"timeout"});`,
        { eval: true, env: {}, execArgv: [] }
      )
  );
  const events: WideEvent[] = [];
  const failures = await Effect.runPromise(
    Effect.all([
      Effect.flip(ask(Effect.never, "gateway", events, "15 millis")),
      Effect.flip(ask(inner, "gateway", events)),
    ])
  );
  for (const failure of failures) {
    assert.ok(failure._tag === "GaugeFailure");
    assert.equal(failure.reason, "timeout");
    assert.ok(!JSON.stringify(failure).includes(marker));
  }
  assert.ok(!eventText(events).includes(marker));
});
