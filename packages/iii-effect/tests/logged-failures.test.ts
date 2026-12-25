// A handler that logs a failure whole leaves its name on the wide event, not its words.
import "../src/private.ts";
import assert from "node:assert/strict";

import {
  Cause,
  Chunk,
  Effect,
  Exit,
  HashMap,
  HashSet,
  Layer,
  Logger,
  MutableHashMap,
  MutableHashSet,
  Option,
  References,
  Result,
  Schema,
} from "effect";
import { test } from "vitest";

import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import { namingLoggers, namingWithin } from "../src/logged-failures.ts";

const WORDS = "Diary of a private person";

class NoteNotFound extends Schema.TaggedError<NoteNotFound>()("NoteNotFound", {
  path: Schema.String,
}) {
  override get message() {
    return `No note ${this.path}`;
  }
}
const missing = new NoteNotFound({ path: WORDS });

const work = defineFunction({
  description: "Logs what it is told to.",
  id: "logs::work",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

/** The wide event of an invocation that runs `logging`, as its JSON. */
const eventOf = async (logging: Effect.Effect<void, never, EvlogLogger>) => {
  const events: unknown[] = [];
  const worker = serve(implement(work, () => logging.pipe(Effect.as({})))).pipe(
    Layer.provideMerge(
      testLayer({
        name: "logs",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(call(work, {}).pipe(Effect.provide(worker)));
  return JSON.stringify(events);
};

const ways = {
  "a cause at error": Effect.logError("not saved", Cause.fail(missing)),
  "a cause at warning": Effect.logWarning("not saved", Cause.fail(missing)),
  "a failure at error": Effect.logError("not saved", missing),
  "a failure at warning": Effect.logWarning("not saved", missing),
  "a failure in a line's fields": Effect.logWarning("not saved", {
    tries: [{ why: missing }],
  }),
  "a failure in an annotation": Effect.logWarning("not saved").pipe(
    Effect.annotateLogs({ why: missing })
  ),
  "a failure in the event's fields": Effect.gen(function* fields() {
    const log = yield* EvlogLogger;
    log.set({ save: { why: missing } });
    log.warn("not saved", { again: missing });
  }),
  "the event's own logger": Effect.gen(function* own() {
    const log = yield* EvlogLogger;
    log.error(missing);
  }),
} satisfies Record<string, Effect.Effect<void, never, EvlogLogger>>;

for (const [way, logging] of Object.entries(ways)) {
  test(`${way} is named, not quoted`, async () => {
    const event = await eventOf(logging);
    assert.match(
      event,
      way.includes("cause at warning") ? /not saved/u : /NoteNotFound/u
    );
    assert.equal(event.includes(WORDS), false, event);
  });
}

test("a defect's words stay off the event too", async () => {
  const event = await eventOf(
    Effect.logError("broke", Cause.die(new Error(WORDS)))
  );
  assert.match(event, /\[redacted\]/u);
  assert.equal(event.includes(WORDS), false, event);
});

test("what is logged outside an invocation is named as well", async () => {
  const lines: string[] = [];
  const printing = Logger.layer([
    Logger.make(({ cause, message }) => {
      lines.push(`${String(message)} ${Cause.pretty(cause)}`);
    }),
  ]);
  await Effect.runPromise(
    Effect.logError("not saved", missing, Cause.fail(missing)).pipe(
      Effect.provide(namingLoggers.pipe(Layer.provide(printing)))
    )
  );
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /NoteNotFound/u);
  assert.equal(lines.join("").includes(WORDS), false, lines.join(""));
});

test("a value with a tag that is no error stays whole", async () => {
  const event = await eventOf(
    Effect.gen(function* tagged() {
      (yield* EvlogLogger).set({ sync: { _tag: "Synced", count: 5 } });
    })
  );
  assert.match(event, /"count":5/u);
});

/** A list with itself in it. */
const cyclic: unknown[] = [{ why: missing }];
cyclic.push(cyclic);

const holders = {
  "a cycle": cyclic,
  "a getter that throws": {
    get broken(): string {
      throw missing;
    },
    why: missing,
  },
  "an exit": Exit.fail(missing),
  "an instance that says what it is": {
    toJSON: () => ({ why: missing }),
    why: missing,
  },
  "a chunk": Chunk.make(missing),
  "a hash map": HashMap.make(["why", missing]),
  "a hash set": HashSet.make(missing),
  "an option": Option.some(missing),
  "a result": Result.fail(missing),
};

for (const [what, held] of Object.entries(holders)) {
  test(`${what} that holds a failure says its name, in a field and in a line`, async () => {
    const event = await eventOf(
      Effect.gen(function* both() {
        (yield* EvlogLogger).set({ held });
        yield* Effect.logWarning("held", held);
      })
    );
    assert.match(event, /NoteNotFound/u);
    assert.equal(event.includes(WORDS), false, event);
    // The call went on: its event says success.
    assert.match(event, /"outcome":"success"/u);
  });
}

test("fields with no failure in them are set as they are, so one set again is not doubled", async () => {
  const ids = ["a", "b"];
  const event = await eventOf(
    Effect.gen(function* twice() {
      const log = yield* EvlogLogger;
      log.set({ ids });
      log.set({ ids });
      yield* Effect.logWarning("one").pipe(Effect.annotateLogs({ ids }));
    })
  );
  assert.match(event, /"ids":\["a","b"\]/u);
});

test("an annotation outside an invocation is named as well", async () => {
  const seen: unknown[] = [];
  const reading = Logger.layer([
    Logger.make(({ fiber }) => {
      seen.push(fiber.getRef(References.CurrentLogAnnotations));
    }),
  ]);
  await Effect.runPromise(
    Effect.logWarning("not saved").pipe(
      Effect.annotateLogs({ why: missing }),
      Effect.provide(namingLoggers.pipe(Layer.provide(reading)))
    )
  );
  assert.deepEqual(seen, [{ why: "NoteNotFound" }]);
});

test("a value with no failure in it comes back itself, a cycle, bytes and a shared part included", () => {
  const cycle: unknown[] = ["clean"];
  cycle.push(cycle);
  const shared = { a: { b: 1 } };
  for (const value of [
    cycle,
    new Uint8Array(8),
    new Map([["a", 1]]),
    { first: shared, second: { deeper: shared } },
  ]) {
    assert.equal(namingWithin(value), value);
  }
});

test("a part shared by a deep and a shallow place is cut only in the deep one", () => {
  const shared = { a: { b: { c: 1 } } };
  const under = (levels: number): object =>
    levels === 0 ? shared : { inner: under(levels - 1) };
  const deep = under(11);
  const said = namingWithin({ deep, shared, why: missing });
  assert.partialDeepStrictEqual(said, { shared, why: "NoteNotFound" });
});

test("an object that keeps a secret out of its JSON keeps it out beside a failure too", () => {
  const request = {
    secret: WORDS,
    toJSON: () => ({ secret: "<redacted>" }),
    why: missing,
  };
  assert.deepEqual(namingWithin({ request }), {
    request: { secret: "<redacted>" },
  });
});

const keepers = {
  "a map": new Map<string, unknown>([
    ["token", WORDS],
    ["why", missing],
  ]),
  "a mutable hash map": MutableHashMap.make<[string, unknown][]>(
    ["token", WORDS],
    ["why", missing]
  ),
  "a mutable hash set": MutableHashSet.make<unknown[]>(WORDS, missing),
  "a set": new Set<unknown>([WORDS, missing]),
};

for (const [what, held] of Object.entries(keepers)) {
  test(`${what} beside a failure writes no more of itself than without one`, async () => {
    const event = await eventOf(
      Effect.gen(function* set() {
        (yield* EvlogLogger).set({ held });
      })
    );
    assert.equal(event.includes(WORDS), false, event);
  });
}

test("a map with a failure in it is a map with its name", () => {
  assert.deepEqual(
    namingWithin(new Map<unknown, unknown>([[missing, { why: missing }]])),
    new Map([["NoteNotFound", { why: "NoteNotFound" }]])
  );
});

const refuse = (): never => {
  throw missing;
};
const hostile = {
  "that lets nothing be read": new Proxy({}, { get: refuse }),
  "that lets nothing be asked": new Proxy(
    {},
    { get: refuse, getPrototypeOf: refuse, has: refuse, ownKeys: refuse }
  ),
};

for (const [what, value] of Object.entries(hostile)) {
  test(`a proxy ${what} fails no invocation, wherever it is logged`, async () => {
    const event = await eventOf(
      Effect.gen(function* everywhere() {
        const log = yield* EvlogLogger;
        log.set({ value, why: missing });
        log.warn("one", { value });
        yield* Effect.logWarning("two", { value });
        yield* Effect.logError("three", Cause.die(value));
        yield* Effect.logWarning("four").pipe(Effect.annotateLogs({ value }));
      })
    );
    assert.match(event, /"outcome":"success"/u);
    assert.equal(event.includes(WORDS), false, event);
  });
}

test("an object whose JSON is itself keeps its fields beside a failure", () => {
  const row = {
    count: 5,
    toJSON() {
      return this;
    },
    why: missing,
  };
  assert.partialDeepStrictEqual(namingWithin(row), {
    count: 5,
    why: "NoteNotFound",
  });
});

test("an object whose own toJSON answers itself is written with the name", () => {
  const plain = { count: 5, why: missing };
  const row = Object.assign(plain, { toJSON: () => plain });
  assert.equal(
    JSON.stringify(namingWithin({ row })),
    '{"row":{"count":5,"why":"NoteNotFound"}}'
  );
});

test("an object whose toJSON throws beside a failure is unreadable, and the rest is kept", () => {
  const row = {
    toJSON: () => {
      throw missing;
    },
    why: missing,
  };
  assert.deepEqual(namingWithin({ count: 5, row }), {
    count: 5,
    row: "[Unreadable]",
  });
});

test("a clean part shared by many rows with a failure is read once", () => {
  let reads = 0;
  const shared = {
    get counted() {
      reads += 1;
      return 1;
    },
  };
  const rows = Array.from({ length: 100 }, () => ({ shared, why: missing }));
  const said = namingWithin(rows);
  // Once in the first look, which a failure ends, and once to know it is clean.
  assert.ok(reads <= 3, `${reads} reads`);
  assert.deepEqual(
    said,
    rows.map(() => ({ shared, why: "NoteNotFound" }))
  );
});
