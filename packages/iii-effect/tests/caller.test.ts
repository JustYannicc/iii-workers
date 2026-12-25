// The caller check: a caller is recognised by its connection, and refused when it is not.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger } from "evlog/effect";
import { test } from "vitest";

import type { Recognition } from "../src/caller-directory.ts";
import {
  appCaller,
  appOnlyGuard,
  callerConnection,
  callerIs,
  callerName,
  knownCaller,
} from "../src/caller.ts";
import { defineFunction } from "../src/contract.ts";
import { CurrentInvocation } from "../src/service.ts";
import type { Invocation } from "../src/service.ts";

const calledBy = (
  worker: string | undefined,
  recognised: Recognition | null = "recognised"
): Invocation => ({
  caller:
    worker === undefined
      ? undefined
      : { function: undefined, invocation: undefined, worker },
  functionId: "shop::confirm",
  invocationId: "i-1",
  recognised: recognised === null ? undefined : Effect.succeed(recognised),
  within: undefined,
});

const appOnly = defineFunction({
  callers: "app",
  description: "Confirms.",
  id: "shop::confirm",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

const allows = (invocation: Invocation | undefined) =>
  Effect.runSync(
    callerIs(appCaller("shop")).pipe(
      Effect.provideService(CurrentInvocation, invocation)
    )
  );

test("an app's callers: the worker and its page in the console", () => {
  assert.equal(allows(calledBy("shop")), true);
  assert.equal(allows(calledBy("browser:4d58c11a")), true);
});

test("another worker, an agent's harness, iii call and the mcp-apps door are refused", () => {
  // Every call through mcp-apps is an agent's, a view's among them: an MCP host forwards both alike.
  for (const worker of [
    "billing",
    "harness",
    "iii-cli:call",
    "mcp-apps",
    "shop-other",
  ]) {
    assert.equal(allows(calledBy(worker)), false, worker);
  }
});

test("a call the engine names no caller for is refused; a handler run directly is not checked", () => {
  assert.equal(allows(calledBy(undefined)), false);
  assert.equal(allows(calledBy("")), false);
  assert.equal(allows(undefined), true);
});

test("a named caller whose connection is not recognised is refused", () => {
  for (const found of ["console", "elsewhere", "unidentified", null] as const) {
    assert.equal(allows(calledBy("shop", found)), false, String(found));
    assert.equal(
      allows(calledBy("browser:4d58c11a", found)),
      false,
      String(found)
    );
  }
});

const read = (invocation: Invocation | undefined) => {
  const logger = createLogger();
  const name = Effect.runSync(
    callerName.pipe(
      Effect.provideService(CurrentInvocation, invocation),
      Effect.provideService(EvlogLogger, logger)
    )
  );
  return { callers: logger.getContext().callers, name };
};

const known = (invocation: Invocation) =>
  Effect.runSync(
    knownCaller.pipe(Effect.provideService(CurrentInvocation, invocation))
  );

test("callerName names a recognised caller only, and the event says why not", () => {
  assert.deepEqual(read(calledBy("billing")), {
    callers: undefined,
    name: "billing",
  });
  assert.deepEqual(read(calledBy("billing", "elsewhere")), {
    callers: { unrecognised: "elsewhere" },
    name: undefined,
  });
  assert.deepEqual(read(calledBy("browser:4d58c11a", "console")), {
    callers: { page: "console" },
    name: undefined,
  });
  assert.deepEqual(read(calledBy(undefined)), {
    callers: undefined,
    name: undefined,
  });
  assert.deepEqual(read(undefined), { callers: undefined, name: undefined });
});

test("knownCaller keeps an unanswered question apart from a caller that is another", () => {
  assert.deepEqual(known(calledBy("billing", "unanswered")), {
    name: "billing",
    recognition: "unanswered",
  });
  assert.deepEqual(known(calledBy(undefined)), {
    name: undefined,
    recognition: "unidentified",
  });
});

const unanswered = (effect: Effect.Effect<unknown>) =>
  Effect.runSyncExit(
    effect.pipe(
      Effect.provideService(CurrentInvocation, calledBy("shop", "unanswered"))
    )
  );

test("while the engine does not say who called, the call fails instead of being refused", () => {
  for (const exit of [
    unanswered(callerName),
    unanswered(callerIs(appCaller("shop"))),
  ] as const) {
    assert.ok(Exit.hasDies(exit));
    assert.match(String(exit), /did not say who called/u);
  }
});

test('while the engine does not say who called, callers: "app" asks it once', () => {
  let asked = 0;
  const exit = Effect.runSyncExit(
    appOnlyGuard(appOnly, "shop")().pipe(
      Effect.provideService(CurrentInvocation, {
        ...calledBy("shop"),
        recognised: Effect.sync(() => {
          asked += 1;
          return "unanswered" as const;
        }),
      }),
      Effect.provideService(EvlogLogger, createLogger())
    )
  );
  assert.ok(Exit.hasDies(exit));
  assert.equal(asked, 1);
});

const check = (worker: string, recognised?: Recognition) =>
  Effect.runSyncExit(
    appOnlyGuard(appOnly, "shop")().pipe(
      Effect.provideService(CurrentInvocation, calledBy(worker, recognised)),
      Effect.provideService(EvlogLogger, createLogger())
    )
  );

const connectionOf = (invocation: Invocation | undefined) =>
  Effect.runSync(
    callerConnection.pipe(Effect.provideService(CurrentInvocation, invocation))
  );

test("the connection a handler decides by is the invocation's, and nobody's through an observer", () => {
  const called = { ...calledBy("shop"), connection: "c-1" };
  assert.equal(connectionOf(called), "c-1");
  assert.equal(connectionOf({ ...called, observer: "obs-1" }), undefined);
  assert.equal(connectionOf({ ...called, connection: "" }), undefined);
  const payload = { _caller_worker_id: "c-1" };
  assert.equal(connectionOf({ ...calledBy("shop"), payload }), undefined);
  assert.equal(connectionOf(undefined), undefined);
});

test("callers says nothing more on a private function", () => {
  const base = {
    description: "Confirms.",
    id: "shop::confirm",
    input: Schema.Struct({}),
    output: Schema.Struct({}),
  };
  assert.equal(defineFunction({ ...base, callers: "app" }).callers, "app");
  assert.throws(
    () => defineFunction({ ...base, callers: "app", private: true }),
    /private function/u
  );
});

test('serve\'s check for callers: "app" refuses the mcp-apps door as Denied', () => {
  const door = check("mcp-apps");
  assert.ok(Exit.isFailure(door));
  assert.match(String(door.cause), /shop::confirm refused/u);
  assert.match(String(door.cause), /the caller mcp-apps/u);
  assert.ok(Exit.isSuccess(check("shop")));
  assert.ok(Exit.isSuccess(check("browser:4d58c11a")));
  assert.ok(Exit.isSuccess(check("browser:4d58c11a", "console")));
  assert.ok(Exit.hasDies(check("browser:4d58c11a", "unanswered")));
  const elsewhere = check("shop", "elsewhere");
  assert.ok(Exit.isFailure(elsewhere));
  assert.match(
    String(elsewhere.cause),
    /the caller shop, whose connection it does not know as that worker here/u
  );
});
