// With the key guard on (forced here, so the refusals are tested on any runtime): which keys it
// checks for a contract that checks every key and for one that checks only the keys it reads.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option, Schema } from "effect";
import { test } from "vitest";

import { unreadableBy } from "../src/backslash-keys.ts";
import {
  CallFailed,
  call,
  defineFunction,
  forceKeyGuard,
  implement,
  keysGuarded,
  serve,
  testLayer,
  unreadableKeyIn,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";

forceKeyGuard();

/** An observer as `engine::observers::get` answers, its filter key holding a backslash. */
const observer = {
  capture: ["input"],
  created_at_ms: 1,
  dropped: { queue_full: 2 },
  filters: {
    $and: [{ "input.attributes.evlog\\.wide_event": { $eq: true } }],
  },
  fires: 0,
  function_id: "observability::on-log",
  id: "events",
  state: "active",
};

const Dropped = Schema.Struct({
  dropped: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))
  ),
});
const everyKey = defineFunction({
  description: "One observer.",
  id: "test::observer",
  input: Schema.Struct({ which: Schema.Literals(["observer", "dropped"]) }),
  output: Dropped,
});
const readKeys = defineFunction({
  description: "One observer.",
  id: "test::observer",
  input: Schema.Struct({ which: Schema.Literals(["observer", "dropped"]) }),
  keyGuard: "read",
  output: Dropped,
});
// The callee answers the observer, or one with a backslash key where the caller reads keys.
const answering = defineFunction({
  description: "One observer.",
  id: "test::observer",
  input: Schema.Struct({ which: Schema.Literals(["observer", "dropped"]) }),
  output: Schema.Json,
});
const answeringLive = implement(answering, ({ which }) =>
  Effect.succeed(
    which === "observer"
      ? observer
      : { ...observer, dropped: { "queue\\full": 2 } }
  )
);

let ran = 0;
const named = defineFunction({
  description: "Reads one named field.",
  id: "test::named",
  input: Schema.Struct({ id: Schema.String }),
  keyGuard: "read",
  // A write refuses a field it does not take, whatever its key.
  readOnly: true,
  output: Schema.Struct({}),
});
const namedLive = implement(named, () =>
  Effect.sync(() => {
    ran += 1;
    return {};
  })
);
const deep = defineFunction({
  description: "Takes any JSON.",
  id: "test::deep",
  input: Schema.Struct({ data: Schema.Json }),
  output: Schema.Struct({}),
});
const deepLive = implement(deep, () => Effect.succeed({}));

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
  await Effect.runPromiseExit(
    effect.pipe(
      Effect.provide(
        serve(answeringLive, namedLive, deepLive).pipe(
          Layer.provideMerge(testLayer({ caller: { worker: "caller" } }))
        )
      )
    )
  );

const refusal = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "expected a refusal");
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail" && reason.error instanceof CallFailed);
  assert.match(reason.error.message, /key not readable on this runtime/u);
  return reason.error;
};

test("the guard is on", () => {
  assert.equal(keysGuarded(), true);
});

test("a contract that checks every key refuses an answer with a backslash key it never reads", async () => {
  const failed = refusal(await run(call(everyKey, { which: "observer" })));
  assert.equal(failed.code, "invalid_output");
  assert.match(failed.message, / at \/\{3\}\/\{0\}\/0\/\{0\}:/u);
});

test("a contract that checks the keys it reads takes that answer, and refuses one in a map it reads whole", async () => {
  const taken = await run(call(readKeys, { which: "observer" }));
  assert.ok(Exit.isSuccess(taken), String(taken));
  assert.deepEqual(taken.value, { dropped: { queue_full: 2 } });
  const inRead = await run(call(readKeys, { which: "dropped" }));
  assert.equal(refusal(inRead).code, "invalid_output");
});

// The caller's side of `test::named`, sending fields its host never reads.
const sending = defineFunction({
  description: "Reads one named field.",
  id: "test::named",
  input: Schema.Json,
  output: Schema.Struct({}),
});

test("input: a function that checks the keys it reads runs past a backslash key it never reads, and not with one it reads", async () => {
  ran = 0;
  const past = await run(call(sending, { id: "x", "note\\": "y" }));
  assert.ok(Exit.isSuccess(past), String(past));
  assert.equal(ran, 1);
  const read = await run(call(sending, { "id\\": "x", id: "x" }));
  assert.ok(Exit.isSuccess(read), "only what the schema reads is checked");
  assert.equal(ran, 2);
});

test("a deep payload is walked once, each value looked at once", async () => {
  let data: typeof Schema.Json.Type = { "end\\": 1 };
  for (let depth = 0; depth < 2000; depth += 1) {
    data = [data];
  }
  const failed = refusal(await run(call(deep, { data })));
  assert.equal(failed.code, "invalid_input");
});

test("under read, what does not encode again (or not to JSON) is refused; under caller nothing is checked", () => {
  assert.deepEqual(
    unreadableBy("read", Option.some({ ok: 1 }), () => Option.none()),
    Option.some("/")
  );
  assert.deepEqual(
    unreadableBy("caller", Option.some({ "a\\b": 1 }), () => Option.none()),
    Option.none()
  );
  assert.deepEqual(
    unreadableKeyIn({ items: [{ "a\\b": 1 }] }),
    Option.some("/{0}/0/{0}")
  );
});
