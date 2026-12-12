// Proof on the engine in III_URL that a worker with payloads off (`iii-effect/private`) leaves no
// request's address or query on any span, and that the same worker with payloads on does: the SDK
// helpers' `fetch` patch records `url.full` and `url.query` unredacted. Each worker sends one
// request the way connect sends a service's key in the query (Effect's `FetchHttpClient`, the key
// a `Redacted` URL parameter, which Effect's own client span redacts) to a stub on loopback, with
// a made-up key, then every span of the worker's traces is searched for that key. Each mode runs in a
// process of its own, since the switch is the process's. Leaves no function or process behind.
//   pnpm --filter iii-effect live live/fetch-spans.ts
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Redacted, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { call, defineFunction, implement, layer, serve } from "../src/index.ts";

const [mode] = process.argv.slice(2);

if (mode === undefined) {
  // The parent: one process per mode, each printing its own checks.
  let failed = false;
  for (const each of ["public", "private"]) {
    try {
      process.stdout.write(
        execFileSync(process.execPath, [import.meta.filename, each], {
          encoding: "utf-8",
        })
      );
    } catch (error) {
      failed = true;
      console.error(String(error));
    }
  }
  process.exit(failed ? 1 : 0);
}

if (mode === "private") {
  await import("../src/private.ts");
}

const WORKER = `fetch-spans-${mode}-${process.pid}`;
const KEY = `dummy-key-${mode}-${process.pid}`;

const stub = createServer((_request, response) => {
  response.end("{}");
});
stub.listen(0, "127.0.0.1");
await once(stub, "listening");
// What the stub listens on, read as the address the socket reports.
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  stub.address()
);

const probe = defineFunction({
  description: "Sends one request with a key in its query.",
  id: `${WORKER}::probe`,
  input: Schema.Struct({}),
  output: Schema.Struct({ status: Schema.Int }),
});
const probeLive = implement(probe, () =>
  HttpClient.execute(
    HttpClientRequest.get(`http://127.0.0.1:${port}/items`).pipe(
      HttpClientRequest.setUrlParam("api_key", Redacted.make(KEY))
    )
  ).pipe(
    Effect.map((response) => ({ status: response.status })),
    Effect.provide(FetchHttpClient.layer),
    Effect.orDie
  )
);

// The engine lists root spans; a trace's tree holds the rest.
const rootsOf = defineFunction({
  description: "engine::traces::spans",
  id: "engine::traces::spans",
  input: Schema.Struct({ limit: Schema.Int, service_name: Schema.String }),
  output: Schema.Struct({
    spans: Schema.Array(Schema.Struct({ trace_id: Schema.String })),
  }),
});
const treeOf = defineFunction({
  description: "engine::traces::tree",
  id: "engine::traces::tree",
  input: Schema.Struct({ trace_id: Schema.String }),
  output: Schema.Unknown,
});

/** Every span of every trace the worker started, each as its JSON. */
const workerSpans = Effect.gen(function* workerSpans() {
  const { spans } = yield* call(rootsOf, { limit: 1000, service_name: WORKER });
  const traces = [...new Set(spans.map((span) => span.trace_id))];
  const trees = yield* Effect.all(
    traces.map((trace_id) => call(treeOf, { trace_id }))
  );
  return trees.map((tree) => JSON.stringify(tree));
});

let failures = 0;
const check = (label: string, ok: boolean, seen?: string) => {
  console.log(
    `${ok ? "ok    " : "FAILED"} [${mode}] ${label}${ok || seen === undefined ? "" : ` (saw ${seen})`}`
  );
  if (!ok) {
    failures += 1;
  }
};

const program = Effect.gen(function* program() {
  const answer = yield* call(probe, {}, { dispatch: "remote" });
  check(
    "the stub answered the request",
    answer.status === 200,
    String(answer.status)
  );
  // The handler's spans arrive within a flush; Effect's client span names the request's path.
  const trees = yield* workerSpans.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("250 millis"),
      times: 40,
      until: (all) => all.some((tree) => tree.includes("/items")),
    })
  );
  check(
    "the engine holds the request's client span",
    trees.some((tree) => tree.includes("/items"))
  );
  const withKey = trees.filter((tree) => tree.includes(KEY));
  const names = withKey.map((tree) => tree.slice(0, 300)).join("\n");
  if (mode === "private") {
    check("no span carries the key in the query", withKey.length === 0, names);
  } else {
    check(
      "the helpers' fetch span carries the key in url.query (what private turns off)",
      withKey.some((tree) => tree.includes('"url.query"')),
      names
    );
  }
});

const exit = await Effect.runPromiseExit(
  program.pipe(
    Effect.provide(
      serve(probeLive).pipe(
        Layer.provideMerge(
          layer({
            description: "Proves which spans keep a request's query.",
            name: WORKER,
            version: "0.0.0-live",
          })
        )
      )
    )
  )
);
stub.close();
if (exit._tag === "Failure") {
  console.error(exit.cause);
  failures += 1;
}
process.exit(failures === 0 ? 0 : 1);
