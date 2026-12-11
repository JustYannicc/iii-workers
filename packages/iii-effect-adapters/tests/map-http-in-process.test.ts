// What the Effect map says of HTTP that needs nothing on iii: a web handler with no port, and a
// port of the worker's own through `NodeHttpServer`, whose requests are not invocations.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer, Schema } from "effect";
import {
  HttpEffect,
  HttpRouter,
  HttpServer,
  HttpServerResponse,
} from "effect/http";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve } from "iii-effect";

import { testWorker } from "./support/test-worker.ts";

const Hello = HttpRouter.add(
  "GET",
  "/hello",
  HttpServerResponse.text("hello")
).pipe(Layer.provide(HttpServer.layerServices));

await test("HttpRouter.toWebHandler answers a web Request with no port and no engine", async () => {
  const { dispose, handler } = HttpRouter.toWebHandler(Hello, {
    disableLogger: true,
  });
  try {
    const response = await handler(new Request("http://localhost/hello"));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "hello");
    const missing = await handler(new Request("http://localhost/nothing"));
    assert.equal(missing.status, 404);
  } finally {
    await dispose();
  }
});

await test("HttpEffect.toWebHandler turns one Effect into a web handler", async () => {
  const handler = HttpEffect.toWebHandler(
    Effect.succeed(HttpServerResponse.jsonUnsafe({ ok: true }))
  );
  const response = await handler(new Request("http://localhost/anything"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

const ping = defineFunction({
  description: "Answers pong.",
  id: "own-port::ping",
  input: Schema.Struct({}),
  output: Schema.String,
});

await test("NodeHttpServer.layer serves a port of the worker's own: its requests are not invocations, so they leave no wide event", async () => {
  const events: WideEvent[] = [];
  const worker = Layer.mergeAll(
    serve(implement(ping, () => Effect.succeed("pong"))),
    HttpRouter.serve(Hello, { disableListenLog: true, disableLogger: true })
  ).pipe(
    Layer.provideMerge(NodeHttpServer.layer(createServer, { port: 0 })),
    Layer.provideMerge(
      testWorker({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const program = Effect.gen(function* ownPort() {
    const url = yield* HttpServer.addressFormattedWith(Effect.succeed);
    const response = yield* Effect.promise(
      async () => await fetch(`${url}/hello`)
    );
    const text = yield* Effect.promise(async () => await response.text());
    const answer = yield* call(ping, {});
    return { answer, status: response.status, text };
  });
  const { answer, status, text } = await Effect.runPromise(
    program.pipe(Effect.provide(worker))
  );
  assert.equal(status, 200);
  assert.equal(text, "hello");
  assert.equal(answer, "pong");
  // The one wide event is the call to the served function; the HTTP request made none.
  assert.deepEqual(
    events.map((event) => event.action),
    ["own-port::ping"]
  );
});
