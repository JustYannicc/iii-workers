// A read that keeps itself current: a burst of changes costs two reads, no change is lost however
// close to a read it comes, a hidden tab reads nothing, and a tab whose connection was away reads
// again once it is back.
import assert from "node:assert/strict";

import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { defineFunction } from "iii-effect/contract";
import { onTestFinished, test, vi } from "vitest";

import {
  changes,
  consoleClient,
  consoleWorker,
  query,
  tabReturn,
} from "../src/index.ts";
import { BrowserTab } from "../src/page.ts";
import { fakeConsole } from "../src/testing.ts";

const list = defineFunction({
  description: "Lists the rows.",
  id: "example::list",
  input: Schema.Struct({}),
  output: Schema.Struct({ rows: Schema.Finite }),
});
const CHANGED = "example::on-changed";
const RENAMED = "example::rename";

/** A page showing how many rows there are, each read of them taking `readMs`. */
const page = async (readMs = 0) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  let rows = 0;
  const console = fakeConsole(async () => {
    const now = rows;
    if (readMs > 0) {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      setTimeout(resolve, readMs);
      await promise;
    }
    return { rows: now };
  });
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const atom = query(list, {}, [CHANGED, RENAMED]);
  registry.mount(atom);
  await vi.advanceTimersByTimeAsync(readMs);
  /** That many changes, one every `ms`. */
  const many = async (count: number, ms: number): Promise<void> => {
    if (count === 0) {
      return;
    }
    rows += 1;
    await console.fire(CHANGED);
    await vi.advanceTimersByTimeAsync(ms);
    await many(count - 1, ms);
  };
  return {
    add: async (told = true) => {
      rows += 1;
      if (told) {
        await console.fire(CHANGED);
      }
    },
    after: async (ms: number) => await vi.advanceTimersByTimeAsync(ms),
    many,
    console,
    reads: () => console.calls.length,
    shown: () => {
      const read = registry.get(atom);
      return AsyncResult.isSuccess(read) ? read.value.rows : undefined;
    },
  };
};

test("a burst is read at once and once more, and what is observed stays observed", async () => {
  const { add, after, console, many, reads, shown } = await page();
  const observed = [...console.observers];
  assert.equal(observed.length, 2);
  await add();
  await after(0);
  assert.equal(shown(), 1);
  await many(49, 0);
  await after(1000);
  assert.equal(shown(), 50);
  await after(60_000);
  assert.equal(reads(), 3);
  assert.deepEqual(console.observers, observed);
});

test("changes faster than a read never keep it from ending, and the last one is shown", async () => {
  const { after, many, reads, shown } = await page(1500);
  await many(60, 100);
  // Six seconds of changes: reads ended meanwhile, though each takes longer than the pace.
  assert.ok((shown() ?? 0) > 0);
  await after(5000);
  assert.equal(shown(), 60);
  assert.ok(reads() <= 7, `${reads()} reads`);
});

/** Something that listens as the browser's window and document do. */
const listeners = () => {
  const held = new Map<string, Set<() => void>>();
  return {
    addEventListener: (type: string, listener: () => void) => {
      held.set(type, (held.get(type) ?? new Set()).add(listener));
    },
    fire: (type: string) => {
      for (const listener of held.get(type) ?? []) {
        listener();
      }
    },
    hidden: false,
    removeEventListener: (type: string, listener: () => void) => {
      held.get(type)?.delete(listener);
    },
  };
};

