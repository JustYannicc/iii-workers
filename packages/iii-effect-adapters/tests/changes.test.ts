/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Change events without an engine: a stand-in service with a numbered change log, polled through
// the poll function as the loop would call it, and the loop itself on TestClock.
import assert from "node:assert/strict";

import { Clock, Deferred, Effect, Fiber, Layer, Option, Schema } from "effect";
import { flow } from "effect/Function";
import { TestClock } from "effect/testing";
import { CallFailed, call, defineFunction, memoryState } from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { stateGet, stateTake } from "iii-effect/state";
import { test } from "vitest";

import { changes, PollFailed } from "../src/changes.ts";
import type { Poll, RestartReason } from "../src/changes.ts";
import {
  advanceUntil,
  callsInFlight,
  testWorker,
} from "./support/test-worker.ts";

const Change = Schema.Struct({
  event_id: Schema.String,
  id: Schema.String,
  kind: Schema.String,
});
type Change = typeof Change.Type;

// A write of the cursor's record that counts an attempt carries `attempts` in what it writes.
const countsAttempt = Schema.decodeUnknownOption(
  Schema.Struct({
    value: Schema.Struct({
      attempts: Schema.Record(Schema.String, Schema.Int),
    }),
  })
);

// A write that empties the due list, as after the cursor moved: nothing but its versions.
const emptiesDue = Schema.decodeUnknownOption(
  Schema.Struct({
    expected: Schema.optionalKey(Schema.Unknown),
    key: Schema.String.check(Schema.isEndingWith("#due")),
    scope: Schema.String,
    value: Schema.Struct({
      cursor_version: Schema.Int,
      version: Schema.Int,
    }),
  }),
  { onExcessProperty: "error" }
);

// The version a write of the due list carries.
const dueWriteVersion = flow(
  Schema.decodeUnknownOption(
    Schema.Struct({
      key: Schema.String.check(Schema.isEndingWith("#due")),
      value: Schema.Struct({ version: Schema.Int }),
    })
  ),
  Option.map(({ value }) => value.version)
);

// The cursor a stored record holds, whatever else it carries.
const cursorIn = flow(
  Schema.decodeUnknownOption(Schema.Struct({ cursor: Schema.String })),
  Option.map(({ cursor }) => cursor),
  Option.getOrUndefined
);

const onChanged = defineFunction({
  description: "Called once per change.",
  id: "stand-in::on-changed",
  input: Change,
  output: Change,
  private: true,
});

// The service: everything that ever changed, in order; the cursor is how many were read.
const service = () => {
  const log: Change[] = [];
  let polls = 0;
  const at: number[] = [];
  let refuse: PollFailed | undefined;
  let restart: RestartReason | undefined;
  let paging = false;
  return {
    add: (...more: Omit<Change, "event_id">[]) => {
      // The id of a change is the record and its place in the log, which only grows.
      log.push(
        ...more.map((change, offset) => ({
          ...change,
          event_id: `${change.id}@${log.length + offset}`,
        }))
      );
    },
    /** When each poll came, in seconds of TestClock time. */
    at,
    get polls() {
      return polls;
    },
    poll: (cursor: string | undefined) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now): Effect.Effect<Poll<Change>, PollFailed> => {
          polls += 1;
          at.push(Math.round(now / 1000));
          if (refuse !== undefined) {
            return Effect.fail(refuse);
          }
          if (restart !== undefined) {
            const restarted = restart;
            restart = undefined;
            return Effect.succeed({
              changes: [],
              cursor: String(log.length),
              restarted,
            });
          }
          const from = cursor === undefined ? log.length : Number(cursor);
          const more = paging;
          paging = false;
          return Effect.succeed({
            changes: log.slice(from),
            cursor: String(log.length),
            more,
          });
        })
      ),
    /** The next poll says the service has more right now, as a paged read does. */
    moreNext: () => {
      paging = true;
    },
    refuse: (failure: PollFailed | undefined) => {
      refuse = failure;
    },
    restartNext: (reason: RestartReason) => {
      restart = reason;
    },
  };
};

