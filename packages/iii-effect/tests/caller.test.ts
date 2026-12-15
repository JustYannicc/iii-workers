// The caller check: by the name the engine gives the caller, closed when it names none.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger } from "evlog/effect";
import { test } from "vitest";

import { appCaller, appOnlyGuard, callerIs } from "../src/caller.ts";
import { defineFunction } from "../src/contract.ts";
import { CurrentInvocation } from "../src/service.ts";
import type { Invocation } from "../src/service.ts";

const calledBy = (worker: string | undefined): Invocation => ({
  caller:
    worker === undefined
      ? undefined
      : { function: undefined, invocation: undefined, worker },
  functionId: "shop::confirm",
  invocationId: "i-1",
  within: undefined,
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
  const spec = defineFunction({
    callers: "app",
    description: "Confirms.",
    id: "shop::confirm",
    input: Schema.Struct({}),
    output: Schema.Struct({}),
  });
  const check = (worker: string) =>
    Effect.runSyncExit(
      appOnlyGuard(spec, "shop")().pipe(
        Effect.provideService(CurrentInvocation, calledBy(worker)),
        Effect.provideService(EvlogLogger, createLogger())
      )
    );
  const door = check("mcp-apps");
  assert.ok(Exit.isFailure(door));
  assert.match(String(door.cause), /shop::confirm refused/u);
  assert.match(String(door.cause), /the caller mcp-apps/u);
  assert.ok(Exit.isSuccess(check("shop")));
  assert.ok(Exit.isSuccess(check("browser:4d58c11a")));
});
