// What the Effect map says of outbound HTTP from a worker, with no engine: `HttpClient` through
// `FetchHttpClient`, and `HttpApiClient` on it, send no trace header with a request, whatever the
// invocation's trace (iii-effect's trace-headers.ts). The server they call is an HttpApi on a port
// of the test's own.
import assert from "node:assert/strict";
import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
} from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import { testWorker } from "./support/test-worker.ts";

// The traceparent each request arrived with.
const Echo = HttpApi.make("echo").add(
  HttpApiGroup.make("trace").add(
    HttpApiEndpoint.get("seen", "/trace", {
      success: Schema.Struct({ traceparent: Schema.String }),
    })
  )
);

const EchoLive = HttpApiBuilder.group(Echo, "trace", (handlers) =>
  handlers.handle("seen", () =>
    Effect.map(
      Effect.service(HttpServerRequest.HttpServerRequest),
      (request) => ({
        traceparent: request.headers.traceparent ?? "",
      })
    )
  )
);

const echoServer = HttpRouter.serve(
  HttpApiBuilder.layer(Echo).pipe(Layer.provide(EchoLive)),
  { disableListenLog: true, disableLogger: true }
).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0 })));

const Seen = Schema.Struct({
  apiClient: Schema.String,
  httpClient: Schema.String,
  invocation: Schema.String,
});

const probe = defineFunction({
  description:
    "Calls the echo server two ways and says which trace each request carried.",
  id: "outbound::probe",
  input: Schema.Struct({ url: Schema.String }),
  output: Seen,
});

const traceIdOf = (traceparent: string) => traceparent.split("-")[1] ?? "";

const probeLive = implement(probe, ({ url }) =>
  Effect.gen(function* outbound() {
    const span = yield* Effect.orDie(Effect.currentSpan);
    const client = yield* HttpApiClient.make(Echo, { baseUrl: url });
    const typed = yield* client.trace.seen();
    const plain = yield* HttpClient.get(`${url}/trace`).pipe(
      Effect.flatMap((response) => response.json)
    );
    const decoded = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ traceparent: Schema.String })
    )(plain);
    return {
      apiClient: traceIdOf(typed.traceparent),
      httpClient: traceIdOf(decoded.traceparent),
      invocation: span.traceId,
    };
  }).pipe(Effect.orDie)
);

test("HttpClient and HttpApiClient through FetchHttpClient carry no trace to the service they call", async () => {
  const program = Effect.gen(function* caller() {
    const url = yield* HttpServer.addressFormattedWith(Effect.succeed);
    const own = yield* Effect.orDie(Effect.currentSpan);
    const seen = yield* call(probe, { url });
    return { caller: own.traceId, seen };
  }).pipe(Effect.withSpan("caller"));
  const { caller, seen } = await Effect.runPromise(
    program.pipe(
      Effect.provide(
        serve(probeLive).pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provideMerge(echoServer),
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.equal(seen.invocation, caller);
  assert.equal(seen.apiClient, "");
  assert.equal(seen.httpClient, "");
});
