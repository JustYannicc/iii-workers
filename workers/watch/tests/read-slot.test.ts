import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

import { Deferred, Effect, Fiber, Layer, Redacted, References } from "effect";
import type { WideEvent } from "evlog";
import { call, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { forecastLive } from "../src/capacity-forecast.ts";
import { forecast, gauges } from "../src/contracts.ts";
import type { ForecastData } from "../src/forecast-thread.ts";
import { monitorThread, threadRead } from "../src/forecast-thread.ts";
import { gaugesLive } from "../src/gauges.ts";
import { readSlot } from "../src/read-slot.ts";

const cutoff = { through: 2000, capture: 1000 };
const marker = "planted-private-field";
const database = Redacted.make(marker);
const empty = { asOf: null, enrolled: null, stages: [] };

test("a waiting tick owns the handoff even if an administrator keeps asking", async () => {
  const slot = readSlot();
  await Effect.runPromise(
    Effect.gen(function* compete() {
      const started = yield* Deferred.make<undefined>();
      const planned = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const forecastRead = call(forecast, { teamSizes: [] }).pipe(
        Effect.provide(
          serve(
            forecastLive(
              () =>
                Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Effect.never)
                ),
              undefined,
              slot
            )
          ).pipe(
            Layer.provideMerge(
              testLayer({ name: "watch", caller: { worker: "gateway" } })
            )
          )
        )
      );
      const gaugesRead = call(gauges, {}).pipe(
        Effect.provide(
          serve(
            gaugesLive(Effect.succeed({ providers: [] }), undefined, slot)
          ).pipe(
            Layer.provideMerge(
              testLayer({ name: "watch", caller: { worker: "gateway" } })
            )
          )
        )
      );
      const first = yield* Effect.forkChild(forecastRead);
      yield* Deferred.await(started);
      const tick = yield* Effect.forkChild(
        slot.monitor(
          Deferred.succeed(planned, undefined).pipe(
            Effect.andThen(Deferred.await(release))
          )
        ),
        { startImmediately: true }
      );
      const busy = yield* Effect.flip(gaugesRead);
      assert.ok(busy._tag === "GaugeFailure" && busy.reason === "busy");
      yield* Fiber.interrupt(first);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        assert.equal((yield* Effect.flip(forecastRead))._tag, "ForecastBusy");
        const failure = yield* Effect.flip(gaugesRead);
        assert.ok(failure._tag === "GaugeFailure" && failure.reason === "busy");
      }
      yield* Deferred.await(planned);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(tick);
      assert.deepEqual(yield* gaugesRead, { providers: [] });
    })
  );
});

test("a page yielding between the priority check and acquisition cannot overtake a tick", async () => {
  // Sweep the operations around admission. A yield on either side of
  // the permit check must deny the second page during the handoff.
  await Effect.runPromise(
    Effect.gen(function* sweep() {
      for (let budget = 2; budget <= 12; budget += 1) {
        const slot = readSlot();
        const order: string[] = [];
        yield* Effect.gen(function* race() {
          const first = yield* Effect.forkChild(
            slot.page(Effect.never, "busy"),
            {
              startImmediately: true,
            }
          );
          const other = yield* Effect.forkChild(
            slot
              .page(
                Effect.sync(() => order.push("page")),
                "busy"
              )
              .pipe(
                Effect.provideService(References.MaxOpsBeforeYield, budget),
                Effect.ignore
              ),
            { startImmediately: true }
          );
          const tick = yield* Effect.forkChild(
            slot.monitor(Effect.sync(() => order.push("tick"))),
            { startImmediately: true }
          );
          yield* Fiber.interrupt(first);
          yield* Fiber.join(other);
          yield* Fiber.join(tick);
        });
        assert.equal(order[0], "tick");
      }
    })
  );
});