const setup = (
  options: {
    readonly observed?: boolean;
    readonly state?: MemoryState;
    readonly failEmit?: (change: Change) => boolean;
    /** The engine's code for a failing raise: `TIMEOUT` (may have landed) unless given. */
    readonly failCode?: (change: Change) => string;
    readonly attempts?: number;
    readonly dueLimit?: number;
    /**
     * Fails a write of a record: `counting` when it claims a try, `emptying` when it empties the
     * due list after the cursor moved.
     */
    readonly failRecord?: (write: {
      readonly counting: boolean;
      readonly emptying: boolean;
    }) => boolean;
    /** The compare-and-set lands, and its answer is lost on the way back. */
    readonly loseRecordAnswer?: (write: {
      readonly counting: boolean;
    }) => boolean;
    /** The look is stopped (its fiber interrupted) when it raises this change. */
    readonly stopAt?: (change: Change) => boolean;
    /** The look is stopped right after this change's raise was taken. */
    readonly stopAfter?: (change: Change) => boolean;
    readonly raisesPerLook?: number;
    readonly whileObserved?: boolean;
  } = {}
) => {
  const upstream = service();
  const emitted: Change[] = [];
  // Every raise the engine was asked for, landed or not.
  const tried: string[] = [];
  // Every write of the due list asked of state, in order: its version, and whether it empties it.
  const dueWrites: { readonly version: number; readonly emptying: boolean }[] =
    [];
  const watching = { observed: options.observed !== false };
  const { layer, reset, spec } = changes({
    attempts: Effect.succeed(options.attempts ?? 5),
    dueLimit: Effect.succeed(options.dueLimit ?? 1000),
    event: onChanged,
    every: Effect.succeed("30 seconds"),
    poll: upstream.poll,
    raisesPerLook: Effect.succeed(options.raisesPerLook ?? 25),
    whileObserved: options.whileObserved ?? true,
  });
  const worker = testWorker({
    intercept: (made, proceed) => {
      // The cursor's record only: the lock that keeps copies apart has a scope of its own.
      const theCursor =
        made.functionId === "state::compare-and-set" &&
        JSON.stringify(made.payload).includes('"scope":"changes"');
      const counting = Option.isSome(countsAttempt(made.payload));
      const emptying = Option.isSome(emptiesDue(made.payload));
      const version = dueWriteVersion(made.payload);
      if (theCursor && Option.isSome(version)) {
        dueWrites.push({ emptying, version: version.value });
      }
      if (theCursor && options.failRecord?.({ counting, emptying }) === true) {
        return Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId: made.functionId,
            message: "state timed out",
          })
        );
      }
      if (theCursor && options.loseRecordAnswer?.({ counting }) === true) {
        return Effect.andThen(
          proceed,
          Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "the answer was lost",
            })
          )
        );
      }
      if (made.functionId !== onChanged.id) {
        return proceed;
      }
      // Always through the engine: in-process, observers would be fed after the answer.
      assert.equal(made.dispatch, "remote");
      const change = Schema.decodeUnknownSync(Change)(made.payload);
      tried.push(change.event_id);
      if (options.stopAt?.(change) === true) {
        return Effect.interrupt;
      }
      if (options.stopAfter?.(change) === true) {
        return Effect.andThen(
          Effect.tap(proceed, () =>
            Effect.sync(() => {
              emitted.push(change);
            })
          ),
          Effect.interrupt
        );
      }
      if (options.failEmit?.(change) === true) {
        const code = options.failCode?.(change) ?? "TIMEOUT";
        return Effect.fail(
          new CallFailed({
            code,
            functionId: onChanged.id,
            message: code,
          })
        );
      }
      return Effect.tap(proceed, () =>
        Effect.sync(() => {
          emitted.push(change);
        })
      );
    },
    observed: (id) => id === onChanged.id && watching.observed,
    state: options.state ?? memoryState(),
  });
  const run = async <A, E>(program: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      program.pipe(
        Effect.provide(
          layer.pipe(
            Layer.provideMerge(worker),
            Layer.provideMerge(TestClock.layer())
          )
        )
      )
    );
  return { dueWrites, emitted, reset, run, spec, tried, upstream, watching };
};

const poll = (spec: ReturnType<typeof setup>["spec"]) => call(spec, {});

test("nothing is polled while nobody observes the event", async () => {
  const { run, spec, upstream } = setup({ observed: false });
  const result = await run(poll(spec));
  assert.deepEqual(result, {
    emitted: 0,
    more: false,
    skipped: "nobody observes",
  });
  assert.equal(upstream.polls, 0);
});

