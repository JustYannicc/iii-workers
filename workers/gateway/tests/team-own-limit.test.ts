// A person at their own limit is refused without the lock, never earlier than
// under it, and only counted.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import type { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test, vi } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import type {
  Principal,
  Request,
  RoutingError,
} from "../src/routing/router.ts";
import { shareRead } from "../src/routing/shared-read.ts";
import { parseInference } from "../src/team/request.ts";
import { replayStore } from "./routing-shadow.ts";
import { fixture, route } from "./team-dispatch-fixture.ts";

const now = route.observedAt;
const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer({ dialect: "postgres" }).pipe(Layer.provide(testLayer()))
);
const open = () => Effect.void;

const setUp = () => {
  const inventory = Effect.succeed([{ ...route, maxStreams: 9 }]);
  const options = {
    key: Redacted.make(randomUUID()),
    pool: "test",
    generation: 1,
    check: Effect.void,
    maxWaitMs: 5000,
    maxQueue: 8,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory,
    joinInventory: shareRead(inventory).join,
  };
  const store = replayStore(options);
  const used = { locked: 0, verified: 0 };
  const counted: typeof store = {
    ...store,
    update: (...args) => {
      used.locked += 1;
      return store.update(...args);
    },
  };
  const ask = (caller: string, verify?: Effect.Effect<undefined>): Request => {
    const principal: Principal = {
      caller,
      credential: `key-of-${caller}`,
      team: "team",
      admin: false,
      maxConcurrent: 1,
      expiresAt: now + 600_000,
      entitlements: [],
    };
    return {
      principal,
      verify: Effect.suspend(() => {
        used.verified += 1;
        return Effect.as(verify ?? Effect.undefined, principal);
      }),
      model: route.model,
      estimate: { requests: 1 },
    };
  };
  const router = () => routerWithStore(options, counted);
  return { ask, router, used };
};
const run = async (
  steps: Effect.Effect<void, unknown, SqlClient.SqlClient>
) => {
  await Effect.runPromise(
    TestClock.setTime(now).pipe(
      Effect.andThen(steps),
      Effect.provide(environment)
    )
  );
};
const told = ({ ownLimit, reason, retryAfterSeconds }: RoutingError) => ({
  ownLimit,
  reason,
  retryAfterSeconds,
});
const over = { ownLimit: true, reason: "capacity", retryAfterSeconds: 5 };

test("at the limit neither Access nor the database is asked, until an answer ends", async () => {
  const { ask, router: make, used } = setUp();
  await run(
    Effect.gen(function* atLimit() {
      const router = make();
      const ticket = yield* router.admit(ask("one"), open);
      const before = { ...used };
      const refused = yield* Effect.flip(router.admit(ask("one"), open));
      assert.deepEqual(told(refused), over);
      assert.deepEqual(used, before);
      yield* router.finish(ticket, { kind: "never_dispatched" });
      yield* router.admit(ask("one"), open);
    })
  );
});

test("at the limit a model nobody offers is still named as that", async () => {
  const { ask, router: make } = setUp();
  await run(
    Effect.gen(function* notOffered() {
      const router = make();
      yield* router.admit(ask("one"), open);
      const other = { ...ask("one"), model: "unheard-of" };
      const refused = yield* Effect.flip(router.admit(other, open));
      assert.equal(refused.reason, "model_unavailable");
      assert.equal(refused.ownLimit, undefined);
    })
  );
});

test("a request that waited is not refused for an answer that ended meanwhile", async () => {
  const { ask, router: make } = setUp();
  await run(
    Effect.gen(function* endsMeanwhile() {
      const router = make();
      const ticket = yield* router.admit(ask("one"), open);
      const gate = yield* Deferred.make<undefined>();
      const turn = yield* Effect.forkChild(
        router.admit(ask("two", Deferred.await(gate)), open),
        { startImmediately: true }
      );
      const waiting = yield* Effect.forkChild(router.admit(ask("one"), open), {
        startImmediately: true,
      });
      yield* router.finish(ticket, { kind: "never_dispatched" });
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(turn);
      const next = yield* Fiber.join(waiting);
      assert.notEqual(next.id, ticket.id);
    })
  );
});

test("a hold this count does not know is still found under the lock", async () => {
  const { ask, router, used } = setUp();
  await run(
    Effect.gen(function* underLock() {
      const [first, second] = [router(), router()];
      yield* first.admit(ask("one"), open);
      const before = used.locked;
      const refused = yield* Effect.flip(second.admit(ask("one"), open));
      assert.deepEqual(told(refused), over);
      assert.equal(used.locked, before + 1);
    })
  );
});

test("such a refusal is counted for its key and leaves no record", async () => {
  const keys: string[] = [];
  const answer = Promise.withResolvers<Response>();
  const sample = fixture(undefined, undefined, {
    fresh: () => true,
    dispatch: async () => await answer.promise,
    ownRefusal: (credential) => {
      keys.push(credential);
    },
  });
  const { signal } = new AbortController();
  const authorized = await sample.authorize("key", signal);
  const request = parseInference(
    "/v1/responses",
    Buffer.from('{"model":"version"}'),
    false
  );
  assert.ok(request);
  const output = {
    signal,
    write: async () => {
      await Promise.resolve();
    },
  };
  const running = authorized.dispatch(request, output);
  await vi.waitFor(() => {
    assert.ok(sample.calls.includes("proxy"));
  });
  const calls = sample.calls.length;
  assert.deepEqual(await authorized.dispatch(request, output), {
    code: "rate_limited",
    retryAfterSeconds: 5,
    status: 429,
  });
  assert.deepEqual(keys, ["credential"]);
  assert.deepEqual(
    sample.calls.slice(calls).filter((call) => call === "begin"),
    []
  );
  answer.resolve(
    Response.json({ usage: { input_tokens: 1, output_tokens: 2 } })
  );
  assert.equal(await running, undefined);
});
