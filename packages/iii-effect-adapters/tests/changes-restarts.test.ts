/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A subscriber that knows only an event's id receives every change across restarts: of the worker
// that offers the event, of the subscriber, and of the engine between them. The engine is the test
// layer; what it would deliver to the subscriber is every call of the event. The service is a
// stand-in with a numbered change log. Time is TestClock's, moved until what is asserted holds.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Deferred, Effect, Layer, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  CallFailed,
  call,
  defineFunction,
  memoryState,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { changes } from "../src/changes.ts";
import {
  advanceUntil,
  callsInFlight,
  testWorker,
} from "./support/test-worker.ts";

const Change = Schema.Struct({ event_id: Schema.String, id: Schema.String });
type Change = typeof Change.Type;

const onChanged = defineFunction({
  description: "Called once per change.",
  id: "stand-in::on-changed",
  input: Change,
  output: Change,
  private: true,
});

// Everything shared across restarts: the service, the engine's state worker, and the subscriber.
const world = () => {
  const log: string[] = [];
  const received: string[] = [];
  const engine = { down: false, hanging: false, subscribed: true };
  let polls = 0;
  const event = changes({
    event: onChanged,
    every: Effect.succeed("30 seconds"),
    poll: (cursor) =>
      Effect.sync(() => {
        polls += 1;
        const from = cursor === undefined ? log.length : Number(cursor);
        return {
          changes: log
            .slice(from)
            .map((id, at) => ({ event_id: `${id}@${from + at}`, id })),
          cursor: String(log.length),
        };
      }),
  });
  const state = memoryState();
  // One run of the worker, from start to stop, with its own clock.
  const run = async (program: Effect.Effect<void, never, IIIWorker>) => {
    const worker = testWorker({
      intercept: (made, proceed) => {
        // A call in flight when the engine dies is never answered: here the calls a poll makes,
        // to state and to the event.
        if (
          engine.hanging &&
          (made.functionId.startsWith("state::") ||
            made.functionId === onChanged.id)
        ) {
          return Effect.never;
        }
        if (engine.down) {
          return Effect.fail(
            new CallFailed({
              code: "invocation_stopped",
              functionId: made.functionId,
              message: "the engine is away",
            })
          );
        }
        if (made.functionId !== onChanged.id) {
          return proceed;
        }
        // The subscriber: it gets what the engine delivers while it observes.
        return Effect.tap(proceed, () =>
          Effect.sync(() => {
            if (engine.subscribed) {
              received.push(Schema.decodeUnknownSync(Change)(made.payload).id);
            }
          })
        );
      },
      // As the SDK answers: no observer while the subscriber is away or the engine is.
      observed: (id) =>
        id === onChanged.id && engine.subscribed && !engine.down,
      state,
    });
    await Effect.runPromise(
      program.pipe(
        // A worker stops between polls, as one does between invocations when it is asked to.
        Effect.andThen(
          advanceUntil(
            "no call in flight",
            () => callsInFlight() === 0,
            "0 millis"
          )
        ),
        Effect.provide(
          event.layer.pipe(
            Layer.provideMerge(worker),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  };
  return {
    add: (id: string) => {
      log.push(id);
    },
    engine,
    get polls() {
      return polls;
    },
    received,
    run,
  };
};

const step = "1 second";

await test("every change reaches a subscriber that knows only the event, across restarts of either side and of the engine, and calls lost in one", async () => {
  const at = world();
  const got = (id: string) => () => at.received.includes(id);

  // While observed. The first poll only says where now is.
  at.add("before");
  await at.run(
    Effect.gen(function* observed() {
      yield* advanceUntil("the first poll", () => at.polls >= 1, step);
      at.add("a");
      yield* advanceUntil("a", got("a"), step);
    })
  );

  // The worker stopped; a change meanwhile; the worker started again.
  at.add("b");
  await at.run(advanceUntil("b after the worker's restart", got("b"), step));

  // The subscriber away: nothing is polled, and what changed arrives when it is back.
  await at.run(
    Effect.gen(function* subscriberAway() {
      at.engine.subscribed = false;
      const before = at.polls;
      at.add("c");
      yield* TestClock.adjust("10 minutes");
      assert.equal(at.polls, before, "polled while nobody observed");
      at.engine.subscribed = true;
      yield* advanceUntil("c after the subscriber's restart", got("c"), step);
    })
  );

  // The engine away: calls fail and no observer is known; what changed arrives after.
  await at.run(
    Effect.gen(function* engineAway() {
      yield* advanceUntil("a poll", () => at.polls >= 1, step);
      at.engine.down = true;
      at.add("d");
      at.add("e");
      yield* TestClock.adjust("5 minutes");
      at.engine.down = false;
      yield* advanceUntil("d and e after the engine's restart", got("e"), step);
    })
  );

  // The engine gone in the middle of a poll: its calls are never answered. The poll gives up, and
  // the next one, once the engine is back, reports what changed.
  await at.run(
    Effect.gen(function* engineGoneMidPoll() {
      yield* advanceUntil("a poll", () => at.polls >= 1, step);
      at.engine.hanging = true;
      at.add("f");
      // The lost calls stay in flight until the poll gives up, so the clock moves regardless.
      yield* waitFor(
        "the poll to give up on its lost calls",
        Effect.andThen(
          TestClock.adjust(step),
          Effect.sync(() => callsInFlight() === 0)
        )
      );
      at.engine.hanging = false;
      yield* advanceUntil("f after calls were lost", got("f"), step);
    })
  );

  assert.deepEqual(at.received, ["a", "b", "c", "d", "e", "f"]);
});

await test("two copies never look at once: the second, trying while the first looks, skips; one change is raised once under one id", async () => {
  const state = memoryState();
  const slot = { key: onChanged.id, scope: "changes" };
  // The service: change x lands between the two copies' looks. A cursor is the log's length and
  // which poll gave it, so every poll's cursor differs, as a sync token does.
  const log: string[] = [];
  let polls = 0;
  const service = (cursor: string | undefined) =>
    Effect.sync(() => {
      polls += 1;
      const from =
        cursor === undefined ? log.length : Number(cursor.split(":")[0]);
      return {
        // The id is the record and its place in the log, never the cursor it came after.
        changes: log
          .slice(from)
          .map((id, at) => ({ event_id: `${id}@${from + at}`, id })),
        cursor: `${log.length}:${polls}`,
      };
    });
  const raised: string[] = [];
  const copy = (beforePoll: Effect.Effect<void>) => {
    const { layer, spec } = changes({
      event: onChanged,
      every: Effect.succeed("30 seconds"),
      poll: (cursor) => Effect.andThen(beforePoll, service(cursor)),
    });
    const worker = testWorker({
      intercept: (made, proceed) =>
        made.functionId === onChanged.id
          ? Effect.tap(proceed, () =>
              Effect.sync(() => {
                raised.push(
                  Schema.decodeUnknownSync(Change)(made.payload).event_id
                );
              })
            )
          : proceed,
      observed: (id) => id === onChanged.id,
      state,
    });
    // One look of this copy, as its clock would start it.
    return async () =>
      await Effect.runPromise(
        call(spec, {}).pipe(
          Effect.provide(
            layer.pipe(
              Layer.provideMerge(worker),
              Layer.provideMerge(TestClock.layer())
            )
          )
        )
      );
  };
  // Copy two looks first, before x lands; copy one reads the same cursor, sees x, raises it, and
  // loses the compare-and-set to copy two.
  const two = copy(Effect.void);
  let interleave = false;
  // What copy two answered when it tried to look while copy one was looking.
  const during: unknown[] = [];
  const one = copy(
    Effect.promise(async () => {
      if (interleave) {
        interleave = false;
        during.push(await two());
        log.push("x");
      }
    })
  );

  await one();
  interleave = true;
  const looked = await one();
  const afterwards = await two();

  assert.deepEqual(during, [
    { emitted: 0, more: false, skipped: "another copy is looking" },
  ]);
  assert.deepEqual(looked, { emitted: 1, more: false });
  assert.deepEqual(afterwards, { emitted: 0, more: false });
  // One change, raised once, under the id of the record and its place in the log.
  assert.deepEqual(raised, ["x@0"]);
  assert.equal(
    Schema.decodeUnknownSync(Schema.Struct({ cursor: Schema.String }))(
      state("state::get", slot)?.value
    ).cursor,
    `1:${polls}`
  );
});

await test("with the lease run out and two copies looking at once, a change is still tried exactly `attempts` times", async () => {
  const state = memoryState();
  const attempts = 3;
  const looking = { key: onChanged.id, scope: "changes-looking" };
  // One change, b, whose raise always times out: it may have landed, so every try counts.
  const log: string[] = [];
  const service = (cursor: string | undefined) =>
    Effect.sync(() => {
      const from = cursor === undefined ? log.length : Number(cursor);
      return {
        changes: log
          .slice(from)
          .map((id, at) => ({ event_id: `${id}@${from + at}`, id })),
        cursor: String(log.length),
      };
    });
  const tried: string[] = [];
  const given: string[] = [];
  // A write of the record that counts an attempt, before its raise.
  const countsAttempt = Schema.decodeUnknownOption(
    Schema.Struct({
      scope: Schema.Literal("changes"),
      value: Schema.Struct({
        attempts: Schema.Record(Schema.String, Schema.Int),
      }),
    })
  );
  const copy = (before: () => Promise<void>) => {
    const { layer, spec } = changes({
      attempts: Effect.succeed(attempts),
      event: onChanged,
      every: Effect.succeed("30 seconds"),
      poll: service,
    });
    const worker = testWorker({
      intercept: (made, proceed) => {
        if (made.functionId === onChanged.id) {
          tried.push(Schema.decodeUnknownSync(Change)(made.payload).event_id);
          return Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "timed out",
            })
          );
        }
        // Just before this copy counts an attempt, the other copy looks: its lease ran out.
        return Option.isSome(countsAttempt(made.payload))
          ? Effect.andThen(Effect.promise(before), proceed)
          : proceed;
      },
      observed: (id) => id === onChanged.id,
      state,
    });
    return async () => {
      const look = await Effect.runPromise(
        call(spec, {}).pipe(
          Effect.provide(
            layer.pipe(
              Layer.provideMerge(worker),
              Layer.provideMerge(TestClock.layer())
            )
          )
        )
      );
      given.push(...(look.gave_up ?? []));
      return look;
    };
  };
  const two = copy(async () => {
    // Copy two never interleaves with a third.
  });
  let racing = false;
  const one = copy(async () => {
    if (racing) {
      racing = false;
      // Copy one's claim runs out while it looks; copy two takes the lock and looks too.
      state("state::set", { ...looking, value: { holder: "gone", until: 0 } });
      await two();
    }
  });

  await one();
  log.push("b");
  const looks = await Effect.runPromise(
    Effect.forEach(Array.from({ length: 6 }), () =>
      Effect.promise(async () => {
        racing = true;
        return await one();
      })
    )
  );

  assert.equal(tried.length, attempts);
  assert.deepEqual(given, ["b@0"]);
  assert.ok(
    looks.some((look) => look.codes?.includes("another_copy") === true),
    "copy one, overtaken, wrote nothing over copy two's count"
  );
});

await test("a copy that read the due list, stalled, and claims after another copy gave up and moved on, conflicts: tried exactly `attempts` times, nothing raised after gave_up", async () => {
  const state = memoryState();
  const attempts = 3;
  const looking = { key: onChanged.id, scope: "changes-looking" };
  const log: string[] = [];
  const service = (cursor: string | undefined) =>
    Effect.sync(() => {
      const from = cursor === undefined ? log.length : Number(cursor);
      return {
        changes: log
          .slice(from)
          .map((id, at) => ({ event_id: `${id}@${from + at}`, id })),
        cursor: String(log.length),
      };
    });
  // Every raise, by which copy, after or before x was given up on.
  const tried: { readonly copy: string; readonly id: string }[] = [];
  const given: string[] = [];
  const copy = (name: string, before: Effect.Effect<void>) => {
    const { layer, spec } = changes({
      attempts: Effect.succeed(attempts),
      event: onChanged,
      every: Effect.succeed("30 seconds"),
      poll: (cursor) => Effect.andThen(before, service(cursor)),
    });
    const worker = testWorker({
      intercept: (made, proceed) => {
        if (made.functionId !== onChanged.id) {
          return proceed;
        }
        tried.push({
          copy: name,
          id: Schema.decodeUnknownSync(Change)(made.payload).event_id,
        });
        // x always times out: every try may have landed, and counts.
        return Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId: made.functionId,
            message: "timed out",
          })
        );
      },
      observed: (id) => id === onChanged.id,
      state,
    });
    return async () => {
      const look = await Effect.runPromise(
        call(spec, {}).pipe(
          Effect.provide(
            layer.pipe(
              Layer.provideMerge(worker),
              Layer.provideMerge(TestClock.layer())
            )
          )
        )
      );
      given.push(...(look.gave_up ?? []));
      return look;
    };
  };
  const released = await Effect.runPromise(Deferred.make<boolean>());
  const read = await Effect.runPromise(Deferred.make<boolean>());
  const a = copy("a", Effect.void);
  // B reads the records, tells the test, and stalls until released.
  const b = copy(
    "b",
    Effect.andThen(Deferred.succeed(read, true), Deferred.await(released))
  );

  await a();
  log.push("x");
  const stalled = b();
  await Effect.runPromise(Deferred.await(read));
  // B holds the lock while it stalls; its lease runs out, and A looks until it gives x up.
  const expire = () =>
    state("state::set", { ...looking, value: { holder: "gone", until: 0 } });
  const looks = await Effect.runPromise(
    Effect.forEach([1, 2, 3, 4], () =>
      Effect.promise(async () => {
        expire();
        return await a();
      })
    )
  );
  await Effect.runPromise(Deferred.succeed(released, true));
  const late = await stalled;

  assert.deepEqual(given, ["x@0"]);
  assert.deepEqual(looks.at(-1)?.gave_up, ["x@0"]);
  // B's claim was made from a due list A has rewritten since: it conflicts, and B raises nothing.
  assert.deepEqual(late.codes, ["another_copy"]);
  assert.equal(late.emitted, 0);
  assert.deepEqual(
    tried.map(({ copy: who }) => who),
    ["a", "a", "a"]
  );
});

