/* oxlint-disable max-classes-per-file -- an HttpApi, its middleware and their errors are classes. */
// The Effect map's HTTP rows on an engine. A throwaway worker serves an HttpApi and an HttpRouter
// app through the engine's http worker. On any engine it reads what the registry shows of an
// endpoint (`engine::functions::info`). With III_HTTP_URL, the http worker's own address, it also
// sends real HTTP: multipart bodies, a security middleware, repeated query keys and headers, the
// body limit, a websocket upgrade, and a body sent slowly. Exits non-zero on a failed check.
//   III_URL=<engine> [III_HTTP_URL=<http worker address>] OTEL_ENABLED=false node packages/iii-effect-adapters/live/map-http-engine.ts
import { request as httpRequest } from "node:http";

import { NodeServices } from "@effect/platform-node";
import {
  Context,
  Effect,
  Layer,
  Predicate,
  Redacted,
  Schema,
  Stream,
} from "effect";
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
import { call, defineFunction, layer } from "iii-effect";

import { HttpRequest, serveHttpApi, serveHttpRouter } from "../src/http-api.ts";

const HTTP_URL = process.env.III_HTTP_URL;
const NAME = `effx-http-${process.pid}`;
const BASE: `/${string}` = `/effx-http/${process.pid}`;
const MIB = 1024 * 1024;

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

const Api = HttpApi.make("map").add(
  HttpApiGroup.make("items").add(
    HttpApiEndpoint.post("rename", `${BASE}/items/:id`, {
      params: { id: Schema.String },
      payload: Schema.Struct({ name: Schema.NonEmptyString }),
      success: Schema.Struct({ id: Schema.String, name: Schema.String }),
    })
  ),
  HttpApiGroup.make("files").add(
    HttpApiEndpoint.post("buffered", `${BASE}/buffered`, {
      payload: Schema.Struct({
        file: Multipart.SingleFileSchema,
        note: Schema.String,
      }).pipe(HttpApiSchema.asMultipart()),
      success: Schema.Struct({ name: Schema.String, note: Schema.String }),
    }),
    HttpApiEndpoint.post("streamed", `${BASE}/streamed`, {
      payload: Schema.Unknown.pipe(HttpApiSchema.asMultipartStream()),
      success: Schema.Array(Schema.String),
    })
  ),
  HttpApiGroup.make("me")
    .add(
      HttpApiEndpoint.get("whoami", `${BASE}/me`, { success: Schema.String })
    )
    .middleware(Authorization)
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

const groups = Layer.mergeAll(
  HttpApiBuilder.group(Api, "items", (handlers) =>
    handlers.handle("rename", ({ params, payload }) =>
      Effect.succeed({ id: params.id, name: payload.name })
    )
  ),
  HttpApiBuilder.group(Api, "files", (handlers) =>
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
  ),
  HttpApiBuilder.group(Api, "me", (handlers) =>
    handlers.handle("whoami", () => Effect.service(CurrentUser))
  )
).pipe(
  Layer.provideMerge(
    Layer.succeed(Authorization)({
      bearer: (httpEffect, { credential }) =>
        Redacted.value(credential) === "good-token"
          ? Effect.provideService(httpEffect, CurrentUser, "ana")
          : Effect.fail(new Unauthorized({ message: "bad token" })),
    })
  )
);

const incoming = Effect.service(HttpServerRequest.HttpServerRequest);

const routes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    `${BASE}/echo`,
    incoming.pipe(
      Effect.map((request) =>
        HttpServerResponse.jsonUnsafe({
          a: new URL(request.url, "http://localhost").searchParams.getAll("a"),
          many: request.headers["x-many"] ?? null,
        })
      )
    )
  ),
  HttpRouter.add(
    "POST",
    `${BASE}/size`,
    Effect.gen(function* size() {
      const startedAt = Date.now();
      const request = yield* incoming;
      const bytes = yield* Effect.orDie(request.arrayBuffer);
      return HttpServerResponse.jsonUnsafe({
        bytes: bytes.byteLength,
        startedAt,
      });
    })
  ),
  HttpRouter.add(
    "GET",
    `${BASE}/socket`,
    Effect.gen(function* socket() {
      const request = yield* incoming;
      yield* request.upgrade;
      return HttpServerResponse.text("upgraded");
    })
  )
);

