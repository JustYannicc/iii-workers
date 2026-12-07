/* oxlint-disable max-classes-per-file -- an HttpApi and its tagged error are both classes. */
// serveHttpApi without an engine: each endpoint function is called with the payload the http
// worker sends (as `engine::functions::info http::on-request` describes it on iii 0.27.1).
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Cause,
  Effect,
  Exit,
  Layer,
  Predicate,
  Schema,
  Stream,
  Tracer,
} from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
  OpenApi,
} from "effect/http-api";
import { call, defineFunction } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { InputStream, OutputStream } from "iii-sdk";

import {
  httpApiRoutes,
  HttpReply,
  HttpRequest,
  serveHttpApi,
  serveHttpRouter,
} from "../src/http-api.ts";
import { reply } from "../src/http-payload.ts";
import { testWorker } from "./support/test-worker.ts";

type Observer = Parameters<NonNullable<TestLayerOptions["onObserve"]>>[0];

class Missing extends Schema.TaggedError<Missing>()(
  "Missing",
  { id: Schema.String },
  { httpApiStatus: 404 }
) {}

const Item = Schema.Struct({ id: Schema.String, name: Schema.String });

class Api extends HttpApi.make("shop").add(
  HttpApiGroup.make("items").add(
    HttpApiEndpoint.get("getItem", "/items/:id", {
      error: Missing,
      params: { id: Schema.String },
      success: Item,
    }).annotate(OpenApi.Summary, "Read one item"),
    HttpApiEndpoint.post("create", "/items", {
      payload: Schema.Struct({
        name: Schema.NonEmptyString,
        quantity: Schema.Int.check(Schema.isGreaterThan(0)),
      }),
      success: Item,
    }),
    HttpApiEndpoint.get("ticks", "/ticks", {
      success: HttpApiSchema.StreamSse({ data: Schema.Int }),
    }),
    HttpApiEndpoint.get("crash", "/crash", { success: Item })
  )
) {}

const ItemsLive = HttpApiBuilder.group(Api, "items", (handlers) =>
  handlers
    .handle("getItem", ({ params }) =>
      params.id === "missing"
        ? Effect.fail(new Missing({ id: params.id }))
        : Effect.succeed({ id: params.id, name: "tea" })
    )
    .handle("create", ({ payload }) =>
      Effect.succeed({ id: "new", name: payload.name })
    )
    .handle("ticks", () => Effect.succeed(Stream.make(1, 2, 3)))
    .handle("crash", () => Effect.die(new Error("boom")))
);

const served = (seen: Observer[] = []) =>
  serveHttpApi(Api, { prefix: "shop" }).pipe(
    Layer.provide(ItemsLive),
    Layer.provideMerge(
      testWorker({
        onObserve: (observer) => {
          seen.push(observer);
        },
      })
    )
  );

const run = async <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<ReturnType<typeof served>>>
) => await Effect.runPromise(effect.pipe(Effect.provide(served())));

const endpoint = (id: string) =>
  defineFunction({
    description: "",
    id,
    input: HttpRequest,
    output: HttpReply,
  });

// What the http worker sends: the route's template, its params, lower-cased headers, the body
// parsed as JSON (null when there is none) and, through the engine, the two streams.
type Payload = typeof HttpRequest.Type;

const request = (
  method: string,
  path: string,
  fields: Partial<Payload> = {}
): Payload => ({
  body: null,
  headers: { host: "127.0.0.1:3111", "user-agent": "curl/8.7.1" },
  method,
  path,
  path_params: {},
  query_params: {},
  ...fields,
});

const json = { "content-type": "application/json" };

// What the engine shows as the function's request_format, as text to match against.
const format = (input: Schema.Top) =>
  JSON.stringify(Schema.toJsonSchemaDocument(input).schema);

await test("a GET with a path parameter answers the handler's JSON", async () => {
  const answer = await run(
    call(
      endpoint("shop::items-get-item"),
      request("GET", "/items/:id", { path_params: { id: "a1" } })
    )
  );
  assert.equal(answer?.status_code, 200);
  assert.deepEqual(JSON.parse(answer?.body ?? ""), { id: "a1", name: "tea" });
  assert.ok(answer?.headers.includes("content-type: application/json"));
});

