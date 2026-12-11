/* oxlint-disable max-classes-per-file -- an HttpApi, its middleware and their errors are classes. */
// What the Effect map says of serving HTTP through the adapter, with no engine: multipart bodies,
// HttpApi and router middleware, a websocket upgrade, and repeated query keys and headers. Each
// endpoint function is called with the payload the http worker sends.
import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Context, Effect, Exit, Layer, Redacted, Schema, Stream } from "effect";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  Multipart,
} from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
} from "effect/http-api";
import { call, defineFunction } from "iii-effect";
import { InputStream } from "iii-sdk";

import {
  HttpReply,
  HttpRequest,
  serveHttpApi,
  serveHttpRouter,
} from "../src/http-api.ts";
import { testWorker } from "./support/test-worker.ts";

const endpoint = (id: string) =>
  defineFunction({
    description: "",
    id,
    input: HttpRequest,
    output: HttpReply,
  });

type Payload = typeof HttpRequest.Type;

const request = (
  method: string,
  path: string,
  fields: Partial<Payload> = {}
): Payload => ({
  body: null,
  headers: {},
  method,
  path,
  path_params: {},
  query_params: {},
  ...fields,
});

// A form with one field and one file, as a browser sends it.
const BOUNDARY = "map-http-boundary";
const FORM = [
  `--${BOUNDARY}`,
  'Content-Disposition: form-data; name="note"',
  "",
  "hello",
  `--${BOUNDARY}`,
  'Content-Disposition: form-data; name="file"; filename="a.bin"',
  "Content-Type: application/octet-stream",
  "",
  "abcdef",
  `--${BOUNDARY}--`,
  "",
].join("\r\n");

const formRequest = (path: string) =>
  request("POST", path, {
    headers: {
      "content-length": String(FORM.length),
      "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
    },
    request_body: InputStream.from(FORM),
  });

const Uploads = HttpApi.make("uploads").add(
  HttpApiGroup.make("files").add(
    HttpApiEndpoint.post("buffered", "/buffered", {
      payload: Schema.Struct({
        file: Multipart.SingleFileSchema,
        note: Schema.String,
      }).pipe(HttpApiSchema.asMultipart()),
      success: Schema.Struct({ name: Schema.String, note: Schema.String }),
    }),
    HttpApiEndpoint.post("streamed", "/streamed", {
      payload: Schema.Unknown.pipe(HttpApiSchema.asMultipartStream()),
      success: Schema.Array(Schema.String),
    })
  )
);

const describePart = (part: Multipart.Part) =>
  Multipart.isFile(part)
    ? Effect.map(
        Stream.runCollect(part.content),
        (chunks) =>
          `file ${part.key} ${part.name} ${chunks.reduce((size, chunk) => size + chunk.length, 0)} bytes`
      )
    : Effect.succeed(
        Multipart.isField(part) ? `field ${part.key}=${part.value}` : "other"
      );

const UploadsLive = HttpApiBuilder.group(Uploads, "files", (handlers) =>
  handlers
    .handle("buffered", ({ payload }) =>
      Effect.succeed({ name: payload.file.name, note: payload.note })
    )
    .handle("streamed", ({ payload }) =>
      payload.pipe(
        Stream.mapEffect(describePart),
        Stream.runCollect,
        Effect.orDie
      )
    )
);

const uploads = serveHttpApi(Uploads, { prefix: "uploads" }).pipe(
  Layer.provide(UploadsLive)
);

await test("a streamed multipart body (asMultipartStream) reaches the handler part by part, with nothing added", async () => {
  const answer = await Effect.runPromise(
    call(endpoint("uploads::files-streamed"), formRequest("/streamed")).pipe(
      Effect.provide(uploads.pipe(Layer.provideMerge(testWorker())))
    )
  );
  assert.equal(answer?.status_code, 200);
  assert.deepEqual(JSON.parse(answer?.body ?? ""), [
    "field note=hello",
    "file file a.bin 6 bytes",
  ]);
});