// Copy B reads its records, stalls after the read of `stallAfter`, and looks on once copy A (its
// lease run out) has timed x out to the bound and given it up.
const staleCopy = async (stallAfter: "cursor" | "due list") => {
  const state = memoryState();
  const attempts = 3;
  const looking = { key: onChanged.id, scope: "changes-looking" };
  const read = stallAfter === "cursor" ? onChanged.id : `${onChanged.id}#due`;
  const log: string[] = [];
  const service = (cursor: string | undefined) =>
    Effect.sync(() => {
      const from = cursor === undefined ? log.length : Number(cursor);
      return {
        changes: log
          .slice(from)
          .map((id, at) => ({ event_id: `${id}@${from + at}`, id })),
        cursor: String(log.length),
      };
    });
  const tried: string[] = [];
  const given: string[] = [];
  const stalled = await Effect.runPromise(Deferred.make<boolean>());
  const released = await Effect.runPromise(Deferred.make<boolean>());
  let stalling = false;
  const readKey = Schema.decodeUnknownOption(
    Schema.Struct({ key: Schema.String })
  );
  const copy = (name: string) => {
    const { layer, spec } = changes({
      attempts: Effect.succeed(attempts),
      event: onChanged,
      every: Effect.succeed("30 seconds"),
      poll: service,
    });
    const worker = testWorker({
      intercept: (made, proceed) => {
        if (made.functionId === onChanged.id) {
          tried.push(name);
          return Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "timed out",
            })
          );
        }
        const at = Option.getOrUndefined(readKey(made.payload))?.key;
        if (
          name === "b" &&
          stalling &&
          made.functionId === "state::get" &&
          at === read
        ) {
          stalling = false;
          return Effect.tap(proceed, () =>
            Deferred.succeed(stalled, true).pipe(
              Effect.andThen(Deferred.await(released))
            )
          );
        }
        return proceed;
      },
      observed: (id) => id === onChanged.id,
      state,
    });
    return async () => {
      const look = await Effect.runPromise(
        call(spec, {}).pipe(
          Effect.provide(
            layer.pipe(
              Layer.provideMerge(worker),
              Layer.provideMerge(TestClock.layer())
            )
          )
        )
      );
      given.push(...(look.gave_up ?? []));
      return look;
    };
  };
  const a = copy("a");
  const b = copy("b");
  await a();
  log.push("x");
  stalling = true;
  const late = b();
  await Effect.runPromise(Deferred.await(stalled));
  const expire = () =>
    state("state::set", { ...looking, value: { holder: "gone", until: 0 } });
  await Effect.runPromise(
    Effect.forEach([1, 2, 3, 4], () =>
      Effect.promise(async () => {
        expire();
        return await a();
      })
    )
  );
  await Effect.runPromise(Deferred.succeed(released, true));
  const last = await late;
  return { given, last, tried };
};

// What a stale copy must leave: x tried exactly `attempts` times (all by A), given up once,
// and nothing raised by the copy that stalled.
const holdsTheBound = (result: Awaited<ReturnType<typeof staleCopy>>) => {
  assert.deepEqual(result.tried, ["a", "a", "a"]);
  assert.deepEqual(result.given, ["x@0"]);
  assert.equal(result.last.emitted, 0);
};

await test("a copy stalled after reading its due list while another gave the change up raises nothing: tried exactly attempts times, gave_up once", async () => {
  holdsTheBound(await staleCopy("due list"));
});

await test("a copy stalled after reading its cursor while another gave the change up raises nothing: tried exactly attempts times, gave_up once", async () => {
  holdsTheBound(await staleCopy("cursor"));
});
