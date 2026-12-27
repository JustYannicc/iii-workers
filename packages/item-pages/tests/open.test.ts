// The clock for what somebody has open, on a worker that has nothing but one function for a page's item
// and its event. The clock is the test's.
import assert from "node:assert/strict";
import { setImmediate as aTurn } from "node:timers/promises";

import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { observerAsks } from "iii-effect/contract";
import { onTestFinished, test } from "vitest";

import { changeArgs, ItemsChanged, wants } from "../src/change.ts";
import type { ChangeArgs } from "../src/change.ts";
import { ItemsFailed } from "../src/format.ts";
import { openItems } from "../src/index.ts";

const Args = changeArgs(/^issue:[^/#\s]+\/[a-z]+#[0-9]+$/u);
const changed = defineFunction({
  args: observerAsks(Args, ItemsChanged, wants),
  description: "Items changed.",
  id: "things::items::on-change",
  input: ItemsChanged,
  output: ItemsChanged,
  private: true,
});
const Answer = Schema.Struct({
  item: Schema.Struct({
    host: Schema.String,
    id: Schema.String,
    scope: Schema.String,
  }),
  late: Schema.optionalKey(
    Schema.Struct({
      problem: Schema.Struct({
        code: Schema.Literal("unavailable"),
        message: Schema.String,
      }),
      since: Schema.String,
    })
  ),
  read_at: Schema.String,
  refresh_after_ms: Schema.Int,
  text: Schema.String,
});
const reading = defineFunction({
  description: "Reads an item.",
  error: ItemsFailed,
  id: "things::items::read",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    id: Schema.String,
  }),
  output: Answer,
  readOnly: true,
});

const ID = "issue:example.com/shop#7";
const PLACE = { host: "example.com", scope: "shop" };
const eventIn = Schema.decodeUnknownSync(ItemsChanged);
const down = new ItemsFailed({ code: "unavailable", said: "It is down." });

interface Now {
  failure: ItemsFailed | undefined;
  isLate: boolean;
  movedTo: string | undefined;
  observers: readonly ChangeArgs[];
  text: string;
}
const world = (observers: readonly ChangeArgs[] = []) => {
  const now: Now = {
    failure: undefined,
    isLate: false,
    movedTo: undefined,
    observers,
    text: "Slow",
  };
  const asked: string[] = [];
  const raised: (typeof ItemsChanged.Type)[] = [];
  const { clock, showing } = openItems(changed, Args);
  const readLive = implement(reading, (input) =>
    showing(
      input,
      Effect.suspend(() => {
        asked.push(input.id);
        return now.failure === undefined
          ? Effect.succeed({
              answer: {
                item: { ...PLACE, id: now.movedTo ?? input.id },
                ...(now.isLate && {
                  late: {
                    problem: {
                      code: "unavailable" as const,
                      message: "It is down.",
                    },
                    since: "before",
                  },
                }),
                // Another one every time: an answer is not another one for it.
                read_at: String(asked.length),
                refresh_after_ms: 60_000 + asked.length,
                text: now.text,
              },
              source: "home",
            })
          : Effect.fail(now.failure);
      })
    )
  );
  const time = Layer.effectDiscard(TestClock.setTime(0)).pipe(
    Layer.provideMerge(TestClock.layer())
  );
  const runtime = ManagedRuntime.make(
    Layer.effectDiscard(
      Effect.forkScoped(clock(reading, (input) => input))
    ).pipe(
      Layer.provideMerge(serve(readLive, implement(changed, Effect.succeed))),
      Layer.provideMerge(
        testLayer({
          intercept: ({ functionId, payload }, proceed) =>
            functionId === changed.id
              ? Effect.tap(proceed, () =>
                  Effect.sync(() => {
                    raised.push(eventIn(payload));
                  })
                )
              : proceed,
          observed: () => now.observers.length > 0,
          observerArgs: () => now.observers,
        })
      ),
      Layer.provideMerge(time)
    )
  );
  onTestFinished(async () => {
    await runtime.dispose();
  });
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await runtime.runPromise(effect);
  const later = async (seconds: number): Promise<void> => {
    await run(TestClock.adjust("1 second"));
    await aTurn();
    if (seconds > 1) {
      await later(seconds - 1);
    }
  };
  return {
    asked,
    later,
    now,
    /** As a page does it. */
    read: async (id = ID, account?: string) =>
      await run(
        Effect.result(
          call(reading, { id, ...(account !== undefined && { account }) })
        )
      ),
    told: () =>
      raised.splice(0).map(({ by, items, places }) => ({ by, items, places })),
  };
};
const NEWS = { by: "service", items: [ID], places: [PLACE] };