await test("a buffered multipart body (asMultipart) needs a FileSystem in the layer: without one the invocation fails", async () => {
  const exit = await Effect.runPromiseExit(
    call(endpoint("uploads::files-buffered"), formRequest("/buffered")).pipe(
      Effect.provide(uploads.pipe(Layer.provideMerge(testWorker())))
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /Service not found: effect\/FileSystem/u);

  const answer = await Effect.runPromise(
    call(endpoint("uploads::files-buffered"), formRequest("/buffered")).pipe(
      Effect.provide(
        uploads.pipe(
          Layer.provide(NodeServices.layer),
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.equal(answer?.status_code, 200);
  assert.deepEqual(JSON.parse(answer?.body ?? ""), {
    name: "a.bin",
    note: "hello",
  });
});

class CurrentUser extends Context.Service<CurrentUser, string>()(
  "map-http/CurrentUser"
) {}

class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 }
) {}

class Authorization extends HttpApiMiddleware.Service<
  Authorization,
  { provides: CurrentUser; requires: never }
>()("map-http/Authorization", {
  error: Unauthorized,
  security: { bearer: HttpApiSecurity.bearer },
}) {}

const Guarded = HttpApi.make("guarded").add(
  HttpApiGroup.make("me")
    .add(HttpApiEndpoint.get("whoami", "/me", { success: Schema.String }))
    .middleware(Authorization)
);

const AuthorizationLive = Layer.succeed(Authorization)({
  bearer: (httpEffect, { credential }) =>
    Redacted.value(credential) === "good-token"
      ? Effect.provideService(httpEffect, CurrentUser, "ana")
      : Effect.fail(new Unauthorized({ message: "bad token" })),
});

const GuardedLive = HttpApiBuilder.group(Guarded, "me", (handlers) =>
  handlers.handle("whoami", () => Effect.service(CurrentUser))
).pipe(Layer.provideMerge(AuthorizationLive));

const whoami = async (authorization: string | undefined) =>
  await Effect.runPromise(
    call(
      endpoint("guarded::me-whoami"),
      request("GET", "/me", {
        headers: authorization === undefined ? {} : { authorization },
      })
    ).pipe(
      Effect.provide(
        serveHttpApi(Guarded, { prefix: "guarded" }).pipe(
          Layer.provide(GuardedLive),
          Layer.provideMerge(testWorker())
        )
      )
    )
  );

await test("an HttpApiMiddleware security middleware runs inside the invocation: its refusal is an answer, its service reaches the handler", async () => {
  const refused = await whoami(undefined);
  assert.equal(refused?.status_code, 401);
  assert.match(refused?.body ?? "", /Unauthorized/u);
  const allowed = await whoami("Bearer good-token");
  assert.equal(allowed?.status_code, 200);
  assert.equal(JSON.parse(allowed?.body ?? ""), "ana");
});

await test("HttpRouter middleware, a route's own and a global one, shapes the answer served through the http worker", async () => {
  const RouteMiddleware = HttpRouter.middleware((httpEffect) =>
    httpEffect.pipe(
      Effect.map(HttpServerResponse.setHeader("x-route", "route"))
    )
  ).layer;
  const GlobalMiddleware = HttpRouter.middleware(
    (httpEffect) =>
      httpEffect.pipe(
        Effect.map(HttpServerResponse.setHeader("x-global", "global"))
      ),
    { global: true }
  );
  const app = Layer.mergeAll(
    HttpRouter.add("GET", "/hello", HttpServerResponse.text("hello")).pipe(
      Layer.provide(RouteMiddleware)
    ),
    GlobalMiddleware
  );
  const answer = await Effect.runPromise(
    call(endpoint("mw::hello"), request("GET", "/hello")).pipe(
      Effect.provide(
        serveHttpRouter(app, [
          {
            description: "A route behind middleware.",
            id: "mw::hello",
            input: HttpRequest,
            method: "GET",
            path: "/hello",
          },
        ]).pipe(Layer.provideMerge(testWorker()))
      )
    )
  );
  assert.equal(answer?.status_code, 200);
  assert.ok(answer?.headers.includes("x-route: route"));
  assert.ok(answer?.headers.includes("x-global: global"));
});

const echoRoute = (id: string, path: string) => ({
  description: "",
  id,
  input: HttpRequest,
  method: "GET",
  path,
});

await test("a websocket upgrade cannot happen: the request the adapter builds fails `upgrade`, which the app answers with 400", async () => {
  const app = HttpRouter.add(
    "GET",
    "/socket",
    Effect.gen(function* upgrade() {
      const incoming = yield* HttpServerRequest.HttpServerRequest;
      yield* incoming.upgrade;
      return HttpServerResponse.text("upgraded");
    })
  );
  const answer = await Effect.runPromise(
    call(
      endpoint("ws::socket"),
      request("GET", "/socket", {
        headers: { connection: "Upgrade", upgrade: "websocket" },
      })
    ).pipe(
      Effect.provide(
        serveHttpRouter(app, [echoRoute("ws::socket", "/socket")]).pipe(
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.equal(answer?.status_code, 400);
});

await test("repeated query keys and headers, when the payload carries them as lists, reach the app repeated", async () => {
  const app = HttpRouter.add(
    "GET",
    "/echo",
    Effect.gen(function* echo() {
      const incoming = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(incoming.url, "http://localhost");
      return HttpServerResponse.jsonUnsafe({
        a: url.searchParams.getAll("a"),
        x: incoming.headers["x-many"],
      });
    })
  );
  const answer = await Effect.runPromise(
    call(
      endpoint("echo::echo"),
      request("GET", "/echo", {
        headers: { "x-many": ["1", "2"] },
        query_params: { a: ["1", "2"] },
      })
    ).pipe(
      Effect.provide(
        serveHttpRouter(app, [echoRoute("echo::echo", "/echo")]).pipe(
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.deepEqual(JSON.parse(answer?.body ?? ""), {
    a: ["1", "2"],
    x: "1, 2",
  });
});