test("cancelling a queued tick drops its reservation", async () => {
  const slot = readSlot();
  await Effect.runPromise(
    Effect.gen(function* cancel() {
      const admin = yield* Effect.forkChild(slot.page(Effect.never, "busy"), {
        startImmediately: true,
      });
      const queued = yield* Effect.forkChild(slot.monitor(Effect.never), {
        startImmediately: true,
      });
      yield* Fiber.interrupt(queued);
      yield* Fiber.interrupt(admin);
      assert.equal(yield* slot.page(Effect.succeed(1), "busy"), 1);
    })
  );
});

const reply = () =>
  new Worker(
    `
  const {parentPort}=require("node:worker_threads");
  parentPort.postMessage({ok:true,value:{projection:${JSON.stringify(empty)},breaches:["example"],overBudget:false}});
`,
    { eval: true, env: {}, execArgv: [] }
  );

test("a real heap limit fails one read with fixed words and releases the slot after exit", async () => {
  const slot = readSlot();
  const events: WideEvent[] = [];
  let exited = false;
  let code: unknown;
  const exhaust = () => {
    const worker = new Worker(
      `
      const rows=[];
      for(let i=0;i<2000000;i++) rows.push({value:String(i).padStart(128,"x")});
    `,
      {
        eval: true,
        env: {},
        execArgv: [],
        resourceLimits: {
          maxOldGenerationSizeMb: 32,
          maxYoungGenerationSizeMb: 4,
        },
      }
    );
    worker.once("error", (error) => {
      if (error instanceof Error && "code" in error) {
        ({ code } = error);
      }
    });
    worker.once("exit", () => {
      exited = true;
    });
    return worker;
  };
  const request = call(forecast, { teamSizes: [] }).pipe(
    Effect.provide(
      serve(forecastLive(threadRead(database, exhaust), undefined, slot)).pipe(
        Layer.provideMerge(
          testLayer({
            name: "watch",
            caller: { worker: "gateway" },
            onEvent: (event) => {
              events.push(event);
            },
          })
        )
      )
    )
  );
  const failure = await Effect.runPromise(Effect.flip(request));
  assert.equal(code, "ERR_WORKER_OUT_OF_MEMORY");
  assert.ok(exited);
  assert.equal(failure._tag, "ForecastUnavailable");
  assert.equal(failure.message, "Capacity forecast unavailable");
  assert.doesNotMatch(
    eventText(events),
    /planted-private-field|ERR_WORKER|heap limit/u
  );
  const result = await Effect.runPromise(
    monitorThread(database, reply, slot)(null, cutoff)
  );
  assert.deepEqual(result.breaches, new Set(["example"]));
  assert.equal(
    await Effect.runPromise(slot.page(Effect.succeed(1), "busy")),
    1
  );
});

test("a timed out plan exits before another read starts", async () => {
  let exited = false;
  const slot = readSlot();
  const slow = () => {
    const worker = new Worker("setInterval(()=>{},1000)", {
      eval: true,
      env: {},
      execArgv: [],
    });
    worker.once("exit", () => {
      exited = true;
    });
    return worker;
  };
  const failure = await Effect.runPromise(
    Effect.flip(monitorThread(database, slow, slot, "10 millis")(null, cutoff))
  );
  assert.equal(failure._tag, "PlanTimeout");
  assert.ok(exited);
  const next = await Effect.runPromise(
    monitorThread(database, reply, slot)(null, cutoff)
  );
  assert.deepEqual(next.projection, empty);
});

const oversizedThread = (data: ForecastData) =>
  new Worker(new URL("../src/index.ts", import.meta.url), {
    workerData: data,
    execArgv: [],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 2048 },
  });

test("an excessive effective heap ceiling refuses before opening the connection", async () => {
  const failed = await Effect.runPromise(
    Effect.flip(
      monitorThread(database, oversizedThread, readSlot())(null, cutoff)
    )
  );
  assert.equal(failed._tag, "PlanTooLarge");
});
