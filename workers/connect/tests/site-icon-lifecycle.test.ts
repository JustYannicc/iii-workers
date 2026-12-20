import assert from "node:assert/strict";

import { Deferred, Effect, Fiber, Option, Schema, Supervisor } from "effect";
import { constVoid } from "effect/Function";
import { CurrentInvocation } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import type { Service } from "../src/contracts.ts";
import { removeServiceLive } from "../src/service-owners.ts";
import { registerServiceLive } from "../src/services.ts";
import { resizeIcon } from "../src/site-icon-image.ts";
import { icons } from "../src/site-icon-records.ts";
import { fetchRegisteredIcon } from "../src/site-icon-store.ts";
import { fetchIconPart } from "../src/site-icons.ts";
import { replaceMembers } from "../src/suite-replaced.ts";
import { inScope, makeWorld } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { input, resized, service, site, web } from "./site-icon-fixtures.ts";

const asCaller = (worker: string, functionId: string) =>
  Effect.provideService(CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker },
    functionId,
    invocationId: "test",
    within: undefined,
  });
const register = (description: Service) =>
  registerServiceLive
    .handler(description)
    .pipe(asCaller(description.id, "connect::services::register"));
const gate = () => Effect.runSync(Deferred.make<true>());

const vendor = (visited: string[]): Intercept => {
  const fetch = web(
    { "/": '<link rel=icon href="/icon">', "/icon": input },
    visited
  );
  return (request, proceed) =>
    request.functionId === resizeIcon.id
      ? resized(request)
      : fetch(request, proceed);
};

// Observe the detached fibers at fork time, before either can be scheduled.
const observedRegistration = () => {
  const fibers: Fiber.Fiber<unknown, unknown>[] = [];
  const registration = register(service).pipe(
    Effect.provideService(Supervisor.Supervisor, {
      onStart: (fiber) => {
        fibers.push(fiber);
      },
      onEnd: constVoid,
      onBlock: constVoid,
      onUnblock: constVoid,
    })
  );
  return { registration, fibers };
};

test("two registrations return while the same single web request is pending", async () => {
  const started = gate();
  const release = gate();
  const firstRun = observedRegistration();
  const secondRun = observedRegistration();
  const visited: string[] = [];
  const fetch = web({}, visited);
  const world = makeWorld({ site_icon_requests: 1 }, (request, proceed) => {
    const answer = fetch(request, proceed);
    if (request.functionId !== fetchIconPart.id) {
      return answer;
    }
    return Deferred.succeed(started, true).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.andThen(answer)
    );
  });
  await Effect.runPromise(
    Effect.gen(function* twice() {
      const first = yield* firstRun.registration;
      yield* Deferred.await(started);
      const again = yield* secondRun.registration;
      assert.deepEqual(first, again);
      assert.ok(firstRun.fibers.length > 0 && secondRun.fibers.length > 0);
      yield* Fiber.awaitAll(secondRun.fibers);
      yield* Deferred.succeed(release, true);
      yield* Fiber.awaitAll(firstRun.fibers);
      assert.deepEqual(visited, [site.href]);
    }).pipe(Effect.provide(world.layer))
  );
});

test("at most four services fetch at once, and waiting services get a turn", async () => {
  const full = gate();
  const release = gate();
  const visited: string[] = [];
  const fetch = web({}, visited);
  let running = 0;
  let peak = 0;
  const world = makeWorld({ site_icon_requests: 1 }, (request, proceed) => {
    if (request.functionId !== fetchIconPart.id) {
      return fetch(request, proceed);
    }
    return Effect.gen(function* pending() {
      running += 1;
      peak = Math.max(peak, running);
      if (running === 4) {
        yield* Deferred.succeed(full, true);
      }
      yield* Deferred.await(release);
      running -= 1;
      return yield* fetch(request, proceed);
    });
  });
  await Effect.runPromise(
    Effect.gen(function* many() {
      const jobs = [];
      for (const id of ["a", "b", "c", "d", "e", "f"]) {
        const each = { ...service, id };
        yield* services.set(id, each);
        jobs.push(yield* fetchRegisteredIcon(each));
      }
      yield* Deferred.await(full);
      yield* Deferred.succeed(release, true);
      yield* Fiber.joinAll(jobs);
      assert.equal(peak, 4);
      assert.equal(visited.length, 6);
    }).pipe(Effect.provide(world.layer))
  );
});

