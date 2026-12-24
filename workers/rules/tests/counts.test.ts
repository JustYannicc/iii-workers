// The numbers per day: how often the two lookup rules looked, stopped a call, and what the person said.
import assert from "node:assert/strict";

import { DateTime, Effect, Layer } from "effect";
import { testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import type { DaySchema } from "../src/contracts.ts";
import { hearingAnswers } from "../src/counts.ts";
import { APPEND, FETCH, OWN, PACKED, person, withRules } from "./stand-ins.ts";

const OBSERVER = "rules-count-answers";
const chats = { s1: { entries: [person("go")] } };
const PLAIN = "https://example.com/";

type Day = typeof DaySchema.Type;
/** Waits until today's numbers are these: they are written after the call was answered. */
const reads = (
  days: Effect.Effect<readonly { readonly counts: Day }[]>,
  about: keyof Day,
  expected: Day["addresses"]
) => {
  let seen: unknown;
  return waitFor(
    `the count of ${about}`,
    days.pipe(
      Effect.map((all) => {
        seen = all.at(-1)?.counts[about];
        return JSON.stringify(seen) === JSON.stringify(expected);
      })
    ),
    { seen: () => seen }
  );
};

test("each judged call counts once, with why it was stopped and what the person said", async () => {
  await withRules(
    { chats, documents: { d1: { ...OWN, anyone: true } } },
    (ask, { answer, days }) =>
      Effect.gen(function* counted() {
        yield* ask(FETCH, { url: PLAIN });
        yield* ask(FETCH, { url: PACKED });
        yield* ask(FETCH, { url: PACKED });
        yield* ask(APPEND, { document_id: "d1", text: "a" });
        yield* answer("allow", OBSERVER);
        yield* answer("deny", OBSERVER);
        // Neither waited for: an answer too many, and another function's.
        yield* answer("allow", OBSERVER);
        yield* answer("allow", OBSERVER, "notes::add");
        yield* reads(days, "addresses", {
          allowed: 1,
          denied: 1,
          looked: 3,
          stopped: { long: 2 },
        });
        yield* reads(days, "documents", {
          allowed: 0,
          denied: 0,
          looked: 1,
          stopped: { anyone: 1 },
        });
        // Only the day and the numbers are kept.
        const kept = JSON.stringify(yield* days);
        assert.doesNotMatch(kept, /example|garden|web::|s1|d1/u);
      })
  );
});

test("an answer from anyone but the worker's own observer counts nothing", async () => {
  await withRules({ chats }, (ask, { answer, days }) =>
    Effect.gen(function* forged() {
      yield* ask(FETCH, { url: PACKED });
      yield* answer("allow", "somebody-elses");
      yield* ask(FETCH, { url: PACKED });
      // Nobody answered the first; the person's no is for the second.
      yield* answer("aborted", OBSERVER);
      yield* answer("deny", OBSERVER);
      yield* answer("deny", OBSERVER);
      yield* reads(days, "addresses", {
        allowed: 0,
        denied: 1,
        looked: 2,
        stopped: { long: 2 },
      });
    })
  );
});

test("only what the gate has judged counts, whoever else asks", async () => {
  await withRules({ chats }, (ask, { answer, days }) =>
    Effect.gen(function* others() {
      yield* ask(FETCH, { url: PACKED }, "s1", { caller: "harness" });
      yield* ask(FETCH, { url: PACKED }, "s1", { judged: false });
      yield* answer("allow", OBSERVER);
      // Counted in the order they were asked: once the last one is there, so were the others.
      yield* ask(FETCH, { url: PLAIN });
      yield* reads(days, "addresses", {
        allowed: 0,
        denied: 0,
        looked: 1,
        stopped: {},
      });
    })
  );
});

test("an answer is the newest waiting call's", async () => {
  await withRules(
    { chats, documents: { d1: { ...OWN, anyone: true } } },
    (ask, { answer, days }) =>
      Effect.gen(function* newest() {
        yield* ask(APPEND, { document_id: "d1", text: "a" });
        yield* ask(APPEND, { document_id: "d2", image_url: PACKED });
        yield* answer("allow", OBSERVER, APPEND);
        yield* reads(days, "addresses", {
          allowed: 1,
          denied: 0,
          looked: 1,
          stopped: { long: 1 },
        });
        yield* reads(days, "documents", {
          allowed: 0,
          denied: 0,
          looked: 2,
          stopped: { anyone: 1 },
        });
      })
  );
});

test("it hears the gate's answers with the event itself, under an id of its own", async () => {
  const heard: unknown[] = [];
  await Effect.runPromise(
    waitFor(
      "the observer",
      Effect.sync(() => heard.length > 0)
    ).pipe(
      Effect.provide(
        hearingAnswers.pipe(
          Layer.provide(
            testLayer({
              name: "rules",
              onObserve: ({ options, source, target }) => {
                heard.push({ id: options.id, source, target });
              },
            })
          )
        )
      )
    )
  );
  assert.deepEqual(heard, [
    {
      id: OBSERVER,
      source: {
        capture: ["input"],
        function_id: "approval::on-pending-resolved",
      },
      target: "rules::count-answer",
    },
  ]);
});

test("a day that cannot be read hides no other day, and today starts anew", async () => {
  await withRules({ chats }, (ask, { days, store }) =>
    Effect.gen(function* unreadable() {
      const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
      const looked = { allowed: 0, denied: 0, looked: 1, stopped: {} };
      yield* store("2026-01-01", '{"addresses":{"looked":3}}');
      yield* store(
        "2026-01-02",
        JSON.stringify({ addresses: looked, documents: looked })
      );
      yield* store("not-a-day", "{}");
      yield* store(today, "{}");
      yield* ask(FETCH, { url: PLAIN });
      yield* reads(days, "addresses", looked);
      assert.deepEqual(
        (yield* days).map(({ day }) => day),
        ["2026-01-02", today]
      );
    })
  );
});

test("a store that is away stops no call", async () => {
  const away = await withRules({ away: "state::set", chats }, (ask) =>
    ask(FETCH, { url: PLAIN })
  );
  assert.equal(away.value.decision, "allow");
});
