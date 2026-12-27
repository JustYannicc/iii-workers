import assert from "node:assert/strict";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { select } from "pool-routing";
import type { Route } from "pool-routing";
import { test } from "vitest";

import { snapshot } from "../src/routing/reservations.ts";
import { routerWithStore } from "../src/routing/router.ts";
import type { Exclusion } from "../src/routing/types.ts";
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
const fixture = (routes: Route[], excluded: Exclusion[] = []) => {
  let available = routes;
  const db = replayStore(options);
  const router = routerWithStore(
    {
      ...options,
      grantExclusions: Effect.sync(() => excluded),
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
      update([
        { ...r, connected: false, healthy: false, observedAt: 0, windows: [] },
      ]);
      assert.equal((yield* Effect.flip(verify)).inventory, "unreadable");
      assert.equal(
        (yield* Effect.flip(router.checkDispatch(ticket, principal, r.model)))
          .reason,
        "model_unavailable"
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
      update([
        {
          ...r,
          windows: r.windows.slice(0, 3).map((w) => ({ ...w, resetAt: null })),
        },
      ]);
      const undated = yield* router.checkDispatch(
        second,
        principal,
        request.model
      );
      assert.ok(undated);
      assert.equal(
        Redacted.value(undated),
        "d7c59abdb2afccd76faebc2f251176470f37d69078195bee9568fa34954b6ff3"
      );
    }).pipe(Effect.provide(environment))
  );
});

test("a hold and a missing optional fallback window preserve the spelling and cooldown checks", async () => {
  const r = route();
  const excluded: Exclusion[] = [];
  const { db, router, update } = fixture([r], excluded);
  await Effect.runPromise(
    Effect.gen(function* heldFallback() {
      yield* TestClock.setTime(now);
      const first = yield* router.admit(request, open);
      const ticket = yield* router.admit(request, open);
      assert.ok(yield* router.checkDispatch(first, principal, request.model));
      const check = router.checkDispatch(ticket, principal, request.model);
      update([{ ...r, windows: r.windows.slice(0, 5) }]);
      assert.equal((yield* Effect.flip(check)).reason, "model_unavailable");
      excluded.push(r);
      assert.equal((yield* Effect.flip(check)).inventory, "unreadable");
      const changed = yield* Effect.flip(
        router.checkDispatch(ticket, principal, r.model)
      );
      assert.equal(changed.reason, "model_unavailable");
      yield* router.finish(first, { kind: "rejected", retryAfterSeconds: 7 });
      const limited = yield* Effect.flip(check);
      assert.equal(limited.inventory, undefined);
      assert.equal(limited.reason, "capacity");
      assert.equal(limited.accountLimit, undefined);
      assert.equal(limited.retryAfterSeconds, 7);
      yield* router.finish(ticket, { kind: "never_dispatched" });
      assert.deepEqual((yield* db.current).active, []);
      assert.deepEqual((yield* db.current).settled, []);
    }).pipe(Effect.provide(environment))
  );
});

test("a concurrent throttle takes precedence over lost fallback windows until cooldown ends", async () => {
  const r = route();
  const { db, router, update } = fixture([r]);
  await Effect.runPromise(
    Effect.gen(function* overlap() {
      yield* TestClock.setTime(now);
      const prior = yield* router.admit(request, open);
      const pending = yield* router.admit(request, open);
      assert.ok(yield* router.checkDispatch(prior, principal, request.model));
      yield* router.finish(prior, { kind: "rejected", retryAfterSeconds: 7 });
      update([
        { ...r, connected: false, healthy: false, observedAt: 0, windows: [] },
      ]);
      const check = router.checkDispatch(pending, principal, request.model);
      const limited = yield* Effect.flip(check);
      assert.equal(limited.reason, "capacity");
      assert.equal(limited.accountLimit, true);
      assert.equal(limited.retryAfterSeconds, 7);
      assert.equal(limited.inventory, undefined);
      const changed = yield* Effect.flip(
        router.checkDispatch(pending, principal, r.model)
      );
      assert.equal(changed.reason, "model_unavailable");
      yield* TestClock.adjust(7000);
      assert.equal((yield* Effect.flip(check)).inventory, "unreadable");
      yield* router.finish(pending, { kind: "never_dispatched" });
      assert.deepEqual((yield* db.current).active, []);
      assert.deepEqual((yield* db.current).settled, []);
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
      const reopened = yield* Effect.flip(verify);
      assert.equal(reopened.reason, "capacity");
      assert.equal(reopened.accountLimit, undefined);
    }).pipe(Effect.provide(environment))
  );
});

