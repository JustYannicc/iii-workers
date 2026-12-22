import assert from "node:assert/strict";

import { Deferred, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { accountAttemptLive, Attempts, attemptsLive } from "../src/attempts.ts";
import { deviceStart, deviceState, isCenter } from "../src/contracts.ts";
import { startDeviceSignIn } from "../src/device-route.ts";
import { nameOf, say } from "../src/said.ts";
import { expectWaiting, posted } from "./attempt-checks.ts";
import { begin, service, settled, setup } from "./device-world.ts";
import { inScope, PUBLIC_URL } from "./harness.ts";

const deadline = 600_000;
const resultWindow = 600_000;
const gone = { service: "", state: "gone" };

test("a delayed timeout reported before the first read cannot extend the result window", async () => {
  await Effect.runPromise(
    Effect.gen(function* delayedTimeout() {
      const attempts = yield* Attempts;
      const timeout = say("device-sign-in.expired", {
        service: nameOf({ id: service }),
      });
      const progress = yield* attempts.start(service, deadline, undefined, {
        timeout,
      });
      yield* TestClock.setTime(deadline + 1);
      yield* progress.failed(timeout);
      assert.equal((yield* attempts.read(progress.id)).state, "failed");
      yield* TestClock.setTime(deadline + resultWindow);
      assert.deepEqual(yield* attempts.read(progress.id), gone);
    }).pipe(Effect.provide(Layer.merge(attemptsLive, TestClock.layer())))
  );
});

for (const first of ["read", "cleanup", "failure"]) {
  test(`the original link keeps the AWS timeout when ${first} happens first`, async () => {
    const { aws, layer, register, stand } = await setup(service, 10);
    assert.ok(isCenter(aws));
    stand.intervalSeconds = 601;
    await Effect.runPromise(
      Effect.gen(function* expiry() {
        yield* register;
        const { attempt, page } = yield* posted({ ...begin, account: "work" });
        const device = new URL(page.headers?.location ?? "").searchParams.get(
          "device"
        );
        assert.ok(device !== null);
        const read = accountAttemptLive.handler({ attempt });
        yield* TestClock.adjust(deadline - 1);
        yield* expectWaiting(attempt, service);
        if (first !== "failure") {
          // Let the page reach the deadline while the poller's clock is still one ms behind.
          yield* Effect.gen(function* beforePoller() {
            yield* TestClock.setTime(deadline);
            if (first === "cleanup") {
              yield* (yield* Attempts).link(service, "other");
            } else {
              assert.equal((yield* read).state, "failed");
            }
          }).pipe(Effect.provide(TestClock.layer()));
        }
        yield* TestClock.adjust(1);
        const result = yield* read;
        assert.equal(result.state, "failed");
        assert.equal(result.reason.key, "device-sign-in.expired");
        assert.match(result.reason.text, /The code ran out/u);
        const owner = yield* call(deviceState, { service, attempt: device });
        assert.equal(owner.state, "over");
        const codePage = yield* startDeviceSignIn(
          PUBLIC_URL,
          aws,
          "work",
          { device },
          false
        );
        assert.equal(codePage.status_code, 410);
        yield* TestClock.adjust(resultWindow - 1);
        assert.deepEqual(yield* read, result);
        yield* TestClock.adjust(1);
        assert.deepEqual(yield* read, gone);
      }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer()))))
    );
    assert.equal(stand.polls, 0);
  });
}

test("a late first read counts from code expiry even when the code page lasts longer", async () => {
  const { layer, register, stand } = await setup(service, 15);
  stand.intervalSeconds = 601;
  await Effect.runPromise(
    Effect.gen(function* lateRead() {
      yield* register;
      const { attempt, expires_at } = yield* call(deviceStart, begin);
      assert.equal(Date.parse(expires_at), deadline);
      const read = accountAttemptLive.handler({ attempt });
      yield* Effect.gen(function* beforePoller() {
        yield* TestClock.setTime(deadline + 1);
        const result = yield* read;
        assert.equal(result.state, "failed");
        assert.equal(result.reason.key, "device-sign-in.expired");
        yield* TestClock.setTime(deadline + resultWindow);
        assert.deepEqual(yield* read, gone);
      }).pipe(Effect.provide(TestClock.layer()));
      yield* TestClock.adjust(deadline + resultWindow);
      assert.deepEqual(yield* read, gone);
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer()))))
  );
  assert.equal(stand.polls, 0);
});

test("an account approved in the code's last second is saved, however long the save takes past it", async () => {
  const saving = Effect.runSync(Deferred.make<true>());
  const release = Effect.runSync(Deferred.make<true>());
  const { layer, register, stand } = await setup(
    service,
    10,
    ({ functionId, payload }, proceed) =>
      functionId === stateSwap.id && inScope("connect.accounts")(payload)
        ? Deferred.succeed(saving, true).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(proceed)
          )
        : proceed
  );
  stand.intervalSeconds = 599;
  stand.answer = "approve";
  await Effect.runPromise(
    Effect.gen(function* lastSecond() {
      yield* register;
      const { attempt } = yield* call(deviceStart, begin);
      yield* TestClock.adjust(deadline - 1000);
      yield* Deferred.await(saving);
      // The code runs out while the account is being saved.
      yield* TestClock.adjust(2000);
      yield* expectWaiting(attempt, service);
      const during = yield* call(deviceState, { attempt, service });
      assert.equal(during.state, "waiting");
      yield* Deferred.succeed(release, true);
      const last = yield* settled(attempt);
      assert.equal(last.state, "connected", JSON.stringify(last));
      const page = yield* accountAttemptLive.handler({ attempt });
      assert.equal(page.state, "done", JSON.stringify(page));
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer()))))
  );
});