await test("a POST body arrives as the exact bytes and is decoded by the endpoint's schema", async () => {
  const bytes = JSON.stringify({ name: "tea", quantity: 2 });
  const answer = await run(
    call(
      endpoint("shop::items-create"),
      request("POST", "/items", {
        body: { name: "tea", quantity: 2 },
        headers: { ...json, "content-length": String(bytes.length) },
        request_body: InputStream.from(bytes),
      })
    )
  );
  assert.equal(answer?.status_code, 200);
  assert.deepEqual(JSON.parse(answer?.body ?? ""), { id: "new", name: "tea" });
});

await test("a bad body is the API's own 400, as a successful invocation", async () => {
  const answer = await run(
    call(
      endpoint("shop::items-create"),
      request("POST", "/items", {
        body: { name: "", quantity: -1 },
        headers: json,
      })
    )
  );
  assert.equal(answer?.status_code, 400);
});

await test("a typed error answers with the status its schema declares", async () => {
  const answer = await run(
    call(
      endpoint("shop::items-get-item"),
      request("GET", "/items/:id", { path_params: { id: "missing" } })
    )
  );
  assert.equal(answer?.status_code, 404);
  assert.deepEqual(JSON.parse(answer?.body ?? ""), {
    _tag: "Missing",
    id: "missing",
  });
});

await test("a defect fails the invocation", async () => {
  const failure = await run(
    Effect.flip(call(endpoint("shop::items-crash"), request("GET", "/crash")))
  );
  assert.equal(failure._tag, "CallFailed");
  assert.match(failure.message, /boom/u);
});

await test("an SSE answer is streamed to the response channel", async () => {
  const chunks: Uint8Array[] = [];
  const response = OutputStream.to(
    new WritableStream<Uint8Array>({
      write: (chunk) => {
        chunks.push(chunk);
      },
    })
  );
  const answer = await run(
    call(endpoint("shop::items-ticks"), request("GET", "/ticks", { response }))
  );
  assert.equal(answer, null);
  const text = Buffer.concat(chunks).toString("utf-8");
  assert.match(text, /data: 1\n\n.*data: 2\n\n.*data: 3\n\n/su);
});

await test("each endpoint is one http::on-request observer, its method and :name path, under a stable id", async () => {
  const seen: Observer[] = [];
  await Effect.runPromise(Effect.provide(Effect.void, served(seen)));
  assert.deepEqual(seen, [
    {
      source: {
        args: { method: "GET", path: "/items/:id" },
        function_id: "http::on-request",
      },
      options: { id: "shop::items-get-item#route" },
      target: "shop::items-get-item",
    },
    {
      source: {
        args: { method: "POST", path: "/items" },
        function_id: "http::on-request",
      },
      options: { id: "shop::items-create#route" },
      target: "shop::items-create",
    },
    {
      source: {
        args: { method: "GET", path: "/ticks" },
        function_id: "http::on-request",
      },
      options: { id: "shop::items-ticks#route" },
      target: "shop::items-ticks",
    },
    {
      source: {
        args: { method: "GET", path: "/crash" },
        function_id: "http::on-request",
      },
      options: { id: "shop::items-crash#route" },
      target: "shop::items-crash",
    },
  ]);
});

const collect = () => {
  const chunks: Uint8Array[] = [];
  const response = OutputStream.to(
    new WritableStream<Uint8Array>({
      write: (chunk) => {
        chunks.push(chunk);
      },
    })
  );
  return { bytes: () => Buffer.concat(chunks), response };
};

await test("text in a charset other than UTF-8 goes back byte for byte, through the response stream", async () => {
  const latin1 = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
  const { bytes, response } = collect();
  const answer = await Effect.runPromise(
    reply(
      HttpServerResponse.uint8Array(latin1, {
        contentType: "text/plain; charset=ISO-8859-1",
      }),
      response
    )
  );
  assert.equal(answer, null);
  assert.deepEqual(new Uint8Array(bytes()), latin1);
});

await test("a buffered answer keeps every Set-Cookie", async () => {
  const answer = await Effect.runPromise(
    reply(
      HttpServerResponse.text("ok").pipe(
        HttpServerResponse.setCookieUnsafe("a", "1"),
        HttpServerResponse.setCookieUnsafe("b", "2")
      ),
      undefined
    )
  );
  assert.deepEqual(
    answer?.headers.filter((line) => line.startsWith("set-cookie")),
    ["set-cookie: a=1", "set-cookie: b=2"]
  );
});

