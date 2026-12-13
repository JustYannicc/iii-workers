// Metrics against a hand-written OpenTelemetry meter provider installed globally: it records the
// instruments made and runs the batch callbacks on demand, as the SDK's reader does at an export.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { createNoopMeter, metrics } from "@opentelemetry/api";
import type {
  Attributes,
  BatchObservableCallback,
  Meter,
  Observable,
} from "@opentelemetry/api";
import { Effect, Fiber, Layer, Logger, Metric } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";

import * as Metrics from "../src/metrics.ts";

interface Point {
  readonly attributes: Attributes;
  readonly kind: string;
  readonly name: string;
  readonly value: number;
}

const sameSet = (a: readonly Observable[], b: readonly Observable[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

const fakeProvider = () => {
  const noop = createNoopMeter();
  const created: { readonly kind: string; readonly name: string }[] = [];
  const instruments = new Map<Observable, { kind: string; name: string }>();
  const batches: {
    observables: readonly Observable[];
    report: BatchObservableCallback;
  }[] = [];
  const observable = (kind: string) => (name: string) => {
    // Per-instrument callbacks are not used by the layer; the SDK would run them too.
    const made: Observable = { addCallback() {}, removeCallback() {} };
    created.push({ kind, name });
    instruments.set(made, { kind, name });
    return made;
  };
  const meter: Meter = {
    addBatchObservableCallback(report, observables) {
      batches.push({ observables: [...observables], report });
    },
    createCounter: (name, options) => noop.createCounter(name, options),
    createGauge: (name, options) => noop.createGauge(name, options),
    createHistogram: (name, options) => noop.createHistogram(name, options),
    createObservableCounter: observable("counter"),
    createObservableGauge: observable("gauge"),
    createObservableUpDownCounter: observable("upDownCounter"),
    createUpDownCounter: (name, options) =>
      noop.createUpDownCounter(name, options),
    removeBatchObservableCallback(report, observables) {
      const index = batches.findIndex(
        (batch) =>
          batch.report === report && sameSet(batch.observables, observables)
      );
      if (index !== -1) {
        batches.splice(index, 1);
      }
    },
  };
  // One export: every batch callback, keeping only what it observed on its own instruments.
  const collect = async () => {
    const points: Point[] = [];
    await Promise.all(
      batches.map(async ({ observables, report }) => {
        await report({
          observe(target, value, attributes = {}) {
            const known = instruments.get(target);
            if (known !== undefined && observables.includes(target)) {
              points.push({ ...known, attributes, value });
            }
          },
        });
      })
    );
    await Promise.resolve();
    // By name, then attributes, in code-unit order: stable whatever the registry's order.
    const key = ({ attributes, name }: Point) => [
      name,
      JSON.stringify(attributes),
    ];
    return points.toSorted((a, b) => {
      const [left, right] = [key(a).join("\0"), key(b).join("\0")];
      return left < right ? -1 : Number(left > right);
    });
  };
  return { batches, collect, created, provider: { getMeter: () => meter } };
};

const install = () => {
  const fake = fakeProvider();
  metrics.setGlobalMeterProvider(fake.provider);
  return fake;
};

afterEach(() => {
  metrics.disable();
});

const registry: () => Metric.MetricRegistry = () => new Map();

const DISCOVER_EVERY = "1 second";

// The layer and the program share one fresh registry, so tests do not see each other's metrics.
// The discovery check runs on TestClock.
const run = async <A>(effect: Effect.Effect<A>) =>
  await Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Metrics.layer({ discoverEvery: DISCOVER_EVERY }).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              testLayer(),
              Layer.succeed(Metric.MetricRegistry, registry())
            )
          ),
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );

// Until the next discovery check has run: the adjust returns once the check it woke is done.
const settle = TestClock.adjust(DISCOVER_EVERY);

const counter = (
  name: string,
  value: number,
  attributes: Attributes = {}
): Point => ({ attributes, kind: "counter", name, value });

await test("each metric kind arrives as its documented instruments", async () => {
  const fake = install();
  const points = await run(
    Effect.gen(function* updateEachKind() {
      const requests = Metric.counter("requests", {
        attributes: { service: "api" },
        description: "requests served",
        incremental: true,
      });
      yield* Metric.update(
        Metric.withAttributes(requests, { route: "work" }),
        2
      );
      yield* Metric.update(Metric.counter("balance"), -3);
      yield* Metric.update(Metric.gauge("depth"), 7);
      const statuses = Metric.frequency("status");
      yield* Metric.update(statuses, "ok");
      yield* Metric.update(statuses, "ok");
      yield* Metric.update(statuses, "error");
      const latency = Metric.histogram("latency", {
        boundaries: Metric.boundariesFromIterable([10, 20]),
      });
      const sizes = Metric.summary("size", {
        maxAge: "1 minute",
        maxSize: 10,
        quantiles: [0.5],
      });
      for (const value of [5, 25, 38]) {
        yield* Metric.update(latency, value);
        yield* Metric.update(sizes, value);
      }
      yield* settle;
      return yield* Effect.promise(fake.collect);
    })
  );
  assert.deepEqual(points, [
    { attributes: {}, kind: "upDownCounter", name: "balance", value: -3 },
    { attributes: {}, kind: "gauge", name: "depth", value: 7 },
    counter("latency.bucket", 3, { le: "+Inf" }),
    counter("latency.bucket", 1, { le: "10" }),
    counter("latency.bucket", 1, { le: "20" }),
    counter("latency.count", 3),
    counter("latency.sum", 68),
    counter("requests", 2, { route: "work", service: "api" }),
    { attributes: { quantile: "0.5" }, kind: "gauge", name: "size", value: 25 },
    counter("size.count", 3),
    counter("size.sum", 68),
    counter("status", 1, { key: "error" }),
    counter("status", 2, { key: "ok" }),
  ]);
});