test("a paused icon write holds registration until the old write ends, then the new page wins", async () => {
  const writing = gate();
  const release = gate();
  const saved = gate();
  const visited: string[] = [];
  const answer = vendor(visited);
  const replacement = {
    ...service,
    vendor_site: "https://publisher.example.org/",
  };
  const writes: string[] = [];
  const world = makeWorld({}, (request, proceed) => {
    if (
      request.functionId !== stateSet.id ||
      !inScope("connect.site-icons")(request.payload)
    ) {
      return answer(request, proceed);
    }
    return Effect.gen(function* write() {
      if (writes.length === 0) {
        yield* Deferred.succeed(writing, true);
        yield* Deferred.await(release);
      }
      const result = yield* proceed;
      const written = Schema.decodeUnknownSync(
        Schema.Struct({
          value: Schema.Struct({ page: Schema.String }),
        })
      )(request.payload);
      writes.push(written.value.page);
      if (writes.length === 2) {
        yield* Deferred.succeed(saved, true);
      }
      return result;
    });
  });
  await Effect.runPromise(
    Effect.gen(function* interleaved() {
      yield* services.set(service.id, service);
      const old = yield* fetchRegisteredIcon(service);
      yield* Deferred.await(writing);
      const newer = yield* register(replacement).pipe(
        Effect.forkChild({ startImmediately: true })
      );
      // A second registration cannot pass the final check while the write is paused.
      const waiting = newer.pollUnsafe() === undefined;
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(old);
      yield* Fiber.join(newer);
      assert.ok(waiting);
      yield* Deferred.await(saved);
      assert.deepEqual(writes, [site.href, replacement.vendor_site]);
      const icon = yield* icons.get(service.id);
      assert.ok(Option.isSome(icon));
      assert.equal(icon.value.page, replacement.vendor_site);
    }).pipe(Effect.provide(world.layer))
  );
});

test.each(["remove", "replace"])(
  "%s forgets the PNG and a registration with the same id must fetch again",
  async (mode) => {
    const visited: string[] = [];
    const answer = vendor(visited);
    const pending = gate();
    const release = gate();
    const saved = gate();
    let again = false;
    const world = makeWorld({}, (request, proceed) => {
      const next = answer(request, proceed);
      if (again && request.functionId === fetchIconPart.id) {
        return Deferred.succeed(pending, true).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(next)
        );
      }
      if (
        again &&
        request.functionId === stateSet.id &&
        inScope("connect.site-icons")(request.payload)
      ) {
        return next.pipe(Effect.tap(() => Deferred.succeed(saved, true)));
      }
      return next;
    });
    await Effect.runPromise(
      Effect.gen(function* forget() {
        yield* services.set(service.id, service);
        yield* fetchRegisteredIcon(service).pipe(Effect.flatMap(Fiber.join));
        assert.ok(Option.isSome(yield* icons.get(service.id)));
        if (mode === "remove") {
          yield* removeServiceLive
            .handler({ service: service.id })
            .pipe(asCaller("browser:console", "connect::services::remove"));
        } else {
          assert.deepEqual(yield* replaceMembers(yield* services.list), [
            service.id,
          ]);
        }
        assert.ok(Option.isNone(yield* icons.get(service.id)));
        again = true;
        yield* register(service);
        yield* Deferred.await(pending);
        assert.ok(Option.isNone(yield* icons.get(service.id)));
        yield* Deferred.succeed(release, true);
        yield* Deferred.await(saved);
        assert.ok(Option.isSome(yield* icons.get(service.id)));
        assert.equal(visited.length, 4);
      }).pipe(Effect.provide(world.layer))
    );
  }
);

test("a removed registration cannot finish its download into a new one with the same page", async () => {
  const resizing = gate();
  const release = gate();
  const saved = gate();
  const answer = vendor([]);
  let attempts = 0;
  let writes = 0;
  const world = makeWorld({}, (request, proceed) => {
    const next = answer(request, proceed);
    if (request.functionId === resizeIcon.id) {
      attempts += 1;
      if (attempts === 1) {
        return Deferred.succeed(resizing, true).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(next)
        );
      }
    }
    if (
      request.functionId === stateSet.id &&
      inScope("connect.site-icons")(request.payload)
    ) {
      writes += 1;
      return next.pipe(Effect.tap(() => Deferred.succeed(saved, true)));
    }
    return next;
  });
  await Effect.runPromise(
    Effect.gen(function* replace() {
      yield* services.set(service.id, service);
      const first = yield* fetchRegisteredIcon(service);
      yield* Deferred.await(resizing);
      yield* removeServiceLive
        .handler({ service: service.id })
        .pipe(asCaller("browser:console", "connect::services::remove"));
      yield* register(service);
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(first);
      yield* Deferred.await(saved);
      assert.equal(attempts, 2);
      assert.equal(writes, 1);
    }).pipe(Effect.provide(world.layer))
  );
});
