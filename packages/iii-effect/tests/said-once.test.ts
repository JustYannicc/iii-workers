/* oxlint-disable max-classes-per-file -- two failures, one line each. */
// A repeating call says a failure once per change and its recovery once, and nothing while it
// goes on as it was.
import assert from "node:assert/strict";

import { Cause, Data, Effect, Exit, Logger, Option, Schema } from "effect";
import { test } from "vitest";

import {
  CallFailed,
  failureKind,
  failureName,
  saidOnce,
  sayingChanges,
} from "../src/index.ts";

class Away extends Data.TaggedError("Away")<{ readonly message: string }> {}

/** Every line logged at warn or info while `effect` runs, as "level: message". */
const said = async <A, E>(effect: Effect.Effect<A, E>) => {
  const lines: string[] = [];
  const capture = Logger.layer([
    Logger.make(({ logLevel, message }) => {
      lines.push(`${logLevel}: ${String(message)}`);
    }),
  ]);
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(capture))
  );
  return { lines, result };
};

const answers = (outcomes: readonly (string | undefined)[]) => {
  let at = 0;
  return Effect.suspend(() => {
    const outcome = outcomes[at];
    at += 1;
    return outcome === undefined
      ? Effect.succeed(at)
      : Effect.fail(
          outcome === "refused"
            ? new CallFailed({
                code: "FORBIDDEN",
                functionId: "a::b",
                message: outcome,
              })
            : new Away({ message: outcome })
        );
  });
};

test("a failure is said when it starts and when it changes, its recovery once, and nothing while it lasts", async () => {
  const call = answers([
    "down",
    "down",
    "refused",
    undefined,
    undefined,
    "down",
  ]);
  const saying = sayingChanges("the poll");
  const { lines } = await said(
    Effect.forEach([1, 2, 3, 4, 5, 6], () => call.pipe(saying, Effect.option), {
      discard: true,
    })
  );
  assert.deepEqual(lines, [
    "Warn: the poll failed: Away",
    "Warn: the poll failed: CallFailed (FORBIDDEN)",
    "Info: the poll works again",
    "Warn: the poll failed: Away",
  ]);
});

test("sayingChanges keeps the failure; saidOnce answers none and the loop goes on", async () => {
  const kept = await said(answers(["down"]).pipe(sayingChanges("kept")));
  assert.equal(kept.result._tag, "Failure");
  const call = answers(["down", undefined]);
  const once = saidOnce("loop");
  const loop = await said(Effect.forEach([1, 2], () => call.pipe(once)));
  assert.ok(loop.result._tag === "Success");
  assert.deepEqual(loop.result.success, [Option.none(), Option.some(2)]);
  assert.deepEqual(loop.lines, [
    "Warn: loop failed: Away",
    "Info: loop works again",
  ]);
});

test("each call is said under its own name", async () => {
  const { lines } = await said(
    Effect.all([
      answers(["down"]).pipe(saidOnce("one")),
      answers(["down"]).pipe(saidOnce("two")),
    ])
  );
  assert.deepEqual(lines, ["Warn: one failed: Away", "Warn: two failed: Away"]);
});

test("a failure's words are said only when a line asks for them", async () => {
  const plain = await said(
    answers(["the person's address"]).pipe(saidOnce("private"))
  );
  assert.deepEqual(plain.lines, ["Warn: private failed: Away"]);
  const words = saidOnce("own", { say: "message" });
  const own = await said(answers(["the setting is empty"]).pipe(words));
  assert.deepEqual(own.lines, ["Warn: own failed: the setting is empty"]);
});

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
  status: Schema.Int,
}) {}

test("a service's refusal is said with its status", () => {
  const refused = new Refused({ reason: "the person's address", status: 401 });
  assert.equal(failureName(refused), "Refused (401)");
});

test("a failed call is said with its code", () => {
  const failed = new CallFailed({
    code: "TIMEOUT",
    functionId: "other::read",
    message: "the person's address",
  });
  assert.equal(failureName(failed), "CallFailed (TIMEOUT)");
  assert.equal(failureKind(Cause.fail(failed)), "CallFailed (TIMEOUT)");
});

test("saidOnce says a defect and answers none, so the loop goes on; an interruption still passes", async () => {
  const once = saidOnce("defect");
  const died = await said(Effect.die(new Error("broke")).pipe(once));
  assert.ok(died.result._tag === "Success");
  assert.deepEqual(died.result.success, Option.none());
  assert.deepEqual(died.lines, ["Warn: defect failed: defect"]);
  const exit = await Effect.runPromiseExit(
    Effect.interrupt.pipe(saidOnce("cut"))
  );
  assert.ok(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
});