const retryWithReopenedAccount = (fallback: boolean) =>
  Effect.gen(function* reselect() {
    yield* TestClock.setTime(now);
    const b = route(sonnet, "b", []);
    const { db, router, update } = fixture([b]);
    const prior = yield* router.admit(request, open);
    yield* router.finish(prior, { kind: "rejected", retryAfterSeconds: 1 });
    // B is cooling down. A is either ordinary or the first of two
    // last-resort choices. C remains eligible throughout the retry.
    update([route(sonnet, "a", fallback ? [2] : []), b, route(sonnet, "c")]);
    const first = yield* router.admit(request, open);
    assert.equal(first.account, "a");
    const proof = yield* router.checkDispatch(first, principal, request.model);
    assert.equal(Boolean(proof), fallback);
    if (fallback) {
      assert.deepEqual((yield* db.current).pins, []);
    }
    yield* TestClock.adjust(1001);
    const next = yield* router.retry(
      first,
      { kind: "rejected", retryAfterSeconds: 60 },
      request,
      open,
      Effect.void,
      Effect.gen(function* afterSettlement() {
        const state = yield* db.current;
        assert.deepEqual(state.active, []);
        assert.deepEqual(state.settled, []);
        assert.deepEqual(state.pins, []);
        assert.deepEqual(state.cooldowns, [
          { provider: "claude", account: "a", retryAt: now + 61_001 },
        ]);
      })
    );
    assert.equal(next.account, "b");
    assert.equal(next.attempt, 2);
    assert.equal(
      yield* router.checkDispatch(next, principal, request.model),
      undefined
    );
    const [hold] = (yield* db.current).active;
    assert.ok(hold && !hold.lastResort);
    assert.equal(hold.estimates.length, 5);
    yield* router.finish(next, { kind: "completed" });
    const state = yield* db.current;
    assert.deepEqual(
      state.pins.map((p) => p.account),
      ["b"]
    );
    return state;
  });

test("a reopened ordinary account beats another fallback after either kind of throttle", async () => {
  await Effect.runPromise(
    Effect.gen(function* compare() {
      const ordinary = yield* retryWithReopenedAccount(false);
      const fallback = yield* retryWithReopenedAccount(true);
      assert.deepEqual(fallback, ordinary);
    }).pipe(Effect.provide(environment))
  );
});

const retryWithOverlappingPins = (fallback: boolean) =>
  Effect.gen(function* overlappingPins() {
    yield* TestClock.setTime(now);
    const a = route(sonnet, "a", []);
    const b = route(sonnet, "b", []);
    const c = route(sonnet, "c", [], 5000);
    const { db, router, update } = fixture([c]);
    const warm = yield* router.admit(request, open);
    yield* router.finish(warm, { kind: "completed" });
    update([a]);
    const pending = yield* router.admit(request, open);
    assert.equal(pending.account, "a");
    assert.deepEqual(
      (yield* db.current).pins.map((p) => p.account),
      ["a", "c"]
    );

    update([fallback ? route() : a]);
    const first = yield* router.admit(request, open);
    assert.equal(first.account, "a");
    const proof = yield* router.checkDispatch(first, principal, request.model);
    assert.equal(Boolean(proof), fallback);

    const alternatives = [b, c, route(sonnet, "d")];
    update([a, ...alternatives]);
    let ordinary: Route | undefined;
    const second = yield* router.retry(
      first,
      { kind: "rejected", retryAfterSeconds: 60 },
      request,
      open,
      Effect.void,
      Effect.gen(function* afterSettlement() {
        const state = yield* db.current;
        // An ordinary rejection removes older matching A pins. A fallback
        // owns no pin, so the other live request still masks warm C.
        assert.deepEqual(
          state.pins.map((pin) => pin.account),
          fallback ? ["a", "c"] : ["c"]
        );
        if (fallback) {
          assert.equal(state.pins[0]?.pending, pending.id);
        }
        ordinary = select({
          routes: alternatives,
          snapshot: snapshot(state),
          pin: state.pins[0]?.account,
          maxAgeMs: options.maxAgeMs,
          estimate: request.estimate,
          now,
        });
      })
    );
    assert.ok(ordinary);
    assert.equal(second.account, ordinary.account);
    assert.equal(
      yield* router.checkDispatch(second, principal, request.model),
      undefined
    );
    return second.account;
  });

test("a rejected fallback preserves a live pin and can retry away from a warm account", async () => {
  await Effect.runPromise(
    Effect.gen(function* compare() {
      const ordinary = yield* retryWithOverlappingPins(false);
      const fallback = yield* retryWithOverlappingPins(true);
      assert.equal(ordinary, "c");
      assert.equal(fallback, "b");
    }).pipe(Effect.provide(environment))
  );
});

