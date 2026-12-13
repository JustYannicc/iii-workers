// Proof on an engine: a throwaway worker serves a two-endpoint HttpApi and a two-route HttpRouter
// app through the engine's http worker, and this script calls them over HTTP at III_HTTP_URL. It
// also starts a rival worker on the same routes and restarts the worker. Exits non-zero on a
// failed check.
//   III_URL=<engine> III_HTTP_URL=<http worker address> OTEL_ENABLED=false node packages/iii-effect-adapters/live/http-api.ts
// With OpenTelemetry on (the default) it also prints the trace of one request.
import {
  Cause,
  Effect,
  Exit,
  Layer,
  Predicate,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import { call, defineFunction, layer } from "iii-effect";

import { HttpRequest, serveHttpApi, serveHttpRouter } from "../src/http-api.ts";

// The http worker's own default port (its config.rs); pass the engine's real address.
const HTTP_URL = process.env.III_HTTP_URL ?? "http://127.0.0.1:3111";
const BASE: `/${string}` = `/signalbox-live-http/${process.pid}`;
const PREFIX = `signalbox-live-http-${process.pid}`;
const TRACING = process.env.OTEL_ENABLED !== "false";

class NoSuchName extends Schema.TaggedError<NoSuchName>()(
  "NoSuchName",
  { name: Schema.String },
  { httpApiStatus: 404 }
) {}

const Api = HttpApi.make("live").add(
  HttpApiGroup.make("greetings").add(
    HttpApiEndpoint.get("hello", `${BASE}/hello/:name`, {
      error: NoSuchName,
      params: { name: Schema.String },
      success: Schema.Struct({ greeting: Schema.String }),
    }),
    HttpApiEndpoint.post("count", `${BASE}/count`, {
      payload: Schema.Struct({
        to: Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 })),
      }),
      success: HttpApiSchema.StreamSse({ data: Schema.Int }),
    })
  )
);

const GreetingsLive = HttpApiBuilder.group(Api, "greetings", (handlers) =>
  handlers
    .handle("hello", ({ params }) =>
      params.name === "nobody"
        ? Effect.fail(new NoSuchName({ name: params.name }))
        : Effect.succeed({ greeting: `hello ${params.name}` })
    )
    .handle("count", ({ payload }) =>
      Effect.succeed(
        Stream.fromSchedule(Schedule.spaced("300 millis")).pipe(
          Stream.take(payload.to),
          Stream.map((tick) => tick + 1)
        )
      )
    )
);

const BYTES = Uint8Array.from({ length: 256 }, (_, index) => index);

// A plain router: a router cannot be listed, so its routes are named by hand.
const router = serveHttpRouter(
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      `${BASE}/plain`,
      HttpServerResponse.text("plain text")
    ),
    HttpRouter.add(
      "GET",
      `${BASE}/bytes`,
      HttpServerResponse.uint8Array(BYTES, {
        contentType: "application/octet-stream",
      })
    )
  ),
  [
    {
      description: "A text answer from an HttpRouter app.",
      id: `${PREFIX}::plain`,
      input: HttpRequest,
      method: "GET",
      path: `${BASE}/plain`,
    },
    {
      description: "A binary answer from an HttpRouter app.",
      id: `${PREFIX}::bytes`,
      input: HttpRequest,
      method: "GET",
      path: `${BASE}/bytes`,
    },
  ]
);

const api = (prefix: string) =>
  serveHttpApi(Api, { prefix }).pipe(Layer.provide(GreetingsLive));

const worker = (name: string) =>
  layer({
    description:
      "Throwaway worker proving serveHttpApi through the http worker.",
    name,
    version: "0.0.0-live",
  });

const NAME = `signalbox-live-http-${process.pid}`;

const tracesTree = defineFunction({
  description: "The span tree of one trace.",
  id: "engine::traces::tree",
  input: Schema.Struct({ trace_id: Schema.String }),
  output: Schema.Struct({ roots: Schema.Array(Schema.Json) }),
});

const failures: string[] = [];
const check = (label: string, ok: boolean, detail: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
  if (!ok) {
    failures.push(label);
  }
};

