import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";
import { expectTypeOf, test } from "vitest";

import { anyExclusion } from "../src/routing/exclusions.ts";
import { routerWithStore } from "../src/routing/router.ts";
import type { Principal, Request } from "../src/routing/router.ts";
import { anyProvider } from "../src/routing/types.ts";
import type { Exclusion, RouterOptions, Slot } from "../src/routing/types.ts";
import { replayStore } from "./routing-shadow.ts";

const now = Date.parse("2026-03-08T13:30:00Z");
const scope = {
  organization: "org",
  workspace: "space",
  project: "p",
  product: "service",
  group: "g",
  expiresAt: now + 1000,
};
const first: Route = {
  provider: "lab",
  model: "version",
  account: "one",
  aliases: ["alias"],
  restriction: scope,
  connected: true,
  healthy: true,
  observedAt: now,
  maxStreams: 3,
  billing: "quota",
  windows: [
    {
      bucket: "shared",
      unit: "requests",
      kind: "quota",
      shared: true,
      observedAt: now,
      resetAt: now + 60_000,
      periodMs: 60_000,
      limit: 10,
      remaining: 10,
    },
  ],
};
const second = { ...first, account: "two" };
const who: Principal = {
  caller: "one",
  credential: "credential",
  team: "team",
  admin: false,
  maxConcurrent: 3,
  expiresAt: now + 3000,
  entitlements: [{ ...scope, provider: first.provider }],
};
const request: Request = {
  principal: who,
  verify: Effect.succeed(who),
  model: "alias",
  sessionId: "session",
  estimate: { requests: 1, tokens: 5, micros: 10 },
};
const open = () => Effect.void;
const unsent = { kind: "never_dispatched" } as const;
const everywhere = (account: string): Slot => ({
  provider: anyProvider,
  account,
});
const exact = ({ provider, account }: Slot): Slot => ({ provider, account });

/** A source a test can change: what it excludes, and whether it answers. */
const source = () => {
  const slots: Slot[] = [];
  const state = { slots, down: false, reads: 0 };
  const feed = Effect.suspend(() => {
    state.reads += 1;
    return state.down
      ? Effect.fail("source offline")
      : Effect.succeed([...state.slots]);
  });
  return { state, feed };
};

const fixture = (
  routes: readonly Route[],
  grantExclusions: NonNullable<RouterOptions["grantExclusions"]>
) => {
  const options = {
    key: Redacted.make(randomUUID()),
    pool: "test",
    generation: 1,
    check: Effect.void,
    maxWaitMs: 1000,
    maxQueue: 2,
    pinMs: 300_000,
    maxAgeMs: 60_000,
    inventory: Effect.succeed(routes),
    grantExclusions,
  };
  return routerWithStore(options, replayStore(options));
};

const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

const run = async <A>(
  effect: Effect.Effect<A, unknown, Layer.Success<typeof environment>>
) => await Effect.runPromise(effect.pipe(Effect.provide(environment)));

const reason = <A, R>(effect: Effect.Effect<A, { reason: string }, R>) =>
  Effect.map(Effect.flip(effect), (failure) => failure.reason);

test("either source excluding the account refuses it as capacity", async () => {
  const journal = source();
  const grants = source();
  const router = fixture([first], anyExclusion(journal.feed, grants.feed));
  await run(
    Effect.gen(function* eitherSource() {
      yield* TestClock.setTime(now);
      journal.state.slots = [exact(first)];
      assert.equal(yield* reason(router.admit(request, open)), "capacity");
      journal.state.slots = [];
      grants.state.slots = [everywhere(first.account)];
      assert.equal(yield* reason(router.admit(request, open)), "capacity");
      grants.state.slots = [];
      const ticket = yield* router.admit(request, open);
      assert.equal(ticket.account, first.account);
      grants.state.slots = [everywhere(first.account)];
      assert.equal(
        yield* reason(router.checkDispatch(ticket, who, request.model)),
        "capacity"
      );
      yield* router.finish(ticket, unsent);
      assert.deepEqual((yield* router.snapshot).streams, []);
    })
  );
});

test("a retry avoids an account either source excludes", async () => {
  const attempts = ["journal", "grants"].map(async (which) => {
    const journal = source();
    const grants = source();
    const router = fixture(
      [first, second],
      anyExclusion(journal.feed, grants.feed)
    );
    (which === "journal" ? journal : grants).state.slots = [
      everywhere(second.account),
    ];
    await run(
      Effect.gen(function* retryExcluded() {
        yield* TestClock.setTime(now);
        const initial = yield* router.admit(request, open);
        assert.equal(initial.account, first.account);
        yield* router.checkDispatch(initial, who, request.model);
        const retried = router.retry(
          initial,
          { kind: "rejected", retryAfterSeconds: 10 },
          request,
          open,
          Effect.void
        );
        assert.equal(yield* reason(retried), "capacity");
        assert.equal((yield* router.snapshot).streams.length, 1);
      })
    );
  });
  await Promise.all(attempts);
});

