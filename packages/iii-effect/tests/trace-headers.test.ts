import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

import { initOtel, shutdownOtel } from "@iii-dev/helpers/observability";
import { context, propagation, trace } from "@opentelemetry/api";
import { Effect, Layer, Option, Predicate } from "effect";
import { FetchHttpClient, HttpClient, HttpTraceContext } from "effect/http";
import { onTestFinished, test } from "vitest";

import { outboundHttp, sdkTelemetry } from "../src/trace-headers.ts";

/** Headers that would tell an outside host about the call chain a request came from. */
const TRACE_HEADERS = /^(?:traceparent|tracestate|b3|x-b3-.*|baggage)$/u;

/** A host on loopback that answers every request and keeps the headers it was sent. */
const standIn = async (): Promise<{
  readonly url: string;
  readonly received: IncomingHttpHeaders[];
}> => {
  const received: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    received.push(request.headers);
    response.end("ok");
  });
  onTestFinished(() => {
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && !Predicate.isString(address));
  return { received, url: `http://127.0.0.1:${address.port}/` };
};

/** One GET through Effect's fetch client, inside a span and with baggage in the context. */
const send = async (url: string, seam: Layer.Layer<never>) =>
  await Effect.runPromise(
    HttpClient.get(url).pipe(
      Effect.flatMap((response) => response.text),
      Effect.withSpan("a call chain"),
      Effect.provide(
        Layer.mergeAll(
          FetchHttpClient.layer,
          Layer.succeed(
            HttpTraceContext.CurrentBaggage,
            new Map([["iii.tag.message", { value: "a person's words" }]])
          ),
          seam
        )
      )
    )
  );

const traceHeadersOf = (headers: IncomingHttpHeaders): string[] =>
  Object.keys(headers).filter((name) => TRACE_HEADERS.test(name));

test("without the seam, Effect's client tells the host the trace it belongs to", async () => {
  const host = await standIn();
  await send(host.url, Layer.empty);
  assert.equal(host.received.length, 1);
  assert.deepEqual(traceHeadersOf(host.received[0] ?? {}).toSorted(), [
    "b3",
    "traceparent",
  ]);
});

test("with what every worker runs with, a request out carries no trace header", async () => {
  const host = await standIn();
  await send(host.url, outboundHttp);
  assert.equal(host.received.length, 1);
  assert.deepEqual(traceHeadersOf(host.received[0] ?? {}), []);
});

/** No engine listens here: the helpers' connection retries in the background, and fetch is all this tests. */
const NO_ENGINE = "ws://127.0.0.1:9";

/**
 * One plain `fetch` with the SDK's telemetry set up as `telemetry` says, inside a span and with a
 * person's words in the OpenTelemetry baggage, as a call an agent's turn led to has them.
 */
const fetchUnder = async (
  url: string,
  telemetry: Parameters<typeof initOtel>[0]
): Promise<void> => {
  initOtel({ ...telemetry, engineWsUrl: NO_ENGINE, metricsEnabled: false });
  onTestFinished(async () => {
    await shutdownOtel();
  });
  const bag = propagation.createBaggage({
    "iii.session.name": { value: "a title" },
    "iii.tag.message": { value: "a person's words" },
  });
  const span = trace.getTracer("test").startSpan("a call chain");
  const active = propagation.setBaggage(
    trace.setSpan(context.active(), span),
    bag
  );
  const answer = await context.with(active, async () => await fetch(url));
  await answer.text();
  span.end();
};

test("with the SDK's default telemetry, a plain fetch carries the caller's baggage out", async () => {
  const host = await standIn();
  await fetchUnder(host.url, { serviceName: "default" });
  assert.equal(host.received.length, 1);
  assert.match(String(host.received[0]?.baggage), /iii\.tag\.message=/u);
  assert.ok(host.received[0]?.traceparent !== undefined);
});

test("with the SDK's telemetry as every worker sets it, a plain fetch carries no trace header", async () => {
  const host = await standIn();
  await fetchUnder(
    host.url,
    sdkTelemetry({ name: "worker", version: "1.0.0" }, Option.none())
  );
  assert.equal(host.received.length, 1);
  assert.deepEqual(traceHeadersOf(host.received[0] ?? {}), []);
});