// The http worker takes a segment that starts with `:` as a parameter and every other segment
// literally, so `/v1/user-:id` would never match a request.
await test("a path the http worker cannot route stops the layer when it is built", async () => {
  for (const path of ["/files/*", "/users/user-:id"] as const) {
    const Wild = HttpApi.make("wild").add(
      HttpApiGroup.make("files").add(
        HttpApiEndpoint.get("any", path, { success: Schema.String })
      )
    );
    // oxlint-disable-next-line no-await-in-loop -- one path after the other keeps the failure readable
    const exit = await Effect.runPromiseExit(
      Effect.provide(
        Effect.void,
        serveHttpApi(Wild, { prefix: "wild" }).pipe(
          Layer.provide(
            HttpApiBuilder.group(Wild, "files", (handlers) =>
              handlers.handle("any", () => Effect.succeed(""))
            )
          ),
          Layer.provide(testWorker())
        )
      )
    );
    assert.ok(Exit.isFailure(exit), path);
    assert.ok(Cause.pretty(exit.cause).includes(`GET ${path}`), path);
  }
});

await test("request_format of a recursive payload ends", () => {
  interface Node {
    readonly children: readonly Node[];
    readonly name: string;
  }
  const Tree = Schema.Struct({
    children: Schema.Array(Schema.suspend((): Schema.Codec<Node> => Tree)),
    name: Schema.String,
  }).annotate({ identifier: "Tree" });
  class Trees extends HttpApi.make("trees").add(
    HttpApiGroup.make("trees").add(
      HttpApiEndpoint.post("plant", "/trees", {
        payload: Tree,
        success: Schema.String,
      })
    )
  ) {}
  const [plant] = httpApiRoutes(Trees, { prefix: "trees" });
  assert.match(format(plant?.input ?? HttpRequest), /"body":\{.*"children"/u);
});

await test("function ids are <prefix>::<group>-<endpoint> and request_format documents the endpoint", () => {
  const routes = httpApiRoutes(Api, { prefix: "shop" });
  assert.deepEqual(
    routes.map((route) => route.id),
    [
      "shop::items-get-item",
      "shop::items-create",
      "shop::items-ticks",
      "shop::items-crash",
    ]
  );
  const [getItem, create] = routes;
  assert.equal(getItem?.description, "GET /items/:id: Read one item");
  const getFormat = format(getItem?.input ?? HttpRequest);
  assert.match(
    getFormat,
    /"path_params":\{"properties":\{"id":\{"type":"string"\}\},"required":\["id"\]/u
  );
  const createFormat = format(create?.input ?? HttpRequest);
  assert.match(createFormat, /"body":\{.*"name":\{.*"minLength":1/u);
  assert.match(createFormat, /"required":\["name","quantity"\]/u);
});

await test("the app's server span sits under the invocation's span, whatever traceparent the request carried", async () => {
  const CLIENT_TRACE = "0af7651916cd43dd8448eb211c80319c";
  const route = {
    description: "Where the request's span sits.",
    id: "spans::where",
    input: HttpRequest,
    method: "GET",
    path: "/where",
  };
  const app = HttpRouter.add(
    "GET",
    "/where",
    Effect.map(Effect.orDie(Effect.currentParentSpan), (span) =>
      HttpServerResponse.jsonUnsafe({ traceId: span.traceId })
    )
  );
  const program = Effect.gen(function* callerSpan() {
    const caller = yield* Effect.orDie(Effect.currentSpan);
    const answer = yield* call(
      endpoint("spans::where"),
      request("GET", "/where", {
        headers: {
          b3: `${CLIENT_TRACE}-b7ad6b7169203331-1`,
          traceparent: `00-${CLIENT_TRACE}-b7ad6b7169203331-01`,
        },
      })
    );
    return { answer, caller: caller.traceId };
  }).pipe(Effect.withSpan("caller"));
  // A tracer other than the native one, as with OpenTelemetry on: only then does the app open its
  // own server span from the request's headers.
  const recording = Tracer.make({
    span: (options) => Tracer.nativeTracer.span(options),
  });
  const { answer, caller } = await Effect.runPromise(
    program.pipe(
      Effect.provide(
        serveHttpRouter(app, [route]).pipe(Layer.provideMerge(testWorker()))
      ),
      Effect.provideService(Tracer.Tracer, recording)
    )
  );
  const seen: unknown = JSON.parse(answer?.body ?? "{}");
  const traceId = Predicate.hasProperty(seen, "traceId") ? seen.traceId : "";
  assert.equal(traceId, caller);
  assert.notEqual(traceId, CLIENT_TRACE);
});
