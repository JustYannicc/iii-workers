import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { deviceStart, deviceState } from "../src/contracts.ts";
import { getAccountLive, removeAccountLive } from "../src/functions.ts";
import { begin, service, setup, settled } from "./device-world.ts";

const named = { ...begin, account: "work" };
const name = { account: named.account, service };

for (const decision of ["approve", "decline"] as const) {
  test(`a late poll keeps the ${decision} decision until the attempt is forgotten`, async () => {
    const { layer, register, stand } = await setup(service, 15);
    stand.answer = decision;
    const result = await Effect.runPromise(
      Effect.gen(function* latePoll() {
        yield* register;
        const { attempt } = yield* call(deviceStart, named);
        const first = yield* settled(attempt);
        yield* TestClock.adjust("11 minutes");
        const late = yield* call(deviceState, { attempt, service });
        yield* TestClock.adjust("4 minutes");
        const forgotten = yield* call(deviceState, { attempt, service });
        return { first, late, forgotten };
      }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer()))))
    );
    assert.equal(
      result.first.state,
      decision === "approve" ? "connected" : "failed"
    );
    assert.deepEqual(result.late, result.first);
    assert.equal(result.forgotten.state, "over");
  });
}

test("a renewal submitted after removal refuses before asking AWS for another code", async () => {
  const { layer, register, stand } = await setup(service);
  const result = await Effect.runPromise(
    Effect.gen(function* removed() {
      yield* register;
      yield* settled((yield* call(deviceStart, named)).attempt);
      yield* removeAccountLive.handler(name);
      return yield* Effect.result(call(deviceStart, { ...named, again: true }));
    }).pipe(Effect.provide(layer))
  );
  assert.equal(stand.startUrls.length, 1);
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "SignInFailed"
  );
  assert.equal(result.failure.said?.id, "sign-in.renew-widens");
});

test("renewing a service that was turned off cannot turn it back on", async () => {
  const { layer, register, stand, world } = await setup(service);
  const result = await Effect.runPromise(
    Effect.gen(function* disabled() {
      yield* register;
      yield* settled((yield* call(deviceStart, named)).attempt);
      world.changeAccount(service, name.account, (record) => ({
        ...record,
        on: {},
        status: "needs_sign_in",
      }));
      return yield* Effect.result(call(deviceStart, { ...named, again: true }));
    }).pipe(Effect.provide(layer))
  );
  assert.equal(stand.startUrls.length, 1);
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "SignInFailed"
  );
});

for (const again of [true, false]) {
  test(`a connected name at its own portal accepts ${again ? "renewal" : "ordinary sign-in"}`, async () => {
    const { layer, register } = await setup(service);
    const result = await Effect.runPromise(
      Effect.gen(function* existing() {
        yield* register;
        yield* settled((yield* call(deviceStart, named)).attempt);
        const before = yield* getAccountLive.handler(name);
        const start = yield* call(
          deviceStart,
          again ? { ...named, again } : named
        );
        const done = yield* settled(start.attempt);
        return { before, done, after: yield* getAccountLive.handler(name) };
      }).pipe(Effect.provide(layer))
    );
    assert.equal(result.done.state, "connected");
    assert.equal(result.after.account_id, result.before.account_id);
  });
}

test("an ordinary sign-in can turn the service back on for a name needing sign-in", async () => {
  const { layer, register, world } = await setup(service);
  const result = await Effect.runPromise(
    Effect.gen(function* ordinary() {
      yield* register;
      yield* settled((yield* call(deviceStart, named)).attempt);
      world.changeAccount(service, name.account, (record) => ({
        ...record,
        on: {},
        status: "needs_sign_in",
      }));
      const start = yield* call(deviceStart, named);
      return yield* settled(start.attempt);
    }).pipe(Effect.provide(layer))
  );
  assert.deepEqual(result, { account: "work", state: "connected" });
});