test("one source failing closes admission and sends while a finish still settles", async () => {
  const journal = source();
  const grants = source();
  const router = fixture(
    [first, second],
    anyExclusion(journal.feed, grants.feed)
  );
  await run(
    Effect.gen(function* failClosed() {
      yield* TestClock.setTime(now);
      const started = yield* router.admit(request, open);
      yield* router.checkDispatch(started, who, request.model);
      const pending = yield* router.admit(request, open);
      grants.state.down = true;
      assert.equal(yield* reason(router.admit(request, open)), "unavailable");
      assert.equal(
        yield* reason(router.checkDispatch(pending, who, request.model)),
        "unavailable"
      );
      yield* router.finish(pending, unsent);
      yield* router.finish(started, { kind: "completed" });
      const view = yield* router.snapshot;
      assert.deepEqual(view.streams, []);
      assert.deepEqual(
        view.charges.map((c) => c.amount),
        [1]
      );
      grants.state.down = false;
      const later = yield* router.admit(request, open);
      journal.state.down = true;
      assert.equal(yield* reason(router.admit(request, open)), "unavailable");
      assert.equal(
        yield* reason(router.checkDispatch(later, who, request.model)),
        "unavailable"
      );
      yield* router.finish(later, unsent);
      journal.state.down = false;
      yield* router.admit(request, open);
    })
  );
});

test("a source that fails after another answered still fails the union", async () => {
  const journal = source();
  const grants = source();
  grants.state.down = true;
  const union = anyExclusion(journal.feed, grants.feed);
  const router = fixture([first], union);
  await run(
    Effect.gen(function* lateFailure() {
      yield* TestClock.setTime(now);
      assert.equal(yield* Effect.flip(union), "source offline");
      assert.equal(journal.state.reads, 1);
      assert.equal(grants.state.reads, 1);
      assert.equal(yield* reason(router.admit(request, open)), "unavailable");
      assert.ok(journal.state.reads > 1);
    })
  );
});

test("lifting one source's exclusion keeps the other's", async () => {
  const journal = source();
  const grants = source();
  const router = fixture([first], anyExclusion(journal.feed, grants.feed));
  await run(
    Effect.gen(function* liftOne() {
      yield* TestClock.setTime(now);
      journal.state.slots = [everywhere(first.account)];
      grants.state.slots = [exact(first)];
      assert.equal(yield* reason(router.admit(request, open)), "capacity");
      journal.state.slots = [];
      assert.equal(yield* reason(router.admit(request, open)), "capacity");
      journal.state.slots = [everywhere(first.account)];
      grants.state.slots = [];
      assert.equal(yield* reason(router.admit(request, open)), "capacity");
      journal.state.slots = [];
      yield* router.admit(request, open);
    })
  );
});

test("an any-provider exclusion survives an exact slot of another provider on the same account", async () => {
  const orders = [true, false].map(async (exactFirst) => {
    const exactOnly = source();
    const any = source();
    exactOnly.state.slots = [{ provider: "elsewhere", account: first.account }];
    any.state.slots = [everywhere(first.account)];
    const [head, tail] = exactFirst
      ? [exactOnly.feed, any.feed]
      : [any.feed, exactOnly.feed];
    const router = fixture([first], anyExclusion(head, tail));
    await run(
      Effect.gen(function* bothKept() {
        yield* TestClock.setTime(now);
        assert.equal(yield* reason(router.admit(request, open)), "capacity");
      })
    );
  });
  await Promise.all(orders);
});

test("the union keeps each distinct entry once", async () => {
  const lab = exact(first);
  const joined = { provider: "a:b", account: "c" };
  const split = { provider: "a", account: "b:c" };
  const union = run(
    anyExclusion(
      Effect.succeed([lab, everywhere("one"), joined]),
      Effect.succeed([{ ...first }, everywhere("one"), split])
    )
  );
  assert.deepEqual(await union, [lab, everywhere("one"), joined, split]);
});

const joined = async (journal: Exclusion[], grants: Exclusion[]) =>
  await run(anyExclusion(Effect.succeed(journal), Effect.succeed(grants)));

test("an account is only renewing if every source that holds it says so", async () => {
  const held = everywhere("one");
  const renewing: Exclusion = { ...held, renewing: true };
  assert.deepEqual(await joined([renewing], []), [renewing]);
  assert.deepEqual(await joined([renewing], [renewing]), [renewing]);
  assert.deepEqual(await joined([renewing], [held]), [held]);
  assert.deepEqual(await joined([held], [renewing]), [held]);
});

test("the union needs a source and one source passes through", async () => {
  // Checked by the type check, not at run time: a union of nothing would
  // mark the pool one way and exclude nothing.
  expectTypeOf(
    // @ts-expect-error anyExclusion needs at least one source
    () => anyExclusion()
  ).toBeFunction();
  const only = [everywhere("one"), exact(second)];
  assert.deepEqual(await run(anyExclusion(Effect.succeed(only))), only);
  const empty = source();
  const router = fixture([first], anyExclusion(empty.feed));
  await run(
    Effect.gen(function* oneEmptySource() {
      yield* TestClock.setTime(now);
      const ticket = yield* router.admit(request, open);
      yield* router.checkDispatch(ticket, who, request.model);
      yield* router.withIdleAccount(second, Effect.void);
      yield* router.finish(ticket, { kind: "completed" });
    })
  );
});

test("a grant hold keeps a concurrent cooldown out of blocked demand", async () => {
  const grants = source();
  const router = fixture([first], grants.feed);
  await run(
    Effect.gen(function* simultaneous() {
      yield* TestClock.setTime(now);
      const prior = yield* router.admit(request, open);
      const ticket = yield* router.admit(request, open);
      yield* router.finish(prior, { kind: "rejected", retryAfterSeconds: 7 });
      const admit = Effect.flip(router.admit(request, open));
      const dispatch = Effect.flip(
        router.checkDispatch(ticket, who, request.model)
      );
      for (const held of [true, false]) {
        grants.state.slots = held ? [exact(first)] : [];
        for (const failure of [yield* admit, yield* dispatch]) {
          assert.equal(failure.reason, "capacity");
          assert.equal(failure.accountLimit, held ? undefined : true);
        }
      }
      yield* router.finish(ticket, unsent);
    })
  );
});