test("a renewal moves an ordinary turn only, and never past the account that comes back", async () => {
  const locks: Exclusion[] = [];
  const ordinary = route(sonnet, "a", []);
  const { db, router, update } = fixture([ordinary, route(sonnet, "b")], locks);
  const lock: Exclusion = { provider: "*", account: "a", renewing: true };
  await Effect.runPromise(
    Effect.gen(function* move() {
      yield* TestClock.setTime(now);
      const first = yield* router.admit(request, open);
      assert.equal(first.account, "a");
      locks.push(lock);
      const check = (ticket: typeof first) =>
        router.checkDispatch(ticket, principal, request.model);
      assert.equal((yield* Effect.flip(check(first))).inventory, "renewing");
      const second = yield* router.retry(
        first,
        { kind: "never_dispatched", renewing: true },
        request,
        open,
        Effect.void
      );
      // Only a last resort is left. It serves while account a is out.
      assert.equal(second.account, "b");
      assert.ok(yield* check(second));
      locks.pop();
      assert.equal((yield* Effect.flip(check(second))).reason, "capacity");
      yield* router.finish(second, { kind: "never_dispatched" });
      const { active, cooldowns, pins, settled } = yield* db.current;
      assert.deepEqual([active, cooldowns, pins, settled], [[], [], [], []]);
      // A turn on a last resort is refused as before.
      update([route(sonnet, "a")]);
      const resort = yield* router.admit(request, open);
      assert.ok(yield* check(resort));
      locks.push(lock);
      assert.equal((yield* Effect.flip(check(resort))).inventory, "unreadable");
      // A second hold on the account that is not a renewal keeps the turn.
      locks.push({ provider: "claude", account: "a" });
      update([ordinary]);
      yield* router.finish(resort, { kind: "never_dispatched" });
      locks.length = 0;
      const last = yield* router.admit(request, open);
      locks.push(lock, { provider: "claude", account: "a" });
      assert.equal((yield* Effect.flip(check(last))).inventory, "unreadable");
    }).pipe(Effect.provide(environment))
  );
});

/** Sonnet's account with this much left in the week of Opus. */
const nearly = (left: number, account = "a") => {
  const r = route(sonnet, account, []);
  return {
    ...r,
    maxStreams: 10,
    windows: r.windows.map((w, i) => (i === 2 ? { ...w, remaining: left } : w)),
  };
};

test("a week of another family that empties before the last check costs a moment", async () => {
  const caller = { ...principal, maxConcurrent: 10 };
  const ask = {
    ...request,
    principal: caller,
    verify: Effect.succeed(caller),
    sessionId: undefined,
  };
  await Effect.runPromise(
    Effect.gen(function* emptied() {
      for (const spare of [false, true]) {
        const { db, router, update } = fixture([nearly(100)]);
        yield* TestClock.setTime(now);
        const tickets = yield* Effect.all(
          Array.from({ length: 4 }, () => router.admit(ask, open))
        );
        const check = (ticket: (typeof tickets)[number]) =>
          router.checkDispatch(ticket, caller, ask.model);
        for (const ticket of tickets) {
          assert.equal(yield* check(ticket), undefined);
        }
        const other = route(sonnet, "b", []);
        update(spare ? [nearly(0), other] : [nearly(0)]);
        for (const ticket of tickets) {
          const refused = yield* Effect.flip(check(ticket));
          assert.equal(refused.reason, "capacity");
          assert.equal(refused.accountLimit, true);
          assert.equal(refused.retryAfterSeconds, 1);
          yield* router.finish(ticket, { kind: "never_dispatched" });
        }
        const { active, cooldowns, settled } = yield* db.current;
        assert.deepEqual([active, cooldowns, settled], [[], [], []]);
        const next = yield* router.admit(ask, open);
        assert.equal(next.account, spare ? "b" : "a");
        assert.equal((yield* check(next)) === undefined, spare);
      }
    }).pipe(Effect.provide(environment))
  );
});

test("the last check still sees every change of a limit that counts", async () => {
  const r = route(sonnet, "a", []);
  const { router, update } = fixture([
    { ...r, windows: r.windows.slice(0, 5) },
  ]);
  await Effect.runPromise(
    Effect.gen(function* changed() {
      yield* TestClock.setTime(now);
      const ticket = yield* router.admit(request, open);
      const check = router.checkDispatch(ticket, principal, request.model);
      assert.equal(yield* check, undefined);
      // Another family's week may come and go.
      update([
        { ...r, windows: r.windows.filter((_, i) => i !== 2 && i !== 5) },
      ]);
      assert.equal(yield* check, undefined);
      for (const windows of [
        // A limit of its own appears, vanishes, or takes another's place.
        r.windows,
        r.windows.slice(0, 4),
        r.windows.filter((_, i) => i !== 4),
        // All keys of a shared subscription draw on every limit.
        r.windows.slice(0, 5).map((w) => ({ ...w, shared: true })),
      ]) {
        update([{ ...r, windows }]);
        const refused = yield* Effect.flip(check);
        assert.equal(refused.reason, "capacity");
        assert.equal(refused.accountLimit, undefined);
        assert.equal(refused.inventory, undefined);
      }
      update([{ ...r, windows: r.windows.slice(0, 5) }]);
      assert.equal(yield* check, undefined);
    }).pipe(Effect.provide(environment))
  );
});