const send = (path: string, init: RequestInit = {}) =>
  Effect.promise(async () => await fetch(`${HTTP_URL}${path}`, init));

const postJson = (path: string, body: unknown) =>
  send(path, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });

// Each chunk with the milliseconds since the request: a buffered body arrives all at once.
const timedChunks = (response: Response) =>
  Effect.promise(async () => {
    const started = performance.now();
    const chunks: { at: number; text: string }[] = [];
    const reader = response.body
      ?.pipeThrough(new TextDecoderStream())
      .getReader();
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- the chunks are timed one after another on purpose.
      const read = await reader?.read();
      if (read === undefined || read.done) {
        return chunks;
      }
      chunks.push({ at: performance.now() - started, text: read.value });
    }
  });

const field = (node: unknown, name: string) =>
  Predicate.hasProperty(node, name) ? node[name] : undefined;

const treeLines = (node: unknown, depth = 0): string[] => {
  const children = field(node, "children");
  return [
    `${"  ".repeat(depth)}${String(field(node, "name"))} [${String(field(node, "service_name"))}] ${String(field(node, "status"))}`,
    ...(Array.isArray(children)
      ? children.flatMap((child) => treeLines(child, depth + 1))
      : []),
  ];
};

const depth = (line: string) => line.length - line.trimStart().length;

const showTrace = (traceId: string, functionId: string) =>
  Effect.gen(function* traceOfOneRequest() {
    // Spans reach the engine in batches; wait until this worker's are there.
    const lines = yield* call(tracesTree, { trace_id: traceId }).pipe(
      Effect.map(({ roots }) => roots.flatMap((root) => treeLines(root))),
      Effect.filterOrFail((found) =>
        found.some((line) => line.includes(`execute ${functionId}`))
      ),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 15 }),
      Effect.orElseSucceed((): string[] => [])
    );
    // The app's own server span must sit under the function's span: the traceparent rewrite.
    const nested = lines.some((line, index) => {
      const next = lines[index + 1] ?? "";
      return (
        line.trimStart().startsWith(`${functionId} [`) &&
        next.trimStart().startsWith("GET [") &&
        depth(next) > depth(line)
      );
    });
    check(
      "trace",
      nested,
      `engine::traces::tree ${traceId}: ${lines.length} spans, the app's GET span under the function's: ${nested}`
    );
    for (const line of lines) {
      console.log(`     ${line}`);
    }
  });

// The request in a span of this script's own, so its trace id is known. The SDK instruments the
// global fetch and replaces any traceparent with the active span's, so the span must be active.
const tracedGet = (path: string) =>
  Effect.gen(function* tracedRequest() {
    const span = yield* Effect.orDie(Effect.currentSpan);
    const response = yield* send(path, {
      headers: { traceparent: `00-${span.traceId}-${span.spanId}-01` },
    });
    return { response, traceId: span.traceId };
  }).pipe(Effect.withSpan(`GET ${path}`));