test("the first poll starts from now: what happened before is not emitted", async () => {
  const state = memoryState();
  const { emitted, run, spec, upstream } = setup({ state });
  upstream.add({ id: "a", kind: "created" });
  const result = await run(
    Effect.gen(function* firstPoll() {
      const first = yield* poll(spec);
      const stored = yield* call(stateGet, {
        key: onChanged.id,
        scope: "changes",
      });
      return { first, stored };
    })
  );
  assert.deepEqual(result.first.skipped, "first poll: starting from now");
  assert.deepEqual(result.first.codes, ["starting_point"]);
  assert.equal(cursorIn(result.stored), "1");
  assert.deepEqual(emitted, []);
});

test("a first poll that pages says more, so the next page is read at once", async () => {
  const { run, spec, upstream } = setup();
  upstream.moreNext();
  const first = await run(poll(spec));
  assert.deepEqual(first, {
    codes: ["starting_point"],
    emitted: 0,
    more: true,
    skipped: "first poll: starting from now",
  });
});

test("later polls emit each change once, in the service's order, and move the cursor", async () => {
  const { emitted, run, spec, upstream } = setup();
  const result = await run(
    Effect.gen(function* twoPolls() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" }, { id: "b", kind: "changed" });
      const second = yield* poll(spec);
      const third = yield* poll(spec);
      return { second, third };
    })
  );
  assert.deepEqual(result.second, { emitted: 2, more: false });
  assert.deepEqual(result.third, { emitted: 0, more: false });
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "b"]
  );
});

test("a raise that fails leaves that change due and the look goes on; the next look raises only it", async () => {
  let failing = true;
  const { emitted, run, spec, upstream } = setup({
    failEmit: (change) => failing && change.id === "b",
  });
  const result = await run(
    Effect.gen(function* retried() {
      yield* poll(spec);
      upstream.add(
        { id: "a", kind: "created" },
        { id: "b", kind: "created" },
        { id: "c", kind: "created" }
      );
      const held = yield* poll(spec);
      failing = false;
      const again = yield* poll(spec);
      const after = yield* poll(spec);
      return { after, again, held };
    })
  );
  assert.deepEqual(result.held, {
    codes: ["raise_failed"],
    emitted: 2,
    more: false,
  });
  assert.deepEqual(result.again, { emitted: 1, more: false });
  assert.deepEqual(result.after, { emitted: 0, more: false });
  // Order across changes is not promised: c went out while b waited; each went out once.
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "c", "b"]
  );
});

test("a raise that timed out counts: after `attempts` looks it gives up, saying gave_up", async () => {
  const state = memoryState();
  const { emitted, run, spec, upstream } = setup({
    attempts: 2,
    failEmit: (change) => change.id === "b",
    state,
  });
  const result = await run(
    Effect.gen(function* bounded() {
      yield* poll(spec);
      upstream.add({ id: "b", kind: "created" });
      const looks = [yield* poll(spec), yield* poll(spec), yield* poll(spec)];
      upstream.add({ id: "c", kind: "created" });
      looks.push(yield* poll(spec));
      const stored = yield* call(stateGet, {
        key: onChanged.id,
        scope: "changes",
      });
      return { looks, stored };
    })
  );
  assert.deepEqual(result.looks, [
    { codes: ["raise_failed"], emitted: 0, more: false },
    { codes: ["raise_failed"], emitted: 0, more: false },
    { codes: ["gave_up"], emitted: 0, gave_up: ["b@0"], more: false },
    { emitted: 1, more: false },
  ]);
  assert.equal(cursorIn(result.stored), "2");
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["c"]
  );
});

test("giving up is final: reported once with its id, never raised again across a restart, and newer changes go out", async () => {
  const state = memoryState();
  let refusing = true;
  const { emitted, run, spec, tried, upstream } = setup({
    attempts: 2,
    // c is refused by the engine (it never landed), while b times out (it may have).
    failCode: (change) =>
      change.id === "c" ? "function_not_found" : "TIMEOUT",
    failEmit: (change) => change.id === "b" || (refusing && change.id === "c"),
    state,
  });
  const looks = await run(
    Effect.gen(function* first() {
      yield* poll(spec);
      upstream.add({ id: "b", kind: "created" }, { id: "c", kind: "created" });
      return [yield* poll(spec), yield* poll(spec), yield* poll(spec)];
    })
  );
  // Another process, as after a restart: what it knows comes from state only.
  const later = await run(
    Effect.gen(function* restarted() {
      const again = yield* poll(spec);
      refusing = false;
      const drained = yield* poll(spec);
      upstream.add({ id: "d", kind: "created" });
      const newer = yield* poll(spec);
      return [again, drained, newer];
    })
  );
  assert.deepEqual(
    [...looks, ...later].map(({ gave_up }) => gave_up),
    [undefined, undefined, ["b@0"], undefined, undefined, undefined]
  );
  assert.deepEqual(later.at(-1), { emitted: 1, more: false });
  // b was tried on its two attempts only; c until the engine took it; then d.
  assert.equal(tried.filter((id) => id === "b@0").length, 2);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["c", "d"]
  );
});