test("an open item is read when its answer is due, once for everybody, and told when it is another one", async () => {
  const there = world([{ ids: [ID] }, { ids: [ID.toUpperCase()] }]);
  await there.read();
  await there.later(58);
  assert.equal(there.asked.length, 1);
  await there.later(12);
  assert.equal(there.asked.length, 2);
  // Only its times are others.
  assert.deepEqual(there.told(), []);
  there.now.text = "Fast";
  await there.later(65);
  assert.deepEqual(there.told(), [NEWS]);
  // The page reads it again, and that is what the next one is compared with.
  await there.read();
  await there.later(130);
  assert.deepEqual(there.told(), []);
});

test("a change between a page's read and its observer is told", async () => {
  const there = world();
  await there.read();
  there.now.text = "Fast";
  await there.later(1);
  there.now.observers = [{ ids: [ID] }];
  await there.later(66);
  assert.deepEqual(there.told(), [NEWS]);
});

test("what another window's read brings to light is told at once", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.now.text = "Fast";
  await there.read();
  assert.deepEqual(there.told(), [NEWS]);
});

test("while nobody has it open it is not read again", async () => {
  const there = world([{ places: [PLACE] }, { ids: [] }]);
  await there.read();
  await there.later(600);
  assert.equal(there.asked.length, 1);
});

test("one that nobody has read is read once a minute is over, and is no news", async () => {
  const there = world([{ ids: [ID] }]);
  await there.later(50);
  assert.deepEqual(there.asked, []);
  await there.later(20);
  assert.deepEqual(there.asked, [ID]);
  assert.deepEqual(there.told(), []);
});

test("after an older answer, or none, there is one call once the service answers again", async () => {
  for (const isLate of [true, false]) {
    const there = world([{ ids: [ID] }]);
    // oxlint-disable-next-line no-await-in-loop -- each on a worker of its own, one after another.
    await there.read();
    there.now.isLate = isLate;
    there.now.failure = isLate ? undefined : down;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.later(130);
    assert.deepEqual(there.told(), []);
    there.now.isLate = false;
    there.now.failure = undefined;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await there.later(200);
    assert.deepEqual(there.told(), [NEWS], String(isLate));
  }
});

test("an item that is gone is told once, and asked for seldom from then on", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  there.now.failure = new ItemsFailed({ code: "not_found", said: "Gone." });
  await there.later(70);
  assert.deepEqual(there.told(), [NEWS]);
  there.asked.splice(0);
  await there.later(1000);
  assert.equal(there.asked.length, 1);
  assert.deepEqual(there.told(), []);
});

test("an item that was moved is told under both of its ids", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read();
  const moved = "issue:example.com/shop#8";
  there.now.movedTo = moved;
  await there.later(70);
  assert.deepEqual(
    there.told().map(({ items }) => items),
    [[ID, moved]]
  );
});

test("each account a page reads as is compared with itself", async () => {
  const there = world([{ ids: [ID] }]);
  await there.read(ID, "home");
  await there.read(ID, "work");
  await there.later(70);
  assert.equal(there.asked.length, 4);
  assert.deepEqual(there.told(), []);
});

const idOf = (index: number) => `issue:example.com/shop#${index + 1}`;
/** How many reads ten minutes with so many open take. */
const countOf = async (length: number) => {
  const ids = Array.from({ length }, (_, index) => idOf(index));
  const there = world([{ ids }]);
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop -- as a page opens one after another.
    await there.read(id);
  }
  there.asked.splice(0);
  await there.later(600);
  return there.asked.length;
};

test("with more open than twenty each is read less often, and all together no more", async () => {
  const twenty = await countOf(20);
  const forty = await countOf(40);
  assert.ok(twenty > 150 && forty <= twenty, `${twenty}, ${forty}`);
});

test("an id that is none is refused when somebody observes, and so are more than fifty", () => {
  const isTaken = Schema.is(Args);
  assert.equal(isTaken({ ids: [ID] }), true);
  assert.equal(isTaken({ ids: ["shop#7"] }), false);
  assert.equal(isTaken({ ids: Array.from({ length: 51 }, () => ID) }), false);
});

test("an observer with ids alone hears of those, with places or kinds too of both", () => {
  const other = { items: ["issue:example.com/shop#8"], places: [PLACE] };
  const one = { items: [ID], places: [PLACE] };
  assert.equal(wants({ ids: [ID] }, one), true);
  assert.equal(wants({ ids: [ID] }, other), false);
  assert.equal(wants({ ids: [ID], places: [PLACE] }, other), true);
  assert.equal(wants({ ids: [ID], kinds: ["issue"] }, other), true);
  assert.equal(wants({ ids: [ID], kinds: ["pull_request"] }, one), true);
  assert.equal(wants({ ids: [ID], kinds: ["pull_request"] }, other), false);
  // One that does not say which may be about it, where it is.
  assert.equal(wants({ ids: [ID] }, { items: [], places: [PLACE] }), true);
  const elsewhere = [{ ...PLACE, scope: "till" }];
  assert.equal(wants({ ids: [ID] }, { items: [], places: elsewhere }), false);
});
