// Proof on the engine in III_URL: what an invocation's Effect logging and tracing leave in the
// engine's log and trace stores. A throwaway worker serves `outer`, which logs, annotates, opens a
// log span, puts a `Redacted` on its event, opens a span with an attribute, an event and a link,
// and calls `inner`; the script reads `engine::logs::list` and `engine::traces::tree` for the trace.
// With III_HTTP_URL (the http worker's address) it also sends one HTTP request, inside a span of
// its own, to a route whose handler calls `inner`, and finds both in that span's trace.
// Metrics are off for this process, so it adds no metric points. Exits non-zero on a failed check.
//   [III_HTTP_URL=<http worker address>] pnpm --filter iii-effect-adapters live live/map-observability.ts
import {
  Cause,
  Effect,
  Exit,
  Layer,
  Option,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer,
  serve,
} from "iii-effect";

import { HttpRequest, serveHttpRouter } from "../src/http-api.ts";

// No `iii.worker.*` gauges and no Effect metrics: nothing in the metric store, which iii cannot clear.
process.env.OTEL_METRICS_ENABLED = "false";

const NAME = `effx-observability-${process.pid}`;
const SECRET = `map-observability-plaintext-${process.pid}`;
const HTTP_URL = process.env.III_HTTP_URL;
const ROUTE: `/${string}` = `/effx-observability/${process.pid}/ping`;

const failures: string[] = [];
const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const outer = defineFunction({
  description: "Logs, traces and calls inner.",
  id: `${NAME}::outer`,
  input: Schema.Struct({}),
  output: Schema.Struct({ traceId: Schema.String }),
});
const inner = defineFunction({
  description: "Called by outer.",
  id: `${NAME}::inner`,
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

const tracesTree = defineFunction({
  description: "The span tree of one trace.",
  id: "engine::traces::tree",
  input: Schema.Struct({ trace_id: Schema.String }),
  output: Schema.Struct({ roots: Schema.Array(Schema.Json) }),
});
const logsList = defineFunction({
  description: "The log records of one trace.",
  id: "engine::logs::list",
  input: Schema.Struct({ trace_id: Schema.String }),
  output: Schema.Struct({ logs: Schema.Array(Schema.Json) }),
});

const outerLive = implement(outer, () =>
  Effect.gen(function* outerHandler() {
    yield* Effect.logInfo("outer started").pipe(
      Effect.annotateLogs({ order: "o-1" })
    );
    yield* Effect.logInfo("inside a log span").pipe(
      Effect.withLogSpan("phase-label")
    );
    (yield* EvlogLogger).set({
      bare: Redacted.make(SECRET),
      labelled: Redacted.make(SECRET, { label: "secret://MAP" }),
    });
    const linked = yield* Effect.makeSpan("map-linked-span");
    linked.end(BigInt(Date.now()) * 1_000_000n, Exit.void);
    yield* Effect.gen(function* innerSpan() {
      yield* Effect.annotateCurrentSpan({
        "map.key": Redacted.make(SECRET, { label: "secret://MAP" }),
        "map.order": "o-1",
      });
      const span = yield* Effect.currentSpan;
      span.event("map-checkpoint", BigInt(Date.now()) * 1_000_000n, {
        step: 1,
      });
      yield* call(inner, {});
    }).pipe(
      Effect.withSpan("map-inner-span", {
        links: [{ attributes: { "map.why": "batch" }, span: linked }],
      })
    );
    const { traceId } = yield* Effect.currentSpan;
    return { traceId };
  }).pipe(Effect.orDie)
);
const innerLive = implement(inner, () =>
  Effect.as(Effect.logInfo("inner ran"), {})
);

// One route through the http worker; its handler calls `inner`.
const router = serveHttpRouter(
  HttpRouter.add(
    "GET",
    ROUTE,
    Effect.as(Effect.orDie(call(inner, {})), HttpServerResponse.text("pong"))
  ),
  [
    {
      description: "Calls inner.",
      id: `${NAME}::ping`,
      input: HttpRequest,
      method: "GET",
      path: ROUTE,
    },
  ]
);

// A span as `engine::traces::tree` returns it: the fields read here, the rest kept as JSON.
const SpanNode = Schema.Struct({
  attributes: Schema.optional(
    Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown]))
  ),
  children: Schema.optional(Schema.Array(Schema.Unknown)),
  name: Schema.String,
});
type Span = typeof SpanNode.Type;
const nodesOf = (nodes: readonly unknown[]): readonly [Span, unknown][] =>
  nodes.flatMap((raw) =>
    Option.match(Schema.decodeUnknownOption(SpanNode)(raw), {
      onNone: () => [],
      onSome: (node) => [[node, raw] as [Span, unknown]],
    })
  );

/** Each span of a tree with its depth and its JSON as stored, parents first. */
const flatten = (
  nodes: readonly unknown[],
  depth = 0
): readonly [Span, number, unknown][] =>
  nodesOf(nodes).flatMap(([node, raw]) => [
    [node, depth, raw] as [Span, number, unknown],
    ...flatten(node.children ?? [], depth + 1),
  ]);
const pathTo = (
  nodes: readonly unknown[],
  name: string,
  trail: readonly string[] = []
): readonly string[] | undefined => {
  for (const [node] of nodesOf(nodes)) {
    const here = [...trail, node.name];
    if (node.name === name) {
      return here;
    }
    const below = pathTo(node.children ?? [], name, here);
    if (below !== undefined) {
      return below;
    }
  }
  return undefined;
};