test("giving up is reported by the look that gives up, even when its record lands and its answer is lost", async () => {
  let losing = false;
  const state = memoryState();
  const { run, spec, upstream } = setup({
    attempts: 1,
    failEmit: (change) => change.id === "b",
    loseRecordAnswer: () => losing,
    state,
  });
  const result = await run(
    Effect.gen(function* lost() {
      yield* poll(spec);
      upstream.add({ id: "b", kind: "created" });
      const failed = yield* poll(spec);
      losing = true;
      const givingUp = yield* poll(spec);
      losing = false;
      const after = yield* poll(spec);
      const stored = yield* call(stateGet, {
        key: onChanged.id,
        scope: "changes",
      });
      return { after, failed, givingUp, stored };
    })
  );
  assert.deepEqual(result.failed.codes, ["raise_failed"]);
  // The write moved the cursor past b, but the look heard a failure: it still says gave_up with
  // b's id, so the id is reported once, not lost.
  assert.deepEqual(result.givingUp, {
    codes: ["gave_up", "not_recorded"],
    emitted: 0,
    gave_up: ["b@0"],
    more: false,
  });
  assert.equal(cursorIn(result.stored), "1");
  assert.deepEqual(result.after, { emitted: 0, more: false });
});

test("the bound is per event, not per copy: attempts on one copy, a restart, then another copy gives up once at the bound", async () => {
  const state = memoryState();
  const { run, spec, tried, upstream } = setup({
    attempts: 3,
    failEmit: (change) => change.id === "b",
    state,
  });
  // Each run is another process on the same state, as after a restart.
  const first = await run(
    Effect.gen(function* copyA() {
      yield* poll(spec);
      upstream.add({ id: "b", kind: "created" });
      return [yield* poll(spec), yield* poll(spec)];
    })
  );
  const second = await run(
    Effect.gen(function* copyB() {
      return [yield* poll(spec), yield* poll(spec), yield* poll(spec)];
    })
  );
  assert.equal(tried.filter((id) => id === "b@0").length, 3);
  assert.deepEqual(
    [...first, ...second].map(({ gave_up }) => gave_up),
    [undefined, undefined, undefined, ["b@0"], undefined]
  );
});

test("two copies taking turns never raise one event more often than the bound", async () => {
  const state = memoryState();
  const { run, spec, tried, upstream } = setup({
    attempts: 3,
    failEmit: (change) => change.id === "b",
    state,
  });
  await run(poll(spec));
  upstream.add({ id: "b", kind: "created" });
  // Copies A and B, one look each in turn, each a process of its own on the same state.
  const looks = await Effect.runPromise(
    Effect.forEach(Array.from({ length: 8 }), () =>
      Effect.promise(async () => await run(poll(spec)))
    )
  );
  const reports = looks.map(({ gave_up }) => gave_up);
  assert.equal(tried.filter((id) => id === "b@0").length, 3);
  assert.deepEqual(
    reports.filter((ids) => ids !== undefined),
    [["b@0"]]
  );
});

test("a raise the engine refused never landed: it stays due at every look, past `attempts`, and goes out once the engine answers", async () => {
  let refusing = true;
  const { emitted, run, spec, upstream } = setup({
    attempts: 2,
    failCode: () => "function_not_found",
    failEmit: (change) => refusing && change.id === "b",
  });
  const result = await run(
    Effect.gen(function* refused() {
      yield* poll(spec);
      upstream.add({ id: "b", kind: "created" });
      const looks = [];
      for (let look = 0; look < 5; look += 1) {
        looks.push(yield* poll(spec));
      }
      refusing = false;
      looks.push(yield* poll(spec));
      return looks;
    })
  );
  assert.deepEqual(
    result.map(({ codes }) => codes),
    [
      ["raise_refused"],
      ["raise_refused"],
      ["raise_refused"],
      ["raise_refused"],
      ["raise_refused"],
      undefined,
    ]
  );
  assert.deepEqual(result.at(-1), { emitted: 1, more: false });
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["b"]
  );
});

