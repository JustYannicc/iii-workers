// What connect remembers between a question and its answer, on a clock of the test's own: when it
// goes, and that nothing of it is used by the wrong call or twice.
import assert from "node:assert/strict";

import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import {
  NO_QUESTIONS,
  Questions,
  waitingSwept,
} from "../src/tool-questions.ts";
import { makeWaiting, ToolWaiting } from "../src/tool-waiting.ts";
import type { Asking } from "../src/tool-waiting.ts";

const about: Asking = {
  accountId: "one",
  digest: "first",
  fresh: false,
  function: "notes::tidy",
  invocation: "run-1",
  reads: false,
  service: "notes",
  signIn: "a-sign-in",
};
const later = { ...about, digest: "second" };
const inRun = (asking: Asking, invocation: string): Asking => ({
  ...asking,
  invocation,
});
const form = {
  choices: [
    { allows: true, label: "Allow", value: "yes" },
    { allows: false, label: "Don't allow", value: "no" },
  ],
  field: "choice",
  key: "choice",
  preview: "",
  state: "opaque",
  title: "Allow this?",
};
const HOUR = 60 * 60 * 1000;
const open = {
  askedAt: 0,
  number: "q_1",
  askedDigest: "first form",
  until: HOUR,
};
const take = () =>
  Effect.succeed({ _tag: "chose", value: "yes", until: HOUR } as const);

type Waiting = ReturnType<typeof makeWaiting>;

