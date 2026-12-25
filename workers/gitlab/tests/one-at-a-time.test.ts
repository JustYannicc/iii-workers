// Merges and edits of one merge request wait for each other, but not without end.
import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { ServiceUnavailable } from "connect/service";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { alone, oneByOne, WAITS } from "../src/one-at-a-time.ts";

const mr = { iid: 12 };

it.effect("one that waits too long fails, and nothing of it ran", () =>
  Effect.gen(function* waits() {
    let ran = 0;
    const act = Effect.sync(() => {
      ran += 1;
    });
    const stuck = yield* Effect.forkChild(Effect.never.pipe(alone(mr)));
    const next = yield* Effect.forkChild(Effect.flip(act.pipe(alone(mr))));
    yield* TestClock.adjust(`${WAITS - 1} seconds`);
    assert.equal(ran, 0);
    yield* TestClock.adjust("1 seconds");
    const failure = yield* Fiber.join(next);
    assert.ok(failure instanceof ServiceUnavailable);
    assert.match(failure.reason, /nothing was done/u);
    assert.equal(ran, 0);
    // Another merge request's does not wait, and this one's goes on once the first has ended.
    yield* act.pipe(alone({ iid: 13 }));
    yield* Fiber.interrupt(stuck);
    yield* act.pipe(alone(mr));
    assert.equal(ran, 2);
  })
);

it.effect("merges that ask nobody go one by one, whatever their numbers", () =>
  Effect.gen(function* each() {
    const order: string[] = [];
    const merge = (name: string) =>
      Effect.gen(function* one() {
        order.push(`${name} begins`);
        yield* Effect.sleep("1 seconds");
        order.push(`${name} ends`);
      }).pipe(oneByOne);
    const both = yield* Effect.forkChild(
      Effect.all([merge("a"), merge("b")], { concurrency: 2 })
    );
    yield* TestClock.adjust("2 seconds");
    yield* Fiber.join(both);
    assert.deepEqual(order, ["a begins", "a ends", "b begins", "b ends"]);
  })
);

it.effect("one that fails lets the next go on", () =>
  Effect.gen(function* fails() {
    const failed = yield* Effect.flip(Effect.fail("no").pipe(alone(mr)));
    assert.equal(failed, "no");
    assert.equal(yield* Effect.succeed("yes").pipe(alone(mr)), "yes");
  })
);