test("a full due list holds the look: the cursor stays, due_full at every look, then each change once", async () => {
  let refusing = true;
  const state = memoryState();
  const { emitted, run, spec, tried, upstream } = setup({
    dueLimit: 3,
    failCode: () => "function_not_found",
    failEmit: () => refusing,
    state,
  });
  const stored = call(stateGet, { key: onChanged.id, scope: "changes" });
  const result = await run(
    Effect.gen(function* full() {
      yield* poll(spec);
      const before = yield* stored;
      // One more than the limit waits, refused by the engine every look.
      upstream.add(
        { id: "a", kind: "created" },
        { id: "b", kind: "created" },
        { id: "c", kind: "created" },
        { id: "d", kind: "created" }
      );
      const held = [yield* poll(spec), yield* poll(spec), yield* poll(spec)];
      const during = yield* stored;
      refusing = false;
      const drained = yield* poll(spec);
      const after = yield* poll(spec);
      return { after, before, drained, during, held };
    })
  );
  for (const look of result.held) {
    assert.deepEqual(look, {
      codes: ["raise_refused", "due_full"],
      emitted: 0,
      more: false,
    });
  }
  assert.equal(cursorIn(result.during), cursorIn(result.before));
  assert.deepEqual(result.drained, { emitted: 4, more: false });
  assert.deepEqual(result.after, { emitted: 0, more: false });
  // While full, d was never taken onto the due list: only a, b and c were tried, every look.
  const full = ["a@0", "b@1", "c@2"];
  assert.deepEqual(tried, [...full, ...full, ...full, ...full, "d@3"]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "b", "c", "d"]
  );
});

test("raised but never recorded: raised again on `attempts` looks, then gave_up", async () => {
  let stateDown = false;
  const { emitted, run, spec, upstream } = setup({
    attempts: 2,
    // The record of each look's end fails; counting an attempt before a raise still works.
    failRecord: ({ counting }) => stateDown && !counting,
  });
  const result = await run(
    Effect.gen(function* unrecorded() {
      yield* poll(spec);
      stateDown = true;
      upstream.add({ id: "a", kind: "created" });
      const looks = [yield* poll(spec), yield* poll(spec), yield* poll(spec)];
      stateDown = false;
      upstream.add({ id: "b", kind: "created" });
      looks.push(yield* poll(spec));
      return looks;
    })
  );
  assert.deepEqual(result, [
    { codes: ["not_recorded"], emitted: 1, more: false },
    { codes: ["not_recorded"], emitted: 1, more: false },
    {
      codes: ["gave_up", "not_recorded"],
      emitted: 0,
      gave_up: ["a@0"],
      more: false,
    },
    // The look that gave up could not record it either: reported a second time, never zero.
    { codes: ["gave_up"], emitted: 1, gave_up: ["a@0"], more: false },
  ]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "a", "b"]
  );
});

test("an unreadable record stops every look until a person clears it; nothing is raised or re-baselined", async () => {
  const state = memoryState();
  const { emitted, reset, run, spec, upstream } = setup({ state });
  const result = await run(
    Effect.gen(function* unreadable() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" });
      // Something wrote what this version cannot read.
      state("state::set", {
        key: onChanged.id,
        scope: "changes",
        value: "not a record",
      });
      const stopped = [yield* poll(spec), yield* poll(spec)];
      const cleared = yield* call(reset, {});
      const fresh = yield* poll(spec);
      upstream.add({ id: "b", kind: "created" });
      const after = yield* poll(spec);
      return { after, cleared, fresh, stopped };
    })
  );
  for (const look of result.stopped) {
    assert.deepEqual(look, {
      codes: ["record_unreadable"],
      emitted: 0,
      more: false,
    });
  }
  assert.deepEqual(result.cleared.cleared, [
    `${onChanged.id}#due`,
    onChanged.id,
  ]);
  assert.deepEqual(result.fresh.codes, ["starting_point"]);
  assert.deepEqual(result.after, { emitted: 1, more: false });
  // a was lost to the reset, as the reset says; b went out.
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["b"]
  );
});

test("a due list missing beside a cursor reads as unreadable, never as empty", async () => {
  const state = memoryState();
  const { emitted, run, spec, upstream } = setup({ state });
  const looks = await run(
    Effect.gen(function* missing() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" });
      yield* call(stateTake, {
        key: `${onChanged.id}#due`,
        scope: "changes",
      });
      return [yield* poll(spec), yield* poll(spec)];
    })
  );
  for (const look of looks) {
    assert.deepEqual(look, {
      codes: ["record_unreadable"],
      emitted: 0,
      more: false,
    });
  }
  assert.deepEqual(emitted, []);
});

