// `Otlp.layerJson` around a served function, against an HTTP stand-in for a collector: what goes
// to the collector and what stays on the invocation's wide event, with no engine.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Layer, Metric } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Otlp } from "effect/observability";

import { invoke, linesOf } from "./support/map-obs-invoke.ts";

/** A collector that keeps each export's path and JSON body and answers 200. */
const collector = () => {
  const exports: { readonly path: string; readonly body: string }[] = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const { body } = request;
      exports.push({
        body:
          body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "",
        path: url.pathname,
      });
      return HttpClientResponse.fromWeb(
        request,
        new Response("{}", { status: 200 })
      );
    })
  );
  const layer = Otlp.layerJson({
    baseUrl: "http://localhost:4318",
    resource: { serviceName: "map-otlp" },
  }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));
  return {
    bodyOf: (path: string) =>
      exports
        .filter((each) => each.path === path)
        .map(({ body }) => body)
        .join("\n"),
    layer,
  };
};

const latency = Metric.histogram("map_otlp_latency_ms", {
  boundaries: Metric.boundariesFromIterable([10, 20]),
});

await test("Otlp.layerJson beside the worker: logs go to the collector and stay on the wide event; spans, events, links and histograms reach the collector", async () => {
  const otlp = collector();
  const { events } = await invoke(
    Effect.gen(function* traced() {
      yield* Effect.logInfo("to both places");
      const linked = yield* Effect.makeSpan("linked-span");
      linked.end(BigInt(Date.now()) * 1_000_000n, Exit.void);
      yield* Effect.gen(function* inner() {
        yield* Effect.annotateCurrentSpan({ "order.id": "o-1" });
        const span = yield* Effect.orDie(Effect.currentSpan);
        span.event("checkpoint", BigInt(Date.now()) * 1_000_000n, {
          step: 1,
        });
        yield* Metric.update(latency, 15);
      }).pipe(
        Effect.withSpan("inner-span", {
          links: [{ attributes: { why: "batch" }, span: linked }],
        })
      );
    }),
    { around: otlp.layer }
  );
  const [event] = events;
  assert.ok(event !== undefined);
  assert.deepEqual(
    linesOf(event).map(({ message }) => message),
    ["to both places"]
  );
  assert.match(otlp.bodyOf("/v1/logs"), /to both places/u);
  const traces = otlp.bodyOf("/v1/traces");
  for (const part of ["inner-span", "order.id", "checkpoint", "links", "why"]) {
    assert.ok(traces.includes(part), `${part} in ${traces}`);
  }
  // A native OTLP histogram, buckets and bounds as they are: what the engine's SDK path cannot carry.
  assert.match(
    otlp.bodyOf("/v1/metrics"),
    /"name":"map_otlp_latency_ms","unit":"","histogram":\{[^}]*"count":1,[^}]*"bucketCounts":\[0,1,0\],"explicitBounds":\[10,20\]/u
  );
});
