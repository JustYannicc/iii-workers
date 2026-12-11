import assert from "node:assert/strict";
import { test } from "node:test";

import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { defineFunction } from "iii-effect/contract";

import { consoleWorker, events } from "../src/index.ts";
import { fakeConsole } from "../src/testing.ts";

const AccountEvent = Schema.Struct({
  account: Schema.String,
  status: Schema.Literals(["connected", "removed"]),
});

// An event function returns its event: that is what its observers are handed.
const changed = defineFunction({
  description: "Says an account changed.",
  id: "accounts::on-changed",
  input: AccountEvent,
  output: AccountEvent,
});

/** Waits until the console holds `count` observers. */
const observed = (console: ReturnType<typeof fakeConsole>, count: number) =>
  Effect.gen(function* waitForObservers() {
    while (console.observers.length < count) {
      yield* Effect.yieldNow;
    }
  });

await test("events hands over what each observed call returned, decoded, in order", async () => {
  const console = fakeConsole(() => ({}));
  const seen = await Effect.runPromise(
    Effect.gen(function* watch() {
      const fiber = yield* events(changed).pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild
      );
      yield* observed(console, 1);
      assert.equal(console.observers[0]?.source, "accounts::on-changed");
      yield* Effect.promise(async () => {
        await console.fire("accounts::on-changed", {
          account: "work",
          status: "connected",
        });
        // Not what the contract says the function takes: left out.
        await console.fire("accounts::on-changed", { account: 1 });
        await console.fire("accounts::on-changed", {
          account: "home",
          status: "removed",
        });
      });
      return yield* Fiber.join(fiber);
    }).pipe(Effect.scoped, Effect.provide(consoleWorker(console.iii)))
  );
  assert.deepEqual(
    [...seen],
    [
      { account: "work", status: "connected" },
      { account: "home", status: "removed" },
    ]
  );
  // The stream ended, so its observer is gone.
  assert.equal(console.observers.length, 0);
});

await test("events emits nothing, and does not fail, when the console refuses to observe", async () => {
  const console = fakeConsole(() => ({}));
  console.refuseObserve();
  const seen = await Effect.runPromise(
    events(changed).pipe(
      Stream.interruptWhen(Effect.yieldNow),
      Stream.runCollect,
      Effect.provide(consoleWorker(console.iii))
    )
  );
  assert.deepEqual([...seen], []);
});

await test("events keeps a burst of calls, fired without waiting, in the order they came", async () => {
  const console = fakeConsole(() => ({}));
  const accounts = ["a", "b", "c", "d", "e"];
  const seen = await Effect.runPromise(
    Effect.gen(function* watch() {
      const fiber = yield* events(changed).pipe(
        Stream.take(accounts.length),
        Stream.runCollect,
        Effect.forkChild
      );
      yield* observed(console, 1);
      yield* Effect.promise(
        async () =>
          await Promise.all(
            accounts.map(async (account) => {
              await console.fire("accounts::on-changed", {
                account,
                status: "connected",
              });
            })
          )
      );
      return yield* Fiber.join(fiber);
    }).pipe(Effect.scoped, Effect.provide(consoleWorker(console.iii)))
  );
  assert.deepEqual(
    [...seen].map((event) => event.account),
    accounts
  );
});
