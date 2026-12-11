/* oxlint-disable max-classes-per-file -- the failures a callee can end with, one line each. */
// What a caller's Exit holds for each way a callee can fail, once the failure has crossed as the
// SDK carries it: one error with a code and a message. A declared failure comes back as its own
// class; everything else becomes one `CallFailed`, and the callee's Cause structure, a defect's
// class and stack, and every failure but the first stay with the callee.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Data, Effect, Exit, Layer, Schema } from "effect";

import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";
import type { Servable } from "../src/serve.ts";
import { wireWorker } from "./across-call-wire.ts";

class Shy extends Schema.TaggedError<Shy>()("Shy", { name: Schema.String }) {}
/** A failure no contract declares. */
class Undeclared extends Data.TaggedError("Undeclared")<{
  readonly reason: string;
}> {}

const Name = Schema.Struct({ name: Schema.String });
const fn = (id: string) =>
  defineFunction({
    description: id,
    error: Shy,
    id,
    input: Name,
    output: Name,
  });

const declared = fn("test::declared");
const defect = fn("test::defect");
const oddDefect = fn("test::odd-defect");
const interrupted = fn("test::interrupted");
const twice = fn("test::twice");
const both = fn("test::both");
const failAndDie = fn("test::fail-and-die");
const undeclared = fn("test::undeclared");
/** The same function, as a caller with an older contract that declares no failures sees it. */
const declaredOld = defineFunction({ ...declared, error: undefined });

const calleeCauses = new Map<string, Cause.Cause<unknown>>();
const recordCause = <A, E, R>(id: string, self: Effect.Effect<A, E, R>) =>
  Effect.tapCause(self, (cause) =>
    Effect.sync(() => {
      calleeCauses.set(id, cause);
    })
  );

// A handler that fails outside its contract: `serve` takes any `Servable`, which is how a failure
// the types refuse can still reach the wire (an `Effect.fail` behind a cast, a stale build).
const undeclaredLive: Servable<never> = {
  run: () => Effect.fail(new Undeclared({ reason: "not in any contract" })),
  spec: undeclared,
};

const functions = serve(
  implement(declared, ({ name }) => Effect.fail(new Shy({ name }))),
  implement(defect, () => Effect.die(new TypeError("kaput"))),
  implement(oddDefect, () => Effect.die({ code: 7, detail: "not an Error" })),
  implement(interrupted, () => Effect.interrupt),
  implement(twice, ({ name }) =>
    recordCause(
      twice.id,
      Effect.all(
        [
          Effect.fail(new Shy({ name: `${name}-1` })),
          Effect.fail(new Shy({ name: `${name}-2` })),
        ],
        { concurrency: "unbounded" }
      )
    ).pipe(Effect.as({ name }))
  ),
  implement(both, ({ name }) =>
    Effect.failCause(
      Cause.combine(
        Cause.fail(new Shy({ name: `${name}-1` })),
        Cause.fail(new Shy({ name: `${name}-2` }))
      )
    )
  ),
  implement(failAndDie, ({ name }) =>
    Effect.failCause(
      Cause.combine(
        Cause.fail(new Shy({ name })),
        Cause.die(new Error("and a defect"))
      )
    )
  ),
  undeclaredLive
);

const exitOf = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const worker = wireWorker();
  const exit = await Effect.runPromise(
    Effect.exit(effect).pipe(
      Effect.provide(functions.pipe(Layer.provideMerge(worker.layer)))
    )
  );
  return { events: worker.events, exit, worker };
};

/** The one failure a caller's Exit holds, and how many reasons its Cause has. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  assert.ok(Exit.isFailure(exit));
  assert.equal(Cause.hasDies(exit.cause), false);
  assert.equal(exit.cause.reasons.length, 1);
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && Cause.isFailReason(reason));
  return reason.error;
};

await test("a declared failure comes back as its own class with its fields, and a stack made on the caller", async () => {
  const { exit } = await exitOf(call(declared, { name: "Ada" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof Shy);
  assert.equal(failure.name, "Ada");
  // Built where the caller decoded it: the callee's stack does not cross.
  assert.match(String(failure.stack), /SchemaParser/u);
});

await test("a caller whose contract declares no failures gets undecodable_failure naming the tag", async () => {
  const { exit } = await exitOf(call(declaredOld, { name: "Ada" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "undecodable_failure");
  assert.match(failure.message, /failed with Shy/u);
});

await test("a failure outside the contract crosses as a defect: CallFailed with its message, its tag and fields gone", async () => {
  const { events, exit } = await exitOf(call(undeclared, { name: "Ada" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "invocation_failed");
  // A Data.TaggedError without a message field has an empty message: nothing of it arrives.
  assert.equal(failure.message, "");
  assert.equal(events[0]?.failure, "Undeclared");
});

await test("a defect is a CallFailed on the caller, a failure and not a defect: its message only, not its class or stack", async () => {
  const { exit } = await exitOf(call(defect, { name: "Ada" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "invocation_failed");
  assert.equal(failure.message, "kaput");
  assert.ok(!String(failure.stack).includes("TypeError"));
});

await test("a defect that is not an Error arrives as its String(): an object reads [object Object]", async () => {
  const { exit } = await exitOf(call(oddDefect, { name: "Ada" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.message, "[object Object]");
});

await test("a callee that interrupts itself is CallFailed interrupted on the caller, not an interruption of the caller", async () => {
  const { exit } = await exitOf(call(interrupted, { name: "Ada" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "interrupted");
});

await test("Effect.all failing twice, concurrently, keeps one failure already in the callee; the caller gets it", async () => {
  const { exit } = await exitOf(call(twice, { name: "x" }));
  const callee = calleeCauses.get(twice.id);
  assert.ok(callee !== undefined);
  // Effect 4's default mode stops at the first failure and interrupts the rest.
  assert.equal(callee.reasons.filter(Cause.isFailReason).length, 1);
  const failure = failureOf(exit);
  assert.ok(failure instanceof Shy);
  assert.equal(failure.name, "x-1");
});

await test("a Cause with two failures reaches the caller as its first only", async () => {
  const { exit } = await exitOf(call(both, { name: "x" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof Shy);
  assert.equal(failure.name, "x-1");
});

await test("a Cause with a failure and a defect reaches the caller as the failure; the defect stays with the callee", async () => {
  const { events, exit } = await exitOf(call(failAndDie, { name: "Ada" }));
  const failure = failureOf(exit);
  assert.ok(failure instanceof Shy);
  // The callee's wide event records the declared failure; the defect beside it is not on it.
  assert.equal(events[0]?.failure, "Shy");
  assert.ok(!JSON.stringify(events[0]).includes("and a defect"));
});

await test("what a caller that is not Effect receives: one message, the envelope as JSON", async () => {
  const worker = wireWorker();
  const thrown = await Effect.runPromise(
    Effect.gen(function* rawCall() {
      return yield* Effect.promise(async () => {
        try {
          await worker.sdk.client.call({
            function_id: declared.id,
            payload: { name: "Ada" },
          });
          return "answered";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
    }).pipe(Effect.provide(functions.pipe(Layer.provideMerge(worker.layer))))
  );
  assert.equal(
    thrown,
    'invocation_failed: {"iii-effect":1,"origin":"test::declared","failure":{"_tag":"Shy","name":"Ada"}}'
  );
});