const route = (method: string, path: string, verb: string) => ({
  description: `${method} ${path} for the Effect map's HTTP rows.`,
  id: `${NAME}::${verb}`,
  input: HttpRequest,
  method,
  path,
});

const app = Layer.mergeAll(
  serveHttpApi(Api, { prefix: NAME }).pipe(Layer.provide(groups)),
  serveHttpRouter(routes, [
    route("GET", `${BASE}/echo`, "echo"),
    route("POST", `${BASE}/size`, "size"),
    route("GET", `${BASE}/socket`, "socket"),
  ])
).pipe(
  // A buffered multipart body is written to temporary files.
  Layer.provide(NodeServices.layer),
  Layer.provideMerge(
    layer({
      description: "Throwaway worker proving the Effect map's HTTP rows.",
      name: NAME,
      version: "0.0.0-live",
    })
  )
);

const failures: string[] = [];
const check = (label: string, ok: boolean, detail: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
  if (!ok) {
    failures.push(label);
  }
};

const functionInfo = defineFunction({
  description: "What the registry holds of one function.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({ request_schema: Schema.optionalKey(Schema.Json) }),
});

const pick = (value: unknown, ...path: readonly string[]): unknown => {
  let current = value;
  for (const key of path) {
    current = Predicate.hasProperty(current, key) ? current[key] : undefined;
  }
  return current;
};

const registry = Effect.gen(function* registry() {
  const { request_schema: schema } = yield* call(functionInfo, {
    function_id: `${NAME}::items-rename`,
  });
  // The endpoint's documentation is the one entry of `allOf`, beside the payload's own fields.
  const documented = pick(schema, "allOf", "0", "properties");
  const name = pick(documented, "body", "properties", "name");
  const id = pick(documented, "path_params", "properties", "id");
  check(
    "openapi",
    pick(name, "minLength") === 1 && pick(id, "type") === "string",
    `engine::functions::info ${NAME}::items-rename: body.name ${JSON.stringify(name)}, path_params.id ${JSON.stringify(id)}`
  );
});

/** One request through node:http, so headers can repeat and the body can come in timed chunks. */
interface Raw {
  readonly status: number;
  readonly body: string;
}
const raw = (
  method: string,
  path: string,
  headers: readonly string[],
  chunks: readonly Uint8Array[] = [],
  gapMs = 0
) =>
  Effect.callback<Raw & { readonly lastChunkAt: number }>((resume) => {
    let lastChunkAt = 0;
    const outgoing = httpRequest(
      `${HTTP_URL}${path}`,
      { headers: [...headers], method },
      (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => {
          parts.push(part);
        });
        response.on("end", () => {
          resume(
            Effect.succeed({
              body: Buffer.concat(parts).toString("utf-8"),
              lastChunkAt,
              status: response.statusCode ?? 0,
            })
          );
        });
      }
    );
    outgoing.on("error", (error) => {
      resume(Effect.die(error));
    });
    const send = (index: number) => {
      const chunk = chunks[index];
      if (chunk === undefined) {
        outgoing.end();
        return;
      }
      lastChunkAt = Date.now();
      outgoing.write(chunk);
      setTimeout(() => {
        send(index + 1);
      }, gapMs);
    };
    send(0);
  });

const form = () => {
  const data = new FormData();
  data.append("note", "hello");
  data.append("file", new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])]), "a.bin");
  return data;
};

const send = (path: string, init: RequestInit = {}) =>
  Effect.promise(async () => {
    const response = await fetch(`${HTTP_URL}${path}`, init);
    return { body: await response.text(), status: response.status };
  });

