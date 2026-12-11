// Proof on the engine in III_URL for what runs inside a worker's process:
// 1. an HttpClient request from a handler is a span in the trace the engine keeps, and Console
//    output of the handler is not on its wide event;
// 2. a ManagedRuntime that builds iii-effect's `layer` under the worker's name while the worker
//    runs: what the engine does with that second connection, and with a bare SDK one.
// Everything it starts is stopped before it exits; it exits non-zero on a failed check.
//   pnpm --filter iii-effect-adapters live live/in-process.ts
import { once } from "node:events";
import { createServer } from "node:http";

import { Console, Effect, Layer, ManagedRuntime, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer,
  serve,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { registerWorker } from "iii-sdk";

const NAME = `effx-in-process-${process.pid}`;
const MARKER = `console-only-${process.pid}`;
// Effect's HttpClient names its client span after the method and the URL's path template.
const CLIENT_SPAN = "GET /ping";
const failures: string[] = [];

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const probe = defineFunction({
  description: "Fetches a local URL with HttpClient and prints to Console.",
  id: `${NAME}::probe`,
  input: Schema.Struct({ url: Schema.String }),
  output: Schema.Struct({ body: Schema.String, traceId: Schema.String }),
});

const second = defineFunction({
  description: "Served by the second connection under the same name.",
  id: `${NAME}::second`,
  input: Schema.Struct({}),
  output: Schema.Struct({ from: Schema.String }),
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

const WorkerRow = Schema.Struct({
  function_count: Schema.Finite,
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
});

const workersList = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ workers: Schema.Array(WorkerRow) }),
});

const probeLive = implement(probe, ({ url }) =>
  Effect.gen(function* probing() {
    const log = yield* EvlogLogger;
    yield* Console.log(MARKER);
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    const span = yield* Effect.currentSpan;
    log.set({ probe: { url } });
    return { body: yield* response.text, traceId: span.traceId };
  }).pipe(Effect.orDie)
);

const secondLive = implement(second, () =>
  Effect.succeed({ from: "second connection" })
);

const options = {
  description: "Throwaway worker proving in-process Effect modules.",
  name: NAME,
  version: "0.0.0-live",
};

/** Every span name in a tree the engine returns. */
const spanNames = (roots: readonly unknown[]): string[] =>
  roots.flatMap((node) => {
    if (typeof node !== "object" || node === null) {
      return [];
    }
    const { children, name } = node as { children?: unknown; name?: unknown };
    return [
      ...(typeof name === "string" ? [name] : []),
      ...(Array.isArray(children) ? spanNames(children) : []),
    ];
  });

const ours = (workers: readonly (typeof WorkerRow.Type)[]) =>
  workers.filter((worker) => worker.name === NAME);

const startServer = async () => {
  const seen: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    seen.push(String(request.headers.traceparent));
    response.end("pong");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  return { seen, server, url: `http://127.0.0.1:${port}/ping` };
};

const traced = (url: string) =>
  Effect.gen(function* tracedProbe() {
    // waitFor takes an Effect that needs nothing: the engine calls get the worker given here.
    const context = yield* Effect.context<IIIWorker>();
    const result = yield* call(probe, { url }, { dispatch: "remote" });
    check("probe answered through the engine", result.body === "pong");
    // Spans and log records reach the engine in batches.
    let names: string[] = [];
    yield* waitFor(
      "the http.client span in the engine's trace",
      Effect.gen(function* lookForSpan() {
        const { roots } = yield* call(tracesTree, { trace_id: result.traceId });
        names = spanNames(roots);
        return names.includes(CLIENT_SPAN);
      }).pipe(
        Effect.orElseSucceed(() => false),
        Effect.provide(context)
      )
    ).pipe(Effect.timeout("20 seconds"), Effect.ignore);
    check(
      "HttpClient request is a span in the invocation's trace",
      names.includes(CLIENT_SPAN),
      names.join(", ")
    );
    let records = "";
    yield* waitFor(
      "the probe's wide event",
      Effect.gen(function* lookForEvent() {
        const { logs } = yield* call(logsList, { trace_id: result.traceId });
        records = JSON.stringify(logs);
        return records.includes(probe.id);
      }).pipe(
        Effect.orElseSucceed(() => false),
        Effect.provide(context)
      )
    ).pipe(Effect.timeout("20 seconds"), Effect.ignore);
    check(
      "the probe's wide event is in the engine",
      records.includes(probe.id)
    );
    check(
      "Console output is not in the engine's log records of the trace",
      !records.includes(MARKER)
    );
  });

// While the worker runs: a second iii-effect connection under its name, from a ManagedRuntime.
const managedRuntime = (url: string) =>
  Effect.gen(function* secondConnection() {
    const before = ours((yield* call(workersList, {})).workers);
    check("one connection under the name before", before.length === 1);
    const runtime = ManagedRuntime.make(
      serve(secondLive).pipe(Layer.provideMerge(layer(options)))
    );
    const built = yield* Effect.promise(
      async () => await runtime.runPromiseExit(Effect.void)
    );
    check("the ManagedRuntime builds its layer", built._tag === "Success");
    // The refusal arrives after the build; the connection's watch logs it within 250 ms.
    yield* Effect.sleep("3 seconds");
    const during = ours((yield* call(workersList, {})).workers);
    check(
      "the engine keeps one connection under the name",
      during.length === 1 && during[0]?.id === before[0]?.id,
      JSON.stringify(during)
    );
    const answer = yield* Effect.exit(call(second, {}, { dispatch: "remote" }));
    check(
      "the second connection's function is not registered",
      JSON.stringify(answer).includes("function_not_found")
    );
    const first = yield* Effect.exit(
      call(probe, { url }, { dispatch: "remote" })
    );
    check("the first connection still answers", first._tag === "Success");
    yield* Effect.promise(async () => {
      await runtime.dispose();
    });
    const after = ours((yield* call(workersList, {})).workers);
    check(
      "the worker is still connected once the runtime is disposed",
      after.length === 1
    );
  });

// The same with the bare SDK, to see the engine's own answer.
const bareSdk = Effect.acquireUseRelease(
  Effect.sync(() =>
    registerWorker(process.env.III_URL, {
      otel: { enabled: false, metricsEnabled: false },
      workerName: NAME,
    })
  ),
  (sdk) =>
    waitFor(
      "the engine's answer",
      () => sdk.getFatalError() !== undefined
    ).pipe(
      Effect.timeout("5 seconds"),
      Effect.ignore,
      Effect.map(() => {
        const fatal = sdk.getFatalError();
        return fatal === undefined
          ? "no fatal error within 5 s"
          : String(fatal);
      })
    ),
  (sdk) =>
    Effect.promise(async () => {
      await sdk.shutdown();
    })
);

const main = Effect.gen(function* liveInProcess() {
  const local = yield* Effect.promise(startServer);
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      local.server.closeAllConnections();
      local.server.close();
      await once(local.server, "close");
    })
  );
  yield* traced(local.url);
  yield* managedRuntime(local.url);
  const bare = yield* bareSdk;
  check(
    "a bare SDK connection under the name is refused",
    bare.includes("WORKER_NAMESPACE_CONFLICT")
  );
});

await Effect.runPromise(
  main.pipe(
    Effect.scoped,
    Effect.provide(
      serve(probeLive).pipe(
        Layer.provide(FetchHttpClient.layer),
        Layer.provideMerge(layer(options))
      )
    )
  )
);

if (failures.length > 0) {
  console.log(`${failures.length} failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all checks passed");
process.exit(0);
