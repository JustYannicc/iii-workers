// withLock on an in-memory state worker: it excludes across two workers, a claim expires after
// its lease on TestClock, a holder past its lease does not release the new claim, waiters time out.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
} from "effect";
import { TestClock } from "effect/testing";
import { call, memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";
import { stateGet, stateSet, stateSwap, stateTake } from "iii-effect/state";

import { LockTimeout, withLock } from "../src/lock.ts";
import type { LockOptions } from "../src/lock.ts";
import { loseAnswer } from "./support/lost-answer.ts";
import { advanceUntil, testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

const at = { key: "job", scope: "locks" };

const worker = (state: MemoryState = memoryState()) => testWorker({ state });

// What a released lock holds.
const free = { holder: null, until: 0 };

const isDone = (fiber: Fiber.Fiber<unknown, unknown>) => () =>
  fiber.pollUnsafe() !== undefined;

const stored = call(stateGet, at);

const holderOf = (claim: unknown) =>
  Predicate.hasProperty(claim, "holder") ? claim.holder : undefined;
const untilOf = (claim: unknown) =>
  Predicate.hasProperty(claim, "until") ? claim.until : undefined;

await test("two workers never hold the lock at once", async () => {
  const shared = memoryState();
  let inside = 0;
  let most = 0;
  let entries = 0;
  const section = Effect.gen(function* section() {
    inside += 1;
    entries += 1;
    most = Math.max(most, inside);
    yield* Effect.sleep("5 millis");
    inside -= 1;
  }).pipe(
    // A lease no section comes near: these sections always give the lock back.
    withLock(at.key, { lease: "1 minute", poll: "2 millis", scope: at.scope })
  );
  const sections = Effect.forEach([1, 2, 3, 4, 5], () => section, {
    discard: true,
  });
  await Promise.all([
    Effect.runPromise(sections.pipe(Effect.provide(worker(shared)))),
    Effect.runPromise(sections.pipe(Effect.provide(worker(shared)))),
  ]);
  assert.deepEqual({ entries, most }, { entries: 10, most: 1 });
  const left = await Effect.runPromise(
    stored.pipe(Effect.provide(worker(shared)))
  );
  assert.deepEqual(left, free);
});

await test("a claim expires after its lease, and its late holder leaves the new claim alone", async () => {
  const program = Effect.gen(function* expiry() {
    const options: LockOptions = {
      lease: "1 second",
      poll: "50 millis",
      scope: at.scope,
    };
    const aIn = yield* Deferred.make<boolean>();
    const aDone = yield* Deferred.make<boolean>();
    const bIn = yield* Deferred.make<boolean>();
    const bDone = yield* Deferred.make<boolean>();
    const a = yield* Effect.forkChild(
      Deferred.succeed(aIn, true).pipe(
        Effect.andThen(Deferred.await(aDone)),
        withLock(at.key, options)
      )
    );
    yield* Deferred.await(aIn);
    const b = yield* Effect.forkChild(
      Deferred.succeed(bIn, true).pipe(
        Effect.andThen(Deferred.await(bDone)),
        withLock(at.key, options)
      )
    );
    // b keeps trying while a's lease runs.
    yield* advanceUntil(
      "the clock to reach 900 ms",
      Clock.currentTimeMillis.pipe(Effect.map((now) => now >= 900)),
      "50 millis"
    );
    assert.equal(
      yield* Deferred.isDone(bIn),
      false,
      "b entered inside a's lease"
    );
    yield* advanceUntil("b to enter", Deferred.isDone(bIn), "50 millis");

    // a outlived its lease: finishing now must not release b's claim.
    const claimOfB = yield* stored;
    // a claimed at 0 for 1 s: b's claim starts no earlier than that lease ends.
    assert.ok(
      Number(untilOf(claimOfB)) >= 2000,
      `b holds ${String(untilOf(claimOfB))}`
    );
    yield* Deferred.succeed(aDone, true);
    yield* Fiber.join(a);
    assert.deepEqual(yield* stored, claimOfB);
    assert.notDeepEqual(claimOfB, free);

    const c = yield* Effect.forkChild(
      Effect.void.pipe(withLock(at.key, { ...options, timeout: "200 millis" }))
    );
    yield* advanceUntil("c to give up", isDone(c), "50 millis");
    const timedOut = yield* Fiber.await(c);
    assert.ok(Exit.isFailure(timedOut));
    const error = Cause.findErrorOption(timedOut.cause);
    assert.ok(Option.isSome(error) && error.value instanceof LockTimeout);

    yield* Deferred.succeed(bDone, true);
    yield* Fiber.join(b);
    assert.deepEqual(yield* stored, free);
    // Free again: the next worker gets it without waiting.
    yield* Effect.void.pipe(
      withLock(at.key, { ...options, timeout: "0 millis" })
    );
  });
  await Effect.runPromise(
    program.pipe(
      Effect.provide(worker().pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
});

// The compare-and-sets in `turns` land, then answer TIMEOUT 2 s later, as when the reply is lost.
// `before` sees the key at that moment.
const lostClaims = (
  state: MemoryState,
  turns: readonly number[],
  before: Effect.Effect<void> = Effect.void
) => {
  const lost = loseAnswer(
    stateSwap.id,
    turns,
    Effect.andThen(TestClock.adjust("2 seconds"), before)
  );
  return {
    seen: lost.seen,
    worker: testWorker({ intercept: lost.intercept, state }),
  };
};

// Runs one section under the lock with the answers in `turns` lost; says what the section saw,
// what the key held when each answer was lost, and what it holds after.
const sectionAfterLost = async (
  turns: readonly number[],
  seed?: unknown,
  lease: LockOptions["lease"] = "1 second"
) => {
  const state = memoryState();
  if (seed !== undefined) {
    state(stateSet.id, { ...at, value: seed });
  }
  const atLoss: unknown[] = [];
  const { seen, worker: lossy } = lostClaims(
    state,
    turns,
    Effect.sync(() => {
      atLoss.push(state(stateGet.id, at)?.value);
    })
  );
  let entries = 0;
  const program = Effect.gen(function* lostReply() {
    const holder = yield* Effect.forkChild(
      Effect.gen(function* inside() {
        entries += 1;
        return { claim: yield* stored, now: yield* Clock.currentTimeMillis };
      }).pipe(withLock(at.key, { lease, poll: "50 millis", scope: at.scope }))
    );
    yield* advanceUntil(
      "the section to run and give the lock back",
      isDone(holder),
      "50 millis"
    );
    return yield* Fiber.join(holder);
  });
  const inside = await Effect.runPromise(
    program.pipe(
      Effect.provide(lossy.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
  return {
    after: state(stateGet.id, at)?.value,
    atLoss,
    entries,
    inside,
    lost: seen.lost,
  };
};

await test("a claim that landed but timed out is found by its own id and renewed before the section runs", async () => {
  const seen = await sectionAfterLost([1]);
  assert.equal(seen.lost, 1);
  assert.equal(seen.entries, 1);
  // The claim stored behind the lost answer is the one the section holds, renewed.
  assert.equal(holderOf(seen.atLoss[0]), holderOf(seen.inside.claim));
  const expiry = untilOf(seen.inside.claim);
  assert.ok(
    typeof expiry === "number" && expiry > seen.inside.now,
    `entered at ${seen.inside.now} holding a claim until ${String(expiry)}`
  );
  assert.deepEqual(seen.after, free);
});

await test("a takeover of an expired claim whose answer was lost is renewed, and the section runs once", async () => {
  // Turn 1 meets the expired claim; turn 2 takes it over and loses the answer.
  const seen = await sectionAfterLost([2], { holder: "crashed", until: 0 });
  assert.equal(seen.lost, 1);
  assert.equal(seen.entries, 1);
  assert.notEqual(holderOf(seen.atLoss[0]), "crashed");
  assert.equal(holderOf(seen.atLoss[0]), holderOf(seen.inside.claim));
  assert.ok(Number(untilOf(seen.inside.claim)) > seen.inside.now);
  assert.deepEqual(seen.after, free);
});

await test("a renewal whose answer was lost is renewed again, and the section runs once", async () => {
  // Turn 1 claims (lost), turn 2 finds it, turn 3 renews it (lost), turns 4 and 5 find and renew.
  const seen = await sectionAfterLost([1, 3]);
  assert.equal(seen.lost, 2);
  assert.equal(seen.entries, 1);
  assert.equal(holderOf(seen.atLoss[1]), holderOf(seen.atLoss[0]));
  assert.equal(holderOf(seen.inside.claim), holderOf(seen.atLoss[0]));
  assert.ok(Number(untilOf(seen.inside.claim)) > seen.inside.now);
  assert.deepEqual(seen.after, free);
});

await test("a release whose answer was lost still freed the lock, and the section's result stands", async () => {
  // Turn 1 claims a new key, turn 2 gives it back.
  const seen = await sectionAfterLost([2], undefined, "1 minute");
  assert.equal(seen.lost, 1);
  assert.equal(seen.entries, 1);
  assert.deepEqual(seen.atLoss[0], free);
  assert.deepEqual(seen.after, free);
});

await test("a lock used before is taken and given back in two state calls", async () => {
  let calls = 0;
  const counting = testWorker({
    intercept: (made, proceed) => {
      if (made.functionId.startsWith("state::")) {
        calls += 1;
      }
      return proceed;
    },
  });
  const locked = withLock(at.key, { lease: "5 seconds", scope: at.scope });
  const program = Effect.gen(function* twice() {
    yield* locked(Effect.void);
    const before = calls;
    yield* locked(Effect.void);
    return calls - before;
  });
  assert.equal(
    await Effect.runPromise(program.pipe(Effect.provide(counting))),
    2
  );
});

// A lock function remembers its key held a claim; what the key holds next must still decide.
await test("a lock used before takes its key again after the key was deleted", async () => {
  const locked = withLock(at.key, {
    lease: "5 seconds",
    scope: at.scope,
    timeout: "200 millis",
  });
  const entered = await Effect.runPromise(
    Effect.gen(function* deletedBetween() {
      yield* locked(Effect.void);
      yield* call(stateTake, at);
      yield* locked(Effect.void);
      return yield* stored;
    }).pipe(Effect.provide(worker()))
  );
  assert.deepEqual(entered, free);
});

await test("a lock used before waits out another holder's live claim and takes over an expired one", async () => {
  const locked = withLock(at.key, {
    lease: "1 second",
    poll: "10 millis",
    scope: at.scope,
    timeout: "100 millis",
  });
  const program = Effect.gen(function* usedThenHeld() {
    yield* locked(Effect.void);
    const now = yield* Clock.currentTimeMillis;
    yield* call(stateSet, {
      ...at,
      value: { holder: "other", until: now + 60_000 },
    });
    const blocked = yield* Effect.exit(locked(Effect.succeed("entered")));
    yield* call(stateSet, { ...at, value: { holder: "other", until: 0 } });
    const after = yield* locked(Effect.succeed("entered"));
    return { after, blocked, left: yield* stored };
  });
  const seen = await Effect.runPromise(program.pipe(Effect.provide(worker())));
  assert.ok(
    Exit.isFailure(seen.blocked) &&
      Option.getOrUndefined(
        Cause.findErrorOption(seen.blocked.cause)
      ) instanceof LockTimeout
  );
  assert.equal(seen.after, "entered");
  assert.deepEqual(seen.left, free);
});

// Every state call is held up 0-3 ms at random, so the tries of two processes and of several
// fibers sharing one lock function interleave in many orders.
await test("under interleaved state calls no two sections overlap", async () => {
  const shared = memoryState();
  let seed = 7;
  const jitter = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % 4;
  };
  const delayed = () =>
    testWorker({
      intercept: (_made, proceed) =>
        Effect.andThen(Effect.sleep(`${jitter()} millis`), proceed),
      state: shared,
    });
  let inside = 0;
  let most = 0;
  let entries = 0;
  // A lease no section comes near: these sections always give the lock back.
  const options: LockOptions = {
    lease: "1 minute",
    poll: "1 millis",
    scope: at.scope,
  };
  const section = Effect.gen(function* section() {
    inside += 1;
    entries += 1;
    most = Math.max(most, inside);
    yield* Effect.sleep(`${jitter()} millis`);
    inside -= 1;
  });
  // Three fibers sharing one lock function, as one process would.
  const processOf = () => {
    const locked = withLock(at.key, options);
    const fiber = Effect.forEach([1, 2, 3, 4, 5, 6], () => locked(section), {
      discard: true,
    });
    return Effect.all([fiber, fiber, fiber], {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.provide(delayed()));
  };
  await Promise.all([
    Effect.runPromise(processOf()),
    Effect.runPromise(processOf()),
    // A fresh lock function per section: its first try expects nothing stored.
    Effect.runPromise(
      Effect.forEach([1, 2, 3, 4], () => withLock(at.key, options)(section), {
        discard: true,
      }).pipe(Effect.provide(delayed()))
    ),
  ]);
  assert.deepEqual({ entries, most }, { entries: 40, most: 1 });
  assert.deepEqual(
    await Effect.runPromise(stored.pipe(Effect.provide(worker(shared)))),
    free
  );
});

await test("a waiter that times out gives back a claim whose answer it lost", async () => {
  const state = memoryState();
  const program = Effect.gen(function* lostReplyThenTimeout() {
    const waiter = yield* Effect.forkChild(
      Effect.void.pipe(
        withLock(at.key, {
          lease: "1 minute",
          scope: at.scope,
          timeout: "1 second",
        })
      )
    );
    yield* advanceUntil("the waiter to give up", isDone(waiter), "50 millis");
    const exit = yield* Fiber.await(waiter);
    assert.ok(
      Exit.isFailure(exit) &&
        Option.getOrUndefined(Cause.findErrorOption(exit.cause)) instanceof
          LockTimeout
    );
    return yield* stored;
  });
  const left = await Effect.runPromise(
    program.pipe(
      Effect.provide(
        lostClaims(state, [1]).worker.pipe(
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
  assert.deepEqual(left, free);
});

await test("an interrupted waiter leaves no claim behind", async () => {
  let swaps = 0;
  const counting = testWorker({
    intercept: (made, proceed) => {
      if (made.functionId === stateSwap.id) {
        swaps += 1;
      }
      return proceed;
    },
  });
  const program = Effect.gen(function* interruptedWaiter() {
    const options: LockOptions = {
      lease: "1 minute",
      poll: "10 millis",
      scope: at.scope,
    };
    const held = yield* Deferred.make<boolean>();
    const release = yield* Deferred.make<boolean>();
    const holder = yield* Effect.forkChild(
      Deferred.succeed(held, true).pipe(
        Effect.andThen(Deferred.await(release)),
        withLock(at.key, options)
      )
    );
    yield* Deferred.await(held);
    const waiter = yield* Effect.forkChild(
      Effect.void.pipe(withLock(at.key, options))
    );
    // The holder's claim was the first compare-and-set; the waiter's first try is the next.
    yield* until(
      "the waiter to try",
      () => swaps >= 2,
      () => ({ swaps })
    );
    yield* Fiber.interrupt(waiter);
    yield* Deferred.succeed(release, true);
    yield* Fiber.join(holder);
    assert.deepEqual(yield* stored, free);
  });
  await Effect.runPromise(program.pipe(Effect.provide(counting)));
});