test("every write of the due list carries a version above the last, the emptying writes included", async () => {
  const { dueWrites, run, spec, upstream } = setup({
    failEmit: ({ id }) => id === "b",
    failCode: () => "FORBIDDEN",
  });
  await run(
    Effect.gen(function* everyWrite() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" });
      yield* poll(spec);
      upstream.add({ id: "b", kind: "created" });
      yield* poll(spec);
      yield* poll(spec);
    })
  );
  const versions = dueWrites.map(({ version }) => version);
  assert.ok(
    versions.every(
      (version, at) => at === 0 || version > (versions[at - 1] ?? 0)
    ),
    `versions ${versions.join(", ")}`
  );
  // A starting point's write, emptying after a move, claims, and a held write that keeps b due.
  assert.ok(
    dueWrites.filter(({ emptying }) => emptying).length >= 2,
    "the emptying writes were seen"
  );
});

test("a look makes at most raisesPerLook raises and leaves the rest due, unclaimed", async () => {
  const { emitted, run, spec, tried, upstream } = setup({ raisesPerLook: 3 });
  const looks = await run(
    Effect.gen(function* bounded() {
      yield* poll(spec);
      upstream.add(
        { id: "a", kind: "created" },
        { id: "b", kind: "created" },
        { id: "c", kind: "created" },
        { id: "d", kind: "created" },
        { id: "e", kind: "created" }
      );
      return [yield* poll(spec), yield* poll(spec), yield* poll(spec)];
    })
  );
  assert.deepEqual(looks, [
    { codes: ["more_due"], emitted: 3, more: true },
    { emitted: 2, more: false },
    { emitted: 0, more: false },
  ]);
  assert.deepEqual(tried, ["a@0", "b@1", "c@2", "d@3", "e@4"]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "b", "c", "d", "e"]
  );
});

test("a look stopped at its first raise, three times: the changes never raised are not given up", async () => {
  let stopping = true;
  const { emitted, run, spec, upstream } = setup({
    attempts: 3,
    stopAt: (change) => stopping && change.id === "a",
  });
  const result = await run(
    Effect.gen(function* stopped() {
      yield* poll(spec);
      upstream.add(
        { id: "a", kind: "created" },
        { id: "b", kind: "created" },
        { id: "c", kind: "created" }
      );
      const stops = [
        yield* Effect.exit(poll(spec)),
        yield* Effect.exit(poll(spec)),
        yield* Effect.exit(poll(spec)),
      ];
      stopping = false;
      const after = yield* poll(spec);
      return { after, stops };
    })
  );
  assert.ok(result.stops.every((stop) => stop._tag === "Failure"));
  // a had its three tries, each of which may have landed; b and c were never claimed.
  assert.deepEqual(result.after.gave_up, ["a@0"]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["b", "c"]
  );
});

test("a claim whose answer is lost, three times, costs one change its tries and no other", async () => {
  let losing = 0;
  const { emitted, run, spec, upstream } = setup({
    attempts: 3,
    // The first claim of the look (a's) lands, and its answer is lost.
    loseRecordAnswer: ({ counting }) => {
      if (counting && losing > 0) {
        losing -= 1;
        return true;
      }
      return false;
    },
  });
  const result = await run(
    Effect.gen(function* lost() {
      yield* poll(spec);
      upstream.add(
        { id: "a", kind: "created" },
        { id: "b", kind: "created" },
        { id: "c", kind: "created" }
      );
      const looks = [];
      for (const _look of [1, 2, 3]) {
        losing = 1;
        looks.push(yield* poll(spec));
      }
      const after = yield* poll(spec);
      return { after, looks };
    })
  );
  for (const look of result.looks) {
    assert.deepEqual(look.codes, ["not_recorded"]);
  }
  assert.deepEqual(result.after.gave_up, ["a@0"]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["b", "c"]
  );
});

test("a held look whose due list cannot be written says not_recorded", async () => {
  // b's raise times out once; the write that holds the look after it fails.
  let holding = false;
  let timingOut = true;
  const { emitted, run, spec, upstream } = setup({
    failEmit: (change) => {
      if (change.id === "b" && timingOut) {
        timingOut = false;
        holding = true;
        return true;
      }
      return false;
    },
    failRecord: () => holding,
  });
  const result = await run(
    Effect.gen(function* held() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" }, { id: "b", kind: "created" });
      const failed = yield* poll(spec);
      holding = false;
      const after = yield* poll(spec);
      return { after, failed };
    })
  );
  assert.deepEqual(result.failed.codes, ["not_recorded", "raise_failed"]);
  assert.deepEqual(result.after, { emitted: 1, more: false });
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "b"]
  );
});

