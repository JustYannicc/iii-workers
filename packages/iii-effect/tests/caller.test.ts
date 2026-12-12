// The caller check: by the name the engine gives the caller, closed when it names none.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";

import { appCaller, callerIs } from "../src/caller.ts";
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

await test("an app's callers: the worker, its page in the console, its views through mcp-apps", () => {
  assert.equal(allows(calledBy("shop")), true);
  assert.equal(allows(calledBy("browser:4d58c11a")), true);
  assert.equal(allows(calledBy("mcp-apps")), true);
});

await test("another worker, an agent's harness and iii call are refused", () => {
  for (const worker of ["billing", "harness", "iii-cli:call", "shop-other"]) {
    assert.equal(allows(calledBy(worker)), false, worker);
  }
});

await test("a call the engine names no caller for is refused; a handler run directly is not checked", () => {
  assert.equal(allows(calledBy(undefined)), false);
  assert.equal(allows(calledBy("")), false);
  assert.equal(allows(undefined), true);
});

await test("callers says nothing more on a private function", () => {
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