const readTrace = (traceId: string) =>
  call(tracesTree, { trace_id: traceId }).pipe(
    Effect.map(({ roots }) => roots),
    Effect.filterOrFail((roots) =>
      flatten(roots).some(([node]) => node.name === `execute ${NAME}::inner`)
    ),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 })
  );
const readLogs = (traceId: string) =>
  call(logsList, { trace_id: traceId }).pipe(
    Effect.map(({ logs }) => logs),
    Effect.filterOrFail(
      (logs) =>
        logs.filter((log) => JSON.stringify(log).includes(NAME)).length >= 2
    ),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 })
  );

const program = Effect.gen(function* liveObservability() {
  // The engine may answer before it has the worker's functions: ask again until it has them.
  const { traceId } = yield* call(outer, {}).pipe(
    Effect.retry({
      schedule: Schedule.spaced("200 millis"),
      times: 25,
      while: (error) => error.code === "function_not_found",
    })
  );
  console.log(`trace ${traceId}`);

  const roots = yield* readTrace(traceId);
  const spans = flatten(roots);
  for (const [node, depth] of spans) {
    console.log(`  ${"  ".repeat(depth)}${node.name}`);
  }
  const found = spans.find(([node]) => node.name === "map-inner-span");
  const mapSpan = found?.[0];
  // Its JSON as stored, without the spans under it.
  const shown = JSON.stringify(found?.[2], (key, value: unknown) =>
    key === "children" ? undefined : value
  );
  console.log(`  map-inner-span as stored, without children: ${shown}`);
  check(
    "Effect.withSpan is a span in the engine's trace",
    mapSpan !== undefined
  );
  check(
    "annotateCurrentSpan is an attribute of that span",
    shown.includes('["map.order","o-1"]')
  );
  check(
    "a span event is stored on it, with its attribute",
    shown.includes("map-checkpoint") && shown.includes("step")
  );
  check(
    "a span link is stored on it, with its attribute",
    shown.includes("map.why")
  );
  const path = pathTo(roots, `execute ${NAME}::inner`) ?? [];
  check(
    "one trace across a call: inner's execution sits under map-inner-span",
    path.includes("map-inner-span") &&
      path.some((name) => name.includes(`${NAME}::outer`)),
    path.join(" > ")
  );

  const logs = yield* readLogs(traceId);
  const ours = logs.filter((log) => JSON.stringify(log).includes(NAME));
  for (const log of ours) {
    console.log(`  log record: ${JSON.stringify(log).slice(0, 1200)}`);
  }
  const outerLog = JSON.stringify(
    ours.find((log) => JSON.stringify(log).includes("outer started")) ?? {}
  );
  check(
    "Effect.log* and annotateLogs are on outer's one wide event",
    outerLog.includes("inside a log span") && outerLog.includes("o-1")
  );
  check(
    "withLogSpan lands nowhere: no phase-label in any record",
    !ours.some((log) => JSON.stringify(log).includes("phase-label"))
  );
  const keyAttribute = mapSpan?.attributes?.find(([key]) => key === "map.key");
  console.log(
    `  a Redacted span attribute is stored as: ${JSON.stringify(keyAttribute)}`
  );
  check(
    "a Redacted on the wide event or a span shows no value",
    !JSON.stringify(logs).includes(SECRET) &&
      !JSON.stringify(roots).includes(SECRET)
  );
  check(
    "inner has a wide event of its own in the same trace",
    ours.some((log) => JSON.stringify(log).includes("inner ran"))
  );

  if (HTTP_URL === undefined) {
    console.log("skip HTTP: set III_HTTP_URL to the http worker's address");
    return;
  }
  // A worker's requests carry no trace header of their own (iii-effect's trace-headers.ts), so the
  // request names its span's trace by hand, as an outside caller with a trace of its own would.
  const httpTrace = yield* Effect.gen(function* sendRequest() {
    const span = yield* Effect.currentSpan;
    const traceparent = `00-${span.traceId}-${span.spanId}-01`;
    const response = yield* Effect.promise(
      async () =>
        await fetch(`${HTTP_URL}${ROUTE}`, { headers: { traceparent } })
    );
    const text = yield* Effect.promise(async () => await response.text());
    check("the route answered through the http worker", text === "pong", text);
    return span.traceId;
  }).pipe(Effect.withSpan("map-http-request"));
  const httpRoots = yield* readTrace(httpTrace);
  for (const [node, depth] of flatten(httpRoots)) {
    console.log(`  ${"  ".repeat(depth)}${node.name}`);
  }
  const httpPath = pathTo(httpRoots, `execute ${NAME}::inner`) ?? [];
  check(
    "one trace across HTTP: the route's function and its call sit under the request's span",
    httpPath[0] === "map-http-request" &&
      httpPath.some((name) => name.includes(`${NAME}::ping`)),
    httpPath.join(" > ")
  );
});

const worker = Layer.mergeAll(serve(outerLive, innerLive), router).pipe(
  Layer.provideMerge(
    layer({
      description: "Throwaway worker proving logs and traces on the engine.",
      name: NAME,
      version: "0.0.0-live",
    })
  )
);

console.log(`worker ${NAME}`);
const exit = await Effect.runPromiseExit(program.pipe(Effect.provide(worker)));
if (Exit.isFailure(exit)) {
  console.error(Cause.pretty(exit.cause));
  failures.push("the script failed");
}
console.log(
  "left behind: this run's spans and log records in the engine's trace and log stores, as every call leaves; no metric points."
);
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
