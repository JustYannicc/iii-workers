import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  embed,
  importConversations,
  MeaningUnavailable,
  search,
  status,
} from "../src/contracts.ts";
import { shouldRetryMeaningFailure } from "../src/embedder.ts";
import {
  chats,
  dataDir,
  embedCalls,
  failure,
  lanterns,
  offer,
  ok,
  router,
  run,
  SOURCE,
  value,
} from "./support.ts";

/** Whether every passage has a vector, as an Effect waitFor can run outside the worker. */
const allEmbedded = Effect.gen(function* check() {
  const context = yield* Effect.context<IIIWorker>();
  return call(status, {}).pipe(
    Effect.map(
      (now) =>
        now.meaning.passages > 0 &&
        now.meaning.embedded === now.meaning.passages
    ),
    Effect.orElseSucceed(() => false),
    Effect.provide(context)
  );
});

const importAll = call(importConversations, { source: SOURCE });

const drained = Effect.gen(function* drain() {
  yield* waitFor("every passage embedded", yield* allEmbedded);
  return yield* call(status, {});
});

test("MeaningUnavailable rejects a category outside its finite set", () => {
  const decode = Schema.decodeUnknownSync(MeaningUnavailable);
  assert.throws(() =>
    decode({
      _tag: "MeaningUnavailable",
      category: "router::embed failed",
      reason: "temporary failure",
    })
  );
});

test("backfill retries by category, regardless of the reason text", () => {
  assert.equal(
    shouldRetryMeaningFailure(
      new MeaningUnavailable({
        category: "model_missing",
        reason: "router::embed failed (temporarily unavailable)",
      })
    ),
    false
  );
  assert.equal(
    shouldRetryMeaningFailure(
      new MeaningUnavailable({
        category: "router_failed",
        reason: "The current model is missing from the index.",
      })
    ),
    true
  );
});

test("meaning: off refuses mode meaning; on, an import embeds in the background and search finds by meaning", async () => {
  const folder = dataDir();
  offer(chats());
  const off = await failure(
    Effect.andThen(
      importAll,
      call(search, { mode: "meaning", query: "puppy" })
    ),
    { folder }
  );
  assert.equal(off._tag, "MeaningUnavailable");
  embedCalls.length = 0;
  const { events, result } = await run(
    Effect.gen(function* meaningOn() {
      const done = yield* importAll;
      assert.equal(done.meaning, "embedding");
      const now = yield* drained;
      const found = yield* call(search, {
        mode: "meaning",
        query: "my canine destroys furniture",
      });
      const both = yield* call(search, { query: "bread loaf" });
      return { both, found, now };
    }),
    { folder, meaning: true }
  );
  const { both, found, now } = ok(result);
  assert.equal(now.meaning.on, true);
  assert.equal(now.meaning.model, "standin/topics-1");
  assert.ok(embedCalls.every((size) => size <= 2));
  assert.equal(found.retrieval, "meaning");
  assert.equal(found.hits[0]?.conversationId, "conv-puppy");
  assert.deepEqual(found.hits[0]?.matchedBy, ["meaning"]);
  assert.equal(both.retrieval, "words and meaning");
  assert.equal(both.hits[0]?.conversationId, "conv-sourdough");
  assert.ok(events.some((event) => event.action === "chat-history::embed"));
});

test("meaning reports only missing passages within the search filters", async () => {
  const folder = dataDir();
  offer(lanterns(3));
  await value(importAll, { folder });
  // With one batch of two embedded, one passage still has no vector.
  const partial = await value(
    Effect.gen(function* searching() {
      yield* call(embed, {});
      const found = yield* call(search, { mode: "meaning", query: "oil" });
      const both = yield* call(search, { query: "oil" });
      const early = yield* call(search, {
        before: "2026-01-01T00:01:30Z",
        mode: "meaning",
        query: "oil",
      });
      return { found, both, early };
    }),
    { folder, meaning: true }
  );
  assert.equal(partial.found.hits.length, 2);
  assert.equal(partial.found.unpreparedPassages, 1);
  assert.match(partial.found.note ?? "", /still being prepared/u);
  assert.equal(partial.both.unpreparedPassages, 1);
  assert.equal(partial.both.hits.length, 3);
  assert.equal(partial.early.unpreparedPassages, undefined);
  assert.equal(partial.early.note, null);
});