const whileServed = Effect.gen(function* requests() {
  const { response: hello, traceId } = yield* tracedGet(`${BASE}/hello/ana`);
  const greeting = yield* Effect.promise(async () => await hello.text());
  check(
    "200",
    hello.status === 200 && greeting === '{"greeting":"hello ana"}',
    `GET hello/ana -> ${hello.status} ${greeting}`
  );
  const missing = yield* send(`${BASE}/hello/nobody`);
  const missingBody = yield* Effect.promise(async () => await missing.text());
  check(
    "404",
    missing.status === 404 && missingBody.includes('"_tag":"NoSuchName"'),
    `GET hello/nobody -> ${missing.status} ${missingBody}`
  );

  const bad = yield* postJson(`${BASE}/count`, { to: 0 });
  check("400", bad.status === 400, `POST count {"to":0} -> ${bad.status}`);
  yield* Effect.promise(async () => await bad.arrayBuffer());

  const counted = yield* postJson(`${BASE}/count`, { to: 3 });
  const chunks = yield* timedChunks(counted);
  const events =
    chunks
      .map((chunk) => chunk.text)
      .join("")
      .match(/data: \d+/gu) ?? [];
  const spread = (chunks.at(-1)?.at ?? 0) - (chunks[0]?.at ?? 0);
  check(
    "stream",
    counted.status === 200 &&
      (counted.headers.get("content-type") ?? "").startsWith(
        "text/event-stream"
      ) &&
      events.join(",") === "data: 1,data: 2,data: 3" &&
      spread > 300,
    `POST count {"to":3} -> ${counted.status} ${counted.headers.get("content-type")} ${events.join(", ")} in ${chunks.length} chunks over ${Math.round(spread)} ms`
  );

  const plain = yield* send(`${BASE}/plain`);
  const plainBody = yield* Effect.promise(async () => await plain.text());
  check(
    "router text",
    plain.status === 200 && plainBody === "plain text",
    `GET plain -> ${plain.status} ${plain.headers.get("content-type")} ${plainBody}`
  );
  const bytes = yield* send(`${BASE}/bytes`);
  const got = new Uint8Array(
    yield* Effect.promise(async () => await bytes.arrayBuffer())
  );
  check(
    "router bytes",
    bytes.status === 200 && got.length === 256 && got.every((b, i) => b === i),
    `GET bytes -> ${bytes.status} ${bytes.headers.get("content-type")} ${got.length} bytes, 00..ff intact: ${got.every((b, i) => b === i)}`
  );

  // A second worker claiming the same method and path, under its own function ids.
  const rival = yield* Effect.exit(
    Effect.scoped(
      Layer.build(
        api(`${PREFIX}-rival`).pipe(Layer.provide(worker(`${NAME}-rival`)))
      )
    )
  );
  const refusal = Exit.isFailure(rival) ? Cause.squash(rival.cause) : undefined;
  const code = Predicate.hasProperty(refusal, "code")
    ? String(refusal.code)
    : "none";
  check(
    "conflict",
    Exit.isFailure(rival) && code === "HTTP_ROUTE_CONFLICT",
    `a rival worker on the same routes -> its layer ${Exit.isFailure(rival) ? "failed" : "started"}: ${code}`
  );
  const still = yield* send(`${BASE}/hello/ana`);
  yield* Effect.promise(async () => await still.arrayBuffer());
  check(
    "conflict",
    still.status === 200,
    `GET hello/ana after the rival -> ${still.status}`
  );

  if (TRACING) {
    console.log(`     trace id of GET hello/ana: ${traceId}`);
    yield* showTrace(traceId, `${PREFIX}::greetings-hello`);
  } else {
    console.log("skip trace: OTEL_ENABLED=false");
  }
});

const program = Effect.gen(function* liveHttpApi() {
  console.log(`http worker at ${HTTP_URL}, routes under ${BASE}`);
  yield* whileServed.pipe(
    Effect.provide(
      Layer.merge(api(PREFIX), router).pipe(Layer.provideMerge(worker(NAME)))
    )
  );
  // The same worker again, under the same name: its routes take the same observer ids.
  yield* Effect.gen(function* restarted() {
    const again = yield* send(`${BASE}/hello/ana`);
    const body = yield* Effect.promise(async () => await again.text());
    check(
      "restart",
      again.status === 200,
      `GET hello/ana after a restart -> ${again.status} ${body}`
    );
  }).pipe(Effect.provide(api(PREFIX).pipe(Layer.provideMerge(worker(NAME)))));
  // The worker has left the engine: its routes go with it.
  const after = yield* send(`${BASE}/hello/ana`).pipe(
    Effect.tap((response) =>
      Effect.promise(async () => await response.arrayBuffer())
    ),
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      times: 10,
      until: (response) => response.status === 404,
    })
  );
  check(
    "cleanup",
    after.status === 404,
    `GET hello/ana after the worker left -> ${after.status}`
  );
});

await Effect.runPromise(program);
console.log(
  failures.length === 0 ? "all checks passed" : `failed: ${failures.join(", ")}`
);
process.exit(failures.length === 0 ? 0 : 1);
