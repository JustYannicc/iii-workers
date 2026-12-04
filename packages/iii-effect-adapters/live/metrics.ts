// Proof on the engine in III_URL: one Effect metric of each kind, exported through the SDK and
// read back from `engine::metrics::list`; then values set just before the worker stops.
import { flushOtel } from "@iii-dev/helpers/observability";
import { Effect, Exit, Fiber, Layer, Metric, Schema } from "effect";
import { call, defineFunction, layer as worker } from "iii-effect";

import { layer } from "../src/metrics.ts";

const failures: string[] = [];
const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

if (process.env.III_LIVE_ALLOW_RESIDUE !== "1") {
  console.log(
    "refusing to run: iii cannot delete metric points. Each run leaves ~40 points named " +
      "signalbox_live_metrics_*, child_fiber* and iii.worker.* in the engine's memory for an hour " +
      "(or until it restarts), plus this worker's spans and logs. Set III_LIVE_ALLOW_RESIDUE=1."
  );
  process.exit(1);
}
// Metrics travel on the SDK's OpenTelemetry exporter: with it off there is nothing to prove.
const otelWas = process.env.OTEL_ENABLED;
process.env.OTEL_ENABLED = "true";

const name = `signalbox-live-metrics-${process.pid}`;
const since = Date.now();

const Point = Schema.Struct({
  attributes: Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])),
  value: Schema.optional(Schema.Finite),
});
const SdkMetric = Schema.Struct({
  data_points: Schema.Array(Point),
  metric_type: Schema.String,
  name: Schema.String,
  service_name: Schema.String,
});
const metricsList = defineFunction({
  description: "Stored SDK metric points, filtered by name and time.",
  id: "engine::metrics::list",
  input: Schema.Struct({
    metric_name: Schema.String,
    start_time: Schema.Int,
  }),
  output: Schema.Struct({ sdk_metrics: Schema.Array(SdkMetric) }),
});

const prefix = "signalbox_live_metrics_";
const requests = Metric.counter(`${prefix}requests`, {
  attributes: { service: "live" },
  description: "requests",
  incremental: true,
});
const depth = Metric.gauge(`${prefix}depth`);
const statuses = Metric.frequency(`${prefix}status`);
const latency = Metric.histogram(`${prefix}latency_ms`, {
  boundaries: Metric.boundariesFromIterable([10, 20]),
});
const sizes = Metric.summary(`${prefix}size`, {
  maxAge: "1 minute",
  maxSize: 10,
  quantiles: [0.5],
});

// Every point of this worker's metric `metric`, as `type value{attributes}`, oldest first.
const pointsOf = (metric: string) =>
  call(metricsList, { metric_name: metric, start_time: since }).pipe(
    Effect.map(({ sdk_metrics }) =>
      sdk_metrics
        .filter((each) => each.service_name === name)
        .flatMap((each) =>
          each.data_points.map((point) => {
            const attributes = point.attributes
              .map(([key, value]) => `${key}=${String(value)}`)
              .toSorted()
              .join(",");
            return `${each.metric_type} ${point.value}${attributes === "" ? "" : `{${attributes}}`}`;
          })
        )
    )
  );

// The latest point per series must include each expected line; exports repeat cumulative values.
const expectations: Record<string, readonly string[]> = {
  [`${prefix}depth`]: ["gauge 7"],
  [`${prefix}latency_ms.bucket`]: [
    "counter 1{le=10}",
    "counter 1{le=20}",
    "counter 3{le=+Inf}",
  ],
  [`${prefix}latency_ms.count`]: ["counter 3"],
  [`${prefix}latency_ms.sum`]: ["counter 68"],
  [`${prefix}requests`]: ["counter 3{route=live,service=live}"],
  [`${prefix}size`]: ["gauge 25{quantile=0.5}"],
  [`${prefix}size.count`]: ["counter 3"],
  [`${prefix}size.sum`]: ["counter 68"],
  [`${prefix}status`]: ["counter 1{key=error}", "counter 2{key=ok}"],
};

const missing = Effect.gen(function* missing() {
  const gaps: string[] = [];
  for (const [metric, lines] of Object.entries(expectations)) {
    const seen = yield* pointsOf(metric);
    for (const line of lines) {
      if (!seen.includes(line)) {
        gaps.push(`${metric} ${line} (seen: ${seen.join(" | ") || "nothing"})`);
      }
    }
  }
  return gaps;
});

const running = Effect.gen(function* running() {
  const routed = Metric.withAttributes(requests, { route: "live" });
  for (const [status, ms] of [
    ["ok", 5],
    ["ok", 25],
    ["error", 38],
  ] as const) {
    yield* Metric.update(routed, 1);
    yield* Metric.update(statuses, status);
    yield* Metric.update(latency, ms);
    yield* Metric.update(sizes, ms);
  }
  yield* Metric.update(depth, 7);
  yield* Effect.forkChild(Effect.void).pipe(Effect.flatMap(Fiber.join));
  // Let the layer's discovery see them, then export now instead of in 60 seconds.
  yield* Effect.sleep("1500 millis");
  yield* Effect.promise(flushOtel);
  let gaps = yield* missing;
  for (let attempt = 0; attempt < 10 && gaps.length > 0; attempt += 1) {
    yield* Effect.sleep("500 millis");
    gaps = yield* missing;
  }
  for (const metric of Object.keys(expectations)) {
    console.log(`  ${metric}: ${(yield* pointsOf(metric)).join(" | ")}`);
  }
  check(
    "each kind arrived with its value and attributes",
    gaps.length === 0,
    gaps.join("; ")
  );
  const fibers = yield* pointsOf("child_fibers_started");
  check(
    "Effect's fiber metrics arrived",
    fibers.length > 0,
    fibers.join(" | ")
  );
  // Set after the last export: only the shutdown can carry it.
  yield* Metric.update(depth, 9);
});

const reading = Effect.gen(function* reading() {
  const seen = yield* pointsOf(`${prefix}depth`);
  console.log(`  ${prefix}depth after stop: ${seen.join(" | ")}`);
  const last = seen.filter((line) => line === "gauge 9").length;
  check(
    "a value set just before stopping arrived",
    last > 0,
    `${last} point(s) of 9`
  );
});

const live = layer({ discoverEvery: "200 millis" }).pipe(
  Layer.provideMerge(
    worker({
      description: "Live check of iii-effect-adapters/metrics.",
      name,
      version: "0.0.0-live",
    })
  ),
  Layer.provide(Metric.enableRuntimeMetricsLayer)
);

console.log(`worker ${name}`);
const first = await Effect.runPromiseExit(running.pipe(Effect.provide(live)));
// A second connection reads what the stopped worker's shutdown sent, without exporting itself.
process.env.OTEL_ENABLED = "false";
const reader = worker({
  description: "Reads the metrics the live check left.",
  name: `${name}-reader`,
  version: "0.0.0-live",
});
const second = await Effect.runPromiseExit(
  Effect.sleep("1 second").pipe(Effect.andThen(reading), Effect.provide(reader))
);
for (const exit of [first, second]) {
  if (Exit.isFailure(exit)) {
    console.error(exit.cause);
    failures.push("the script failed");
  }
}
process.env.OTEL_ENABLED = otelWas;
console.log(
  "left behind (iii has no delete for it): this run's metric points under service " +
    `${name}, in the engine's memory for an hour or until it restarts.`
);
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
