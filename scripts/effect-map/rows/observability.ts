import type { Area } from "../types.ts";

const LIVE = "packages/iii-effect-adapters/live/map-observability.ts";
const LOGS_TEST =
  "packages/iii-effect-adapters/tests/map-observability-logs.test.ts";
const OTLP_TEST =
  "packages/iii-effect-adapters/tests/map-observability-otlp.test.ts";
const METRICS_LIVE = "packages/iii-effect-adapters/live/metrics.ts";
const METRICS_TEST = "packages/iii-effect-adapters/tests/metrics.test.ts";
// `live/metrics.ts` leaves metric points that iii cannot delete.
const METRICS_NOTE =
  "`live/metrics.ts` is not part of any routine run: each run leaves about 40 metric points in the engine's memory for an hour.";

export const area: Area = {
  title: "Logs, traces and metrics",
  rows: [
    {
      id: "effect-log-logger-effect-annotatelogs",
      capability: "`Effect.log*`, `Logger`, `Effect.annotateLogs`",
      onIii:
        "Lines go on the invocation's one evlog wide event (`requestLogs`) and annotations become its fields; the engine stores the event as a log record in the invocation's trace. A warning raises the event's level.",
      backedBy: "`engine::logs::list`",
      adapter: "none: `iii-effect` `layer`",
      status: "works",
      evidence: {
        engine: [LIVE],
        test: [LOGS_TEST],
        source: ["packages/iii-effect/src/wide-event.ts"],
      },
    },
    {
      id: "effect-withlogspan",
      capability: "`Effect.withLogSpan`",
      onIii:
        "evlog's Effect logger records a line's message and annotations, not its log spans, so neither the label nor the duration lands anywhere.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        engine: [LIVE],
        test: [LOGS_TEST],
        note: "evlog 2.39.0's `loggerLayer` reads `message` and `CurrentLogAnnotations` only. The engine's log record has no log-span field, but keeps any attribute.",
      },
    },
    {
      id: "replacing-the-logger",
      capability: "Replacing the logger (`Logger.layer`, `OtlpLogger`)",
      onIii:
        "`Logger.layer([…])` replaces evlog's logger, so `Effect.log*` leaves the wide event. With `mergeWithExisting: true` a line goes to both; `OtlpLogger.layer` merges by default.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        test: [LOGS_TEST, OTLP_TEST],
        source: ["effect/src/observability/OtlpLogger.ts"],
      },
    },
    {
      id: "effect-withspan-effect-annotatecurrentspan-span-events",
      capability:
        "`Effect.withSpan`, `Effect.annotateCurrentSpan`, span events and links",
      onIii:
        "Effect spans are OpenTelemetry spans in the engine's trace store, with their attributes, events and links, each with its own attributes.",
      backedBy: "`engine::traces::list`, `engine::traces::tree`",
      adapter: "none: `iii-effect` `layer`",
      status: "works",
      evidence: {
        engine: [LIVE],
        source: ["packages/iii-effect/src/tracer.ts"],
      },
    },
    {
      id: "one-trace-across-a-call-a",
      capability:
        "One trace across a `call`, a queue and HTTP (`Tracer.externalSpan`)",
      onIii:
        "The caller's span is the parent of the callee's, through a call, and through the http worker for a request that names its trace in `traceparent`. A worker's own requests carry none (`iii-effect`'s `layer()`), so one it sends to the http worker starts a trace of its own unless it sets the header.",
      backedBy: "the engine's `traceparent` routing",
      adapter: "none: `iii-effect` `layer`",
      status: "works",
      evidence: {
        engine: [LIVE, "packages/iii-effect-adapters/live/http-api.ts"],
        source: ["packages/iii-effect/src/serve.ts"],
        unverified:
          "Through `enqueue`: `live/queue.ts` enqueues inside a span but reads no trace, and a queue definition cannot be made on the engine the workers run on.",
        note: "The call ran on the engine the workers run on. HTTP ran on a scratch engine: the http worker of the engine the workers run on could not be reached from outside its machine.",
      },
    },
    {
      id: "metric-counter-metric-gauge-metric-frequency",
      capability:
        "`Metric.counter`, `Metric.gauge`, `Metric.frequency`, `Metric.withAttributes`",
      onIii:
        "Read into the SDK's OpenTelemetry meter at each export and stored by the engine.",
      backedBy: "`engine::metrics::list`",
      adapter: "`iii-effect-adapters/metrics` `layer()`",
      status: "adapter",
      evidence: {
        engine: [METRICS_LIVE],
        test: [METRICS_TEST],
        note: METRICS_NOTE,
      },
    },
    {
      id: "metric-histogram-metric-timer-metric-summary",
      capability: "`Metric.histogram`, `Metric.timer`, `Metric.summary`",
      onIii:
        "A histogram arrives as `.count`, `.sum` and cumulative `.bucket{le}` counters, a summary as a gauge per quantile.",
      backedBy: "`engine::metrics::list`",
      adapter: "`iii-effect-adapters/metrics`",
      status: "adapter",
      evidence: {
        engine: [METRICS_LIVE],
        test: [METRICS_TEST],
        note: METRICS_NOTE,
      },
    },
    {
      id: "metric-enableruntimemetricslayer",
      capability: "`Metric.enableRuntimeMetricsLayer`",
      onIii: "Effect's fiber counters and gauges, through the same layer.",
      backedBy: "`engine::metrics::list`",
      adapter: "`iii-effect-adapters/metrics`",
      status: "adapter",
      evidence: {
        engine: [METRICS_LIVE],
        test: [METRICS_TEST],
        note: METRICS_NOTE,
      },
    },
    {
      id: "native-histograms",
      capability:
        "Native histograms (`OtelMetrics` from `@effect/opentelemetry`)",
      onIii:
        "`OtelMetrics` attaches a producer to a metric reader, and the SDK keeps its only reader private: `registerWorker` takes no reader or producer. The engine stores explicit-bucket histograms natively, so the gap is the SDK's.",
      backedBy: "`engine::metrics::list`",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        test: [OTLP_TEST],
        source: [
          "@effect/opentelemetry/src/OtelMetrics.ts",
          "packages/iii-effect/src/connection.ts",
        ],
        unverified:
          "Not run on an engine: it would leave metric points, and the SDK offers no way in.",
        note: "Read in iii-sdk and @iii-dev/helpers 0.27.1 and on iii's main branch (0.28.0-rc.4), unchanged: `OtelConfig` has `metricsEnabled` and `metricsExportIntervalMs` only, one `PeriodicExportingMetricReader` is made in a module-private variable, and sdk-metrics refuses to bind a reader to a second provider. The test shows Effect's own OTLP export carrying the buckets.",
      },
    },
    {
      id: "otlp-layerjson-otlptracer-to-a-collector",
      capability:
        "`Otlp.layerJson`, `OtlpTracer` to a collector beside the engine",
      onIii:
        "`Otlp.layerJson` replaces the worker's tracer, so its spans go to the collector and leave the engine's traces; logs and metrics go to both. The engine itself takes no OTLP: the SDK sends telemetry over its own websocket.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        test: [OTLP_TEST],
        source: [
          "effect/src/observability/Otlp.ts",
          "effect/src/observability/OtlpTracer.ts",
        ],
        unverified:
          "Not run against a real collector or beside an engine; the test's collector is an `HttpClient` stand-in.",
        note: "Read in iii's source at 0.27.1 and on main: the worker port serves `/`, `/otel` and channels, with OTLP JSON in prefixed websocket frames; `/v1/traces` exists only on the engine's outbound exporter.",
      },
    },
    {
      id: "errorreporter",
      capability: "`ErrorReporter`",
      onIii:
        "`serve` reports a failed invocation's cause to the reporters in its context, as `HttpEffect` and `RpcServer` do: a defect, a typed failure, the rules being unavailable. Invalid input and the rules' denials and holds are answers to the caller and are left out. `runMain` turns off reporting of the worker's own exit.",
      backedBy: "nothing: a reporter sends where it likes",
      adapter: "`iii-effect` `serve`",
      status: "adapter",
      evidence: {
        test: [
          "packages/iii-effect-adapters/tests/map-observability-errors.test.ts",
          "packages/iii-effect/tests/serve-reports.test.ts",
          "packages/iii-effect/tests/serve-reports-private.test.ts",
        ],
        source: [
          "effect/src/ErrorReporter.ts",
          "effect/src/http/HttpEffect.ts",
          "effect/src/rpc/RpcServer.ts",
          "packages/iii-effect/src/serve.ts",
          "packages/iii-effect/src/report.ts",
          "packages/iii-effect/src/main.ts",
        ],
        unverified: "Not run on an engine; the tests serve on the test layer.",
        note: "A reporter's fiber holds no `CurrentInvocation`, so no payload. With payloads off (`iii-effect/private`) a schema error is reported as a bare `SchemaError` naming the function, and a nested call's `CallFailed` keeps only its code, since a check's message or a `reportInput` issue can hold the value. A failed invocation is also an error-level wide event, which `observability::on-log` and iii's `sentinel` worker see.",
      },
    },
  ],
};
