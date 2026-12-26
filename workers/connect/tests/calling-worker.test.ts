// Who connect takes a call to come from (calling-worker.ts), out of what iii-effect says of it.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { CurrentInvocation, testLayer } from "iii-effect";
import type { Caller } from "iii-effect";
import { test } from "vitest";

import { CallingWorker, callingWorkerLayer } from "../src/calling-worker.ts";
import { operatorFromEnv, sendersProblem } from "../src/operator.ts";

/** Who calls, when the engine names `caller` with the call, or only finds it by its connection. */
const calling = async (caller: Caller, found: "named" | "looked up") =>
  await Effect.runPromise(
    CallingWorker.use(({ now }) => now).pipe(
      Effect.provideService(CurrentInvocation, {
        caller: {
          function: undefined,
          invocation: undefined,
          worker: found === "named" ? caller.name : undefined,
        },
        functionId: "connect::request",
        invocationId: "call",
        recognised: Effect.succeed(caller.recognition),
        unnamed: Effect.succeed(caller),
        within: undefined,
      }),
      Effect.provide(callingWorkerLayer.pipe(Layer.provideMerge(testLayer())))
    )
  );

test.each([
  ["recognised", { _tag: "worker", name: "gmail" }],
  ["elsewhere", { _tag: "nobody" }],
  ["console", { _tag: "nobody" }],
  ["unidentified", { _tag: "nobody" }],
  ["unanswered", { _tag: "unknown" }],
] as const)("a caller that is %s", async (recognition, expected) => {
  const caller = { name: "gmail", recognition };
  assert.deepEqual(await calling(caller, "named"), expected);
  assert.deepEqual(await calling(caller, "looked up"), expected);
});

test("a tab of the console is no worker, though the engine has it", async () => {
  const tab = { name: "browser:4d58c11a", recognition: "recognised" } as const;
  assert.deepEqual(await calling(tab, "named"), { _tag: "nobody" });
  assert.deepEqual(await calling(tab, "looked up"), { _tag: "nobody" });
});

test("a connection the engine has no name for yet is unknown, never a worker's", async () => {
  const nameless = { name: undefined, recognition: "unanswered" } as const;
  assert.deepEqual(await calling(nameless, "looked up"), { _tag: "unknown" });
});

/** The list of senders as connect reads it from its environment. */
const sendersFrom = (given: string) =>
  operatorFromEnv({ CONNECT_SENDERS: given }).senders;

test("CONNECT_SENDERS lists workers by service id, and opens nothing when it cannot be read", () => {
  assert.deepEqual(sendersFrom('{"gmail": ["newsletter"]}'), {
    gmail: ["newsletter"],
  });
  assert.equal(sendersProblem('{"gmail": ["newsletter"]}'), undefined);
  assert.equal(sendersProblem(undefined), undefined);
  for (const wrong of ["gmail", '{"gmail": "newsletter"}', "[]"]) {
    assert.deepEqual(sendersFrom(wrong), {});
    assert.match(sendersProblem(wrong) ?? "", /CONNECT_SENDERS is not JSON/u);
  }
});