test("a crash between moving the cursor and emptying the due list loses nothing and raises nothing unclaimed", async () => {
  let crashing = false;
  const { emitted, run, spec, tried, upstream } = setup({
    // The cursor's write lands; the due list's emptying after it does not.
    failRecord: ({ emptying }) => crashing && emptying,
  });
  const result = await run(
    Effect.gen(function* crash() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" }, { id: "b", kind: "created" });
      crashing = true;
      const crashed = yield* poll(spec);
      crashing = false;
      upstream.add({ id: "c", kind: "created" });
      const after = yield* poll(spec);
      const last = yield* poll(spec);
      return { after, crashed, last };
    })
  );
  assert.deepEqual(result.crashed.codes, ["not_recorded"]);
  assert.deepEqual(result.after, { emitted: 1, more: false });
  assert.deepEqual(result.last, { emitted: 0, more: false });
  // Each change claimed once and raised once: the cursor's write came first, so the stale due
  // list holds only what is behind it.
  assert.deepEqual(tried, ["a@0", "b@1", "c@2"]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "b", "c"]
  );
});

test("a crash after a raise was taken, before it was kept as raised, raises it again under a new claim", async () => {
  let crashing = true;
  const { emitted, run, spec, tried, upstream } = setup({
    attempts: 3,
    stopAfter: (change) => crashing && change.id === "a",
  });
  const result = await run(
    Effect.gen(function* crash() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" }, { id: "b", kind: "created" });
      const stopped = yield* Effect.exit(poll(spec));
      crashing = false;
      const after = yield* poll(spec);
      return { after, stopped };
    })
  );
  assert.equal(result.stopped._tag, "Failure");
  // At least once: a went out twice, each time under a claim of its own; b once.
  assert.deepEqual(result.after, { emitted: 2, more: false });
  assert.deepEqual(tried, ["a@0", "a@0", "b@1"]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "a", "b"]
  );
});

test("a worker that looks regardless looks with nobody observing", async () => {
  const { emitted, run, spec, upstream } = setup({
    observed: false,
    whileObserved: false,
  });
  const looks = await run(
    Effect.gen(function* regardless() {
      const first = yield* poll(spec);
      upstream.add({ id: "a", kind: "created" });
      return [first, yield* poll(spec)];
    })
  );
  assert.deepEqual(looks[0]?.codes, ["starting_point"]);
  assert.deepEqual(looks[1], { emitted: 1, more: false });
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a"]
  );
});

test("a poll that starts again from now raises nothing and says why", async () => {
  const { emitted, run, spec, upstream } = setup();
  const result = await run(
    Effect.gen(function* restarted() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" });
      upstream.restartNext("token_dropped");
      const restart = yield* poll(spec);
      upstream.add({ id: "b", kind: "created" });
      const after = yield* poll(spec);
      return { after, restart };
    })
  );
  assert.deepEqual(result.restart, {
    codes: ["restarted", "starting_point"],
    emitted: 0,
    more: false,
    restarted: "token_dropped",
  });
  assert.deepEqual(result.after, { emitted: 1, more: false });
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["b"]
  );
});

test("a restart whose cursor write fails does not stall the key for good", async () => {
  let crashing = false;
  const { emitted, run, spec, upstream } = setup({
    failRecord: ({ counting, emptying }) => crashing && !counting && !emptying,
  });
  const looks = await run(
    Effect.gen(function* restartCrashes() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" });
      yield* poll(spec);
      upstream.restartNext("token_dropped");
      crashing = true;
      const crashed = yield* poll(spec);
      crashing = false;
      upstream.add({ id: "b", kind: "created" });
      return [crashed, yield* poll(spec), yield* poll(spec)];
    })
  );
  assert.deepEqual(looks[0]?.codes, [
    "restarted",
    "starting_point",
    "not_recorded",
  ]);
  assert.ok(
    emitted.some(({ id }) => id === "b"),
    "b never raised"
  );
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a", "b"]
  );
});