await test("a histogram whose boundaries stop short of Infinity still gets its +Inf bucket", async () => {
  const fake = install();
  const points = await run(
    Effect.gen(function* rawBoundaries() {
      // Effect counts values above the last boundary, but lists no bucket for them.
      const latency = Metric.histogram("raw", { boundaries: [10, 20] });
      for (const value of [5, 25, 38]) {
        yield* Metric.update(latency, value);
      }
      yield* settle;
      return yield* Effect.promise(fake.collect);
    })
  );
  assert.deepEqual(
    points
      .filter(({ name }) => name === "raw.bucket")
      .map(({ attributes, value }) => [attributes.le, value]),
    [
      ["+Inf", 3],
      ["10", 1],
      ["20", 1],
    ]
  );
});

await test("a name another kind already took is skipped, with one warning", async () => {
  const fake = install();
  const warnings: unknown[] = [];
  const capture = Logger.layer([
    Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") {
        warnings.push(message);
      }
    }),
  ]);
  const points = await Effect.runPromise(
    Effect.gen(function* collide() {
      yield* Metric.update(Metric.gauge("dual"), 7);
      yield* settle;
      yield* Metric.update(Metric.counter("dual"), 1);
      yield* settle;
      yield* settle;
      return yield* Effect.promise(fake.collect);
    }).pipe(
      Effect.provide(
        Metrics.layer({ discoverEvery: DISCOVER_EVERY }).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              testLayer(),
              capture,
              Layer.succeed(Metric.MetricRegistry, registry())
            )
          ),
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
  assert.deepEqual(points, [
    { attributes: {}, kind: "gauge", name: "dual", value: 7 },
  ]);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0]), /dual/u);
});

await test("a metric first used after the layer is built is picked up", async () => {
  const fake = install();
  const [before, after] = await run(
    Effect.gen(function* lateMetric() {
      yield* settle;
      const first = yield* Effect.promise(fake.collect);
      yield* Metric.update(Metric.gauge("late"), 4);
      yield* settle;
      return [first, yield* Effect.promise(fake.collect)] as const;
    })
  );
  assert.deepEqual(before, []);
  assert.deepEqual(after, [
    { attributes: {}, kind: "gauge", name: "late", value: 4 },
  ]);
});

await test("every series and every check reuse one instrument per name", async () => {
  const fake = install();
  const points = await run(
    Effect.gen(function* manySeries() {
      const hits = Metric.counter("hits", { incremental: true });
      for (const route of ["a", "b", "c"]) {
        yield* Metric.update(Metric.withAttributes(hits, { route }), 1);
        yield* settle;
      }
      yield* Effect.promise(fake.collect);
      yield* Metric.update(Metric.withAttributes(hits, { route: "a" }), 1);
      yield* settle;
      return yield* Effect.promise(fake.collect);
    })
  );
  assert.deepEqual(fake.created, [{ kind: "counter", name: "hits" }]);
  assert.deepEqual(
    points.map(({ attributes, value }) => [attributes.route, value]),
    [
      ["a", 2],
      ["b", 1],
      ["c", 1],
    ]
  );
});

await test("closing reports the last values at the next export, then lets go", async () => {
  const fake = install();
  await run(
    Effect.gen(function* updateThenClose() {
      yield* Metric.update(Metric.counter("final", { incremental: true }), 1);
      yield* settle;
      yield* Effect.promise(fake.collect);
      // Updated after the last export and too late for a check: closing must still send it.
      yield* Metric.update(Metric.counter("final", { incremental: true }), 4);
      yield* Metric.update(Metric.gauge("closing"), 9);
    })
  );
  assert.equal(fake.batches.length, 1);
  assert.deepEqual(await fake.collect(), [
    { attributes: {}, kind: "gauge", name: "closing", value: 9 },
    { attributes: {}, kind: "counter", name: "final", value: 5 },
  ]);
  assert.equal(fake.batches.length, 0);
  assert.deepEqual(await fake.collect(), []);
});

await test("Effect's fiber metrics arrive when enabled", async () => {
  const fake = install();
  const points = await run(
    Effect.gen(function* forkOne() {
      yield* Effect.forkChild(Effect.void).pipe(Effect.flatMap(Fiber.join));
      yield* settle;
      return yield* Effect.promise(fake.collect);
    }).pipe(Effect.provide(Metric.enableRuntimeMetricsLayer))
  );
  const started = points.find(({ name }) => name === "child_fibers_started");
  assert.equal(started?.kind, "counter");
  assert.ok((started?.value ?? 0) >= 1);
});

await test("with OpenTelemetry off the layer does nothing and metrics still work", async () => {
  metrics.disable();
  const value = await run(
    Effect.gen(function* withoutTelemetry() {
      const offline = Metric.counter("offline", { incremental: true });
      yield* Metric.update(offline, 2);
      yield* settle;
      return yield* Metric.value(offline);
    })
  );
  assert.equal(value.count, 2);
  assert.equal(metrics.getMeter("effect"), createNoopMeter());
});
