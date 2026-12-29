// The lists of the Connections page say at once what connect knows of other workers, and ask those
// behind it. However many pages there are and whatever a worker answers, reading again leads to no
// further question, and a question to one word to the pages at most.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { LastAnswers } from "../src/last-answers.ts";
import { accounts, connections, services, world } from "./lists-world.ts";
import type { Answers } from "./lists-world.ts";

/** What goes on without a clock has gone on. */
const settles = Effect.gen(function* settling() {
  const { reads, uses } = yield* LastAnswers;
  for (let turn = 0; turn < 20; turn += 1) {
    yield* Effect.yieldNow;
  }
  return reads.isAsking() || uses.isAsking();
});

const LISTS = {
  accounts: { list: accounts, read: "slack::who", works: "proved" },
  connections: { list: connections, read: "keyed::status", works: "working" },
  services: { list: services, read: "notes::own", works: "working" },
};
const NOTICES = [
  "connect::accounts::on-checks-finished",
  "connect::connections::on-changed",
];

test.each(Object.entries(LISTS))(
  "the list of %s does not wait for a worker that takes three seconds, and says Checking until it answered",
  async (_name, { list, read, works }) => {
    const { count, exercise } = world(() => ({ after: 3000, works: true }));
    await exercise(
      Effect.gen(function* timed() {
        // The clock stands still, so that a list that waits for the worker never ends.
        assert.equal(yield* list, "checking");
        yield* waitFor("the question", () => count(read) === 1);
        yield* TestClock.adjust("2 seconds");
        assert.equal(yield* list, "checking");
        assert.equal(count(...NOTICES), 0);
        yield* TestClock.adjust("1 second");
        yield* waitFor("the pages to be told", () => count(...NOTICES) === 1);
        assert.equal(yield* list, works);
        assert.equal(count(read), 1);
      })
    );
  }
);

test.each(Object.entries(LISTS))(
  "the list of %s says a good answer for as long as one round of checks brings the next, and then Checking",
  async (_name, { list, read, works }) => {
    const { count, exercise } = world(() => ({ after: 0, works: true }));
    await exercise(
      Effect.gen(function* ages() {
        yield* list;
        yield* waitFor("the answer", () => count(...NOTICES) === 1);
        yield* TestClock.adjust("10 minutes");
        assert.equal(yield* list, works);
        // A new one was fetched behind it, and said the same: no page is told.
        yield* waitFor("the second question", () => count(read) === 2);
        yield* TestClock.adjust("11 minutes");
        assert.equal(yield* list, "checking");
        yield* waitFor("the third answer", () => count(...NOTICES) === 2);
        assert.equal(yield* list, works);
      })
    );
  }
);

test("an error stands while the worker says nothing, and lists that ask together ask once", async () => {
  const { count, exercise } = world((times) =>
    times === 0 ? { after: 0, works: false } : { after: 0 }
  );
  await exercise(
    Effect.gen(function* standing() {
      const { reads } = yield* LastAnswers;
      yield* services;
      yield* waitFor("the answer", () => count(...NOTICES) === 1);
      assert.equal(yield* services, "not_working");
      yield* TestClock.adjust("1 hour");
      for (let page = 0; page < 3; page += 1) {
        assert.equal(yield* services, "not_working");
      }
      yield* waitFor("the second question", () => count("notes::own") === 2);
      yield* TestClock.adjust("4 seconds");
      yield* waitFor("its end", () => !reads.isAsking());
      assert.equal(yield* services, "not_working");
      assert.deepEqual([count("notes::own"), count(...NOTICES)], [2, 1]);
    })
  );
});

/** When each page reads again after it was told: at once, a second later, and a slow one. */
const LAGS = [0, 1, 5];
const MINUTES = 6;

test.each<[string, Answers]>([
  ["is fast", () => ({ after: 0, works: true })],
  ["is slow", () => ({ after: 3000, works: true })],
  ["never answers", () => ({ after: 0 })],
  ["says no", () => ({ after: 0, works: false })],
  [
    "says yes and no in turn",
    (times) => ({ after: 0, works: times % 2 === 0 }),
  ],
])(
  "several pages lead to no circle with a worker that %s: one question for each time somebody looks, and one word for each question at most",
  async (_what, answers) => {
    const { count, exercise } = world(answers);
    await exercise(
      Effect.gen(function* pages() {
        const lists = Effect.all([connections, services]);
        let told = 0;
        /** The seconds at which a page reads again. */
        const due: number[] = [];
        const at = { looks: 0 };
        for (let second = 0; second < MINUTES * 60; second += 1) {
          // Somebody opens the page anew every two minutes, all three at once.
          if (second % 120 === 0) {
            at.looks += 1;
            due.push(...LAGS.map(() => second));
          }
          const now = count(...NOTICES);
          if (now > told) {
            told = now;
            due.push(...LAGS.map((lag) => second + lag));
          }
          for (const _read of due.filter((each) => each === second)) {
            yield* lists;
          }
          yield* TestClock.adjust("1 second");
          yield* settles;
        }
        for (const read of ["keyed::status", "notes::own"]) {
          assert.ok(count(read) > 0, read);
          assert.ok(
            count(read) <= at.looks,
            `${read}: ${count(read)} questions for ${at.looks} looks`
          );
        }
        assert.ok(
          count(...NOTICES) <= count("keyed::status", "notes::own"),
          `${count(...NOTICES)} words for ${count("keyed::status", "notes::own")} questions`
        );
      })
    );
  }
);
