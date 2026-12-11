// Proof on a scratch engine (it kills a worker): why cluster's sharding has nothing to spread over.
// Two worker processes under different names serve one function id. Every call goes to the first;
// once it is killed, calls fail with `function_not_found` and the second, still connected, is not
// given the id. Run without arguments; it starts and kills its own children.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import { Effect, Exit, Layer, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";

const ID = `effx-cluster-owner-${process.env.EFFX_OWNER_RUN ?? process.pid}::whoami`;

const whoami = defineFunction({
  description: "Answers with the name of the worker that served the call.",
  id: ID,
  input: Schema.Struct({}),
  output: Schema.Struct({ worker: Schema.String }),
});

const workersList = defineFunction({
  description: "The engine's connected workers.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
});

const connected = (name: string) =>
  call(workersList, {}).pipe(
    Effect.map(({ workers }) => workers.some((w) => w.name === name))
  );

const waitFor = <R>(what: Effect.Effect<boolean, never, R>) =>
  what.pipe(
    Effect.delay("100 millis"),
    Effect.repeat({ until: (ok) => ok }),
    Effect.timeout("15 seconds")
  );

const failures: string[] = [];
const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const children: ChildProcess[] = [];
const start = (name: string) =>
  Effect.sync(() => {
    const started = spawn(process.execPath, [import.meta.filename, name], {
      env: { ...process.env, EFFX_OWNER_RUN: String(process.pid) },
      stdio: "ignore",
    });
    children.push(started);
    return started;
  });

const first = `effx-cluster-owner-a-${process.pid}`;
const second = `effx-cluster-owner-b-${process.pid}`;
const main = Effect.gen(function* main() {
  const a = yield* start(first);
  yield* waitFor(Effect.map(Effect.exit(call(whoami, {})), Exit.isSuccess));
  yield* start(second);
  yield* waitFor(Effect.orElseSucceed(connected(second), () => false));
  const answers = yield* Effect.forEach(
    Array.from({ length: 20 }),
    () => Effect.map(call(whoami, {}), ({ worker }) => worker),
    { concurrency: 5 }
  );
  check(
    "two workers offer one id: every call goes to the first",
    answers.every((name) => name === first),
    `${answers.filter((name) => name === first).length} of 20 to the first`
  );
  a.kill("SIGKILL");
  yield* waitFor(
    Effect.map(
      Effect.orElseSucceed(connected(first), () => true),
      (up) => !up
    )
  );
  // Give the engine a moment it might use to hand the id over.
  yield* Effect.sleep("2 seconds");
  const after = yield* Effect.flip(call(whoami, {})).pipe(
    Effect.map((failed) => failed.code),
    Effect.orElseSucceed(() => "answered")
  );
  const secondUp = yield* connected(second);
  check(
    "after the first is killed, the id is gone and the second, still connected, is not given it",
    after === "function_not_found" && secondUp,
    `call: ${after}; second connected: ${secondUp}`
  );
});

// The script itself runs with no argument; a child it starts gets its worker name.
const child = process.argv.at(2);
if (child === undefined) {
  const exit = await Effect.runPromiseExit(
    main.pipe(
      Effect.provide(
        layer({
          description: "Live check of one host per function id.",
          name: `effx-cluster-${process.pid}`,
          version: "0.0.0-live",
        })
      )
    )
  );
  for (const started of children) {
    started.kill("SIGKILL");
  }
  if (Exit.isFailure(exit)) {
    console.error(exit.cause);
    failures.push("the script failed");
  }
  console.log(
    failures.length === 0 ? "all checks passed" : `${failures.length} failed`
  );
  process.exit(failures.length === 0 ? 0 : 1);
} else {
  // A child: serve the id under its own worker name until killed.
  runMain(
    serve(implement(whoami, () => Effect.succeed({ worker: child }))).pipe(
      Layer.provideMerge(
        layer({
          description: "One of two hosts of one id.",
          name: child,
          version: "0.0.0-live",
        })
      )
    )
  );
}