const overHttp = Effect.gen(function* overHttp() {
  const streamed = yield* send(`${BASE}/streamed`, {
    body: form(),
    method: "POST",
  });
  check(
    "multipart stream",
    streamed.status === 200 &&
      streamed.body === '["field note=hello","file file a.bin 6 bytes"]',
    `POST streamed (FormData) -> ${streamed.status} ${streamed.body}`
  );
  const buffered = yield* send(`${BASE}/buffered`, {
    body: form(),
    method: "POST",
  });
  check(
    "multipart buffered",
    buffered.status === 200 &&
      buffered.body === '{"name":"a.bin","note":"hello"}',
    `POST buffered (FormData), NodeServices.layer provided -> ${buffered.status} ${buffered.body}`
  );

  const refused = yield* send(`${BASE}/me`);
  const allowed = yield* send(`${BASE}/me`, {
    headers: { authorization: "Bearer good-token" },
  });
  check(
    "middleware",
    refused.status === 401 &&
      allowed.status === 200 &&
      allowed.body === '"ana"',
    `GET me -> ${refused.status}; with a bearer token -> ${allowed.status} ${allowed.body}`
  );

  // Repeated keys: node:http sends each header line as given.
  const echoed = yield* raw("GET", `${BASE}/echo?a=1&a=2`, [
    "x-many",
    "1",
    "x-many",
    "2",
  ]);
  // The http worker keeps the last value of each, so only it reaches the app.
  check(
    "repeated",
    echoed.status === 200 && echoed.body === '{"a":["2"],"many":"2"}',
    `GET echo?a=1&a=2 with x-many: 1 and x-many: 2 -> ${echoed.status}, the app saw ${echoed.body}`
  );

  const limit = 16 * MIB;
  const atLimit = yield* raw(
    "POST",
    `${BASE}/size`,
    ["content-type", "application/octet-stream"],
    [new Uint8Array(limit)]
  );
  const overLimit = yield* raw(
    "POST",
    `${BASE}/size`,
    ["content-type", "application/octet-stream"],
    [new Uint8Array(limit + 1)]
  );
  check(
    "body limit",
    atLimit.status === 200 &&
      atLimit.body.includes(`"bytes":${limit}`) &&
      overLimit.status === 413,
    `POST 16 MiB -> ${atLimit.status}; 16 MiB + 1 byte -> ${overLimit.status}`
  );

  const upgrade = yield* raw("GET", `${BASE}/socket`, [
    "connection",
    "Upgrade",
    "upgrade",
    "websocket",
    "sec-websocket-version",
    "13",
    "sec-websocket-key",
    "dGhlIHNhbXBsZSBub25jZQ==",
  ]);
  check(
    "upgrade",
    upgrade.status === 400,
    `GET socket asking for a websocket -> ${upgrade.status} (101 would be an upgrade)`
  );

  // A body in three parts, 700 ms apart: the handler starts only once the last one is in.
  const slow = yield* raw(
    "POST",
    `${BASE}/size`,
    [
      "content-type",
      "application/octet-stream",
      "transfer-encoding",
      "chunked",
    ],
    [new Uint8Array(10), new Uint8Array(10), new Uint8Array(10)],
    700
  );
  const startedAt = Number(pick(JSON.parse(slow.body), "startedAt"));
  check(
    "request stream",
    slow.status === 200 && startedAt >= slow.lastChunkAt,
    `POST size, chunked over 1.4 s -> ${slow.status} ${slow.body}; the handler started ${startedAt - slow.lastChunkAt} ms after the last chunk was written`
  );
});

const program = Effect.gen(function* liveMap() {
  yield* registry;
  if (HTTP_URL === undefined) {
    console.log("skip HTTP: III_HTTP_URL is not set");
    return;
  }
  console.log(`http worker at ${HTTP_URL}, routes under ${BASE}`);
  yield* overHttp;
}).pipe(Effect.provide(app));

await Effect.runPromise(program);
console.log(
  failures.length === 0 ? "all checks passed" : `failed: ${failures.join(", ")}`
);
process.exit(failures.length === 0 ? 0 : 1);
