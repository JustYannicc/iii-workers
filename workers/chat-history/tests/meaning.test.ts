import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  embed,
  importConversations,
  search,
  status,
} from "../src/contracts.ts";
import {
  chats,
  dataDir,
  embedCalls,
  failure,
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

await test("meaning: off refuses mode meaning; on, an import embeds in the background and search finds by meaning", async () => {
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

await test("another embedding model in the settings makes every passage again, in its space", async () => {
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

await test("a router that answers in another model on its own leaves the index as it is", async () => {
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

await test("pages of words and meaning ranked together never repeat or drop a hit", async () => {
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