/** What the next run gets for the first call, after `between`. */
const afterThat = async (between: (waiting: Waiting) => Effect.Effect<void>) =>
  await Effect.gen(function* keptThen() {
    const waiting = makeWaiting();
    const step = yield* waiting.goesOut(about, true);
    yield* step.done({ content: [] });
    yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
    yield* between(waiting);
    const { _tag } = yield* waiting.next(inRun(about, "run-2"), take);
    return _tag;
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);

const sweepsFor = (minutes: number, waiting: Waiting) =>
  Effect.forEach(Array.from({ length: minutes }), () =>
    TestClock.adjust("1 minute").pipe(
      Effect.andThen(waiting.sweep(() => Effect.succeedNone))
    )
  ).pipe(Effect.asVoid);

test.for([
  ["it is asked for", () => Effect.void, "kept"],
  [
    "its account is removed",
    (waiting: Waiting) => waiting.forget("one"),
    "plain",
  ],
  [
    "another account is removed",
    (waiting: Waiting) => waiting.forget("two"),
    "kept",
  ],
  [
    "its question is over",
    (waiting: Waiting) =>
      waiting.sweep((numbers) => Effect.succeedSome(numbers)),
    "plain",
  ],
  [
    "the gate was silent for a moment",
    (waiting: Waiting) => sweepsFor(5, waiting),
    "kept",
  ],
  [
    "the gate was silent for long",
    (waiting: Waiting) => sweepsFor(12, waiting),
    "plain",
  ],
  ["the question ran out", () => TestClock.adjust("71 minutes"), "plain"],
] as const)("a kept result once %s", async ([, between, comes]) => {
  assert.equal(await afterThat(between), comes);
});

test("a question with nothing before it goes too once it is over", async () => {
  const asked = await Effect.gen(function* over() {
    const waiting = makeWaiting();
    yield* waiting.asked(about, form, open, waiting.snapshot(about), 0);
    yield* waiting.sweep((numbers) => Effect.succeedSome(numbers));
    return yield* waiting.next(inRun(about, "run-2"), take);
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.equal(asked._tag, "plain");
});

test.for([
  ["ends well", "may_be_done"],
  ["comes to nothing", "may_be_done"],
] as const)(
  "a change still in flight stays uncertain even if it later %s",
  async ([ending, comes]) => {
    const next = await Effect.gen(function* together() {
      const waiting = makeWaiting();
      const step = yield* waiting.goesOut(about, true);
      yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
      yield* ending === "ends well" ? step.done({ content: [] }) : step.undone;
      return yield* waiting.next(inRun(about, "run-2"), take);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
    assert.equal(next._tag, comes);
  }
);

test("a question that was on its way while its account went is not kept", async () => {
  const next = await Effect.gen(function* removed() {
    const waiting = makeWaiting();
    yield* TestClock.adjust("1 minute");
    yield* waiting.forget("one");
    // The gate was asked before that, and answers now.
    yield* waiting.asked(about, form, open, waiting.snapshot(about), 0);
    return yield* waiting.next(inRun(about, "run-2"), take);
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.equal(next._tag, "plain");
});

test("a call sent again with a renewed sign-in is one step, and what it came to is kept", async () => {
  const next = await Effect.gen(function* renewed() {
    const waiting = makeWaiting();
    // Refused as a sign-in, so nothing of it was done; then sent again.
    yield* (yield* waiting.goesOut(about, true)).undone;
    yield* (yield* waiting.goesOut(about, true)).done({ content: [] });
    yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
    return yield* waiting.next(inRun(about, "run-2"), take);
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.equal(next._tag, "kept");
});

test("a question that results hang on is never one the gate asks already", async () => {
  const [plain, again, first, second] = await Effect.gen(function* digests() {
    const waiting = makeWaiting();
    const after = Effect.fnUntraced(function* after(invocation: string) {
      const step = yield* waiting.goesOut(inRun(about, invocation), true);
      yield* step.done({ content: [] });
      return waiting.snapshot(inRun(later, invocation)).digest;
    });
    return [
      waiting.snapshot(later).digest,
      waiting.snapshot(inRun(later, "run-2")).digest,
      yield* after("run-3"),
      yield* after("run-4"),
    ] as const;
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.equal(plain, again);
  assert.equal(new Set([plain, first, second]).size, 3);
});

test("a no to a later step stops the call before a step done before is done again", async () => {
  const next = await Effect.gen(function* refused() {
    const waiting = makeWaiting();
    const step = yield* waiting.goesOut(about, true);
    yield* step.done({ content: [] });
    yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
    return yield* waiting.next(inRun(about, "run-2"), () =>
      Effect.succeed({ _tag: "said_no" })
    );
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.deepEqual(next, { _tag: "said_no", partDone: true });
});

test("what is kept is no answer to a call that has to be fresh", async () => {
  const next = await Effect.gen(function* fresh() {
    const waiting = makeWaiting();
    const read = { ...about, reads: true };
    const step = yield* waiting.goesOut(read, true);
    yield* step.done({ content: [] });
    yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
    return yield* waiting.next(inRun({ ...read, fresh: true }, "run-2"), () =>
      Effect.die(new Error("the answer to the later call was taken"))
    );
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.equal(next._tag, "plain");
});

test("each minute the gate is asked which questions are over, for as long as something waits", async () => {
  const asked: number[] = [];
  const waiting = makeWaiting();
  await Effect.gen(function* swept() {
    yield* waiting.asked(about, form, open, waiting.snapshot(about), 0);
    yield* TestClock.adjust("1 minute");
    yield* TestClock.adjust("1 minute");
    const before = asked.length;
    yield* waiting.forget("one");
    yield* TestClock.adjust("3 minutes");
    assert.ok(before >= 2, String(before));
    assert.equal(asked.length, before);
  }).pipe(
    Effect.provide(
      waitingSwept.pipe(
        Layer.provideMerge(TestClock.layer()),
        Layer.provide(Layer.succeed(ToolWaiting, waiting)),
        Layer.provide(
          Layer.succeed(Questions, {
            ...NO_QUESTIONS,
            over: (numbers) =>
              Effect.sync(() => {
                asked.push(numbers.length);
                return Option.some([]);
              }),
          })
        )
      )
    ),
    Effect.scoped,
    Effect.runPromise
  );
});

test("a run that is long over holds no answer and no result", async () => {
  const next = await Effect.gen(function* late() {
    const waiting = makeWaiting();
    const step = yield* waiting.goesOut(about, true);
    yield* step.done({ content: [] });
    yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
    // Takes the answer to the second call with the first one's result, and does not come to it.
    yield* waiting.next(inRun(about, "run-2"), take);
    yield* TestClock.adjust("3 minutes");
    return yield* waiting.next(inRun(later, "run-2"), take);
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  assert.equal(next._tag, "plain");
});

test.for(["removed", "over", "expired", "replaced"] as const)(
  "an answer in flight cannot restore a question that was %s",
  async (what) => {
    await Effect.gen(function* whileTaking() {
      const waiting = makeWaiting();
      const step = yield* waiting.goesOut(about, true);
      yield* step.done({ content: [] });
      yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
      const next = yield* waiting.next(inRun(about, "next"), () =>
        Effect.gen(function* between() {
          if (what === "removed") {
            yield* waiting.forget(about.accountId);
          } else if (what === "expired") {
            yield* TestClock.adjust("1 hour");
          } else {
            yield* waiting.sweep((numbers) => Effect.succeedSome(numbers));
            if (what === "replaced") {
              yield* waiting.asked(
                later,
                { ...form, state: "other" },
                open,
                waiting.snapshot(later),
                0
              );
            }
          }
          return yield* take();
        })
      );
      assert.equal(next._tag, "unanswered");
      const after = yield* waiting.next(inRun(later, "next"), take);
      if (what === "replaced") {
        assert.equal(after._tag, "answer");
        assert.equal(after.form.state, "other");
      } else {
        assert.equal(after._tag, "plain");
      }
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  }
);

test("a choice taken beside an earlier result expires even in that run", async () => {
  await Effect.gen(function* expires() {
    const waiting = makeWaiting();
    yield* (yield* waiting.goesOut(about, true)).done({ content: [] });
    yield* waiting.asked(later, form, open, waiting.snapshot(later), 0);
    const next = yield* waiting.next(inRun(about, "next"), () =>
      Effect.succeed({ _tag: "chose", value: "yes", until: 1000 })
    );
    assert.equal(next._tag, "kept");
    yield* TestClock.adjust("1 second");
    const expired = yield* waiting.next(inRun(later, "next"), take);
    assert.equal(expired._tag, "unanswered");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
});

test("a read that finishes during the question stays out of that snapshot", async () => {
  await Effect.gen(function* duringAsk() {
    const waiting = makeWaiting();
    const read = { ...about, reads: true };
    const pending = yield* waiting.goesOut(read, true);
    const snapshot = waiting.snapshot(later);
    yield* pending.done({ content: [] });
    yield* (yield* waiting.goesOut({ ...about, digest: "third" }, true)).done({
      content: [],
    });
    assert.equal(snapshot.doneBefore, 0);
    assert.equal(
      snapshot.digest,
      waiting.snapshot(inRun(later, "empty")).digest
    );
    assert.notEqual(waiting.snapshot(later).digest, snapshot.digest);
    assert.equal(waiting.snapshot(later).doneBefore, 1);
    yield* waiting.asked(later, form, open, snapshot, 0);
    assert.equal(waiting.mayHold(read), false);
    assert.equal(waiting.mayHold({ ...about, digest: "third" }), false);
    const next = yield* waiting.next(inRun(later, "next"), take);
    assert.equal(next._tag, "answer");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
});

test("the oldest result goes first across runs and open questions", async () => {
  await Effect.gen(function* oldest() {
    const result = { content: [] };
    const size = Buffer.byteLength(JSON.stringify(result));
    const waiting = makeWaiting({ all: size * 2, one: size });
    const newest = { ...about, digest: "newest", invocation: "newest" };
    const middle = { ...about, digest: "middle", invocation: "middle" };
    // The first result still belongs only to a run. The second already has a question.
    yield* (yield* waiting.goesOut(about, true)).done(result);
    yield* (yield* waiting.goesOut(middle, true)).done(result);
    const second = inRun(later, middle.invocation);
    yield* waiting.asked(second, form, open, waiting.snapshot(second), 0);
    yield* (yield* waiting.goesOut(newest, true)).done(result);
    yield* waiting.asked(
      later,
      form,
      { ...open, number: "q_2" },
      waiting.snapshot(later),
      0
    );
    const old = yield* waiting.next(inRun(about, "after-old"), take);
    const kept = yield* waiting.next(inRun(middle, "after-middle"), take);
    assert.equal(old._tag, "may_be_done");
    assert.equal(kept._tag, "kept");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
});
