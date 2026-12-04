// Proof on the engine in III_URL: two processes, 25 concurrent consumes each, against one limit
// of 30 admit exactly 30, for the fixed window and the token bucket. The script starts the second.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";

import { Clock, Effect, Exit, Layer, Schema } from "effect";
import { RateLimiter } from "effect/persistence";
import { call, defineFunction, layer as worker } from "iii-effect";
import { stateGet, stateKeys, stateTake } from "iii-effect/state";

import { layer } from "../src/rate-limiter-store.ts";

const ALGORITHMS = ["fixed-window", "token-bucket"] as const;
const PER_PROCESS = 25;
const LIMIT = 30;

const [role = "parent", scopeArgument, startArgument] = process.argv.slice(2);
const scope = scopeArgument ?? `signalbox-live-rate-limiter-${process.pid}`;
const failures: string[] = [];

// Runs this script again as another process; succeeds with what it printed after `RESULT `.
const runScript = (args: readonly string[]) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: async () => {
      const child = spawn(process.execPath, [import.meta.filename, ...args], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const [stdout] = await Promise.all([
        text(child.stdout),
        once(child, "exit"),
      ]);
      if (child.exitCode !== 0) {
        throw new Error(
          `${String(args[0])} process exited with ${String(child.exitCode)}`
        );
      }
      const line = stdout
        .split("\n")
        .find((each) => each.startsWith("RESULT "));
      return line?.slice("RESULT ".length);
    },
  });

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const listGroups = defineFunction({
  description: "List the state scopes that hold values.",
  id: "state::list_groups",
  input: Schema.Struct({}),
  output: Schema.Struct({ groups: Schema.Array(Schema.String) }),
});

const Admitted = Schema.Struct({
  "fixed-window": Schema.Finite,
  "token-bucket": Schema.Finite,
});
const readAdmitted = Schema.decodeUnknownSync(Schema.fromJsonString(Admitted));

// Both processes wait for the same instant, then consume 25 at once per algorithm.
const burst = (startAt: number) =>
  Effect.gen(function* burstAt() {
    const limiter = yield* RateLimiter.RateLimiter;
    yield* Effect.sleep(
      Math.max(0, startAt - (yield* Clock.currentTimeMillis))
    );
    const admitted = { "fixed-window": 0, "token-bucket": 0 };
    for (const algorithm of ALGORITHMS) {
      const results = yield* Effect.forEach(
        Array.from({ length: PER_PROCESS }),
        () =>
          limiter
            .consume({
              algorithm,
              key: algorithm,
              limit: LIMIT,
              window: "1 minute",
            })
            .pipe(Effect.result),
        { concurrency: "unbounded" }
      );
      const rejected = results
        .filter((r) => r._tag === "Failure")
        .map((r) => r.failure.reason._tag);
      admitted[algorithm] = results.length - rejected.length;
      // Anything but RateLimitExceeded (a store error) would be a failed check.
      if (rejected.some((tag) => tag !== "RateLimitExceeded")) {
        return yield* Effect.die(
          new Error(`unexpected rejection: ${rejected.join(", ")}`)
        );
      }
    }
    return admitted;
  });

const runOther = (startAt: number) =>
  runScript(["other", scope, String(startAt)]).pipe(
    Effect.map((payload) =>
      payload === undefined ? undefined : readAdmitted(payload)
    )
  );

const parent = Effect.gen(function* parent() {
  const startAt = (yield* Clock.currentTimeMillis) + 2000;
  const [mine, other] = yield* Effect.all([burst(startAt), runOther(startAt)], {
    concurrency: 2,
  });
  for (const algorithm of ALGORITHMS) {
    const theirs = other?.[algorithm] ?? Number.NaN;
    check(
      `${algorithm}: 2 processes x ${PER_PROCESS} consumes admit exactly ${LIMIT}`,
      mine[algorithm] + theirs === LIMIT,
      `${mine[algorithm]} here + ${theirs} in the other process`
    );
    const stored = yield* call(stateGet, {
      key: `${algorithm === "fixed-window" ? "fixed" : "bucket"}/${algorithm}`,
      scope,
    });
    console.log(`state::get ${algorithm} ${JSON.stringify(stored)}`);
  }
});

const cleanUp = Effect.gen(function* cleanUp() {
  const { keys } = yield* call(stateKeys, { scope });
  yield* Effect.forEach(keys, (key) => call(stateTake, { key, scope }), {
    discard: true,
  });
  const left = yield* call(stateKeys, { scope });
  check(
    "every key deleted",
    left.keys.length === 0,
    `deleted ${keys.join(", ")}`
  );
  const { groups } = yield* call(listGroups, {});
  check(
    "the emptied scope is gone from state::list_groups",
    !groups.includes(scope)
  );
});

const live = RateLimiter.layer.pipe(
  Layer.provide(layer({ scope })),
  Layer.provideMerge(
    worker({
      description: "Live check of iii-effect-adapters/RateLimiterStore.",
      name: `signalbox-live-rate-limiter-store-${process.pid}`,
      version: "0.0.0-live",
    })
  )
);

if (role === "other") {
  const admitted = await Effect.runPromise(
    burst(Number(startArgument)).pipe(Effect.provide(live))
  );
  console.log(`RESULT ${JSON.stringify(admitted)}`);
  process.exit(0);
}

console.log(`scope ${scope}`);
const exit = await Effect.runPromiseExit(
  parent.pipe(Effect.ensuring(Effect.orDie(cleanUp)), Effect.provide(live))
);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
