import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { stateList, stateSet, stateTake } from "iii-effect/state";
import { test } from "vitest";

import { listServices } from "../src/contracts.ts";
import { sweepRefusals } from "../src/refused-registrations.ts";
import { listServicesLive } from "../src/services.ts";
import { inScope, makeWorld } from "./harness.ts";
import {
  caller,
  notes,
  PAGE,
  refused,
  register,
  rows,
  SCOPE,
} from "./refusal-fixture.ts";

const page = () =>
  listServicesLive
    .handler({})
    .pipe(
      caller(listServices.id, PAGE),
      Effect.map(Schema.decodeUnknownSync(listServices.output))
    );

test("the page still lists services when refusal history cannot be read", async () => {
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    functionId === stateList.id && inScope(SCOPE)(payload)
      ? Effect.die(new Error("refusal history unavailable"))
      : proceed
  );
  await Effect.runPromise(
    Effect.gen(function* unavailable() {
      yield* register(notes);
      const result = yield* page();
      assert.deepEqual(
        result.services.map(({ id }) => id),
        [notes.id]
      );
      assert.equal(result.refused_registrations, undefined);
    }).pipe(Effect.provide(world.layer))
  );
});

test("the page keeps the service and retry count when a pending write fails", async () => {
  let down = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    down && functionId === stateSet.id && inScope(SCOPE)(payload)
      ? Effect.die(new Error("cannot flush"))
      : proceed
  );
  await Effect.runPromise(
    Effect.gen(function* pending() {
      yield* register(notes);
      yield* refused(undefined, "other");
      yield* refused(undefined, "other");
      yield* TestClock.adjust("1 minute");
      down = true;
      const shown = yield* page();
      assert.equal(shown.services[0]?.id, notes.id);
      assert.equal(shown.refused_registrations?.[0]?.count, 2);
      down = false;
      yield* sweepRefusals;
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
  const restored = await Effect.runPromise(
    rows().pipe(Effect.provide(Layer.merge(TestClock.layer(), world.layer)))
  );
  assert.equal(restored?.[0]?.count, 2);
});

test("a success hides its refusal immediately and a sweep retries a failed delete", async () => {
  let down = true;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    down && functionId === stateTake.id && inScope(SCOPE)(payload)
      ? Effect.die(new Error("cannot delete"))
      : proceed
  );
  await Effect.runPromise(
    Effect.gen(function* recovered() {
      yield* refused();
      yield* refused(undefined, "other");
      yield* register(notes);
      assert.deepEqual(
        (yield* rows())?.map(({ worker }) => worker),
        ["other"]
      );
      yield* refused(undefined, "third");
      assert.equal(world.records(SCOPE).length, 3);
      down = false;
      yield* sweepRefusals;
      assert.equal(world.records(SCOPE).length, 2);
    }).pipe(Effect.provide(world.layer))
  );
  const restored = await Effect.runPromise(
    rows().pipe(Effect.provide(world.layer))
  );
  assert.deepEqual(
    restored?.map(({ worker }) => worker),
    ["other", "third"]
  );
});

test("a refresh overlapping a successful retry sees the refusal or the service", async () => {
  const read = Deferred.makeUnsafe<undefined>();
  const resume = Deferred.makeUnsafe<undefined>();
  let hold = true;
  const world = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (
      hold &&
      functionId === stateList.id &&
      inScope("connect.services")(payload)
    ) {
      hold = false;
      return proceed.pipe(
        Effect.tap(() => Deferred.succeed(read, undefined)),
        Effect.tap(() => Deferred.await(resume))
      );
    }
    return proceed;
  });
  await Effect.runPromise(
    Effect.gen(function* overlap() {
      yield* refused();
      const refresh = yield* page().pipe(Effect.forkChild);
      yield* Deferred.await(read);
      const retry = yield* register(notes).pipe(
        Effect.forkChild({ startImmediately: true })
      );
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(retry);
      const snapshot = yield* Fiber.join(refresh);
      assert.deepEqual(snapshot.services, []);
      assert.equal(snapshot.refused_registrations?.[0]?.service, notes.id);
      const updated = yield* page();
      assert.equal(updated.services[0]?.id, notes.id);
      assert.equal(updated.refused_registrations, undefined);
    }).pipe(Effect.provide(world.layer))
  );
});

test("a successful registration after restart clears its key even if listing history fails", async () => {
  let down = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    down && functionId === stateList.id && inScope(SCOPE)(payload)
      ? Effect.die(new Error("cannot list"))
      : proceed
  );
  await Effect.runPromise(refused().pipe(Effect.provide(world.layer)));
  down = true;
  await Effect.runPromise(register(notes).pipe(Effect.provide(world.layer)));
  down = false;
  const restored = await Effect.runPromise(
    rows().pipe(Effect.provide(world.layer))
  );
  assert.equal(restored, undefined);
});

test("when listing and deleting both fail after restart, a success still clears only its own row", async () => {
  let offline = false;
  let deleting = false;
  const world = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (
      inScope(SCOPE)(payload) &&
      (offline || (deleting && functionId === stateTake.id))
    ) {
      return Effect.die(new Error("history unavailable"));
    }
    return proceed;
  });
  await Effect.runPromise(
    refused().pipe(
      Effect.andThen(refused(undefined, "other")),
      Effect.provide(world.layer)
    )
  );
  offline = true;
  await Effect.runPromise(
    Effect.gen(function* recovered() {
      yield* register(notes);
      assert.equal(world.records(SCOPE).length, 2);
      offline = false;
      deleting = true;
      const shown = yield* page();
      assert.equal(shown.services[0]?.id, notes.id);
      assert.deepEqual(
        shown.refused_registrations?.map(({ worker }) => worker),
        ["other"]
      );
      assert.equal(world.records(SCOPE).length, 2);
      deleting = false;
      yield* sweepRefusals;
      assert.equal(world.records(SCOPE).length, 1);
    }).pipe(Effect.provide(world.layer))
  );
  const restored = await Effect.runPromise(
    rows().pipe(Effect.provide(world.layer))
  );
  assert.deepEqual(
    restored?.map(({ worker }) => worker),
    ["other"]
  );
});