/** What `changes` tells of `sources` in a tab the scenario hides, shows and focuses. */
const inTab = async (
  sources: Parameters<typeof changes>[0],
  scenario: (tab: {
    readonly call: Effect.Effect<void>;
    readonly focus: Effect.Effect<void>;
    readonly show: (hidden: boolean) => Effect.Effect<void>;
    readonly told: () => number;
  }) => Effect.Effect<void>
) => {
  const win = listeners();
  const doc = listeners();
  const console = fakeConsole(() => ({}));
  let told = 0;
  // The stream hands on what it was told a turn later.
  const settled = Effect.promise(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setImmediate(() => {
      resolve(true);
    });
    await promise;
  });
  await Effect.runPromise(
    Effect.gen(function* tab() {
      yield* changes(sources).pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            told += 1;
          })
        ),
        Effect.forkChild
      );
      yield* settled;
      yield* scenario({
        call: Effect.promise(async () => {
          await console.fire(CHANGED);
        }).pipe(Effect.andThen(settled)),
        focus: Effect.sync(() => {
          win.fire("focus");
        }).pipe(Effect.andThen(settled)),
        show: (hidden) =>
          Effect.sync(() => {
            doc.hidden = hidden;
            doc.fire("visibilitychange");
          }).pipe(Effect.andThen(settled)),
        told: () => told,
      });
    }).pipe(
      Effect.scoped,
      Effect.provideService(BrowserTab, () => ({ doc, win })),
      Effect.provide(
        consoleWorker(console.iii).pipe(Layer.provideMerge(TestClock.layer()))
      )
    )
  );
};

test("a hidden tab is told nothing, and once when it is shown", async () => {
  await inTab([CHANGED], ({ call, focus, show, told }) =>
    Effect.gen(function* hiding() {
      yield* show(true);
      yield* call;
      yield* TestClock.adjust("1 minute");
      yield* call;
      yield* TestClock.adjust("1 minute");
      assert.equal(told(), 0);
      yield* show(false);
      yield* focus;
      assert.equal(told(), 1);
      yield* TestClock.adjust("1 minute");
      assert.equal(told(), 1);
      // Nothing happened while it was hidden, and what it observes was heard all along.
      yield* show(true);
      yield* TestClock.adjust("1 minute");
      yield* show(false);
      assert.equal(told(), 1);
    })
  );
});

test("focus alone counts only where the person's return is a source", async () => {
  await inTab([CHANGED], ({ focus, told }) =>
    Effect.gen(function* focusing() {
      yield* focus;
      yield* TestClock.adjust("5 seconds");
      assert.equal(told(), 0);
    })
  );
  await inTab([CHANGED, tabReturn], ({ focus, told }) =>
    Effect.gen(function* focusing() {
      yield* focus;
      yield* TestClock.adjust("5 seconds");
      assert.equal(told(), 1);
    })
  );
});

test("a change told while the connection was away is read once it is back", async () => {
  const { add, after, console, reads, shown } = await page();
  console.connection("disconnected");
  console.connection("reconnecting");
  // The engine tells an observer that is away nothing, then or later.
  await add(false);
  await after(30_000);
  assert.equal(reads(), 1);
  console.connection("connecting");
  console.connection("connected");
  await after(0);
  assert.equal(shown(), 1);
  // One told before the engine hears again what this tab observes.
  await add(false);
  await after(2000);
  assert.equal(shown(), 2);
  await after(60_000);
  assert.equal(reads(), 3);
});

test("a read the lost connection took with it starts again when the connection is back", async () => {
  const { add, after, console, shown } = await page(10_000);
  await add();
  await after(100);
  console.connection("disconnected");
  await add(false);
  console.connection("connected");
  // Told within the second after the first change, so it starts when that second is over.
  await after(11_000);
  assert.equal(shown(), 2);
});

test("one function the console refuses to observe leaves the others observed", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const console = fakeConsole(() => ({ rows: 0 }));
  const iii = {
    ...console.iii,
    observe: (...given: Parameters<typeof console.iii.observe>) => {
      if (JSON.stringify(given[0]).includes(RENAMED)) {
        throw new Error("observe refused");
      }
      return console.iii.observe(...given);
    },
  };
  const registry = AtomRegistry.make({
    initialValues: [[consoleClient, iii]],
  });
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(query(list, {}, [RENAMED, CHANGED]));
  await vi.advanceTimersByTimeAsync(0);
  await console.fire(CHANGED);
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(console.calls.length, 2);
});
