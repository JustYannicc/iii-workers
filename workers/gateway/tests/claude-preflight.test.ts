import assert from "node:assert/strict";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import {
  now,
  options,
  principal,
  request,
  route,
  sonnet,
} from "./claude-routes.ts";
import { replayStore } from "./routing-shadow.ts";

const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);
const open = () => Effect.void;
const fixture = (routes: Route[]) => {
  let available = routes;
  const db = replayStore(options);
  const router = routerWithStore(
    {
      ...options,
      inventory: Effect.sync(() => available),
    },
    db
  );
  return {
    db,
    router,
    update: (next: Route[]) => {
      available = next;
    },
  };
};

test("only the final checked reading supplies the fingerprint for an alias", async () => {
  const r = route();
  const { db, router, update } = fixture([r]);
  await Effect.runPromise(
    Effect.gen(function* recheck() {
      yield* TestClock.setTime(now);
      const ticket = yield* router.admit(request, open);
      const verify = router.checkDispatch(ticket, principal, request.model);
      const first = yield* verify;
      assert.ok(first);
      assert.ok(
        !JSON.stringify([ticket, yield* db.current, first]).includes(
          Redacted.value(first)
        )
      );
      for (const invalid of [
        [route(sonnet, "a", [2, 3])],
        [route(sonnet, "a", [2], 99)],
        [route(sonnet, "a", [])],
        [r, route(sonnet, "b", [])],
        [{ ...r, windows: r.windows.slice(0, 5) }],
      ]) {
        update(invalid);
        yield* Effect.flip(verify);
      }
      update([{ ...r, windows: r.windows.slice(0, 3) }]);
      yield* Effect.flip(verify);
      yield* router.finish(ticket, { kind: "never_dispatched" });
      assert.deepEqual((yield* db.current).settled, []);
      const second = yield* router.admit(request, open);
      const proof = yield* router.checkDispatch(
        second,
        principal,
        request.model
      );
      assert.ok(proof);
      // This fixed three-counter vector is also checked by the Go receiver.
      assert.equal(
        Redacted.value(proof),
        "b2d052bd44b7440cf204341dc90234d224cf818f43b0673354f894248e6b08c2"
      );
    }).pipe(Effect.provide(environment))
  );
});

test("retry excludes the first account even after its cooldown expires", async () => {
  const routes = [route(), route(sonnet, "b", [])];
  const { router, update } = fixture(routes);
  await Effect.runPromise(
    Effect.gen(function* retry() {
      yield* TestClock.setTime(now);
      const first = yield* router.admit(request, open);
      assert.equal(first.account, "b");
      assert.equal(
        yield* router.checkDispatch(first, principal, request.model),
        undefined
      );
      const next = yield* router.retry(
        first,
        { kind: "rejected", retryAfterSeconds: 1 },
        request,
        open,
        Effect.void
      );
      assert.equal(next.account, "a");
      yield* TestClock.adjust(1001);
      const verify = router.checkDispatch(next, principal, request.model);
      assert.ok(yield* verify);
      update([...routes, route(sonnet, "c", [])]);
      assert.equal((yield* Effect.flip(verify)).reason, "capacity");
    }).pipe(Effect.provide(environment))
  );
});