test("another embedding model in the settings makes every passage again, in its space", async () => {
  const folder = dataDir();
  offer(chats());
  const before = await value(Effect.andThen(importAll, drained), {
    folder,
    meaning: true,
  });
  assert.equal(before.meaning.model, "standin/topics-1");
  const changed = await failure(
    call(search, { mode: "meaning", query: "puppy" }),
    { embeddingModel: "topics-2", folder, meaning: true }
  );
  assert.equal(changed._tag, "MeaningUnavailable");
  const after = await value(Effect.andThen(importAll, drained), {
    embeddingModel: "topics-2",
    folder,
    meaning: true,
  });
  assert.equal(after.meaning.model, "standin/topics-2");
  assert.equal(after.meaning.embedded, before.meaning.passages);
});

test("a router that answers in another model on its own leaves the index as it is", async () => {
  const folder = dataDir();
  offer(chats());
  const before = await value(Effect.andThen(importAll, drained), {
    folder,
    meaning: true,
  });
  const [first, ...rest] = chats();
  assert.ok(first !== undefined);
  offer([{ ...first, title: "Sourdough, renamed" }, ...rest], "export-2.zip");
  router.answerAs = "elsewhere";
  try {
    const failed = await failure(Effect.andThen(importAll, call(embed, {})), {
      folder,
      meaning: true,
    });
    assert.equal(failed._tag, "MeaningUnavailable");
  } finally {
    router.answerAs = null;
  }
  const after = await value(call(status, {}), { folder, meaning: true });
  assert.equal(after.meaning.model, before.meaning.model);
  assert.ok(after.meaning.embedded > 0);
});

test("pages of words and meaning ranked together never repeat or drop a hit", async () => {
  const folder = dataDir();
  offer(chats());
  const { all, pages } = await value(
    Effect.gen(function* paging() {
      yield* importAll;
      yield* drained;
      const query = "my dog eats the sourdough starter";
      const whole = yield* call(search, { limit: 10, query });
      const seen: string[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const page: {
          hits: readonly { conversationId: string }[];
          nextOffset: number | null;
        } = yield* call(search, { limit: 1, offset, query });
        seen.push(...page.hits.map((hit) => hit.conversationId));
        offset = page.nextOffset;
      }
      return { all: whole.hits.map((hit) => hit.conversationId), pages: seen };
    }),
    { folder, meaning: true }
  );
  assert.equal(all.length, 3);
  assert.deepEqual(pages, all);
});

/** Every page of a search for `query`, `limit` at a time, `pages` pages from the first. */
const walk = (query: string, limit: number, pages: number) =>
  Effect.forEach(
    Array.from({ length: pages }, (_, index) => index * limit),
    (offset) => call(search, { limit, offset, query })
  ).pipe(
    Effect.map((answers) => ({
      ids: answers.flatMap((answer) =>
        answer.hits.map((hit) => hit.conversationId)
      ),
      next: answers.map((answer) => answer.nextOffset),
    }))
  );

test("words and meaning ranked together page to the deepest offset alike, whatever the page size", async () => {
  const folder = dataDir();
  offer(lanterns(600));
  const { fifties, thirties } = await value(
    Effect.gen(function* deep() {
      yield* importAll;
      yield* drained;
      const query = "lantern oil indoors";
      return {
        fifties: yield* walk(query, 50, 11),
        thirties: yield* walk(query, 30, 17),
      };
    }),
    { folder, meaning: true }
  );
  assert.deepEqual(fifties.next, [
    50,
    100,
    150,
    200,
    250,
    300,
    350,
    400,
    450,
    500,
    null,
  ]);
  assert.equal(fifties.ids.length, 550);
  assert.equal(new Set(fifties.ids).size, 550);
  assert.deepEqual(thirties.next.slice(-2), [480, null]);
  assert.deepEqual(thirties.ids, fifties.ids.slice(0, 510));
});
