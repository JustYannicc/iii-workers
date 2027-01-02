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
import type { Intercept } from "./harness.ts";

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

test("a one-minute sign-in ends before AWS asks for the first poll at 90 seconds", async () => {
  const { layer, register, stand, world } = await setup(service, 1);
  stand.intervalSeconds = 90;
  stand.answer = "approve";
  await Effect.runPromise(
    Effect.gen(function* shortLimit() {
      yield* register;
      const { attempt, expires_at } = yield* call(deviceStart, begin);
      assert.equal(Date.parse(expires_at), 60_000);
      yield* TestClock.adjust(59_999);
      yield* expectWaiting(attempt, service);
      yield* TestClock.adjust(1);
      const result = yield* accountAttemptLive.handler({ attempt });
      assert.equal(result.state, "failed");
      assert.equal(result.reason.key, "device-sign-in.expired");
      const owner = yield* call(deviceState, { service, attempt });
      assert.equal(owner.state, "over");
      yield* TestClock.adjust(deadline);
      assert.equal(stand.polls, 0);
      assert.deepEqual(world.records("connect.accounts"), []);
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer()))))
  );
});

/** Start a sign-in that the person approves one second before its deadline. */
const approvedLate = async (intercept: Intercept, minutes = 10) => {
  const world = await setup(service, minutes, intercept);
  world.stand.intervalSeconds = minutes * 60 - 1;
  world.stand.answer = "approve";
  const layer = world.layer.pipe(Layer.provideMerge(TestClock.layer()));
  /** `beforeApproval` runs once the code is shown, before the person approves. */
  const start = Effect.fnUntraced(function* start(
    beforeApproval: () => void = () => {}
  ) {
    yield* world.register;
    const { attempt } = yield* call(deviceStart, begin);
    beforeApproval();
    yield* TestClock.adjust(minutes * 60_000 - 1000);
    return {
      attempt,
      owner: call(deviceState, { attempt, service }),
      page: accountAttemptLive.handler({ attempt }),
    };
  });
  return { layer, start };
};

for (const [late, held, minutes] of [
  ["just past the deadline", 2000, 10],
  ["past the one-minute sign-in limit", 2000, 1],
  ["for longer than a result is kept", 2 * resultWindow, 10],
] as const) {
  test(`an account approved in time is saved when its save runs ${late}`, async () => {
    const saving = Effect.runSync(Deferred.make<true>());
    const release = Effect.runSync(Deferred.make<true>());
    const { layer, start } = await approvedLate(
      ({ functionId, payload }, proceed) =>
        functionId === stateSwap.id && inScope("connect.accounts")(payload)
          ? Deferred.succeed(saving, true).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(proceed)
            )
          : proceed,
      minutes
    );
    await Effect.runPromise(
      Effect.gen(function* heldSave() {
        const { attempt, owner, page } = yield* start();
        yield* Deferred.await(saving);
        yield* TestClock.adjust(held);
        yield* expectWaiting(attempt, service);
        assert.equal((yield* owner).state, "waiting");
        yield* Deferred.succeed(release, true);
        assert.equal((yield* settled(attempt)).state, "connected");
        assert.equal((yield* page).state, "done");
        // The result is kept from the end of the save, for both readers.
        yield* TestClock.adjust(resultWindow - 1);
        assert.equal((yield* owner).state, "connected");
        assert.equal((yield* page).state, "done");
        yield* TestClock.adjust(1);
        assert.equal((yield* owner).state, "over");
        assert.deepEqual(yield* page, gone);
      }).pipe(Effect.provide(layer))
    );
  });
}

test("a save iii's state does not answer ends the sign-in as not saved, not as a code that ran out", async () => {
  const away = { yes: false };
  const { layer, start } = await approvedLate(({ payload }, proceed) =>
    away.yes && inScope("connect.accounts")(payload)
      ? Effect.die(new Error("state is away"))
      : proceed
  );
  await Effect.runPromise(
    Effect.gen(function* failedSave() {
      const { attempt, page } = yield* start(() => {
        away.yes = true;
      });
      const last = yield* settled(attempt);
      assert.equal(last.state, "failed", JSON.stringify(last));
      assert.match(last.reason ?? "", /could not be saved here/u);
      const read = yield* page;
      assert.equal(read.state, "failed");
      assert.equal(read.reason.key, "device-sign-in.not-saved");
    }).pipe(Effect.provide(layer))
  );
});

test("an account that is saved is said to be connected when only its default could not be kept", async () => {
  const { layer, start } = await approvedLate(({ payload }, proceed) =>
    inScope("connect.defaults")(payload)
      ? Effect.die(new Error("state is away"))
      : proceed
  );
  await Effect.runPromise(
    Effect.gen(function* noDefault() {
      const { attempt, page } = yield* start();
      assert.equal((yield* settled(attempt)).state, "connected");
      assert.equal((yield* page).state, "done");
    }).pipe(Effect.provide(layer))
  );
});

test("an approval outweighs a read at the deadline that had already said the code ran out", async () => {
  await Effect.runPromise(
    Effect.gen(function* readFirst() {
      const attempts = yield* Attempts;
      const timeout = say("device-sign-in.expired", {
        service: nameOf({ id: service }),
      });
      const progress = yield* attempts.start(service, deadline, undefined, {
        timeout,
      });
      yield* TestClock.setTime(deadline);
      assert.equal((yield* attempts.read(progress.id)).state, "failed");
      yield* progress.approved;
      assert.equal((yield* attempts.read(progress.id)).state, "waiting");
      yield* progress.done("work");
      assert.equal((yield* attempts.read(progress.id)).state, "done");
    }).pipe(Effect.provide(Layer.merge(attemptsLive, TestClock.layer())))
  );
});