test("a refused poll fails with the service's reason and keeps the cursor", async () => {
  const state = memoryState();
  const { run, spec, upstream } = setup({ state });
  const result = await run(
    Effect.gen(function* refused() {
      yield* poll(spec);
      upstream.add({ id: "a", kind: "created" });
      upstream.refuse(
        new PollFailed({ reason: "HTTP 429", retry_after_ms: 60_000 })
      );
      const failure = yield* Effect.flip(poll(spec));
      const stored = yield* call(stateGet, {
        key: onChanged.id,
        scope: "changes",
      });
      return { failure, stored };
    })
  );
  assert.ok(result.failure instanceof PollFailed);
  assert.equal(result.failure.retry_after_ms, 60_000);
  assert.equal(cursorIn(result.stored), "0");
});

test("the loop polls once a tick while observed, and backs off as long as the service asks", async () => {
  const { emitted, run, upstream, watching } = setup();
  const polls = (n: number) =>
    advanceUntil(`${n} polls`, () => upstream.polls >= n, "1 second");
  await run(
    Effect.gen(function* ticking() {
      // A tick before the first poll, which starts from now.
      yield* polls(1);
      upstream.add({ id: "a", kind: "created" });
      yield* polls(2);
      upstream.refuse(
        new PollFailed({ reason: "HTTP 429", retry_after_ms: 300_000 })
      );
      yield* polls(3);
      upstream.refuse(undefined);
      yield* polls(5);
      // The subscriber leaves: the next tick polls nothing.
      watching.observed = false;
      yield* advanceUntil(
        "no call in flight",
        () => callsInFlight() === 0,
        "0 millis"
      );
      yield* TestClock.adjust("5 minutes");
    })
  );
  // The first after the shortest wait (10 s), then every 30 s; after the refusal at 70 s, not
  // before the five minutes it asked for, then the 30 s again.
  assert.deepEqual(upstream.at, [10, 40, 70, 370, 400]);
  assert.deepEqual(
    emitted.map(({ id }) => id),
    ["a"]
  );
});

test("a service that asks for a wait of years is asked again after a day", async () => {
  const { run, upstream } = setup();
  upstream.refuse(
    new PollFailed({ reason: "HTTP 429", retry_after_ms: 90_000_000_000 })
  );
  await run(
    advanceUntil("a second look", () => upstream.polls >= 2, "10 minutes")
  );
  const [first = 0, second = 0] = upstream.at;
  const waited = second - first;
  assert.ok(waited >= 86_400 && waited <= 87_600, `${waited} seconds`);
});

test("a reset is over with one look: polls by hand after it leave the wait the service asked for", async () => {
  const { reset, run, spec, upstream } = setup();
  const polls = (n: number) =>
    advanceUntil(`${n} polls`, () => upstream.polls >= n, "1 second");
  await run(
    Effect.gen(function* afterReset() {
      yield* polls(1);
      upstream.refuse(
        new PollFailed({ reason: "HTTP 429", retry_after_ms: 300_000 })
      );
      yield* call(reset, {});
      yield* polls(2);
      // By hand, refused as well: neither wakes the clock.
      yield* TestClock.adjust("60 seconds");
      yield* Effect.flip(poll(spec));
      yield* TestClock.adjust("60 seconds");
      yield* Effect.flip(poll(spec));
      yield* polls(5);
    })
  );
  const looked = upstream.at[1] ?? 0;
  const next = upstream.at[4] ?? 0;
  assert.ok(next - looked >= 300, upstream.at.join(" "));
});

test("a poll called while another runs is skipped, saying so", async () => {
  const result = await Effect.runPromise(
    Effect.gen(function* overlapping() {
      const entered = yield* Deferred.make<boolean>();
      const release = yield* Deferred.make<boolean>();
      const { layer, spec } = changes({
        event: onChanged,
        every: Effect.succeed("30 seconds"),
        // Holds the first poll open until the test lets it go.
        poll: () =>
          Deferred.succeed(entered, true).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ changes: [], cursor: "0" })
          ),
      });
      return yield* Effect.gen(function* twoPolls() {
        const first = yield* Effect.forkChild(call(spec, {}));
        yield* Deferred.await(entered);
        const second = yield* call(spec, {});
        yield* Deferred.succeed(release, true);
        yield* Fiber.join(first);
        return second;
      }).pipe(
        Effect.provide(
          layer.pipe(
            Layer.provideMerge(
              testWorker({
                observed: (id) => id === onChanged.id,
                state: memoryState(),
              })
            ),
            Layer.provideMerge(TestClock.layer())
          )
        )
      );
    })
  );
  assert.deepEqual(result, {
    emitted: 0,
    more: false,
    skipped: "already polling",
  });
});
